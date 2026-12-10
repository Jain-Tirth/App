import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { REPORT_PRIORITY, type ReportReason } from '../chat/chat-rules';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { applyReportThreshold } from '../moderation/report-threshold';
import type { CreateEventDto, UpdateEventDto } from './dto/video.dto';
import { uidFor, VIDEO_PROVIDER, type VideoProvider } from './video-provider';

export const EVENTS_FLAG = 'events.enabled';
/** Members can join this long before the start time and until the event ends. */
export const EARLY_JOIN_MINUTES = 10;
/** Event tokens last at most this long, so a mute or removal is felt within minutes. */
export const EVENT_TOKEN_MAX_SECONDS = 300;

const fail = (status: HttpStatus, code: string, message: string, details: unknown = null) => new ApiException(status, code, message, details);
type Audit = { requestId: string; ip: string; userAgent: string };

/**
 * Phase 3 story 7 (spec/06 section 9): scheduled virtual meetups, host (an admin) plus up to 20 participants. Joining is
 * opt-in; the gallery only shows approved members who have not blocked each other; nothing is recorded. The host can
 * mute (the member only gets listen-only tokens), remove and report.
 */
@Injectable()
export class EventsService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(VIDEO_PROVIDER) private readonly provider: VideoProvider,
  ) {}

  private async enabled(): Promise<boolean> {
    const { rows } = await this.db.query(`SELECT value FROM "AppSettings" WHERE key = $1`, [EVENTS_FLAG]);
    return rows[0]?.value === true;
  }

  private async assertEnabled(): Promise<void> {
    if (!(await this.enabled())) throw fail(HttpStatus.NOT_FOUND, 'EVENTS_NOT_AVAILABLE', 'Live events are not available yet.');
  }

  private async audit(adminId: string, action: string, target: string, detail: string, audit: Audit): Promise<void> {
    await this.db.query(
      `INSERT INTO "AdminAuditLog"("adminId", action, "targetId", notes, "requestId", "ipAddress", "userAgent", "createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
      [adminId, action, target, detail, audit.requestId, audit.ip, audit.userAgent],
    );
  }

  // ---------- admin ----------

  async adminList() {
    const { rows } = await this.db.query(
      `SELECT e.id, e.title, e.description, e."startsAt", e."durationMinutes", e.capacity, e.status, e."createdAt",
              (SELECT count(*)::int FROM "LiveEventRegistrations" r WHERE r."eventId" = e.id AND r.status = 'registered') AS registered,
              (SELECT count(*)::int FROM "Reports" rp WHERE rp.evidence -> 'event' ->> 'id' = e.id::text) AS reports
         FROM "LiveEvents" e ORDER BY e."startsAt" DESC LIMIT 100`,
    );
    return { items: rows };
  }

  async create(adminId: string, dto: CreateEventDto, audit: Audit) {
    if (Date.parse(dto.startsAt) <= Date.now()) throw fail(HttpStatus.BAD_REQUEST, 'EVENT_IN_PAST', 'Choose a start time in the future.');
    const { rows } = await this.db.query(
      `INSERT INTO "LiveEvents" (title, description, "startsAt", "durationMinutes", capacity, "hostId", channel)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [dto.title.trim(), dto.description?.trim() ?? '', dto.startsAt, dto.durationMinutes ?? 60, dto.capacity ?? 20, adminId, `event-${randomBytes(12).toString('hex')}`],
    );
    await this.audit(adminId, 'EVENT_CREATED', rows[0].id as string, dto.title.trim(), audit);
    return { id: rows[0].id as string };
  }

  async update(adminId: string, id: string, dto: UpdateEventDto, audit: Audit) {
    const current = (await this.db.query(`SELECT capacity, status FROM "LiveEvents" WHERE id = $1`, [id])).rows[0];
    if (!current) throw fail(HttpStatus.NOT_FOUND, 'EVENT_NOT_FOUND', 'That event does not exist.');
    if (dto.capacity !== undefined) {
      const registered = (await this.db.query(`SELECT count(*)::int AS n FROM "LiveEventRegistrations" WHERE "eventId" = $1 AND status = 'registered'`, [id])).rows[0].n as number;
      if (dto.capacity < registered) throw fail(HttpStatus.CONFLICT, 'EVENT_CAPACITY_TOO_LOW', 'More members are registered than that capacity.', { registered });
    }
    await this.db.query(
      `UPDATE "LiveEvents" SET title = COALESCE($2, title), description = COALESCE($3, description), "startsAt" = COALESCE($4, "startsAt"),
              capacity = COALESCE($5, capacity), status = COALESCE($6, status), "updatedAt" = now() WHERE id = $1`,
      [id, dto.title?.trim() ?? null, dto.description?.trim() ?? null, dto.startsAt ?? null, dto.capacity ?? null, dto.status ?? null],
    );
    await this.audit(adminId, 'EVENT_UPDATED', id, Object.keys(dto).join(','), audit);
    return { id };
  }

  async adminDetail(id: string) {
    const event = (await this.db.query(`SELECT id, title, description, "startsAt", "durationMinutes", capacity, status FROM "LiveEvents" WHERE id = $1`, [id])).rows[0];
    if (!event) throw fail(HttpStatus.NOT_FOUND, 'EVENT_NOT_FOUND', 'That event does not exist.');
    const participants = await this.db.query(
      `SELECT r."userId", r.status, r.muted, u.name, p."profileRef"
         FROM "LiveEventRegistrations" r JOIN "Users" u ON u.id = r."userId" LEFT JOIN "Profiles" p ON p."userId" = r."userId"
        WHERE r."eventId" = $1 ORDER BY r."createdAt"`,
      [id],
    );
    const reports = await this.db.query(
      `SELECT rp.id, rp."reasonCode", rp.priority, rp.status, rp.details, rp."createdAt", tp."profileRef" AS "targetProfileRef"
         FROM "Reports" rp LEFT JOIN "Profiles" tp ON tp."userId" = rp."targetUserId" WHERE rp.evidence -> 'event' ->> 'id' = $1 ORDER BY rp."createdAt" DESC`,
      [id],
    );
    return { event, participants: participants.rows, reports: reports.rows };
  }

  /** Host controls: mute (listen-only from the next token) or remove a participant. */
  async moderate(adminId: string, eventId: string, userId: string, action: 'mute' | 'unmute' | 'remove', audit: Audit) {
    const { rows } = await this.db.query(
      `UPDATE "LiveEventRegistrations" SET muted = CASE WHEN $3 = 'mute' THEN true WHEN $3 = 'unmute' THEN false ELSE muted END,
              status = CASE WHEN $3 = 'remove' THEN 'removed' ELSE status END, "removedBy" = CASE WHEN $3 = 'remove' THEN $4::uuid ELSE "removedBy" END
        WHERE "eventId" = $1 AND "userId" = $2 AND status = 'registered' RETURNING "userId"`,
      [eventId, userId, action, adminId],
    );
    if (!rows[0]) throw fail(HttpStatus.NOT_FOUND, 'EVENT_PARTICIPANT_NOT_FOUND', 'That member is not registered for this event.');
    await this.audit(adminId, `EVENT_PARTICIPANT_${action.toUpperCase()}`, eventId, `user=${userId}`, audit);
    return { userId, action };
  }

  // ---------- members ----------

  async list(me: string) {
    const enabled = await this.enabled();
    if (!enabled) return { enabled, items: [] };
    const { rows } = await this.db.query(
      `SELECT e.id, e.title, e.description, e."startsAt", e."durationMinutes", e.capacity,
              (SELECT count(*)::int FROM "LiveEventRegistrations" r WHERE r."eventId" = e.id AND r.status = 'registered') AS registered,
              EXISTS (SELECT 1 FROM "LiveEventRegistrations" r WHERE r."eventId" = e.id AND r."userId" = $1 AND r.status = 'registered') AS "registeredByMe"
         FROM "LiveEvents" e WHERE e.status = 'scheduled' AND e."startsAt" + make_interval(mins => e."durationMinutes") > now() ORDER BY e."startsAt" LIMIT 50`,
      [me],
    );
    return { enabled, items: rows };
  }

  async register(me: string, eventId: string) {
    await this.assertEnabled();
    return this.db.transaction(async (client) => {
      const event = (await client.query(`SELECT capacity, status, "startsAt", "durationMinutes" FROM "LiveEvents" WHERE id = $1 FOR UPDATE`, [eventId])).rows[0];
      if (!event || event.status !== 'scheduled') throw fail(HttpStatus.NOT_FOUND, 'EVENT_NOT_FOUND', 'That event is not available.');
      if (Date.parse(event.startsAt) + event.durationMinutes * 60_000 <= Date.now()) throw fail(HttpStatus.CONFLICT, 'EVENT_OVER', 'That event has finished.');
      const member = (await client.query(`SELECT "accountStatus", "profileReviewStatus" FROM "Users" WHERE id = $1`, [me])).rows[0];
      if (member?.accountStatus !== 'active' || member?.profileReviewStatus !== 'approved') throw fail(HttpStatus.FORBIDDEN, 'EVENT_NOT_ALLOWED', 'Only approved members can join events.');
      const existing = (await client.query(`SELECT status FROM "LiveEventRegistrations" WHERE "eventId" = $1 AND "userId" = $2`, [eventId, me])).rows[0];
      if (existing?.status === 'removed') throw fail(HttpStatus.FORBIDDEN, 'EVENT_NOT_ALLOWED', 'You were removed from this event.');
      if (existing?.status === 'registered') return { registered: true };
      const taken = (await client.query(`SELECT count(*)::int AS n FROM "LiveEventRegistrations" WHERE "eventId" = $1 AND status = 'registered'`, [eventId])).rows[0].n as number;
      if (taken >= event.capacity) throw fail(HttpStatus.CONFLICT, 'EVENT_FULL', 'This event is full.');
      await client.query(
        `INSERT INTO "LiveEventRegistrations" ("eventId", "userId") VALUES ($1, $2) ON CONFLICT ("eventId", "userId") DO UPDATE SET status = 'registered'`,
        [eventId, me],
      );
      return { registered: true };
    });
  }

  async withdraw(me: string, eventId: string) {
    await this.db.query(`UPDATE "LiveEventRegistrations" SET status = 'withdrawn' WHERE "eventId" = $1 AND "userId" = $2 AND status = 'registered'`, [eventId, me]);
    return { registered: false };
  }

  private async registered(me: string, eventId: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId)) throw fail(HttpStatus.NOT_FOUND, 'EVENT_NOT_FOUND', 'That event is not available.');
    const row = (
      await this.db.query(
        `SELECT e.id, e.title, e."startsAt", e."durationMinutes", e.status, e.channel, r.muted
           FROM "LiveEvents" e JOIN "LiveEventRegistrations" r ON r."eventId" = e.id AND r."userId" = $2 AND r.status = 'registered' WHERE e.id = $1`,
        [eventId, me],
      )
    ).rows[0];
    if (!row) throw fail(HttpStatus.NOT_FOUND, 'EVENT_NOT_FOUND', 'That event is not available.');
    return row;
  }

  /** The moderated gallery: first name, age, city and profile ID of registered, approved, active members only. */
  async gallery(me: string, eventId: string) {
    await this.assertEnabled();
    await this.registered(me, eventId);
    const { rows } = await this.db.query(
      `SELECT p."profileRef", split_part(u.name, ' ', 1) AS "firstName", date_part('year', age(pp."dateOfBirth"))::int AS age, pl.city
         FROM "LiveEventRegistrations" r JOIN "Users" u ON u.id = r."userId" JOIN "Profiles" p ON p."userId" = r."userId"
         LEFT JOIN "ProfilePersonal" pp ON pp."profileId" = p.id LEFT JOIN "ProfileLocations" pl ON pl."profileId" = p.id
        WHERE r."eventId" = $1 AND r.status = 'registered' AND r."userId" <> $2 AND u."accountStatus" = 'active' AND u."profileReviewStatus" = 'approved'
          AND NOT EXISTS (SELECT 1 FROM "MemberBlocks" b WHERE b."removedAt" IS NULL AND ((b."blockerId" = $2 AND b."blockedId" = r."userId") OR (b."blockerId" = r."userId" AND b."blockedId" = $2)))
        ORDER BY r."createdAt"`,
      [eventId, me],
    );
    return { items: rows };
  }

  /** Short-lived token, only inside the join window. Muted members get listen-only tokens. */
  async token(me: string, eventId: string) {
    await this.assertEnabled();
    const event = await this.registered(me, eventId);
    const start = new Date(event.startsAt).getTime();
    const end = start + event.durationMinutes * 60_000;
    const now = Date.now();
    if (event.status !== 'scheduled') throw fail(HttpStatus.CONFLICT, 'EVENT_NOT_OPEN', 'This event is not open.');
    if (now < start - EARLY_JOIN_MINUTES * 60_000 || now >= end) throw fail(HttpStatus.CONFLICT, 'EVENT_NOT_OPEN', 'This event is not open for joining right now.', { opensAt: new Date(start - EARLY_JOIN_MINUTES * 60_000).toISOString() });
    // The member must still be allowed to take part: registering earlier does not outlive a suspension, deletion or un-approval.
    const standing = await this.db.query(
      `SELECT 1 FROM "Users" WHERE id = $1 AND "accountStatus" = 'active' AND "profileReviewStatus" = 'approved' AND "deletionScheduledPurgeAt" IS NULL`,
      [me],
    );
    if (!standing.rows[0]) throw fail(HttpStatus.FORBIDDEN, 'EVENT_NOT_ALLOWED', 'You cannot join this event right now.');
    // Short tokens: a mute or removal by the moderator takes effect within minutes, when the next token is refused or listen-only.
    return this.provider.issue({ channel: event.channel, uid: uidFor(me, event.channel), canPublish: !event.muted, ttlSeconds: Math.min(env.video.tokenTtlSeconds, EVENT_TOKEN_MAX_SECONDS), now: new Date() });
  }

  /** A participant reports another participant: high-priority report with the event as context. */
  async report(me: string, eventId: string, input: { profileRef: string; reasonCode: ReportReason; details?: string }) {
    await this.assertEnabled();
    const event = await this.registered(me, eventId);
    return this.db.transaction(async (client) => {
      const target = (
        await client.query(
          `SELECT r."userId" FROM "LiveEventRegistrations" r JOIN "Profiles" p ON p."userId" = r."userId"
            WHERE r."eventId" = $1 AND p."profileRef" = $2 AND r."userId" <> $3`,
          [eventId, input.profileRef, me],
        )
      ).rows[0];
      if (!target) throw fail(HttpStatus.NOT_FOUND, 'EVENT_PARTICIPANT_NOT_FOUND', 'That member is not in this event.');
      const priority = REPORT_PRIORITY[input.reasonCode] === 'medium' ? 'high' : REPORT_PRIORITY[input.reasonCode];
      const report = await client.query(
        `INSERT INTO "Reports" ("reporterId", "targetUserId", "reasonCode", priority, details, evidence) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [me, target.userId, input.reasonCode, priority, input.details ?? null, JSON.stringify({ event: { id: event.id, title: event.title, startsAt: new Date(event.startsAt).toISOString() } })],
      );
      await applyReportThreshold(client, target.userId as string, report.rows[0].id as string, env.security.reportAutoHide, new Date());
      return { reportId: report.rows[0].id as string };
    });
  }
}
