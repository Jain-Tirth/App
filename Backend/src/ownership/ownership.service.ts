import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { recordAccountAudit } from '../account/postgres-account-audit';
import type { AuditContext } from '../account/account.types';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { MAIL_SENDER, type MailSender } from '../mail/mail.types';
import { ContactChangesService } from './contact-changes.service';
import type { AcceptOwnershipTransferDto, StartOwnershipTransferDto } from './dto/ownership.dto';

export const OWNERSHIP_CODE_TTL_HOURS = 24;
export const OWNERSHIP_MAX_ATTEMPTS = 5;
const BCRYPT_ROUNDS = 10;

const fail = (status: HttpStatus, code: string, message: string) => new ApiException(status, code, message, null);
const invalidCode = () =>
  fail(HttpStatus.BAD_REQUEST, 'OWNERSHIP_CODE_INVALID', 'That code is not valid. Check the email and try again.');

/**
 * Phase 3 story 5: a parent or relative who created a profile hands the account to the member it describes.
 * The manager names the member's own email and mobile; a one-time code goes to that email; the member enters it with
 * a new password. On success the login details change, every existing session ends, and the profile is marked
 * "created by myself". The code is stored only as a keyed hash bound to the transfer.
 */
@Injectable()
export class OwnershipService {
  private readonly logger = new Logger(OwnershipService.name);
  private readonly hashKey = createHmac('sha256', env.jwt.secret).update('ownership-transfer-v1').digest('hex');
  private readonly exposeCode = !env.isProduction;

  constructor(
    private readonly db: DatabaseService,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    private readonly contactChanges: ContactChangesService,
  ) {}

  async current(userId: string) {
    const { rows } = await this.db.query<{ profileCreatedBy: string | null }>(
      `SELECT "profileCreatedBy" FROM "Users" WHERE id = $1`,
      [userId],
    );
    const pending = await this.db.query<{ id: string; newEmail: string; newMobile: string; expiresAt: Date; createdAt: Date }>(
      `SELECT id, "newEmail", "newMobile", "expiresAt", "createdAt" FROM "OwnershipTransfers"
        WHERE "userId" = $1 AND status = 'pending' AND "expiresAt" > now()`,
      [userId],
    );
    return { profileCreatedBy: rows[0]?.profileCreatedBy ?? null, pending: pending.rows[0] ?? null };
  }

  async start(userId: string, dto: StartOwnershipTransferDto, audit: AuditContext) {
    const newEmail = dto.newEmail.trim().toLowerCase();
    const newMobile = `${dto.countryCode}${dto.mobileNumber}`;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');

    const transfer = await this.db.transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT "passwordHash", "profileCreatedBy", email FROM "Users" WHERE id = $1 FOR UPDATE`,
        [userId],
      );
      const user = rows[0] as { passwordHash: string; profileCreatedBy: string | null } | undefined;
      if (!user) throw fail(HttpStatus.NOT_FOUND, 'USER_NOT_FOUND', 'Account not found.');
      if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
        throw fail(HttpStatus.UNAUTHORIZED, 'OWNERSHIP_PASSWORD_INCORRECT', 'Your current password is incorrect.');
      }
      if (user.profileCreatedBy === 'myself') {
        throw fail(HttpStatus.CONFLICT, 'OWNERSHIP_ALREADY_SELF', 'This profile is already managed by the member.');
      }
      const taken = await client.query(
        `SELECT 1 FROM "Users" WHERE id <> $1 AND (lower(email) = $2 OR mobile = $3) LIMIT 1`,
        [userId, newEmail, newMobile],
      );
      if (taken.rows.length > 0) {
        throw fail(HttpStatus.CONFLICT, 'OWNERSHIP_CONTACT_TAKEN', 'That email or mobile number already belongs to another account.');
      }
      // Starting again replaces any earlier open transfer.
      await client.query(`UPDATE "OwnershipTransfers" SET status = 'cancelled' WHERE "userId" = $1 AND status = 'pending'`, [userId]);
      const inserted = await client.query(
        `INSERT INTO "OwnershipTransfers" ("userId", "newEmail", "newMobile", "codeHash", "expiresAt")
         VALUES ($1, $2, $3, repeat('0', 64), now() + make_interval(hours => $4))
         RETURNING id, "expiresAt"`,
        [userId, newEmail, newMobile, OWNERSHIP_CODE_TTL_HOURS],
      );
      const row = inserted.rows[0] as { id: string; expiresAt: Date };
      await client.query(`UPDATE "OwnershipTransfers" SET "codeHash" = $2 WHERE id = $1`, [row.id, this.hash(row.id, code)]);
      await recordAccountAudit(client, { userId, eventType: 'ownership_transfer_started', context: audit });
      return row;
    });

    try {
      await this.mail.send({
        to: newEmail,
        subject: 'Your matrimony profile is being handed over to you',
        text:
          `Someone who manages your profile has started handing the account over to you.\n\n` +
          `Code: ${code}\n\n` +
          `Open ${env.mail.appPublicUrl.replace(/\/+$/, '')}/handover?t=${transfer.id} and enter the code with a new password. ` +
          `The code expires in ${OWNERSHIP_CODE_TTL_HOURS} hours. If you were not expecting this, ignore this email.`,
      });
    } catch (error) {
      this.logger.warn(`Ownership code delivery failed: ${(error as Error).message}`);
      await this.db.query(`UPDATE "OwnershipTransfers" SET status = 'cancelled' WHERE id = $1`, [transfer.id]);
      throw fail(HttpStatus.SERVICE_UNAVAILABLE, 'OWNERSHIP_DELIVERY_FAILED', 'We could not send the code. Try again shortly.');
    }

    return {
      transferId: transfer.id,
      expiresAt: transfer.expiresAt,
      sentTo: newEmail,
      ...(this.exposeCode ? { code } : {}),
    };
  }

  async cancel(userId: string): Promise<void> {
    const { rows } = await this.db.query<{ id: string }>(
      `UPDATE "OwnershipTransfers" SET status = 'cancelled' WHERE "userId" = $1 AND status = 'pending' RETURNING id`,
      [userId],
    );
    if (rows.length === 0) throw fail(HttpStatus.NOT_FOUND, 'OWNERSHIP_NOT_PENDING', 'There is no handover in progress.');
  }

  async accept(dto: AcceptOwnershipTransferDto, audit: AuditContext) {
    const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);
    const outcome = await this.db.transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT id, "userId", "newEmail", "newMobile", "codeHash", attempts, status, ("expiresAt" <= now()) AS expired
           FROM "OwnershipTransfers" WHERE id = $1 FOR UPDATE`,
        [dto.transferId],
      );
      const transfer = rows[0] as
        | { id: string; userId: string; newEmail: string; newMobile: string; codeHash: string; attempts: number; status: string; expired: boolean }
        | undefined;
      if (!transfer || transfer.status !== 'pending') return { kind: 'invalid' as const };
      if (transfer.expired) {
        await client.query(`UPDATE "OwnershipTransfers" SET status = 'expired' WHERE id = $1`, [transfer.id]);
        return { kind: 'expired' as const };
      }
      if (!this.matches(transfer.id, dto.code.trim(), transfer.codeHash)) {
        const attempts = transfer.attempts + 1;
        const locked = attempts >= OWNERSHIP_MAX_ATTEMPTS;
        await client.query(`UPDATE "OwnershipTransfers" SET attempts = $2, status = $3 WHERE id = $1`, [
          transfer.id,
          attempts,
          locked ? 'locked' : 'pending',
        ]);
        return { kind: locked ? ('locked' as const) : ('invalid' as const) };
      }
      const taken = await client.query(
        `SELECT 1 FROM "Users" WHERE id <> $1 AND (lower(email) = $2 OR mobile = $3) LIMIT 1`,
        [transfer.userId, transfer.newEmail, transfer.newMobile],
      );
      if (taken.rows.length > 0) return { kind: 'taken' as const };

      // SEC-36: the previous login email and mobile are told and can undo the change for a short while.
      const before = (await client.query(`SELECT email, mobile FROM "Users" WHERE id = $1 FOR UPDATE`, [transfer.userId])).rows[0] as { email: string; mobile: string | null };
      const notice = await this.contactChanges.record(
        client,
        { userId: transfer.userId, source: 'ownershipTransfer', oldEmail: before.email, oldMobile: before.mobile, newEmail: transfer.newEmail, newMobile: transfer.newMobile },
        'The profile you managed has been handed over to the member, who now signs in with their own email and mobile number.',
      );

      await client.query(
        `UPDATE "Users" SET email = $2, mobile = $3, "passwordHash" = $4, "profileCreatedBy" = 'myself',
                "emailVerified" = true, "sessionVersion" = "sessionVersion" + 1, "updatedAt" = CURRENT_TIMESTAMP
          WHERE id = $1`,
        [transfer.userId, transfer.newEmail, transfer.newMobile, passwordHash],
      );
      await client.query(`DELETE FROM "UserSessions" WHERE "userId" = $1`, [transfer.userId]);
      await client.query(`DELETE FROM "NativeSessions" WHERE "userId" = $1`, [transfer.userId]);
      await client.query(`UPDATE "OwnershipTransfers" SET status = 'completed', "completedAt" = now() WHERE id = $1`, [transfer.id]);
      await recordAccountAudit(client, { userId: transfer.userId, eventType: 'ownership_transfer_completed', context: audit });
      return { kind: 'completed' as const, email: transfer.newEmail, notice };
    });

    switch (outcome.kind) {
      case 'completed':
        await this.contactChanges.notify(outcome.notice);
        return { message: 'The profile is now yours. Sign in with your email and new password.', email: outcome.email };
      case 'expired':
        throw fail(HttpStatus.GONE, 'OWNERSHIP_EXPIRED', 'This code has expired. Ask for a new handover.');
      case 'locked':
        throw fail(HttpStatus.TOO_MANY_REQUESTS, 'OWNERSHIP_LOCKED', 'Too many wrong codes. Ask for a new handover.');
      case 'taken':
        throw fail(HttpStatus.CONFLICT, 'OWNERSHIP_CONTACT_TAKEN', 'That email or mobile number already belongs to another account.');
      default:
        throw invalidCode();
    }
  }

  private hash(transferId: string, code: string): string {
    return createHmac('sha256', this.hashKey).update(`ownership:${transferId}:${code}`).digest('hex');
  }

  private matches(transferId: string, code: string, stored: string): boolean {
    const candidate = Buffer.from(this.hash(transferId, code), 'hex');
    const saved = Buffer.from(stored, 'hex');
    return candidate.length === saved.length && timingSafeEqual(candidate, saved);
  }
}
