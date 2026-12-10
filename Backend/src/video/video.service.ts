import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { REPORT_PRIORITY, type ReportReason } from '../chat/chat-rules';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { applyReportThreshold } from '../moderation/report-threshold';
import { uidFor, VIDEO_PROVIDER, type RoomToken, type VideoProvider } from './video-provider';

export const CALLS_FLAG = 'video.calls.enabled';
/** An unanswered call stops ringing after this long and shows as missed. */
export const RING_SECONDS = 45;

const fail = (status: HttpStatus, code: string, message: string, details: unknown = null) => new ApiException(status, code, message, details);
const hex = () => randomBytes(12).toString('hex');

type CallRow = {
  id: string;
  conversationId: string;
  callerId: string;
  calleeId: string;
  mode: 'video' | 'audio';
  status: 'ringing' | 'active' | 'declined' | 'missed' | 'cancelled' | 'ended';
  channel: string;
  createdAt: Date;
  answeredAt: Date | null;
  endedAt: Date | null;
};

/**
 * Phase 3 story 6 (spec/06 section 8): video calls between mutual matches. Eligibility is re-checked on every action,
 * the callee must accept (no auto-answer), tokens are short-lived and scoped to one room, nothing is recorded, and only
 * call metadata is kept. A report during a call files a high-priority report that carries that metadata.
 */
@Injectable()
export class VideoService {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
    @Inject(VIDEO_PROVIDER) private readonly provider: VideoProvider,
  ) {}

  private async assertEnabled(): Promise<void> {
    const { rows } = await this.db.query(`SELECT value FROM "AppSettings" WHERE key = $1`, [CALLS_FLAG]);
    if (rows[0]?.value !== true) throw fail(HttpStatus.NOT_FOUND, 'VIDEO_NOT_AVAILABLE', 'Video calls are not available yet.');
  }

  async status(): Promise<{ enabled: boolean; provider: 'agora' | 'dev'; ringSeconds: number }> {
    const { rows } = await this.db.query(`SELECT value FROM "AppSettings" WHERE key = $1`, [CALLS_FLAG]);
    return { enabled: rows[0]?.value === true, provider: env.video.provider, ringSeconds: RING_SECONDS };
  }

  /** Marks calls nobody answered as missed, so a stale "ringing" row never blocks the next call. */
  private async expireRinging(client: DatabaseClient | DatabaseService, conversationId?: string): Promise<void> {
    await client.query(
      `UPDATE "VideoCalls" SET status = 'missed', "endedAt" = now(), "endReason" = 'missed'
        WHERE status = 'ringing' AND "createdAt" < now() - make_interval(secs => $1) AND ($2::uuid IS NULL OR "conversationId" = $2)`,
      [RING_SECONDS, conversationId ?? null],
    );
  }

  /** Why these two cannot call each other right now, or null. Always evaluated on the server. */
  private async pairProblem(client: DatabaseClient | DatabaseService, me: string, other: string): Promise<string | null> {
    const { rows } = await client.query(
      `SELECT
         (SELECT count(*) = 2 AND bool_and(u."accountStatus" = 'active' AND u."deletionRequestedAt" IS NULL AND u."profileReviewStatus" = 'approved')
            FROM "Users" u WHERE u."id" IN ($1, $2)) AS ok,
         EXISTS (SELECT 1 FROM "MemberBlocks" b WHERE b."removedAt" IS NULL AND ((b."blockerId" = $1 AND b."blockedId" = $2) OR (b."blockerId" = $2 AND b."blockedId" = $1))) AS blocked,
         EXISTS (SELECT 1 FROM "Interests" i WHERE i.status = 'accepted' AND ((i."senderId" = $1 AND i."receiverId" = $2) OR (i."senderId" = $2 AND i."receiverId" = $1))) AS matched`,
      [me, other],
    );
    const row = rows[0];
    if (row.ok !== true || row.blocked) return 'unavailable';
    if (!row.matched) return 'notMutualMatch';
    return null;
  }

  private async load(client: DatabaseClient | DatabaseService, me: string, id: string, lock = false): Promise<CallRow> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw fail(HttpStatus.NOT_FOUND, 'CALL_NOT_FOUND', 'This call is not available.');
    const { rows } = await client.query(
      `SELECT id, "conversationId", "callerId", "calleeId", mode, status, channel, "createdAt", "answeredAt", "endedAt"
         FROM "VideoCalls" WHERE id = $1 AND $2 IN ("callerId", "calleeId")${lock ? ' FOR UPDATE' : ''}`,
      [id, me],
    );
    if (!rows[0]) throw fail(HttpStatus.NOT_FOUND, 'CALL_NOT_FOUND', 'This call is not available.');
    return rows[0] as CallRow;
  }

  private view(row: CallRow, me: string) {
    return {
      id: row.id,
      conversationId: row.conversationId,
      mode: row.mode,
      status: row.status,
      direction: row.callerId === me ? ('outgoing' as const) : ('incoming' as const),
      createdAt: new Date(row.createdAt).toISOString(),
      answeredAt: row.answeredAt ? new Date(row.answeredAt).toISOString() : null,
      endedAt: row.endedAt ? new Date(row.endedAt).toISOString() : null,
    };
  }

  /** Why a call in this conversation may not continue: the conversation is no longer open (reported, blocked, closed). */
  private async conversationProblem(client: DatabaseClient | DatabaseService, conversationId: string): Promise<string | null> {
    const { rows } = await client.query(`SELECT status FROM "Conversations" WHERE id = $1`, [conversationId]);
    const status = rows[0]?.status as string | undefined;
    return status === 'active' ? null : (status ?? 'missing');
  }

  private issue(row: CallRow, me: string): RoomToken {
    return this.provider.issue({ channel: row.channel, uid: uidFor(me, row.channel), canPublish: true, ttlSeconds: env.video.tokenTtlSeconds, now: new Date() });
  }

  // ---------- member actions ----------

  async start(me: string, conversationId: string, mode: 'video' | 'audio') {
    await this.assertEnabled();
    return this.db.transaction(async (client) => {
      const conversation = (
        await client.query(
          `SELECT "user1Id", "user2Id", status FROM "Conversations" WHERE id = $1 AND $2 IN ("user1Id", "user2Id") FOR UPDATE`,
          [conversationId, me],
        )
      ).rows[0];
      if (!conversation) throw fail(HttpStatus.NOT_FOUND, 'CONVERSATION_NOT_FOUND', 'This conversation is not available.');
      if (conversation.status !== 'active') throw fail(HttpStatus.CONFLICT, 'CALL_NOT_ALLOWED', 'This conversation is not open for calls.', { reason: conversation.status });
      const other = (conversation.user1Id === me ? conversation.user2Id : conversation.user1Id) as string;
      const problem = await this.pairProblem(client, me, other);
      if (problem) throw fail(HttpStatus.FORBIDDEN, 'CALL_NOT_ALLOWED', 'You cannot call this member right now.', { reason: problem });
      // At least one of the two needs a paid plan (spec/06 section 8); the same capability that gates starting a chat.
      if (!(await this.entitlements.can(me, 'chat.start')) && !(await this.entitlements.can(other, 'chat.start'))) {
        await this.entitlements.assert(me, 'chat.start');
      }
      await this.expireRinging(client, conversationId);
      const live = await client.query(`SELECT 1 FROM "VideoCalls" WHERE "conversationId" = $1 AND status IN ('ringing', 'active')`, [conversationId]);
      if (live.rows[0]) throw fail(HttpStatus.CONFLICT, 'CALL_IN_PROGRESS', 'There is already a call in this conversation.');
      const { rows } = await client.query(
        `INSERT INTO "VideoCalls" ("conversationId", "callerId", "calleeId", mode, channel) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, "conversationId", "callerId", "calleeId", mode, status, channel, "createdAt", "answeredAt", "endedAt"`,
        [conversationId, me, other, mode, `call-${hex()}`],
      );
      const row = rows[0] as CallRow;
      return { call: this.view(row, me), room: this.issue(row, me) };
    });
  }

  /** Calls ringing for me, newest first. The web app polls this to show the consent prompt. */
  async incoming(me: string) {
    await this.expireRinging(this.db);
    const { rows } = await this.db.query(
      `SELECT c.id, c.mode, c."createdAt", p."profileRef", split_part(u.name, ' ', 1) AS "firstName"
         FROM "VideoCalls" c JOIN "Users" u ON u.id = c."callerId" JOIN "Profiles" p ON p."userId" = c."callerId"
        WHERE c."calleeId" = $1 AND c.status = 'ringing' ORDER BY c."createdAt" DESC LIMIT 5`,
      [me],
    );
    return {
      items: rows.map((row) => ({
        id: row.id as string,
        mode: row.mode as 'video' | 'audio',
        createdAt: new Date(row.createdAt as string).toISOString(),
        caller: { profileRef: row.profileRef as string, firstName: (row.firstName as string) || 'Member' },
      })),
    };
  }

  async get(me: string, id: string) {
    await this.expireRinging(this.db);
    return this.view(await this.load(this.db, me, id), me);
  }

  async accept(me: string, id: string) {
    await this.assertEnabled();
    const outcome = await this.db.transaction(async (client) => {
      await this.expireRinging(client);
      const call = await this.load(client, me, id, true);
      if (call.calleeId !== me) throw fail(HttpStatus.FORBIDDEN, 'CALL_NOT_ALLOWED', 'Only the person being called can answer.');
      if (call.status !== 'ringing') throw fail(HttpStatus.CONFLICT, 'CALL_NOT_RINGING', 'This call is no longer ringing.', { status: call.status });
      const problem = (await this.conversationProblem(client, call.conversationId)) ?? (await this.pairProblem(client, me, call.callerId));
      if (problem) {
        // Recorded and committed first; the refusal is raised after the transaction so the ending is not rolled back with it.
        await client.query(`UPDATE "VideoCalls" SET status = 'ended', "endedAt" = now(), "endedBy" = $2, "endReason" = 'blocked' WHERE id = $1`, [id, me]);
        return { refused: problem } as const;
      }
      const { rows } = await client.query(
        `UPDATE "VideoCalls" SET status = 'active', "answeredAt" = now() WHERE id = $1
         RETURNING id, "conversationId", "callerId", "calleeId", mode, status, channel, "createdAt", "answeredAt", "endedAt"`,
        [id],
      );
      const row = rows[0] as CallRow;
      return { call: this.view(row, me), room: this.issue(row, me) };
    });
    if ('refused' in outcome) throw fail(HttpStatus.FORBIDDEN, 'CALL_NOT_ALLOWED', 'You cannot take this call.', { reason: outcome.refused });
    return outcome;
  }

  async decline(me: string, id: string) {
    return this.finish(me, id, 'ringing', 'declined', 'declined', (call) => call.calleeId === me, 'Only the person being called can decline.');
  }

  async cancel(me: string, id: string) {
    return this.finish(me, id, 'ringing', 'cancelled', 'cancelled', (call) => call.callerId === me, 'Only the caller can cancel.');
  }

  async end(me: string, id: string) {
    return this.finish(me, id, 'active', 'ended', 'hangup', () => true, '');
  }

  private async finish(me: string, id: string, from: 'ringing' | 'active', to: 'declined' | 'cancelled' | 'ended', reason: string, allowed: (call: CallRow) => boolean, denied: string) {
    return this.db.transaction(async (client) => {
      const call = await this.load(client, me, id, true);
      if (!allowed(call)) throw fail(HttpStatus.FORBIDDEN, 'CALL_NOT_ALLOWED', denied);
      // Ending twice is harmless: the second hang-up just reports the final state.
      if (call.status === from) {
        const { rows } = await client.query(
          `UPDATE "VideoCalls" SET status = $2, "endedAt" = now(), "endedBy" = $3, "endReason" = $4 WHERE id = $1
           RETURNING id, "conversationId", "callerId", "calleeId", mode, status, channel, "createdAt", "answeredAt", "endedAt"`,
          [id, to, me, reason],
        );
        return this.view(rows[0] as CallRow, me);
      }
      return this.view(call, me);
    });
  }

  /** A fresh token for the same room (they are short-lived). Only while the call is live and the pair is still allowed. */
  async token(me: string, id: string) {
    await this.assertEnabled();
    await this.expireRinging(this.db);
    const call = await this.load(this.db, me, id);
    const allowedStatus = call.status === 'active' || (call.status === 'ringing' && call.callerId === me);
    if (!allowedStatus) throw fail(HttpStatus.CONFLICT, 'CALL_NOT_ACTIVE', 'This call is not in progress.', { status: call.status });
    const problem = (await this.conversationProblem(this.db, call.conversationId)) ?? (await this.pairProblem(this.db, me, call.callerId === me ? call.calleeId : call.callerId));
    if (problem) throw fail(HttpStatus.FORBIDDEN, 'CALL_NOT_ALLOWED', 'You cannot be on this call.', { reason: problem });
    return this.issue(call, me);
  }

  /** In-call report: ends the call and files a high-priority report that carries the call metadata (no media exists). */
  async report(me: string, id: string, input: { reasonCode: ReportReason; details?: string }) {
    return this.db.transaction(async (client) => {
      const call = await this.load(client, me, id, true);
      const other = call.callerId === me ? call.calleeId : call.callerId;
      const wasLive = call.status === 'active' || call.status === 'ringing';
      if (wasLive) {
        await client.query(`UPDATE "VideoCalls" SET status = 'ended', "endedAt" = now(), "endedBy" = $2, "endReason" = 'reported' WHERE id = $1`, [id, me]);
      }
      const priority = REPORT_PRIORITY[input.reasonCode] === 'medium' ? 'high' : REPORT_PRIORITY[input.reasonCode];
      const durationSeconds = call.answeredAt ? Math.max(0, Math.round((Date.now() - new Date(call.answeredAt).getTime()) / 1000)) : 0;
      const evidence = {
        call: { id: call.id, mode: call.mode, startedAt: new Date(call.createdAt).toISOString(), answeredAt: call.answeredAt ? new Date(call.answeredAt).toISOString() : null, durationSeconds, callerId: call.callerId, calleeId: call.calleeId },
      };
      const report = await client.query(
        `INSERT INTO "Reports" ("reporterId", "targetUserId", "conversationId", "reasonCode", priority, details, evidence)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [me, other, call.conversationId, input.reasonCode, priority, input.details ?? null, JSON.stringify(evidence)],
      );
      await applyReportThreshold(client, other, report.rows[0].id as string, env.security.reportAutoHide, new Date());
      return { reportId: report.rows[0].id as string, callEnded: wasLive };
    });
  }

  /** Recent calls for the safety trail, shown to the member in their own history. */
  async history(me: string) {
    const { rows } = await this.db.query(
      `SELECT id, "conversationId", "callerId", "calleeId", mode, status, channel, "createdAt", "answeredAt", "endedAt"
         FROM "VideoCalls" WHERE $1 IN ("callerId", "calleeId") ORDER BY "createdAt" DESC LIMIT 30`,
      [me],
    );
    return { items: (rows as CallRow[]).map((row) => this.view(row, me)) };
  }
}
