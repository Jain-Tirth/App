import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { MAIL_SENDER, type MailSender } from '../mail/mail.types';
import { maskEmail } from '../password-reset/dev-password-reset.sender';
import { maskMobile } from '../sms/dev-sms.sender';
import { SMS_SENDER, type SmsSender } from '../sms/sms.types';
import { AuthService } from './auth.service';

export const LOGIN_CODE_TTL_MINUTES = 10;
export const LOGIN_CODE_MAX_ATTEMPTS = 5;
/** Codes one number (or one email) may ask for in REQUEST_WINDOW_MINUTES. */
export const REQUESTS_PER_TARGET = 3;
/** Codes one IP may ask for in REQUEST_WINDOW_MINUTES, across numbers. */
export const REQUESTS_PER_IP = 10;
export const REQUEST_WINDOW_MINUTES = 15;
export const MOBILE_OTP_LOGIN_FLAG = 'auth.mobileOtpLogin.enabled';

type Purpose = 'mobile_login' | 'email_verify';
const fail = (status: HttpStatus, code: string, message: string) => new ApiException(status, code, message, null);
const SENT = 'If this number has an account, a sign-in code has been sent by SMS.';

/**
 * Phase 3 story 10. One-time codes for signing in with a mobile number and for verifying an email address. Codes are
 * six digits, stored only as a keyed hash, expire in ten minutes and die after five wrong tries. Requests are limited
 * per number or email and per IP. Mobile sign-in also needs the "auth.mobileOtpLogin.enabled" switch and an SMS
 * sender; until the DLT-registered provider exists the switch stays off.
 */
@Injectable()
export class LoginCodesService {
  private readonly logger = new Logger(LoginCodesService.name);
  private readonly key = createHmac('sha256', env.jwt.secret).update('login-codes-v1').digest('hex');
  private readonly exposeCode = !env.isProduction;

  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
  ) {}

  async mobileLoginStatus(): Promise<{ enabled: boolean }> {
    return { enabled: (await this.flagOn()) && this.sms.enabled };
  }

  async requestMobileLogin(countryCode: string, mobileNumber: string, ip: string) {
    await this.requireMobileLogin();
    const mobile = `${countryCode}${mobileNumber}`;
    const requestKey = this.keyFor('mobile', mobile);
    await this.enforceRequestLimits('mobile_login', requestKey, ip);
    const { rows } = await this.db.query<{ id: string; mobileVerified: boolean; role: string }>(
      `SELECT id, "mobileVerified", role FROM "Users" WHERE mobile = $1`,
      [mobile],
    );
    const user = rows[0] && rows[0].mobileVerified && rows[0].role === 'user' ? rows[0] : null;
    const code = this.newCode();
    // Unknown numbers get a row too (no user, never redeemable): the same work, the same answer, and the limits count them.
    const codeId = await this.insertCode('mobile_login', user?.id ?? null, requestKey, user ? code : this.newCode(), ip);
    if (!user) return { message: SENT, expiresInMinutes: LOGIN_CODE_TTL_MINUTES };

    try {
      await this.sms.send({ to: mobile, text: `${code} is your Dhobi Matrimony sign-in code. It expires in ${LOGIN_CODE_TTL_MINUTES} minutes. Do not share it.` });
    } catch (error) {
      this.logger.warn(`Sign-in SMS to ${maskMobile(mobile)} failed: ${(error as Error).message}`);
      await this.db.query(`UPDATE "LoginCodes" SET "usedAt" = now() WHERE id = $1`, [codeId]);
      throw fail(HttpStatus.SERVICE_UNAVAILABLE, 'OTP_LOGIN_DELIVERY_FAILED', 'We could not send the SMS. Try again shortly or sign in with your password.');
    }
    return { message: SENT, expiresInMinutes: LOGIN_CODE_TTL_MINUTES, ...(this.exposeCode ? { code } : {}) };
  }

  async verifyMobileLogin(countryCode: string, mobileNumber: string, code: string, native = false) {
    await this.requireMobileLogin();
    const mobile = `${countryCode}${mobileNumber}`;
    const userId = await this.redeem('mobile_login', this.keyFor('mobile', mobile), code);
    if (!userId) throw fail(HttpStatus.BAD_REQUEST, 'OTP_LOGIN_INVALID', 'That code is not valid or has expired. Ask for a new one.');
    return this.auth.signInByIdentifier(mobile, native);
  }

  async emailStatus(userId: string) {
    const { rows } = await this.db.query<{ email: string; emailVerified: boolean }>(`SELECT email, "emailVerified" FROM "Users" WHERE id = $1`, [userId]);
    return { email: rows[0]?.email ?? null, verified: rows[0]?.emailVerified ?? false };
  }

  async requestEmailVerification(userId: string, ip: string) {
    const { email, verified } = await this.emailStatus(userId);
    if (!email) throw fail(HttpStatus.NOT_FOUND, 'USER_NOT_FOUND', 'Account not found.');
    if (verified) throw fail(HttpStatus.CONFLICT, 'EMAIL_ALREADY_VERIFIED', 'Your email is already verified.');
    const requestKey = this.keyFor('email', `${userId}:${email.toLowerCase()}`);
    await this.enforceRequestLimits('email_verify', requestKey, ip);
    const code = this.newCode();
    const codeId = await this.insertCode('email_verify', userId, requestKey, code, ip);
    try {
      await this.mail.send({
        to: email,
        subject: 'Verify your email for Dhobi Matrimony',
        text: `Your email verification code is ${code}. It expires in ${LOGIN_CODE_TTL_MINUTES} minutes. If you did not ask for it, ignore this email.`,
      });
    } catch (error) {
      this.logger.warn(`Verification email failed: ${(error as Error).message}`);
      await this.db.query(`UPDATE "LoginCodes" SET "usedAt" = now() WHERE id = $1`, [codeId]);
      throw fail(HttpStatus.SERVICE_UNAVAILABLE, 'EMAIL_DELIVERY_FAILED', 'We could not send the email. Try again shortly.');
    }
    return { sentTo: maskEmail(email), expiresInMinutes: LOGIN_CODE_TTL_MINUTES, ...(this.exposeCode ? { code } : {}) };
  }

  async verifyEmail(userId: string, code: string) {
    const { email } = await this.emailStatus(userId);
    const redeemed = await this.redeem('email_verify', this.keyFor('email', `${userId}:${(email ?? '').toLowerCase()}`), code, userId);
    if (!redeemed) throw fail(HttpStatus.BAD_REQUEST, 'EMAIL_CODE_INVALID', 'That code is not valid or has expired. Ask for a new one.');
    await this.db.query(`UPDATE "Users" SET "emailVerified" = true, "updatedAt" = CURRENT_TIMESTAMP WHERE id = $1`, [userId]);
    return { verified: true };
  }

  private async flagOn(): Promise<boolean> {
    const { rows } = await this.db.query<{ value: unknown }>(`SELECT value FROM "AppSettings" WHERE key = $1`, [MOBILE_OTP_LOGIN_FLAG]);
    return rows[0]?.value === true;
  }

  private async requireMobileLogin(): Promise<void> {
    if (!(await this.flagOn())) throw fail(HttpStatus.NOT_FOUND, 'OTP_LOGIN_DISABLED', 'Sign-in with a mobile code is not available yet.');
    if (!this.sms.enabled) throw fail(HttpStatus.SERVICE_UNAVAILABLE, 'OTP_LOGIN_UNAVAILABLE', 'Sign-in with a mobile code is not available right now.');
  }

  private async enforceRequestLimits(purpose: Purpose, requestKey: string, ip: string): Promise<void> {
    const { rows } = await this.db.query<{ target: number; ip: number }>(
      `SELECT count(*) FILTER (WHERE "requestKey" = $2)::int AS target, count(*) FILTER (WHERE "requestIp" = $3)::int AS ip
         FROM "LoginCodes" WHERE purpose = $1 AND "createdAt" > now() - make_interval(mins => $4)`,
      [purpose, requestKey, ip, REQUEST_WINDOW_MINUTES],
    );
    if ((rows[0]?.target ?? 0) >= REQUESTS_PER_TARGET || (ip && (rows[0]?.ip ?? 0) >= REQUESTS_PER_IP)) {
      throw fail(HttpStatus.TOO_MANY_REQUESTS, 'CODE_REQUEST_LIMIT', `Too many codes requested. Please wait ${REQUEST_WINDOW_MINUTES} minutes.`);
    }
  }

  private async insertCode(purpose: Purpose, userId: string | null, requestKey: string, code: string, ip: string): Promise<string> {
    return this.db.transaction(async (client) => {
      // A new code replaces any open one for the same target.
      await client.query(`UPDATE "LoginCodes" SET "usedAt" = now() WHERE purpose = $1 AND "requestKey" = $2 AND "usedAt" IS NULL`, [purpose, requestKey]);
      const inserted = await client.query(
        `INSERT INTO "LoginCodes" ("userId", purpose, "requestKey", "codeHash", "expiresAt", "requestIp")
         VALUES ($1, $2, $3, repeat('0', 64), now() + make_interval(mins => $4), $5) RETURNING id`,
        [userId, purpose, requestKey, LOGIN_CODE_TTL_MINUTES, ip],
      );
      const id = (inserted.rows[0] as { id: string }).id;
      await client.query(`UPDATE "LoginCodes" SET "codeHash" = $2 WHERE id = $1`, [id, this.hash(id, code)]);
      return id;
    });
  }

  /** Checks the newest open code for the target; returns its member on success. Wrong tries count toward the limit. */
  private async redeem(purpose: Purpose, requestKey: string, code: string, userId?: string): Promise<string | null> {
    return this.db.transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT id, "userId", "codeHash", attempts FROM "LoginCodes"
          WHERE purpose = $1 AND "requestKey" = $2 AND "usedAt" IS NULL AND "expiresAt" > now() AND attempts < $3
          ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE`,
        [purpose, requestKey, LOGIN_CODE_MAX_ATTEMPTS],
      );
      const open = rows[0] as { id: string; userId: string | null; codeHash: string; attempts: number } | undefined;
      if (!open) return null;
      if (!open.userId || (userId && open.userId !== userId) || !this.matches(open.id, code.trim(), open.codeHash)) {
        await client.query(`UPDATE "LoginCodes" SET attempts = attempts + 1 WHERE id = $1`, [open.id]);
        return null;
      }
      await client.query(`UPDATE "LoginCodes" SET "usedAt" = now() WHERE id = $1`, [open.id]);
      return open.userId;
    });
  }

  private newCode(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
  }

  private keyFor(kind: string, value: string): string {
    return createHmac('sha256', this.key).update(`${kind}:${value}`).digest('hex');
  }

  private hash(id: string, code: string): string {
    return createHmac('sha256', this.key).update(`code:${id}:${code}`).digest('hex');
  }

  private matches(id: string, code: string, stored: string): boolean {
    const a = Buffer.from(this.hash(id, code), 'hex');
    const b = Buffer.from(stored, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
