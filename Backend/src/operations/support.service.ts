import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import type { AuditTrail } from '../entitlements/entitlement.types';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { notificationEvents } from '../notifications/notification-events';
import { writeAudit } from './admin-audit';
import type { CreateTicketDto, UpdateTicketDto } from './dto/operations.dto';
import { OPS_CLOCK } from './ops-settings.service';

export const MAX_OPEN_TICKETS = 5;
export const MAX_TICKETS_PER_DAY = 10;
const DAY_MS = 86_400_000;
const notFound = () => new ApiException(HttpStatus.NOT_FOUND, 'TICKET_NOT_FOUND', 'We could not find that support request.', null);

@Injectable()
export class SupportService {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
    private readonly notifications: NotificationsService,
    @Inject(OPS_CLOCK) private readonly clock: () => Date,
  ) {}

  // ---------- member ----------

  async create(userId: string, dto: CreateTicketDto) {
    // Priority support: the plan entitlement, or an active Elite client (phase 3 story 8).
    const priority =
      (await this.entitlements.can(userId, 'support.priority')) ||
      (await this.db.query(`SELECT 1 FROM "EliteClients" WHERE "userId" = $1 AND status = 'active'`, [userId])).rows.length > 0;
    const now = this.clock();
    return this.db.transaction(async (client) => {
      // One member's tickets are counted under a lock so two requests cannot both pass the cap.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`support:${userId}`]);
      const open = (await client.query(`SELECT count(*)::int AS n FROM "SupportTickets" WHERE "userId" = $1 AND "status" IN ('open', 'pending')`, [userId])).rows[0].n as number;
      if (open >= MAX_OPEN_TICKETS) {
        throw new ApiException(HttpStatus.CONFLICT, 'TICKET_LIMIT', `You already have ${MAX_OPEN_TICKETS} open requests. Please wait for a reply or close one.`, { limit: MAX_OPEN_TICKETS });
      }
      const today = (await client.query(`SELECT count(*)::int AS n FROM "SupportTickets" WHERE "userId" = $1 AND "createdAt" > $2`, [userId, new Date(now.getTime() - DAY_MS)])).rows[0].n as number;
      if (today >= MAX_TICKETS_PER_DAY) {
        throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'You have sent a lot of requests today. Please try again tomorrow.', null, { 'Retry-After': '3600' });
      }
      const ticket = (
        await client.query(
          `INSERT INTO "SupportTickets"("userId", category, subject, priority, "createdAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,$5) RETURNING id, category, subject, status, priority, "createdAt", "updatedAt"`,
          [userId, dto.category, dto.subject, priority, now],
        )
      ).rows[0];
      await client.query(`INSERT INTO "SupportMessages"("ticketId", "authorKind", "authorId", body, "createdAt") VALUES ($1,'member',$2,$3,$4)`, [ticket.id, userId, dto.message, now]);
      return ticket;
    });
  }

  async listMine(userId: string) {
    const result = await this.db.query(
      `SELECT id, category, subject, status, priority, "createdAt", "updatedAt" FROM "SupportTickets" WHERE "userId" = $1 ORDER BY "updatedAt" DESC LIMIT 50`,
      [userId],
    );
    return { items: result.rows };
  }

  async getMine(userId: string, id: string) {
    const ticket = (await this.db.query(`SELECT id, category, subject, status, priority, "createdAt", "updatedAt" FROM "SupportTickets" WHERE id = $1 AND "userId" = $2`, [id, userId])).rows[0];
    if (!ticket) throw notFound();
    return { ...ticket, messages: await this.messages(id) };
  }

  async reply(userId: string, id: string, message: string) {
    const now = this.clock();
    return this.db.transaction(async (client) => {
      const ticket = (await client.query(`SELECT status FROM "SupportTickets" WHERE id = $1 AND "userId" = $2 FOR UPDATE`, [id, userId])).rows[0];
      if (!ticket) throw notFound();
      if (ticket.status === 'closed') throw new ApiException(HttpStatus.CONFLICT, 'TICKET_CLOSED', 'This request is closed. Please open a new one.', null);
      await client.query(`INSERT INTO "SupportMessages"("ticketId", "authorKind", "authorId", body, "createdAt") VALUES ($1,'member',$2,$3,$4)`, [id, userId, message, now]);
      // A member's answer puts a resolved or waiting request back in the team's queue.
      await client.query(`UPDATE "SupportTickets" SET status = 'open', "updatedAt" = $2 WHERE id = $1`, [id, now]);
      return { status: 'open' as const };
    });
  }

  async close(userId: string, id: string) {
    const result = await this.db.query(`UPDATE "SupportTickets" SET status = 'closed', "updatedAt" = $3 WHERE id = $1 AND "userId" = $2 RETURNING id`, [id, userId, this.clock()]);
    if (result.rows.length === 0) throw notFound();
    return { status: 'closed' as const };
  }

  // ---------- team ----------

  /** Priority members first, then the longest-waiting. */
  async queue(filter: { status?: string; priority?: boolean; limit?: number }) {
    const result = await this.db.query(
      `SELECT t.id, t.category, t.subject, t.status, t.priority, t."assignedTo", t."createdAt", t."updatedAt", split_part(btrim(u.name), ' ', 1) AS "memberFirstName"
         FROM "SupportTickets" t JOIN "Users" u ON u.id = t."userId"
        WHERE ($1::text IS NULL OR t.status = $1) AND ($2::boolean IS NULL OR t.priority = $2) AND ($1::text IS NOT NULL OR t.status IN ('open', 'pending'))
        ORDER BY t.priority DESC, t."updatedAt" ASC LIMIT $3`,
      [filter.status ?? null, filter.priority ?? null, filter.limit ?? 50],
    );
    return { items: result.rows };
  }

  async getForTeam(id: string, adminId: string, audit: AuditTrail) {
    const ticket = (
      await this.db.query(
        `SELECT t.id, t."userId", t.category, t.subject, t.status, t.priority, t."assignedTo", t."createdAt", t."updatedAt" FROM "SupportTickets" t WHERE t.id = $1`,
        [id],
      )
    ).rows[0];
    if (!ticket) throw notFound();
    // A member's ticket holds their own words, so opening it is recorded.
    await this.db.transaction((client) => writeAudit(client, adminId, 'support.view', `ticket ${id}`, audit, this.clock()));
    return { ...ticket, messages: await this.messages(id) };
  }

  async teamReply(adminId: string, id: string, message: string, audit: AuditTrail) {
    const now = this.clock();
    const result = await this.db.transaction(async (client) => {
      const ticket = (await client.query(`SELECT "userId", subject, status FROM "SupportTickets" WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!ticket) throw notFound();
      if (ticket.status === 'closed') throw new ApiException(HttpStatus.CONFLICT, 'TICKET_CLOSED', 'This request is closed.', null);
      const messageId = (
        await client.query(`INSERT INTO "SupportMessages"("ticketId", "authorKind", "authorId", body, "createdAt") VALUES ($1,'admin',$2,$3,$4) RETURNING id`, [id, adminId, message, now])
      ).rows[0].id as string;
      await client.query(`UPDATE "SupportTickets" SET status = 'pending', "assignedTo" = COALESCE("assignedTo", $2), "updatedAt" = $3 WHERE id = $1`, [id, adminId, now]);
      await writeAudit(client, adminId, 'support.reply', `ticket ${id}`, audit, now);
      // Same transaction: the reply and the member's notification exist together or not at all.
      await this.notifications.emit(notificationEvents.supportReply(ticket.userId as string, id, messageId, ticket.subject as string), client);
      return { status: 'pending' as const, messageId };
    });
    return result;
  }

  async teamUpdate(adminId: string, id: string, dto: UpdateTicketDto, audit: AuditTrail) {
    const now = this.clock();
    return this.db.transaction(async (client) => {
      if (dto.assignedTo !== undefined) {
        const target = await client.query(`SELECT 1 FROM "Users" WHERE id = $1 AND role = 'admin'`, [dto.assignedTo]);
        if (target.rows.length === 0) throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'That person is not on the support team.', null);
      }
      const updated = await client.query(
        `UPDATE "SupportTickets" SET status = COALESCE($2, status), "assignedTo" = COALESCE($3, "assignedTo"), "updatedAt" = $4 WHERE id = $1 RETURNING id, status, "assignedTo"`,
        [id, dto.status ?? null, dto.assignedTo ?? null, now],
      );
      if (updated.rows.length === 0) throw notFound();
      await writeAudit(client, adminId, 'support.update', `ticket ${id}: ${JSON.stringify(dto)}`, audit, now);
      return updated.rows[0];
    });
  }

  private async messages(ticketId: string) {
    const result = await this.db.query(`SELECT id, "authorKind", body, "createdAt" FROM "SupportMessages" WHERE "ticketId" = $1 ORDER BY "createdAt", id`, [ticketId]);
    return result.rows;
  }
}
