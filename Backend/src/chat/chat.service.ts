import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import { profileNotFound } from '../discovery/discovery.errors';
import { EntitlementsService } from '../entitlements/entitlements.service';
import type { IdNumberCipher } from '../kyc/id-number.cipher';
import { ChatEvents } from './chat-events';
import { env } from '../config/env';
import { messagePaymentBlocked, recordContentFlag } from '../moderation/content-flags';
import { applyReportThreshold } from '../moderation/report-threshold';
import { notificationEvents } from '../notifications/notification-events';
import { NotificationsService, type NotificationEmitter } from '../notifications/notifications.service';
import {
  CHAT_RATE_POLICY,
  detectContact,
  detectPaymentSolicitation,
  failsAbuseScan,
  ineligibility,
  normaliseMessage,
  orderedPair,
  previewOf,
  REPORT_PRIORITY,
  type ChatConfig,
  type IneligibleReason,
  type ReportReason,
} from './chat-rules';
import {
  cannotBlockSelf,
  chatNotAllowed,
  chatRateLimited,
  contactConfirmationRequired,
  conversationClosed,
  conversationFrozen,
  conversationNotFound,
  invalidMessage,
  messageBlocked,
  messageNotFound,
} from './chat.errors';

export const CHAT_CONFIG = Symbol('CHAT_CONFIG');
export const CHAT_CIPHER = Symbol('CHAT_CIPHER');
export const CHAT_CLOCK = Symbol('CHAT_CLOCK');

export type ConversationStatus = 'active' | 'frozen' | 'closed';

export interface MessageView {
  id: string;
  conversationId: string;
  mine: boolean;
  type: 'text' | 'image' | 'system';
  /** Null once the sender deleted it ("Message deleted"). */
  content: string | null;
  deleted: boolean;
  clientMessageId: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface ConversationView {
  id: string;
  status: ConversationStatus;
  counterpart: { profileRef: string; firstName: string };
  lastMessage: { preview: string | null; deleted: boolean; mine: boolean; createdAt: string } | null;
  lastMessageAt: string | null;
  unreadCount: number;
  canSend: boolean;
}

interface ConversationRow {
  id: string;
  user1Id: string;
  user2Id: string;
  status: ConversationStatus;
}

interface MessageRow {
  id: string;
  conversationId: string;
  senderId: string;
  type: MessageView['type'];
  contentEncrypted: string | null;
  deletedAt: Date | null;
  clientMessageId: string | null;
  createdAt: Date;
  readAt: Date | null;
}

const MESSAGE_COLUMNS = `m."id", m."conversationId", m."senderId", m."type", m."contentEncrypted",
  m."deletedAt", m."clientMessageId", m."createdAt", m."readAt"`;

const PAGE_DEFAULT = 30;
const PAGE_MAX = 100;
const EVIDENCE_DEFAULT_MESSAGES = 20;

function encodeCursor(at: Date | string, id: string): string {
  return Buffer.from(`${new Date(at).toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): { at: string; id: string } | null {
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!at || !id || Number.isNaN(Date.parse(at)) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  return { at, id };
}

/**
 * Chat over REST (spec/06 section 7). Every send re-checks eligibility on the
 * server; messages are persisted (encrypted) before they are acknowledged.
 */
@Injectable()
export class ChatService {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
    @Inject(NotificationsService) private readonly notifications: NotificationEmitter,
    @Inject(CHAT_CONFIG) private readonly config: ChatConfig,
    @Inject(CHAT_CIPHER) private readonly cipher: IdNumberCipher,
    @Inject(CHAT_CLOCK) private readonly clock: () => Date,
    private readonly events: ChatEvents,
  ) {}

  /** Both participants of a conversation, or null when it does not exist. */
  private async participants(conversationId: string): Promise<string[] | null> {
    const result = await this.db.query(`SELECT "user1Id", "user2Id" FROM "Conversations" WHERE "id" = $1`, [conversationId]);
    const row = result.rows[0];
    return row ? [row.user1Id as string, row.user2Id as string] : null;
  }

  /** The other participant of a conversation the caller belongs to (404 otherwise). */
  async counterpartOf(me: string, conversationId: string): Promise<string> {
    return (await this.participantConversation(this.db, me, conversationId)).other;
  }

  /**
   * The other participant, only while the conversation is open (active). A blocked, closed or frozen conversation
   * gives no typing signal and no presence: otherwise the blocked member could still watch the other person.
   */
  async liveCounterpartOf(me: string, conversationId: string): Promise<string> {
    const conversation = await this.participantConversation(this.db, me, conversationId);
    if (conversation.status !== 'active') throw conversationNotFound();
    return conversation.other;
  }

  /** Conversation ids and counterparts of the member's active conversations (for presence). */
  async activeCounterparts(me: string): Promise<Array<{ conversationId: string; counterpartId: string }>> {
    const result = await this.db.query(
      `SELECT "id", CASE WHEN "user1Id" = $1 THEN "user2Id" ELSE "user1Id" END AS "other"
         FROM "Conversations" WHERE $1 IN ("user1Id", "user2Id") AND "status" = 'active'`,
      [me],
    );
    return result.rows.map((row) => ({ conversationId: row.id as string, counterpartId: row.other as string }));
  }

  // ---------- shared lookups ----------

  private async userIdForRef(client: DatabaseClient | DatabaseService, profileRef: string): Promise<string | null> {
    const result = await client.query(
      `SELECT u."id" FROM "Profiles" p JOIN "Users" u ON u."id" = p."userId"
        WHERE p."profileRef" = $1 AND u."role" = 'user'`,
      [profileRef],
    );
    return (result.rows[0]?.id as string | undefined) ?? null;
  }

  /** Why the pair cannot chat, from the caller's side (a block by the other side reads as unavailable). */
  private async reason(client: DatabaseClient | DatabaseService, me: string, other: string): Promise<IneligibleReason | null> {
    const result = await client.query(
      `SELECT
         (SELECT count(*) = 2 AND bool_and(u."accountStatus" = 'active' AND u."deletionRequestedAt" IS NULL)
            FROM "Users" u WHERE u."id" IN ($1, $2)) AS "bothActive",
         (SELECT bool_and(u."profileReviewStatus" = 'approved') FROM "Users" u WHERE u."id" IN ($1, $2)) AS "bothApproved",
         EXISTS (SELECT 1 FROM "MemberBlocks" b WHERE b."removedAt" IS NULL AND b."blockerId" = $1 AND b."blockedId" = $2) AS "iBlocked",
         EXISTS (SELECT 1 FROM "MemberBlocks" b WHERE b."removedAt" IS NULL AND b."blockerId" = $2 AND b."blockedId" = $1) AS "theyBlocked",
         EXISTS (SELECT 1 FROM "Interests" i WHERE i."status" = 'accepted'
                   AND ((i."senderId" = $1 AND i."receiverId" = $2) OR (i."senderId" = $2 AND i."receiverId" = $1))) AS "mutualMatch"`,
      [me, other],
    );
    const row = result.rows[0];
    if (row.theyBlocked) return 'unavailable';
    return ineligibility(
      {
        bothActive: row.bothActive === true,
        bothApproved: row.bothApproved === true,
        blocked: row.iBlocked === true,
        mutualMatch: row.mutualMatch === true,
      },
      this.config,
    );
  }

  private async participantConversation(
    client: DatabaseClient | DatabaseService,
    me: string,
    conversationId: string,
    lock = false,
  ): Promise<ConversationRow & { other: string }> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(conversationId)) throw conversationNotFound();
    const result = await client.query(
      `SELECT "id", "user1Id", "user2Id", "status" FROM "Conversations"
        WHERE "id" = $1 AND ($2 IN ("user1Id", "user2Id"))${lock ? ' FOR UPDATE' : ''}`,
      [conversationId, me],
    );
    const row = result.rows[0] as ConversationRow | undefined;
    if (!row) throw conversationNotFound();
    return { ...row, other: row.user1Id === me ? row.user2Id : row.user1Id };
  }

  private view(row: MessageRow, me: string): MessageView {
    const deleted = row.deletedAt !== null;
    return {
      id: row.id,
      conversationId: row.conversationId,
      mine: row.senderId === me,
      type: row.type,
      content: deleted || !row.contentEncrypted ? null : this.cipher.decrypt(row.contentEncrypted),
      deleted,
      clientMessageId: row.senderId === me ? row.clientMessageId : null,
      createdAt: new Date(row.createdAt).toISOString(),
      readAt: row.readAt ? new Date(row.readAt).toISOString() : null,
    };
  }

  // ---------- conversations ----------

  /** Opens (or returns) the conversation with a member. Starting a new one may need chat.start. */
  async open(me: string, profileRef: string): Promise<ConversationView> {
    const other = await this.userIdForRef(this.db, profileRef);
    if (!other || other === me) throw profileNotFound();

    const id = await this.db.transaction(async (client) => {
      const [user1Id, user2Id] = orderedPair(me, other);
      const existing = await client.query(
        `SELECT "id", "status" FROM "Conversations" WHERE "user1Id" = $1 AND "user2Id" = $2 FOR UPDATE`,
        [user1Id, user2Id],
      );
      const found = existing.rows[0] as { id: string; status: ConversationStatus } | undefined;
      if (found?.status === 'frozen') return found.id;

      const reason = await this.reason(client, me, other);
      if (reason) throw chatNotAllowed(reason);

      if (found) {
        if (found.status === 'closed') {
          await client.query(
            `UPDATE "Conversations" SET "status" = 'active', "closedAt" = NULL, "updatedAt" = $2 WHERE "id" = $1`,
            [found.id, this.clock()],
          );
        }
        return found.id;
      }

      if (this.config.requirePrime) await this.entitlements.assert(me, 'chat.start');

      const now = this.clock();
      const started = await client.query(
        `SELECT count(*)::int AS n FROM "Conversations" WHERE "createdBy" = $1 AND "createdAt" > $2`,
        [me, new Date(now.getTime() - 86_400_000)],
      );
      if (started.rows[0].n >= CHAT_RATE_POLICY.newConversationsPerDay) throw chatRateLimited(3600);

      // Two concurrent opens of the same pair (a double-fired effect, two devices) must
      // both succeed: the loser of the insert race reads the winner's row.
      const inserted = await client.query(
        `INSERT INTO "Conversations"("user1Id", "user2Id", "createdBy", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $4)
         ON CONFLICT ("user1Id", "user2Id") DO NOTHING RETURNING "id"`,
        [user1Id, user2Id, me, now],
      );
      if (inserted.rows[0]) return inserted.rows[0].id as string;
      const winner = await client.query(
        `SELECT "id" FROM "Conversations" WHERE "user1Id" = $1 AND "user2Id" = $2`,
        [user1Id, user2Id],
      );
      return winner.rows[0].id as string;
    });

    return this.conversation(me, id);
  }

  async conversation(me: string, conversationId: string): Promise<ConversationView> {
    const page = await this.listInternal(me, { id: conversationId });
    if (page.length === 0) throw conversationNotFound();
    const { sortAt: _sortAt, ...view } = page[0];
    return view;
  }

  async list(me: string, cursor?: string, limit = 20): Promise<{ items: ConversationView[]; nextCursor: string | null }> {
    const size = Math.min(Math.max(limit, 1), 50);
    const after = cursor ? decodeCursor(cursor) : null;
    const items = await this.listInternal(me, { after, limit: size + 1 });
    const hasMore = items.length > size;
    const pageItems = items.slice(0, size);
    const last = pageItems[pageItems.length - 1];
    return {
      items: pageItems.map(({ sortAt: _sortAt, ...view }) => view),
      nextCursor: hasMore && last ? encodeCursor(last.sortAt, last.id) : null,
    };
  }

  private async listInternal(
    me: string,
    options: { id?: string; after?: { at: string; id: string } | null; limit?: number },
  ): Promise<Array<ConversationView & { sortAt: string }>> {
    if (options.id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.id)) return [];
    const params: unknown[] = [me];
    let where = `($1 IN (c."user1Id", c."user2Id"))`;
    if (options.id) {
      params.push(options.id);
      where += ` AND c."id" = $${params.length}`;
    }
    if (options.after) {
      params.push(options.after.at, options.after.id);
      where += ` AND (COALESCE(c."lastMessageAt", c."createdAt"), c."id") < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
    }
    params.push(options.limit ?? 1);
    const result = await this.db.query(
      `SELECT c."id", c."status", COALESCE(c."lastMessageAt", c."createdAt") AS "sortAt", c."lastMessageAt",
              p."profileRef", split_part(btrim(u."name"), ' ', 1) AS "firstName",
              last."contentEncrypted" AS "lastEncrypted", last."deletedAt" AS "lastDeletedAt",
              last."senderId" AS "lastSenderId", last."createdAt" AS "lastCreatedAt",
              (SELECT count(*)::int FROM "Messages" um
                WHERE um."conversationId" = c."id" AND um."senderId" <> $1 AND um."readAt" IS NULL) AS "unreadCount"
         FROM "Conversations" c
         JOIN "Users" u ON u."id" = CASE WHEN c."user1Id" = $1 THEN c."user2Id" ELSE c."user1Id" END
         JOIN "Profiles" p ON p."userId" = u."id"
         LEFT JOIN LATERAL (
           SELECT m."contentEncrypted", m."deletedAt", m."senderId", m."createdAt" FROM "Messages" m
            WHERE m."conversationId" = c."id" ORDER BY m."createdAt" DESC, m."id" DESC LIMIT 1
         ) last ON true
        WHERE ${where}
        ORDER BY "sortAt" DESC, c."id" DESC
        LIMIT $${params.length}`,
      params,
    );
    return result.rows.map((row) => ({
      sortAt: new Date(row.sortAt).toISOString(),
      id: row.id,
      status: row.status,
      counterpart: { profileRef: row.profileRef, firstName: row.firstName },
      lastMessage: row.lastCreatedAt
        ? {
            preview: row.lastDeletedAt || !row.lastEncrypted ? null : previewOf(this.cipher.decrypt(row.lastEncrypted)),
            deleted: row.lastDeletedAt !== null,
            mine: row.lastSenderId === me,
            createdAt: new Date(row.lastCreatedAt).toISOString(),
          }
        : null,
      lastMessageAt: row.lastMessageAt ? new Date(row.lastMessageAt).toISOString() : null,
      unreadCount: row.unreadCount,
      canSend: row.status === 'active',
    }));
  }

  // ---------- messages ----------

  async messages(
    me: string,
    conversationId: string,
    query: { before?: string; after?: string; limit?: number },
  ): Promise<{ items: MessageView[]; hasMore: boolean }> {
    await this.participantConversation(this.db, me, conversationId);
    const size = Math.min(Math.max(query.limit ?? PAGE_DEFAULT, 1), PAGE_MAX);
    const anchorId = query.after ?? query.before;
    let anchor: { createdAt: Date; id: string } | null = null;
    if (anchorId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(anchorId)) throw messageNotFound();
      const found = await this.db.query(
        `SELECT "createdAt", "id" FROM "Messages" WHERE "id" = $1 AND "conversationId" = $2`,
        [anchorId, conversationId],
      );
      if (!found.rows[0]) throw messageNotFound();
      anchor = found.rows[0];
    }

    // `after`: everything newer than the cursor, oldest first (reconnect: exactly once, in order).
    if (query.after && anchor) {
      const rows = await this.db.query(
        `SELECT ${MESSAGE_COLUMNS} FROM "Messages" m
          WHERE m."conversationId" = $1 AND (m."createdAt", m."id") > ($2::timestamptz, $3::uuid)
          ORDER BY m."createdAt", m."id" LIMIT $4`,
        [conversationId, anchor.createdAt, anchor.id, size + 1],
      );
      const items = rows.rows.slice(0, size).map((row: MessageRow) => this.view(row, me));
      return { items, hasMore: rows.rows.length > size };
    }

    const rows = await this.db.query(
      `SELECT ${MESSAGE_COLUMNS} FROM "Messages" m
        WHERE m."conversationId" = $1 ${anchor ? `AND (m."createdAt", m."id") < ($2::timestamptz, $3::uuid)` : ''}
        ORDER BY m."createdAt" DESC, m."id" DESC LIMIT ${anchor ? '$4' : '$2'}`,
      anchor ? [conversationId, anchor.createdAt, anchor.id, size + 1] : [conversationId, size + 1],
    );
    const items = rows.rows.slice(0, size).reverse().map((row: MessageRow) => this.view(row, me));
    return { items, hasMore: rows.rows.length > size };
  }

  /**
   * Validates, scans and persists one message, then acknowledges it. A repeat
   * with the same clientMessageId returns the stored message (no duplicate).
   */
  async send(
    me: string,
    conversationId: string,
    input: { clientMessageId: string; content: string; confirmContact?: boolean },
  ): Promise<{ message: MessageView; replayed: boolean }> {
    const replay = await this.db.query(
      `SELECT ${MESSAGE_COLUMNS} FROM "Messages" m
        JOIN "Conversations" c ON c."id" = m."conversationId"
        WHERE m."senderId" = $1 AND m."clientMessageId" = $2 AND m."conversationId" = $3`,
      [me, input.clientMessageId, conversationId],
    );
    if (replay.rows[0]) return { message: this.view(replay.rows[0], me), replayed: true };

    const text = normaliseMessage(input.content);
    if (text === null) throw invalidMessage();

    // SEC-35: a request for money is never delivered. Checked (and recorded) before the send transaction so the record survives.
    if (detectPaymentSolicitation(text)) {
      await this.participantConversation(this.db, me, conversationId);
      await recordContentFlag(this.db, me, 'chat', 'payment');
      throw messagePaymentBlocked();
    }

    const outcome = await this.db.transaction(async (client) => {
      const conversation = await this.participantConversation(client, me, conversationId, true);
      if (conversation.status === 'frozen') throw conversationFrozen();
      if (conversation.status === 'closed') throw conversationClosed();
      const reason = await this.reason(client, me, conversation.other);
      if (reason) throw chatNotAllowed(reason);

      if (failsAbuseScan(text)) throw messageBlocked();
      const contact = detectContact(text);
      if (contact.length > 0 && input.confirmContact !== true) throw contactConfirmationRequired(contact);

      const now = this.clock();
      const counts = await client.query(
        `SELECT count(*) FILTER (WHERE "createdAt" > $2)::int AS "minute",
                count(*)::int AS "hour"
           FROM "Messages" WHERE "senderId" = $1 AND "createdAt" > $3`,
        [me, new Date(now.getTime() - 60_000), new Date(now.getTime() - 3_600_000)],
      );
      if (counts.rows[0].minute >= CHAT_RATE_POLICY.perMinute) throw chatRateLimited(60);
      if (counts.rows[0].hour >= CHAT_RATE_POLICY.perHour) throw chatRateLimited(3600);

      const earlierUnread = await client.query(
        `SELECT 1 FROM "Messages" WHERE "conversationId" = $1 AND "senderId" = $2 AND "readAt" IS NULL AND "deletedAt" IS NULL LIMIT 1`,
        [conversationId, me],
      );

      const inserted = await client.query(
        `INSERT INTO "Messages"("conversationId", "senderId", "type", "contentEncrypted", "clientMessageId", "containsContact", "createdAt")
         VALUES ($1, $2, 'text', $3, $4, $5, $6)
         ON CONFLICT ("senderId", "clientMessageId") WHERE "clientMessageId" IS NOT NULL DO NOTHING
         RETURNING "id", "conversationId", "senderId", "type", "contentEncrypted", "deletedAt", "clientMessageId", "createdAt", "readAt"`,
        [conversationId, me, this.cipher.encrypt(text), input.clientMessageId, contact.length > 0, now],
      );
      if (!inserted.rows[0]) {
        // A concurrent request with the same clientMessageId won the race.
        const again = await client.query(
          `SELECT ${MESSAGE_COLUMNS} FROM "Messages" m WHERE m."senderId" = $1 AND m."clientMessageId" = $2`,
          [me, input.clientMessageId],
        );
        if (again.rows[0]?.conversationId !== conversationId) throw conversationNotFound();
        return { message: this.view(again.rows[0], me), replayed: true, other: conversation.other };
      }

      await client.query(
        `UPDATE "Conversations" SET "lastMessageAt" = $2, "updatedAt" = $2 WHERE "id" = $1`,
        [conversationId, now],
      );

      // One notification per unread burst: only the first unread message notifies.
      if (earlierUnread.rows.length === 0) {
        await this.notifications.emit(
          notificationEvents.newMessage(conversation.other, conversationId, inserted.rows[0].id),
          client,
        );
      }

      return { message: this.view(inserted.rows[0], me), replayed: false, other: conversation.other };
    });

    // Only after the commit: a live client never sees a message that is not stored.
    if (!outcome.replayed) {
      this.events.publish({
        type: 'message:new',
        conversationId,
        userIds: [me, outcome.other],
        senderId: me,
        message: outcome.message,
      });
    }
    return { message: outcome.message, replayed: outcome.replayed };
  }

  /** Marks the other side's messages read, up to and including `upTo` (default: all). */
  async markRead(me: string, conversationId: string, upTo?: string): Promise<{ updated: number; readAt: string }> {
    await this.participantConversation(this.db, me, conversationId);
    const now = this.clock();
    let bound = '';
    const params: unknown[] = [conversationId, me, now];
    if (upTo) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(upTo)) throw messageNotFound();
      const found = await this.db.query(`SELECT "createdAt", "id" FROM "Messages" WHERE "id" = $1 AND "conversationId" = $2`, [upTo, conversationId]);
      if (!found.rows[0]) throw messageNotFound();
      params.push(found.rows[0].createdAt, found.rows[0].id);
      bound = ` AND ("createdAt", "id") <= ($4::timestamptz, $5::uuid)`;
    }
    const result = await this.db.query(
      `UPDATE "Messages" SET "readAt" = $3, "isRead" = true
        WHERE "conversationId" = $1 AND "senderId" <> $2 AND "readAt" IS NULL${bound}
        RETURNING "id"`,
      params,
    );
    if (result.rows.length > 0) {
      const pair = await this.participants(conversationId);
      if (pair) this.events.publish({ type: 'message:read', conversationId, userIds: pair, readerId: me, readAt: now.toISOString() });
    }
    return { updated: result.rows.length, readAt: now.toISOString() };
  }

  /** The sender deletes their own message; the other side sees "Message deleted". */
  async deleteMessage(me: string, messageId: string): Promise<{ id: string; conversationId: string }> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(messageId)) throw messageNotFound();
    const result = await this.db.query(
      `UPDATE "Messages" SET "deletedAt" = $3 WHERE "id" = $1 AND "senderId" = $2 AND "deletedAt" IS NULL
        RETURNING "id", "conversationId"`,
      [messageId, me, this.clock()],
    );
    if (!result.rows[0]) throw messageNotFound();
    const pair = await this.participants(result.rows[0].conversationId);
    if (pair) {
      this.events.publish({
        type: 'message:deleted',
        conversationId: result.rows[0].conversationId,
        userIds: pair,
        senderId: me,
        messageId: result.rows[0].id,
      });
    }
    return result.rows[0];
  }

  // ---------- safety ----------

  /**
   * Freezes the conversation at once and files a report with a snapshot of the
   * reported messages (or the last 20), kept even if the sender deletes them.
   */
  async report(
    me: string,
    conversationId: string,
    input: { reasonCode: ReportReason; details?: string; messageIds?: string[] },
  ): Promise<{ reportId: string; status: ConversationStatus }> {
    const result = await this.db.transaction(async (client) => {
      const conversation = await this.participantConversation(client, me, conversationId, true);
      const ids = input.messageIds ?? [];
      const evidence = await client.query(
        ids.length > 0
          ? `SELECT ${MESSAGE_COLUMNS} FROM "Messages" m WHERE m."conversationId" = $1 AND m."id" = ANY($2::uuid[]) ORDER BY m."createdAt", m."id"`
          : `SELECT ${MESSAGE_COLUMNS} FROM "Messages" m WHERE m."conversationId" = $1 ORDER BY m."createdAt" DESC, m."id" DESC LIMIT ${EVIDENCE_DEFAULT_MESSAGES}`,
        ids.length > 0 ? [conversationId, ids] : [conversationId],
      );
      const snapshot = (evidence.rows as MessageRow[]).map((row) => ({
        id: row.id,
        senderId: row.senderId,
        createdAt: new Date(row.createdAt).toISOString(),
        deletedAt: row.deletedAt ? new Date(row.deletedAt).toISOString() : null,
        text: row.contentEncrypted ? this.cipher.decrypt(row.contentEncrypted) : null,
      }));
      const now = this.clock();
      const report = await client.query(
        `INSERT INTO "Reports"("reporterId", "targetUserId", "conversationId", "reasonCode", "priority", "details", "evidence", "createdAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING "id"`,
        [
          me,
          conversation.other,
          conversationId,
          input.reasonCode,
          REPORT_PRIORITY[input.reasonCode],
          input.details ?? null,
          JSON.stringify({ messages: [...snapshot].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) }),
          now,
        ],
      );
      await client.query(
        `UPDATE "Conversations" SET "status" = 'frozen', "frozenAt" = $2, "updatedAt" = $2 WHERE "id" = $1 AND "status" <> 'closed'`,
        [conversationId, now],
      );
      // SEC-35: enough different members reporting the same member hides that profile pending review.
      await applyReportThreshold(client, conversation.other, report.rows[0].id as string, env.security.reportAutoHide, now);
      // Harassment also hides the other member from the reporter (spec/06 10.2).
      if (input.reasonCode === 'harassment') {
        await client.query(
          `INSERT INTO "HiddenProfiles"("userId", "hiddenId") VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [me, conversation.other],
        );
      }
      const status = await client.query(`SELECT "status" FROM "Conversations" WHERE "id" = $1`, [conversationId]);
      return { reportId: report.rows[0].id as string, status: status.rows[0].status as ConversationStatus, pair: [me, conversation.other] };
    });
    this.events.publish({ type: 'conversation:status', conversationId, userIds: result.pair, status: result.status });
    return { reportId: result.reportId, status: result.status };
  }

  /** Mutual exclusion (spec/06 10.1): closes their conversation; the blocked member is not told. */
  async block(me: string, profileRef: string): Promise<{ blocked: true }> {
    const other = await this.userIdForRef(this.db, profileRef);
    if (!other) throw profileNotFound();
    if (other === me) throw cannotBlockSelf();
    const [user1Id, user2Id] = orderedPair(me, other);
    const closed = await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO "MemberBlocks"("blockerId", "blockedId") VALUES ($1, $2)
         ON CONFLICT ("blockerId", "blockedId") WHERE "removedAt" IS NULL DO NOTHING`,
        [me, other],
      );
      const update = await client.query(
        `UPDATE "Conversations" SET "status" = 'closed', "closedAt" = $3, "updatedAt" = $3
          WHERE "user1Id" = $1 AND "user2Id" = $2 AND "status" = 'active' RETURNING "id"`,
        [user1Id, user2Id, this.clock()],
      );
      return update.rows[0]?.id as string | undefined;
    });
    if (closed) this.events.publish({ type: 'conversation:status', conversationId: closed, userIds: [me, other], status: 'closed' });
    return { blocked: true };
  }

  async unblock(me: string, profileRef: string): Promise<{ blocked: false }> {
    const other = await this.userIdForRef(this.db, profileRef);
    if (!other) throw profileNotFound();
    await this.db.query(
      `UPDATE "MemberBlocks" SET "removedAt" = $3 WHERE "blockerId" = $1 AND "blockedId" = $2 AND "removedAt" IS NULL`,
      [me, other, this.clock()],
    );
    return { blocked: false };
  }

  async blocks(me: string): Promise<{ items: Array<{ profileRef: string; firstName: string; blockedAt: string }> }> {
    const result = await this.db.query(
      `SELECT p."profileRef", split_part(btrim(u."name"), ' ', 1) AS "firstName", b."createdAt"
         FROM "MemberBlocks" b JOIN "Users" u ON u."id" = b."blockedId" JOIN "Profiles" p ON p."userId" = u."id"
        WHERE b."blockerId" = $1 AND b."removedAt" IS NULL ORDER BY b."createdAt" DESC`,
      [me],
    );
    return {
      items: result.rows.map((row) => ({
        profileRef: row.profileRef,
        firstName: row.firstName,
        blockedAt: new Date(row.createdAt).toISOString(),
      })),
    };
  }
}
