import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomUUID } from 'node:crypto';
import { hashRefreshToken, refreshTokenMatches } from './refresh-token-hash';
import { assertLoginAllowed, clearLoginFailures, recordLoginFailure } from './login-throttle';
import { ApiException } from '../common/api-error';
import type { StringValue } from 'ms';
import type { ClientRequestContext } from '../common/request-context';
import { env } from '../config/env';
import { ConsentsService } from '../consents/consents.service';
import { DatabaseService } from '../database/database.service';
import { AuthTokenPayload, AuthTokens, AuthUserResponse, AuthenticatedUser, Role, AccountStatus, ProfileCreatedBy, Gender } from './auth.types';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { maskEmail } from '../password-reset/dev-password-reset.sender';
import { OtpService } from './otp.service';
import { ReferralsService } from '../referrals/referrals.service';

const BCRYPT_ROUNDS = 12;
const OTP_MAX_FAILURES = 5;
const OTP_SENDS_PER_HOUR = 5;

interface DbUserRow {
  id: string;
  name: string;
  email: string;
  passwordHash?: string;
  mobile: string;
  mobileVerified: boolean;
  emailVerified?: boolean;
  role: Role;
  membershipType?: string;
  accountStatus: AccountStatus;
  rejectionReason?: string | null;
  profileCreatedBy?: ProfileCreatedBy | null;
  gender?: Gender | null;
}

/** `fn_get_user_by_identifier` also returns the value logout-all bumps. */
interface DbUserWithSessionRow extends DbUserRow {
  sessionVersion: number;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly jwtService: JwtService,
    private readonly otpService: OtpService,
    private readonly consentsService: ConsentsService,
  ) {}

  async register(
    registerDto: RegisterDto,
    context: ClientRequestContext = { ip: '', userAgent: '' },
  ) {
    const acceptedConsents =
      await this.consentsService.validateRegistrationConsents(
        registerDto.consents ?? [],
      );

    const email = registerDto.email.trim().toLowerCase();
    const mobile = this.normalizeMobile(
      registerDto.countryCode,
      registerDto.mobileNumber,
    );
    const passwordHash = await bcrypt.hash(registerDto.password, BCRYPT_ROUNDS);

    let user: DbUserRow;
    try {
      user = await this.db.transaction(async (client) => {
        const rows = await this.db.callFunction<DbUserRow>(
          'fn_register_user',
          [
            registerDto.fullName.trim(),
            email,
            passwordHash,
            mobile,
            registerDto.profileCreatedBy,
            registerDto.gender ?? null,
          ],
          client,
        );
        const createdUser = rows[0];

        // The account and its consent evidence commit together: a failure here
        // rolls the user row back, so a retry cannot hit USER_EXISTS on an
        // account that has no consent records.
        await this.consentsService.recordRegistrationConsents(
          { id: createdUser.id, name: createdUser.name },
          acceptedConsents,
          {
            ...context,
            language: registerDto.language ?? context.language,
          },
          client,
        );
        await ReferralsService.attribute(client, createdUser.id, registerDto.referralCode);

        return createdUser;
      });
    } catch (error: any) {
      if (error?.message?.includes('USER_EXISTS')) {
        throw new ConflictException('An account already exists with these details.');
      }
      throw error;
    }

    await this.recordOtpSend(user.id);
    const otp = await this.otpService.issueOtp(user);
    await this.otpService.deliver(user.email, otp.otpCode);

    return {
      message: 'Registration started. Verify the OTP to continue.',
      userId: user.id,
      mobile: user.mobile,
      otpSentTo: maskEmail(user.email),
      otpToken: otp.otpToken,
      otpExpiresAt: otp.expiresAt,
      otpCode: this.includeOtpInResponse() ? otp.otpCode : undefined,
    };
  }

  async resendOtp(resendOtpDto: ResendOtpDto) {
    const mobile = this.normalizeMobile(
      resendOtpDto.countryCode,
      resendOtpDto.mobileNumber,
    );

    const user = await this.db.callFunctionSingle<DbUserRow>(
      'fn_get_user_by_identifier',
      [mobile],
    );

    if (!user) {
      throw new BadRequestException('No account found for this mobile number.');
    }

    if (user.mobileVerified) {
      throw new BadRequestException('This mobile number is already verified.');
    }

    await this.recordOtpSend(user.id);
    const otp = await this.otpService.issueOtp(user);
    await this.otpService.deliver(user.email, otp.otpCode);

    return {
      message: 'OTP resent successfully.',
      mobile: user.mobile,
      otpSentTo: maskEmail(user.email),
      otpToken: otp.otpToken,
      otpExpiresAt: otp.expiresAt,
      otpCode: this.includeOtpInResponse() ? otp.otpCode : undefined,
    };
  }

  async verifyOtp(verifyOtpDto: VerifyOtpDto) {
    const mobile = this.normalizeMobile(
      verifyOtpDto.countryCode,
      verifyOtpDto.mobileNumber,
    );

    const user = await this.db.callFunctionSingle<DbUserRow>(
      'fn_get_user_by_identifier',
      [mobile],
    );

    if (!user) {
      throw new BadRequestException('No account found for this mobile number.');
    }

    // The code is always checked against the token issued with it. Without
    // this check any 4 digits would verify the number and sign the member in.
    // Every try is counted per issued token BEFORE the code is checked, in one atomic statement, so a burst of parallel
    // guesses cannot all slip past a read-then-write check: only the first five are ever evaluated (a correct code clears the count).
    const tokenKey = createHash('sha256').update(verifyOtpDto.otpToken).digest('hex');
    const tries = await this.db.query<{ failures: number }>(
      `INSERT INTO "OtpVerifyFailures" ("tokenKey", "failures") VALUES ($1, 1)
       ON CONFLICT ("tokenKey") DO UPDATE SET "failures" = "OtpVerifyFailures"."failures" + 1, "lastAt" = now()
       RETURNING "failures"`,
      [tokenKey],
    );
    if ((tries.rows[0]?.failures ?? 1) > OTP_MAX_FAILURES) {
      throw new ApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'OTP_TOO_MANY_ATTEMPTS',
        'Too many wrong codes. Ask for a new code.',
      );
    }
    this.otpService.verifyOtpToken(verifyOtpDto.otpToken, mobile, verifyOtpDto.otpCode);

    // Call stored procedure/function to mark verified
    const verifiedUsers = await this.db.callFunction<DbUserRow>(
      'fn_verify_user_mobile',
      [user.id],
    );
    const verifiedUser = verifiedUsers[0];
    // The registration code is delivered by email, so entering it also proves the email address.
    await this.db.query('UPDATE "Users" SET "emailVerified" = true WHERE "id" = $1', [verifiedUser.id]);
    await this.db.query('DELETE FROM "OtpVerifyFailures" WHERE "tokenKey" = $1', [tokenKey]);

    const native = verifyOtpDto.clientType === 'native';
    const tokens = await this.generateTokens(
      verifiedUser,
      await this.currentSessionVersion(verifiedUser.id),
      native,
    );
    await this.saveSession(verifiedUser.id, hashRefreshToken(tokens.refreshToken), native);

    return {
      message: 'OTP verified successfully.',
      user: this.toAuthUserResponse(verifiedUser),
      tokens,
    };
  }

  async login(loginDto: LoginDto) {
    const email = loginDto.email.trim().toLowerCase();
    // Guessing is slowed down per account; unknown addresses count too, so the answer never reveals which exist.
    await assertLoginAllowed(this.db, 'member', email);
    const user = await this.db.callFunctionSingle<DbUserWithSessionRow>(
      'fn_get_user_by_identifier',
      [email],
    );

    if (!user || !user.passwordHash) {
      await recordLoginFailure(this.db, 'member', email);
      throw new UnauthorizedException('Invalid email or password.');
    }

    const passwordMatches = await bcrypt.compare(
      loginDto.password,
      user.passwordHash,
    );

    if (!passwordMatches) {
      await recordLoginFailure(this.db, 'member', email);
      throw new UnauthorizedException('Invalid email or password.');
    }

    await clearLoginFailures(this.db, 'member', email);
    return this.issueLoginSession(user, loginDto.clientType === 'native');
  }

  /**
   * Signs in a member whose identity was already proven (password, or a one-time code to their mobile): the same
   * account checks and session as password login.
   */
  async signInByIdentifier(identifier: string, native = false) {
    const user = await this.db.callFunctionSingle<DbUserWithSessionRow>('fn_get_user_by_identifier', [identifier]);
    if (!user) throw new UnauthorizedException('Invalid sign-in details.');
    return this.issueLoginSession(user, native);
  }

  private async issueLoginSession(user: DbUserWithSessionRow, native: boolean) {
    if (!user.mobileVerified) {
      throw new ForbiddenException('Verify your mobile number before logging in.');
    }

    if (user.accountStatus === 'blocked') {
      throw new ForbiddenException(
        `This account is ${user.accountStatus}. Contact support for help.`,
      );
    }

    if (user.accountStatus === 'rejected') {
      throw new ForbiddenException(
        user.rejectionReason
          ? `This account is rejected: ${user.rejectionReason}`
          : 'This account is rejected. Contact support for help.',
      );
    }

    const tokens = await this.generateTokens(user, user.sessionVersion, native);
    await this.saveSession(user.id, hashRefreshToken(tokens.refreshToken), native);

    return {
      message: 'Login successful.',
      user: this.toAuthUserResponse(user),
      tokens,
    };
  }

  async refreshTokens(refreshTokenDto: RefreshTokenDto) {
    let payload: AuthenticatedUser;

    try {
      payload = await this.jwtService.verifyAsync<AuthenticatedUser>(
        refreshTokenDto.refreshToken,
        {
          secret: env.jwt.refreshSecret,
        },
      );
    } catch {
      throw new UnauthorizedException('Invalid refresh token.');
    }

    // The token says which client it was issued to; that client's own session row is the one it must match.
    const native = payload.client === 'native';
    const session = native
      ? (
          await this.db.query<{ userId: string; refreshTokenHash: string; refreshTokenExpiresAt: Date }>(
            'SELECT "userId", "refreshTokenHash", "refreshTokenExpiresAt" FROM "NativeSessions" WHERE "userId" = $1',
            [payload.sub],
          )
        ).rows[0]
      : await this.db.callFunctionSingle<{
          userId: string;
          refreshTokenHash: string;
          refreshTokenExpiresAt: Date;
        }>('fn_get_user_session', [payload.sub]);

    if (
      !session ||
      !session.refreshTokenHash ||
      !session.refreshTokenExpiresAt ||
      new Date(session.refreshTokenExpiresAt).getTime() < Date.now()
    ) {
      throw new UnauthorizedException('Refresh token has expired.');
    }

    const tokenMatches = await refreshTokenMatches(
      refreshTokenDto.refreshToken,
      session.refreshTokenHash,
    );

    if (!tokenMatches) {
      throw new UnauthorizedException('Invalid refresh token.');
    }

    const user = await this.db.callFunctionSingle<DbUserWithSessionRow>(
      'fn_get_user_by_identifier',
      [payload.email],
    );

    if (!user) {
      throw new UnauthorizedException('User no longer exists.');
    }

    // A refresh token issued before logout-all is refused even if a session
    // row was written for it afterwards. The version is read once, from the
    // row fetched above, and the new tokens carry that same value: a
    // logout-all landing after this read leaves the new tokens one version
    // behind, so the next request refuses them.
    if ((payload.sv ?? 0) !== user.sessionVersion) {
      throw new UnauthorizedException('Refresh token has been revoked.');
    }

    const tokens = await this.generateTokens(user, user.sessionVersion, native);
    await this.saveSession(user.id, hashRefreshToken(tokens.refreshToken), native);

    return {
      message: 'Token refreshed successfully.',
      tokens,
    };
  }

  async logout(user: AuthenticatedUser) {
    // Signing out of one app leaves the other signed in.
    if (user.client === 'native') await this.db.query('DELETE FROM "NativeSessions" WHERE "userId" = $1', [user.sub]);
    else await this.db.callFunction('fn_clear_user_session', [user.sub]);

    return {
      message: 'Logout successful.',
    };
  }

  private async generateTokens(
    user: { id: string; email: string; role?: Role },
    sessionVersion: number,
    native = false,
  ): Promise<AuthTokens> {
    const payload: AuthTokenPayload = {
      sub: user.id,
      email: user.email,
      role: user.role ?? 'user',
      sv: sessionVersion,
      ...(native ? { client: 'native' as const } : {}),
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: env.jwt.secret,
        expiresIn: env.jwt.expiresIn as StringValue,
      }),
      this.jwtService.signAsync(payload, {
        secret: env.jwt.refreshSecret,
        expiresIn: env.jwt.refreshExpiresIn as StringValue,
        // Two refresh tokens issued in the same second must still differ, so a rotated-away one never matches.
        jwtid: randomUUID(),
      }),
    ]);

    return { accessToken, refreshToken };
  }

  /** Stores the newest refresh token hash for the website's session (UserSessions) or the phone app's (NativeSessions). */
  private async saveSession(userId: string, refreshTokenHash: string, native: boolean): Promise<void> {
    if (!native) {
      await this.db.callFunction('fn_save_user_session', [userId, refreshTokenHash, this.getRefreshTokenExpiryDate()]);
      return;
    }
    await this.db.query(
      `INSERT INTO "NativeSessions" ("userId", "refreshTokenHash", "refreshTokenExpiresAt", "updatedAt") VALUES ($1, $2, $3, now())
       ON CONFLICT ("userId") DO UPDATE SET "refreshTokenHash" = EXCLUDED."refreshTokenHash", "refreshTokenExpiresAt" = EXCLUDED."refreshTokenExpiresAt", "updatedAt" = now()`,
      [userId, refreshTokenHash, this.getRefreshTokenExpiryDate()],
    );
  }

  /** Only for callers without the member row at hand (OTP verification). */
  private async currentSessionVersion(userId: string): Promise<number> {
    const result = await this.db.query<{ sessionVersion: number }>(
      `SELECT "sessionVersion" FROM "Users" WHERE "id" = $1`,
      [userId],
    );

    if (result.rows.length === 0) {
      throw new UnauthorizedException('User no longer exists.');
    }

    return result.rows[0].sessionVersion;
  }

  private getRefreshTokenExpiryDate(): Date {
    const now = new Date();
    now.setDate(now.getDate() + 30);
    return now;
  }

  private toAuthUserResponse(user: DbUserRow): AuthUserResponse {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      mobile: user.mobile,
      role: user.role,
      accountStatus: user.accountStatus,
      mobileVerified: user.mobileVerified,
      profileCreatedBy: user.profileCreatedBy ?? null,
    };
  }

  /** At most OTP_SENDS_PER_HOUR registration codes per member per hour, across register and resend. */
  private async recordOtpSend(userId: string): Promise<void> {
    const recent = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "OtpSendLog" WHERE "userId" = $1 AND "createdAt" > now() - interval '1 hour'`,
      [userId],
    );
    if ((recent.rows[0]?.n ?? 0) >= OTP_SENDS_PER_HOUR) {
      throw new ApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'OTP_RESEND_LIMIT',
        'Too many codes requested. Please wait an hour and try again.',
      );
    }
    await this.db.query('INSERT INTO "OtpSendLog" ("userId") VALUES ($1)', [userId]);
  }

  private includeOtpInResponse(): boolean {
    return !env.isProduction;
  }

  private normalizeMobile(countryCode: string, mobileNumber: string): string {
    return `${countryCode}${mobileNumber}`;
  }
}
