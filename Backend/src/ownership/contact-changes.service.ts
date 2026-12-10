import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AuditContext } from '../account/account.types';
import { recordAccountAudit } from '../account/postgres-account-audit';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import { MAIL_SENDER, type MailSender } from '../mail/mail.types';
import { SMS_SENDER, type SmsSender } from '../sms/sms.types';

/** How long the old email or mobile can undo a change (SEC-36 "short revert window"). */
export const CONTACT_REVERT_HOURS = 72;
export const IDENTITY_PROOFS = ['kycDocument', 'videoCall', 'registeredMobileCall', 'inPerson'] as const;
export type IdentityProof = (typeof IDENTITY_PROOFS)[number];

export interface PendingNotice {
  id: string;
  token: string;
  oldEmail: string;
  oldMobile: string | null;
  reason: string;
}

const fail = (status: HttpStatus, code: string, message: string) => new ApiException(status, code, message, null);
type AdminAudit = { requestId: string; ip: string; userAgent: string };

/**
 * SEC-36: whenever a member's login email or mobile changes, the old contact is told and can undo it for 72 hours with a
 * one-time link. Undo restores the old details, signs everyone out and leaves an unusable password, so the real owner
 * sets a new one through "Forgot password" (restoring the old password would help an attacker who knew it).
 * Support can change contact details only with a recorded proof of identity, and that change can be undone the same way.
 */
@Injectable()
export class ContactChangesService {
  private readonly logger = new Logger(ContactChangesService.name);
  private readonly hashKey = createHmac('sha256', env.jwt.secret).update('contact-change-revert-v1').digest('hex');

  constructor(
    private readonly db: DatabaseService,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
  ) {}

  private hash(id: string, token: string): string {
    return createHmac('sha256', this.hashKey).update(`${id}:${token}`).digest('hex');
  }

  /** Inside the transaction that changes the contact: remembers the old values and makes the undo token. */
  async record(
    client: DatabaseClient,
    change: {
      userId: string;
      source: 'ownershipTransfer' | 'supportRecovery';
      oldEmail: string;
      oldMobile: string | null;
      newEmail: string;
      newMobile: string | null;
      createdBy?: string;
      identityProof?: IdentityProof;
      proofNote?: string;
    },
    reason: string,
  ): Promise<PendingNotice> {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await client.query(
      `INSERT INTO "ContactChanges" (id, "userId", source, "oldEmail", "oldMobile", "newEmail", "newMobile", "tokenHash", "expiresAt", "createdBy", "identityProof", "proofNote")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(hours => $9), $10, $11, $12)`,
      [id, change.userId, change.source, change.oldEmail, change.oldMobile, change.newEmail, change.newMobile, this.hash(id, token), CONTACT_REVERT_HOURS, change.createdBy ?? null, change.identityProof ?? null, change.proofNote ?? null],
    );
    return { id, token, oldEmail: change.oldEmail, oldMobile: change.oldMobile, reason };
  }

  /** After the change is committed: tell the old email (with the undo link) and the old mobile. Never fails the change. */
  async notify(notice: PendingNotice): Promise<void> {
    const link = `${env.mail.appPublicUrl.replace(/\/+$/, '')}/undo-contact-change?t=${notice.id}.${notice.token}`;
    try {
      await this.mail.send({
        to: notice.oldEmail,
        subject: 'The login details of your matrimony account were changed',
        text:
          `${notice.reason}\n\nThe account no longer signs in with this email address.\n\n` +
          `If you did not expect this, undo it within ${CONTACT_REVERT_HOURS} hours: ${link}\n` +
          `Undoing restores this email and mobile number, signs everyone out, and asks you to set a new password.`,
      });
    } catch (error) {
      this.logger.warn(`Contact change notice (email) failed: ${(error as Error).message}`);
    }
    if (notice.oldMobile && this.sms.enabled) {
      try {
        await this.sms.send({ to: notice.oldMobile, text: `Your Dhobi Matrimony login details were changed. Not you? Check ${notice.oldEmail} for the undo link (valid ${CONTACT_REVERT_HOURS} h).` });
      } catch (error) {
        this.logger.warn(`Contact change notice (SMS) failed: ${(error as Error).message}`);
      }
    }
  }

  /** Public: the undo link. The link itself is the credential. */
  async revert(link: string, audit: AuditContext) {
    const [id, token] = link.split('.');
    if (!id || !token || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw fail(HttpStatus.BAD_REQUEST, 'CONTACT_REVERT_INVALID', 'This undo link is not valid.');
    const outcome = await this.db.transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT id, "userId", "oldEmail", "oldMobile", "tokenHash", "revertedAt", ("expiresAt" <= now()) AS expired FROM "ContactChanges" WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const change = rows[0] as { userId: string; oldEmail: string; oldMobile: string | null; tokenHash: string; revertedAt: Date | null; expired: boolean } | undefined;
      const candidate = Buffer.from(this.hash(id, token), 'hex');
      const saved = Buffer.from(change?.tokenHash ?? '', 'hex');
      if (!change || candidate.length !== saved.length || !timingSafeEqual(candidate, saved) || change.revertedAt) return 'invalid' as const;
      if (change.expired) return 'expired' as const;
      const taken = await client.query(
        `SELECT 1 FROM "Users" WHERE id <> $1 AND (lower(email) = lower($2) OR ($3::text IS NOT NULL AND mobile = $3)) LIMIT 1`,
        [change.userId, change.oldEmail, change.oldMobile],
      );
      if (taken.rows[0]) return 'taken' as const;
      // Only a proven link pays for the hash: the endpoint is public.
      const unusable = await bcrypt.hash(randomBytes(32).toString('hex'), 10);
      await client.query(
        `UPDATE "Users" SET email = $2, mobile = COALESCE($3, mobile), "passwordHash" = $4, "sessionVersion" = "sessionVersion" + 1, "updatedAt" = CURRENT_TIMESTAMP WHERE id = $1`,
        [change.userId, change.oldEmail, change.oldMobile, unusable],
      );
      await client.query(`DELETE FROM "UserSessions" WHERE "userId" = $1`, [change.userId]);
      await client.query(`DELETE FROM "NativeSessions" WHERE "userId" = $1`, [change.userId]);
      await client.query(`UPDATE "ContactChanges" SET "revertedAt" = now() WHERE id = $1`, [id]);
      // Any other undo link still open for this member is spent too: the account is back with the original owner.
      await client.query(`UPDATE "ContactChanges" SET "expiresAt" = now() WHERE "userId" = $1 AND "revertedAt" IS NULL AND "expiresAt" > now()`, [change.userId]);
      await recordAccountAudit(client, { userId: change.userId, eventType: 'contact_change_reverted', context: audit });
      return 'reverted' as const;
    });
    if (outcome === 'invalid') throw fail(HttpStatus.BAD_REQUEST, 'CONTACT_REVERT_INVALID', 'This undo link is not valid or has already been used.');
    if (outcome === 'expired') throw fail(HttpStatus.GONE, 'CONTACT_REVERT_EXPIRED', 'This undo link has expired. Contact support for help.');
    if (outcome === 'taken') throw fail(HttpStatus.CONFLICT, 'CONTACT_REVERT_TAKEN', 'Your old email or mobile is now used by another account. Contact support for help.');
    return { message: 'Your old email and mobile number are restored and everyone has been signed out. Use "Forgot password" to set a new password.' };
  }

  private async resolveMember(member: string): Promise<string> {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(member)) return member;
    if (/^[0-9a-f]{32}$/i.test(member)) {
      const { rows } = await this.db.query(`SELECT "userId" FROM "Profiles" WHERE "profileRef" = $1`, [member.toLowerCase()]);
      if (rows[0]) return rows[0].userId as string;
    }
    throw fail(HttpStatus.NOT_FOUND, 'MEMBER_NOT_FOUND', 'No member has that ID.');
  }

  /** Admin: support-assisted recovery. Needs a recorded proof of identity; audited for both the member and the admin. */
  async supportRecover(
    adminId: string,
    member: string,
    dto: { newEmail: string; countryCode?: string; mobileNumber?: string; identityProof: IdentityProof; proofNote: string },
    audit: AdminAudit,
  ) {
    // The member is named by user ID or by the profile ID admins see on screen.
    const userId = await this.resolveMember(member);
    const newEmail = dto.newEmail.trim().toLowerCase();
    const newMobile = dto.countryCode && dto.mobileNumber ? `${dto.countryCode}${dto.mobileNumber}` : null;
    const unusable = await bcrypt.hash(randomBytes(32).toString('hex'), 10);
    const notice = await this.db.transaction(async (client) => {
      const { rows } = await client.query(`SELECT email, mobile FROM "Users" WHERE id = $1 AND role = 'user' FOR UPDATE`, [userId]);
      const user = rows[0] as { email: string; mobile: string | null } | undefined;
      if (!user) throw fail(HttpStatus.NOT_FOUND, 'MEMBER_NOT_FOUND', 'That member does not exist.');
      const taken = await client.query(
        `SELECT 1 FROM "Users" WHERE id <> $1 AND (lower(email) = $2 OR ($3::text IS NOT NULL AND mobile = $3)) LIMIT 1`,
        [userId, newEmail, newMobile],
      );
      if (taken.rows[0]) throw fail(HttpStatus.CONFLICT, 'CONTACT_TAKEN', 'That email or mobile number already belongs to another account.');
      await client.query(
        `UPDATE "Users" SET email = $2, mobile = COALESCE($3, mobile), "passwordHash" = $4, "emailVerified" = false,
                "sessionVersion" = "sessionVersion" + 1, "updatedAt" = CURRENT_TIMESTAMP WHERE id = $1`,
        [userId, newEmail, newMobile, unusable],
      );
      await client.query(`DELETE FROM "UserSessions" WHERE "userId" = $1`, [userId]);
      await client.query(`DELETE FROM "NativeSessions" WHERE "userId" = $1`, [userId]);
      const pending = await this.record(
        client,
        { userId, source: 'supportRecovery', oldEmail: user.email, oldMobile: user.mobile, newEmail, newMobile: newMobile ?? user.mobile, createdBy: adminId, identityProof: dto.identityProof, proofNote: dto.proofNote.trim() },
        'Our support team changed the login details of your account after checking the account holder\x27s identity.',
      );
      await recordAccountAudit(client, { userId, eventType: 'contact_recovered_by_support', context: { ip: audit.ip, userAgent: audit.userAgent } });
      await client.query(
        `INSERT INTO "AdminAuditLog"("adminId", action, "targetId", notes, "requestId", "ipAddress", "userAgent", "createdAt") VALUES ($1,'CONTACT_RECOVERED',$2,$3,$4,$5,$6,now())`,
        [adminId, userId, `proof=${dto.identityProof}; ${dto.proofNote.trim()}`, audit.requestId, audit.ip, audit.userAgent],
      );
      return pending;
    });
    await this.notify(notice);
    try {
      await this.mail.send({
        to: newEmail,
        subject: 'Your matrimony account has been recovered',
        text: 'Our support team has moved your account to this email address. Use "Forgot password" on the sign-in page to set a new password.',
      });
    } catch (error) {
      this.logger.warn(`Recovery confirmation failed: ${(error as Error).message}`);
    }
    // Outside production only (like the other one-time codes), so tests can follow the undo link the old email receives.
    return { userId, email: newEmail, revertWindowHours: CONTACT_REVERT_HOURS, ...(env.isProduction ? {} : { devUndoToken: `${notice.id}.${notice.token}` }) };
  }
}
