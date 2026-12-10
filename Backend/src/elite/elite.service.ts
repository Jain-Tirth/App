import { HttpStatus, Injectable } from '@nestjs/common';
import { detectContact } from '../chat/chat-rules';
import { ApiException } from '../common/api-error';
import type { DatabaseClient } from '../database/database.types';
import { DatabaseService } from '../database/database.service';
import type { EnrolClientDto, ProposeIntroductionDto, ScheduleMeetingDto, UpdateMeetingDto } from './dto/elite.dto';

export const ELITE_FLAG = 'elite.enabled';
type Audit = { requestId: string; ip: string; userAgent: string };
const fail = (status: HttpStatus, code: string, message: string) => new ApiException(status, code, message, null);
const firstName = (name: string | null) => (name ?? '').trim().split(/\s+/)[0] || 'Member';

/**
 * Phase 3 story 8 (spec/13 section 6): the Elite / assisted service. Relationship managers (admins) enrol members,
 * propose curated introductions that the client and then the candidate must accept, and schedule meetings with
 * private notes. Elite clients' support tickets go to the front of the queue. Members see nothing until
 * "elite.enabled" is switched on (pricing and RM staffing, H6).
 */
@Injectable()
export class EliteService {
  constructor(private readonly db: DatabaseService) {}

  // ---------- RM workspace (admins) ----------

  async listClients(adminId: string, scope: 'mine' | 'all', status?: string) {
    const { rows } = await this.db.query(
      `SELECT c."userId", c.status, c."startedAt", c."rmId", rm.name AS "rmName", u.name, u.gender, p."profileRef",
              (SELECT count(*)::int FROM "EliteIntroductions" i WHERE i."clientId" = c."userId" AND i.status IN ('awaitingClient', 'awaitingCandidate')) AS "openIntroductions",
              (SELECT count(*)::int FROM "EliteIntroductions" i WHERE i."clientId" = c."userId" AND i.status = 'introduced') AS introduced,
              (SELECT min(m."scheduledAt") FROM "EliteMeetings" m WHERE m."clientId" = c."userId" AND m.status = 'scheduled' AND m."scheduledAt" > now()) AS "nextMeetingAt"
         FROM "EliteClients" c JOIN "Users" u ON u.id = c."userId"
         LEFT JOIN "Profiles" p ON p."userId" = c."userId"
         LEFT JOIN "Users" rm ON rm.id = c."rmId"
        WHERE ($1::uuid IS NULL OR c."rmId" = $1) AND ($2::text IS NULL OR c.status = $2)
        ORDER BY c.status, c."startedAt" DESC LIMIT 200`,
      [scope === 'mine' ? adminId : null, status ?? null],
    );
    return { items: rows };
  }

  async enrol(adminId: string, dto: EnrolClientDto, audit: Audit) {
    const member = await this.memberByRef(dto.profileRef);
    if (!member) throw fail(HttpStatus.NOT_FOUND, 'ELITE_MEMBER_NOT_FOUND', 'No approved, active member has that profile ID.');
    const rmId = dto.rmId ?? adminId;
    const rm = await this.db.query(`SELECT 1 FROM "Users" WHERE id = $1 AND role = 'admin'`, [rmId]);
    if (!rm.rows[0]) throw fail(HttpStatus.BAD_REQUEST, 'ELITE_RM_INVALID', 'The relationship manager must be an admin.');
    const { rows } = await this.db.query<{ inserted: boolean }>(
      `INSERT INTO "EliteClients" ("userId", "rmId", "createdBy") VALUES ($1, $2, $3)
       ON CONFLICT ("userId") DO UPDATE SET "rmId" = EXCLUDED."rmId", status = 'active', "endedAt" = NULL, "updatedAt" = now()
       RETURNING (xmax = 0) AS inserted`,
      [member.id, rmId, adminId],
    );
    await this.audit(adminId, 'ELITE_CLIENT_ENROLLED', member.id, `rm=${rmId}`, audit);
    return { userId: member.id, status: 'active' as const, created: rows[0].inserted };
  }

  async setClientStatus(adminId: string, userId: string, status: 'active' | 'paused' | 'ended', audit: Audit) {
    const { rows } = await this.db.query(
      `UPDATE "EliteClients" SET status = $2, "endedAt" = $3, "updatedAt" = now() WHERE "userId" = $1 RETURNING "userId"`,
      [userId, status, status === 'ended' ? new Date().toISOString() : null],
    );
    if (!rows[0]) throw fail(HttpStatus.NOT_FOUND, 'ELITE_CLIENT_NOT_FOUND', 'That member is not an Elite client.');
    if (status === 'ended') {
      await this.db.query(`UPDATE "EliteIntroductions" SET status = 'withdrawn' WHERE "clientId" = $1 AND status IN ('awaitingClient', 'awaitingCandidate')`, [userId]);
      await this.db.query(`UPDATE "EliteMeetings" SET status = 'cancelled', "updatedAt" = now() WHERE "clientId" = $1 AND status = 'scheduled'`, [userId]);
    }
    await this.audit(adminId, 'ELITE_CLIENT_STATUS', userId, `status=${status}`, audit);
    return { userId, status };
  }

  async clientDetail(userId: string, adminId: string, audit: Audit) {
    const client = (
      await this.db.query(
        `SELECT c."userId", c.status, c."startedAt", c."rmId", rm.name AS "rmName", u.name, u.gender, p."profileRef"
           FROM "EliteClients" c JOIN "Users" u ON u.id = c."userId" LEFT JOIN "Profiles" p ON p."userId" = c."userId"
           LEFT JOIN "Users" rm ON rm.id = c."rmId" WHERE c."userId" = $1`,
        [userId],
      )
    ).rows[0];
    if (!client) throw fail(HttpStatus.NOT_FOUND, 'ELITE_CLIENT_NOT_FOUND', 'That member is not an Elite client.');
    const introductions = await this.db.query(
      `SELECT i.id, i.status, i.note, i."declinedBy", i."createdAt", i."clientRespondedAt", i."candidateRespondedAt", u.name AS "candidateName", p."profileRef" AS "candidateProfileRef"
         FROM "EliteIntroductions" i JOIN "Users" u ON u.id = i."candidateId" LEFT JOIN "Profiles" p ON p."userId" = i."candidateId"
        WHERE i."clientId" = $1 ORDER BY i."createdAt" DESC LIMIT 100`,
      [userId],
    );
    const meetings = await this.db.query(
      `SELECT id, "scheduledAt", "durationMinutes", mode, agenda, notes, status FROM "EliteMeetings" WHERE "clientId" = $1 ORDER BY "scheduledAt" DESC LIMIT 100`,
      [userId],
    );
    // Reading a client's file is an access to personal data, so it leaves a trail like any change.
    await this.audit(adminId, 'ELITE_CLIENT_VIEWED', userId, 'client file opened', audit);
    return { client, introductions: introductions.rows, meetings: meetings.rows };
  }

  async propose(adminId: string, clientId: string, dto: ProposeIntroductionDto, audit: Audit) {
    const client = await this.activeClient(clientId);
    const candidate = await this.memberByRef(dto.candidateProfileRef);
    if (!candidate || candidate.id === clientId) throw fail(HttpStatus.NOT_FOUND, 'ELITE_MEMBER_NOT_FOUND', 'No approved, active member has that profile ID.');
    if (client.gender && candidate.gender && client.gender === candidate.gender) {
      throw fail(HttpStatus.BAD_REQUEST, 'ELITE_NOT_SUITABLE', 'Introductions are between a bride and a groom.');
    }
    const note = dto.note.trim();
    if (detectContact(note).length > 0) throw fail(HttpStatus.BAD_REQUEST, 'ELITE_CONTACT_DETAILS', 'The note cannot contain phone numbers, emails or links.');
    const blocked = await this.db.query(
      `SELECT 1 FROM "MemberBlocks" WHERE "removedAt" IS NULL AND (("blockerId" = $1 AND "blockedId" = $2) OR ("blockerId" = $2 AND "blockedId" = $1)) LIMIT 1`,
      [clientId, candidate.id],
    );
    if (blocked.rows[0]) throw fail(HttpStatus.BAD_REQUEST, 'ELITE_NOT_SUITABLE', 'One of these members has blocked the other.');
    try {
      const { rows } = await this.db.query<{ id: string }>(
        `INSERT INTO "EliteIntroductions" ("clientId", "candidateId", "rmId", note) VALUES ($1, $2, $3, $4) RETURNING id`,
        [clientId, candidate.id, adminId, note],
      );
      await this.audit(adminId, 'ELITE_INTRO_PROPOSED', clientId, `intro=${rows[0].id}`, audit);
      return { id: rows[0].id, status: 'awaitingClient' as const };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw fail(HttpStatus.CONFLICT, 'ELITE_INTRO_EXISTS', 'These two members already have an open introduction.');
      throw error;
    }
  }

  async scheduleMeeting(adminId: string, clientId: string, dto: ScheduleMeetingDto, audit: Audit) {
    await this.activeClient(clientId);
    const at = new Date(dto.scheduledAt);
    if (at.getTime() <= Date.now()) throw fail(HttpStatus.BAD_REQUEST, 'ELITE_MEETING_IN_PAST', 'Choose a time in the future.');
    const agenda = dto.agenda?.trim() ?? '';
    if (agenda && detectContact(agenda).length > 0) throw fail(HttpStatus.BAD_REQUEST, 'ELITE_CONTACT_DETAILS', 'The agenda cannot contain phone numbers, emails or links.');
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO "EliteMeetings" ("clientId", "rmId", "scheduledAt", "durationMinutes", mode, agenda) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [clientId, adminId, at.toISOString(), dto.durationMinutes ?? 30, dto.mode, agenda],
    );
    await this.audit(adminId, 'ELITE_MEETING_SCHEDULED', clientId, `meeting=${rows[0].id} mode=${dto.mode}`, audit);
    return { id: rows[0].id, status: 'scheduled' as const };
  }

  async updateMeeting(meetingId: string, dto: UpdateMeetingDto, adminId: string, audit: Audit) {
    const { rows } = await this.db.query(
      `UPDATE "EliteMeetings" SET status = COALESCE($2, status), notes = COALESCE($3, notes), "updatedAt" = now() WHERE id = $1
       RETURNING id, status, notes, "clientId"`,
      [meetingId, dto.status ?? null, dto.notes ?? null],
    );
    if (!rows[0]) throw fail(HttpStatus.NOT_FOUND, 'ELITE_MEETING_NOT_FOUND', 'That meeting does not exist.');
    const { clientId, ...meeting } = rows[0] as { id: string; status: string; notes: string | null; clientId: string };
    await this.audit(adminId, 'ELITE_MEETING_UPDATED', clientId, `meeting=${meetingId} status=${dto.status ?? 'unchanged'}`, audit);
    return meeting;
  }

  // ---------- Members ----------

  /** What the member sees: their RM and meetings if they are a client, and introductions waiting for them. */
  async me(userId: string) {
    await this.requireEnabled();
    const client = (
      await this.db.query<{ status: string; rmName: string | null }>(
        `SELECT c.status, rm.name AS "rmName" FROM "EliteClients" c LEFT JOIN "Users" rm ON rm.id = c."rmId" WHERE c."userId" = $1 AND c.status <> 'ended'`,
        [userId],
      )
    ).rows[0];
    const introductions = await this.db.query(
      `SELECT i.id, i.note, i.status, i."createdAt", ("clientId" = $1) AS "asClient",
              CASE WHEN i."clientId" = $1 THEN cp."profileRef" ELSE kp."profileRef" END AS "otherProfileRef",
              CASE WHEN i."clientId" = $1 THEN cu.name ELSE ku.name END AS "otherName"
         FROM "EliteIntroductions" i
         JOIN "Users" cu ON cu.id = i."candidateId" LEFT JOIN "Profiles" cp ON cp."userId" = i."candidateId"
         JOIN "Users" ku ON ku.id = i."clientId" LEFT JOIN "Profiles" kp ON kp."userId" = i."clientId"
        WHERE (i."clientId" = $1 AND i.status IN ('awaitingClient', 'awaitingCandidate', 'introduced'))
           OR (i."candidateId" = $1 AND i.status IN ('awaitingCandidate', 'introduced'))
        ORDER BY i."createdAt" DESC LIMIT 50`,
      [userId],
    );
    const meetings = client
      ? (
          await this.db.query(
            `SELECT id, "scheduledAt", "durationMinutes", mode, agenda, status FROM "EliteMeetings"
              WHERE "clientId" = $1 AND status = 'scheduled' AND "scheduledAt" > now() - interval '1 hour' ORDER BY "scheduledAt" LIMIT 20`,
            [userId],
          )
        ).rows
      : [];
    return {
      client: client ? { status: client.status, rmFirstName: firstName(client.rmName) } : null,
      introductions: introductions.rows.map((row) => ({ ...row, otherName: firstName(row.otherName as string) })),
      meetings,
    };
  }

  async respond(userId: string, introId: string, accept: boolean) {
    await this.requireEnabled();
    return this.db.transaction(async (client) => {
      const found = await client.query(`SELECT id, "clientId", "candidateId", status FROM "EliteIntroductions" WHERE id = $1 FOR UPDATE`, [introId]);
      const intro = found.rows[0] as { id: string; clientId: string; candidateId: string; status: string } | undefined;
      if (!intro || (intro.clientId !== userId && intro.candidateId !== userId)) throw fail(HttpStatus.NOT_FOUND, 'ELITE_INTRO_NOT_FOUND', 'That introduction is not available.');
      const asClient = intro.clientId === userId;
      const expected = asClient ? 'awaitingClient' : 'awaitingCandidate';
      if (intro.status !== expected) throw fail(HttpStatus.CONFLICT, 'ELITE_INTRO_STATE', 'This introduction has already moved on. Please refresh.');
      if (!accept) {
        await client.query(
          `UPDATE "EliteIntroductions" SET status = 'declined', "declinedBy" = $2, "${asClient ? 'clientRespondedAt' : 'candidateRespondedAt'}" = now() WHERE id = $1`,
          [intro.id, asClient ? 'client' : 'candidate'],
        );
        return { id: intro.id, status: 'declined' as const };
      }
      if (asClient) {
        await client.query(`UPDATE "EliteIntroductions" SET status = 'awaitingCandidate', "clientRespondedAt" = now() WHERE id = $1`, [intro.id]);
        return { id: intro.id, status: 'awaitingCandidate' as const };
      }
      await client.query(`UPDATE "EliteIntroductions" SET status = 'introduced', "candidateRespondedAt" = now() WHERE id = $1`, [intro.id]);
      await EliteService.connect(client, intro.clientId, intro.candidateId);
      return { id: intro.id, status: 'introduced' as const };
    });
  }

  /** Both accepted: they are a match (an accepted interest), which opens chat like any mutual interest. */
  private static async connect(client: DatabaseClient, a: string, b: string): Promise<void> {
    const existing = await client.query(
      `SELECT id FROM "Interests" WHERE ("senderId" = $1 AND "receiverId" = $2) OR ("senderId" = $2 AND "receiverId" = $1) ORDER BY "createdAt" DESC LIMIT 1`,
      [a, b],
    );
    const row = existing.rows[0] as { id: string } | undefined;
    if (row) {
      await client.query(`UPDATE "Interests" SET status = 'accepted', "respondedAt" = now() WHERE id = $1`, [row.id]);
    } else {
      await client.query(`INSERT INTO "Interests" ("senderId", "receiverId", status, "sentVia", "respondedAt") VALUES ($1, $2, 'accepted', 'elite', now())`, [a, b]);
    }
  }

  private async requireEnabled(): Promise<void> {
    const { rows } = await this.db.query<{ value: unknown }>(`SELECT value FROM "AppSettings" WHERE key = $1`, [ELITE_FLAG]);
    if (rows[0]?.value !== true) throw fail(HttpStatus.NOT_FOUND, 'ELITE_DISABLED', 'The Elite service is not available yet.');
  }

  private async memberByRef(profileRef: string) {
    const { rows } = await this.db.query<{ id: string; gender: string | null }>(
      `SELECT u.id, u.gender::text AS gender FROM "Profiles" p JOIN "Users" u ON u.id = p."userId"
        WHERE p."profileRef" = $1 AND u.role = 'user' AND u."accountStatus" = 'active' AND u."profileReviewStatus" = 'approved' AND u."deletionRequestedAt" IS NULL`,
      [profileRef.trim()],
    );
    return rows[0] ?? null;
  }

  private async activeClient(userId: string) {
    const { rows } = await this.db.query<{ gender: string | null }>(
      `SELECT u.gender::text AS gender FROM "EliteClients" c JOIN "Users" u ON u.id = c."userId" WHERE c."userId" = $1 AND c.status = 'active'`,
      [userId],
    );
    if (!rows[0]) throw fail(HttpStatus.NOT_FOUND, 'ELITE_CLIENT_NOT_FOUND', 'That member is not an active Elite client.');
    return rows[0];
  }

  private async audit(adminId: string, action: string, targetId: string, notes: string, audit: Audit) {
    await this.db.query(
      `INSERT INTO "AdminAuditLog"("adminId", action, "targetId", notes, "requestId", "ipAddress", "userAgent", "createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
      [adminId, action, targetId, notes, audit.requestId, audit.ip, audit.userAgent],
    );
  }
}
