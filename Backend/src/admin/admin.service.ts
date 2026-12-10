import { HttpStatus, Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import type { StringValue } from 'ms';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import { ApiException } from '../common/api-error';
import { MAIL_SENDER, type MailSender } from '../mail/mail.types';
import { codeMatches, hashCode, hashDevice, maskEmail, newChallenge, STEP_UP_CODE_MINUTES, STEP_UP_FLAG, STEP_UP_MAX_ATTEMPTS } from './admin-step-up';
import { assertLoginAllowed, clearLoginFailures, recordLoginFailure } from '../auth/login-throttle';
import { AdminLoginDto, AdminLoginVerifyDto } from './dto/admin-login.dto';

export interface AdminLoginContext {
  requestId: string;
  ip: string;
  userAgent: string;
  /** From a trusted proxy only (SEC-17); null when unknown. */
  country: string | null;
}

interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: string;
  sessionVersion: number;
}

interface DashboardStatsRow {
  totalProfiles: number;
  pendingApprovals: number;
  activeUsers: number;
  rejectedUsers: number;
}

/** New sign-in codes one admin may be sent per hour. */
export const STEP_UP_CHALLENGES_PER_HOUR = 5;

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly jwtService: JwtService,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
  ) {}

  async login(dto: AdminLoginDto, context: AdminLoginContext = { requestId: '', ip: '', userAgent: '', country: null }) {
    const email = dto.email.trim().toLowerCase();
    // Admin guessing is slowed down per account and per network address (the address only when one is known).
    await assertLoginAllowed(this.db, 'admin', email);
    if (context.ip) await assertLoginAllowed(this.db, 'adminIp', context.ip);
    const result = await this.db.query<AdminUserRow>(
      'SELECT "id", "name", "email", "passwordHash", "role", "sessionVersion" FROM "Users" WHERE "email" = $1 AND "role" = $2',
      [email, 'admin'],
    );

    const admin = result.rows[0];
    const passwordMatches = admin ? await bcrypt.compare(dto.password, admin.passwordHash) : false;
    if (!admin || !passwordMatches) {
      await recordLoginFailure(this.db, 'admin', email);
      if (context.ip) await recordLoginFailure(this.db, 'adminIp', context.ip);
      // A wrong password on a real admin account is worth a trail; an unknown email has no admin to attach it to.
      if (admin) await this.audit(this.db, admin.id, 'ADMIN_LOGIN_FAILED', 'wrong password', context);
      throw new UnauthorizedException('Invalid admin credentials.');
    }
    await clearLoginFailures(this.db, 'admin', email);

    // SEC-17: a new device (or a new country, when a trusted proxy reports one) needs a code sent to the admin's email.
    const deviceHash = dto.deviceId ? hashDevice(admin.id, dto.deviceId) : null;
    const reason = await this.stepUpReason(admin.id, deviceHash, context.country);
    if (reason && (await this.stepUpEnabled())) return this.startStepUp(admin, deviceHash, reason, context);

    if (deviceHash) await this.trustDevice(admin.id, deviceHash, context);
    await this.audit(this.db, admin.id, 'ADMIN_LOGIN_SUCCEEDED', 'password', context);
    return this.issue(admin);
  }

  /** Second step of a challenged login: the emailed code; on success the device is trusted from now on. */
  async verifyLogin(dto: AdminLoginVerifyDto, context: AdminLoginContext) {
    const outcome = await this.db.transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT c.id, c."adminId", c."deviceHash", c."codeHash", c.attempts, c.status, c.country, (c."expiresAt" <= now()) AS expired
           FROM "AdminLoginChallenges" c WHERE c.id = $1 FOR UPDATE`,
        [dto.challengeId],
      );
      const challenge = rows[0] as { id: string; adminId: string; deviceHash: string; codeHash: string; attempts: number; status: string; country: string | null; expired: boolean } | undefined;
      if (!challenge || challenge.status !== 'pending' || challenge.deviceHash !== hashDevice(challenge.adminId, dto.deviceId)) return { kind: 'invalid' as const };
      if (challenge.expired) {
        await client.query(`UPDATE "AdminLoginChallenges" SET status = 'expired' WHERE id = $1`, [challenge.id]);
        return { kind: 'expired' as const };
      }
      if (!codeMatches(challenge.id, dto.code, challenge.codeHash)) {
        const attempts = challenge.attempts + 1;
        const locked = attempts >= STEP_UP_MAX_ATTEMPTS;
        await client.query(`UPDATE "AdminLoginChallenges" SET attempts = $2, status = $3 WHERE id = $1`, [challenge.id, attempts, locked ? 'locked' : 'pending']);
        if (locked) await this.audit(client, challenge.adminId, 'ADMIN_STEP_UP_LOCKED', 'too many wrong codes', context);
        return { kind: locked ? ('locked' as const) : ('invalid' as const) };
      }
      await client.query(`UPDATE "AdminLoginChallenges" SET status = 'passed' WHERE id = $1`, [challenge.id]);
      await this.audit(client, challenge.adminId, 'ADMIN_DEVICE_TRUSTED', `country=${challenge.country ?? 'unknown'}`, context);
      return { kind: 'passed' as const, adminId: challenge.adminId, deviceHash: challenge.deviceHash };
    });
    if (outcome.kind === 'expired') throw new ApiException(HttpStatus.GONE, 'ADMIN_STEP_UP_EXPIRED', 'This code has expired. Sign in again for a new one.', null);
    if (outcome.kind === 'locked') throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, 'ADMIN_STEP_UP_LOCKED', 'Too many wrong codes. Sign in again for a new one.', null);
    if (outcome.kind !== 'passed') throw new ApiException(HttpStatus.BAD_REQUEST, 'ADMIN_STEP_UP_INVALID', 'That code is not valid.', null);
    await this.trustDevice(outcome.adminId, outcome.deviceHash, context);
    const admin = (await this.db.query<AdminUserRow>('SELECT "id", "name", "email", "passwordHash", "role", "sessionVersion" FROM "Users" WHERE "id" = $1 AND "role" = $2', [outcome.adminId, 'admin'])).rows[0];
    if (!admin) throw new UnauthorizedException('Invalid admin credentials.');
    await this.audit(this.db, admin.id, 'ADMIN_LOGIN_SUCCEEDED', 'password and emailed code', context);
    return this.issue(admin);
  }

  private async stepUpEnabled(): Promise<boolean> {
    const { rows } = await this.db.query<{ value: unknown }>(`SELECT value FROM "AppSettings" WHERE key = $1`, [STEP_UP_FLAG]);
    return rows[0]?.value === true;
  }

  private async stepUpReason(adminId: string, deviceHash: string | null, country: string | null): Promise<'newDevice' | 'newCountry' | null> {
    if (!deviceHash) return 'newDevice';
    const known = await this.db.query<{ country: string | null }>(`SELECT country FROM "AdminTrustedDevices" WHERE "adminId" = $1 AND "deviceHash" = $2`, [adminId, deviceHash]);
    if (!known.rows[0]) return 'newDevice';
    if (country) {
      const seen = await this.db.query(`SELECT 1 FROM "AdminTrustedDevices" WHERE "adminId" = $1 AND country = $2 LIMIT 1`, [adminId, country]);
      if (!seen.rows[0] && known.rows.some((r) => r.country !== null)) return 'newCountry';
    }
    return null;
  }

  private async startStepUp(admin: AdminUserRow, deviceHash: string | null, reason: 'newDevice' | 'newCountry', context: AdminLoginContext) {
    if (!deviceHash) throw new ApiException(HttpStatus.BAD_REQUEST, 'ADMIN_DEVICE_REQUIRED', 'Please update the admin panel and sign in again.', null);
    // Each new challenge gives a password holder 5 more guesses at a 6-digit code, so new codes are capped too.
    const recent = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "AdminLoginChallenges" WHERE "adminId" = $1 AND "createdAt" > now() - interval '1 hour'`,
      [admin.id],
    );
    if ((recent.rows[0]?.n ?? 0) >= STEP_UP_CHALLENGES_PER_HOUR) {
      throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, 'ADMIN_STEP_UP_LIMITED', 'Too many sign-in codes were requested. Try again in an hour or ask another admin to check the account.', null, { 'Retry-After': '3600' });
    }
    const { id, code } = newChallenge();
    await this.db.query(
      `INSERT INTO "AdminLoginChallenges" (id, "adminId", "deviceHash", "codeHash", country, reason, "expiresAt") VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7))`,
      [id, admin.id, deviceHash, hashCode(id, code), context.country, reason, STEP_UP_CODE_MINUTES],
    );
    await this.audit(this.db, admin.id, 'ADMIN_STEP_UP_REQUIRED', `reason=${reason} country=${context.country ?? 'unknown'}`, context);
    try {
      await this.mail.send({
        to: admin.email,
        subject: 'Admin sign-in from a new device',
        text: `Someone signed in to the admin panel with your password from a ${reason === 'newCountry' ? 'new country' : 'new device'}.\n\nCode: ${code}\n\nIt expires in ${STEP_UP_CODE_MINUTES} minutes. If this was not you, change your password now and tell the security contact.`,
      });
    } catch (error) {
      this.logger.warn(`Admin step-up code delivery failed: ${(error as Error).message}`);
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'ADMIN_STEP_UP_DELIVERY_FAILED', 'We could not send the sign-in code. Try again shortly.', null);
    }
    return {
      stepUpRequired: true as const,
      reason,
      challengeId: id,
      sentTo: maskEmail(admin.email),
      expiresInMinutes: STEP_UP_CODE_MINUTES,
      ...(env.isProduction ? {} : { devCode: code }),
    };
  }

  private async trustDevice(adminId: string, deviceHash: string, context: AdminLoginContext): Promise<void> {
    await this.db.query(
      `INSERT INTO "AdminTrustedDevices" ("adminId", "deviceHash", "userAgent", country) VALUES ($1, $2, $3, $4)
       ON CONFLICT ("adminId", "deviceHash") DO UPDATE SET "lastSeenAt" = now(), "userAgent" = EXCLUDED."userAgent", country = COALESCE(EXCLUDED.country, "AdminTrustedDevices".country)`,
      [adminId, deviceHash, context.userAgent.slice(0, 300), context.country],
    );
  }

  private async audit(db: DatabaseClient | DatabaseService, adminId: string, action: string, notes: string, context: AdminLoginContext): Promise<void> {
    await db.query(
      `INSERT INTO "AdminAuditLog"("adminId", action, "targetId", notes, "requestId", "ipAddress", "userAgent", "createdAt") VALUES ($1,$2,$1,$3,$4,$5,$6,now())`,
      [adminId, action, notes, context.requestId, context.ip, context.userAgent],
    );
  }

  private async issue(admin: AdminUserRow) {
    const accessToken = await this.jwtService.signAsync(
      {
        sub: admin.id,
        email: admin.email,
        role: admin.role,
        sv: admin.sessionVersion,
      },
      {
        secret: env.admin.jwtSecret,
        expiresIn: env.admin.jwtExpiresIn as StringValue,
      },
    );

    return {
      message: 'Admin login successful.',
      admin: {
        id: admin.id,
        name: admin.name,
        email: admin.email,
        role: admin.role,
      },
      accessToken,
    };
  }

  async getDashboardStats() {
    const rawResult = await this.db.callFunctionSingle<{
      fn_admin_get_dashboard_stats: DashboardStatsRow;
    }>('fn_admin_get_dashboard_stats');

    const stats = rawResult?.fn_admin_get_dashboard_stats;

    return {
      pendingProfiles: Number(stats?.pendingApprovals ?? 0),
      approvedProfiles: Number(stats?.activeUsers ?? 0),
      rejectedProfiles: Number(stats?.rejectedUsers ?? 0),
      totalProfiles: Number(stats?.totalProfiles ?? 0),
    };
  }

}
