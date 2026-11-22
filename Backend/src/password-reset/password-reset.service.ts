import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import {
  invalidResetCode,
  passwordResetUnavailable,
  passwordUnchanged,
  resetRateLimited,
} from './password-reset.errors';
import {
  PASSWORD_RESET_CLOCK,
  PASSWORD_RESET_CONFIG,
  PASSWORD_RESET_EXPOSE_CODE,
  PASSWORD_RESET_REPOSITORY,
  PASSWORD_RESET_SENDER,
  type AccountKind,
  type Clock,
  type PasswordResetConfig,
  type PasswordResetRepository,
  type PasswordResetSender,
  type RequestWindow,
  type ResetRequestContext,
} from './password-reset.types';
import {
  NIL_ACCOUNT_ID,
  codeHashMatches,
  emailRateKey,
  generateResetCode,
  hashResetCode,
} from './reset-code';

/** Same cost as registration (`AuthService`), so the same password is equally strong. */
const BCRYPT_ROUNDS = 12;
const WINDOW_MS = 60 * 60 * 1000;

/** Identical for every outcome of a forgot request, apart from the dev code. */
export const FORGOT_PASSWORD_MESSAGE =
  'If an account exists for this email, a reset code has been sent.';

export interface ForgotPasswordResult {
  message: string;
  /** Present only when the dev flag is on and the account exists. */
  resetCode?: string;
}

type RequestOutcome =
  | { kind: 'limited'; retryAfterSeconds: number }
  | { kind: 'unknown' }
  | { kind: 'issued'; code: string };

type ResetOutcome = 'ok' | 'invalid' | 'unchanged';

function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Forgot-password for members and admins. Fails closed: with no sender
 * configured it refuses before it stores or counts anything, for every email.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    @Inject(PASSWORD_RESET_REPOSITORY) private readonly repository: PasswordResetRepository,
    @Inject(PASSWORD_RESET_CONFIG) private readonly config: PasswordResetConfig,
    @Inject(PASSWORD_RESET_CLOCK) private readonly clock: Clock,
    @Inject(PASSWORD_RESET_EXPOSE_CODE) private readonly exposeCode: boolean,
    @Optional() @Inject(PASSWORD_RESET_SENDER) private readonly sender: PasswordResetSender | null,
  ) {}

  async requestReset(
    kind: AccountKind,
    rawEmail: string,
    context: ResetRequestContext,
  ): Promise<ForgotPasswordResult> {
    const sender = this.requireSender();
    const email = normaliseEmail(rawEmail);
    const emailKey = emailRateKey(this.config.hashKey, kind, email);
    const now = this.clock();

    const outcome = await this.repository.runRequest<RequestOutcome>(
      [`ip:${context.ip}`, `email:${emailKey}`],
      async (tx) => {
        const window = await tx.countRequestsSince(
          emailKey,
          context.ip,
          new Date(now.getTime() - WINDOW_MS),
        );
        const retryAfterSeconds = this.retryAfter(window, now);

        if (retryAfterSeconds !== null) {
          return { kind: 'limited', retryAfterSeconds };
        }

        await tx.recordRequest(kind, emailKey, context.ip, now);

        const account = await tx.findAccount(kind, email);
        const code = generateResetCode();

        if (!account) {
          // Same hashing and same statements as the known path, no row.
          hashResetCode(this.config.hashKey, NIL_ACCOUNT_ID, code);
          await tx.simulateIssue();
          return { kind: 'unknown' };
        }

        await tx.invalidateOpenCodes(account.id, now);
        await tx.insertCode({
          userId: account.id,
          codeHash: hashResetCode(this.config.hashKey, account.id, code),
          expiresAt: new Date(now.getTime() + this.config.codeMinutes * 60_000),
          requestIp: context.ip,
          now,
        });
        await tx.recordAudit(kind, 'password_reset_requested', account.id, context);

        return { kind: 'issued', code };
      },
    );

    if (outcome.kind === 'limited') {
      throw resetRateLimited(outcome.retryAfterSeconds);
    }

    if (outcome.kind === 'unknown') {
      return { message: FORGOT_PASSWORD_MESSAGE };
    }

    try {
      await sender.send({ email, kind, code: outcome.code });
    } catch (error) {
      // Never the code, never the address: the caller must not learn that an
      // account exists, so a delivery failure is logged and the answer stays 202.
      this.logger.error(`Password reset delivery failed (${kind}): ${(error as Error)?.name ?? 'Error'}`);
    }

    return this.exposeCode
      ? { message: FORGOT_PASSWORD_MESSAGE, resetCode: outcome.code }
      : { message: FORGOT_PASSWORD_MESSAGE };
  }

  async resetPassword(
    kind: AccountKind,
    rawEmail: string,
    code: string,
    newPassword: string,
    context: ResetRequestContext,
  ): Promise<{ message: string }> {
    this.requireSender();
    const email = normaliseEmail(rawEmail);
    const now = this.clock();

    const outcome = await this.repository.runReset<ResetOutcome>(async (tx) => {
      const account = await tx.findAccount(kind, email);

      if (!account) {
        // The same keyed hashing a known account costs.
        codeHashMatches(this.config.hashKey, NIL_ACCOUNT_ID, code, '');
        return 'invalid';
      }

      const live = await tx.lockLiveCode(account.id, now);

      if (!live) {
        return 'invalid';
      }

      if (!codeHashMatches(this.config.hashKey, account.id, code, live.codeHash)) {
        await tx.recordWrongAttempt(live.id, this.config.maxAttempts, now);
        return 'invalid';
      }

      const currentHash = await tx.findPasswordHash(account.id);

      if (currentHash && (await bcrypt.compare(newPassword, currentHash))) {
        return 'unchanged';
      }

      await tx.completeReset({
        kind,
        userId: account.id,
        codeId: live.id,
        passwordHash: await bcrypt.hash(newPassword, BCRYPT_ROUNDS),
        now,
        context,
      });

      return 'ok';
    });

    if (outcome === 'invalid') {
      throw invalidResetCode();
    }

    if (outcome === 'unchanged') {
      throw passwordUnchanged();
    }

    return { message: 'Your password has been reset. Log in with the new password.' };
  }

  private requireSender(): PasswordResetSender {
    if (!this.sender) {
      throw passwordResetUnavailable();
    }

    return this.sender;
  }

  /** Seconds until the oldest counted request leaves the window, or null if under both limits. */
  private retryAfter(window: RequestWindow, now: Date): number | null {
    const waits: number[] = [];

    if (window.byEmail >= this.config.requestsPerEmailPerHour && window.oldestEmailAt) {
      waits.push(window.oldestEmailAt.getTime() + WINDOW_MS - now.getTime());
    }

    if (window.byIp >= this.config.requestsPerIpPerHour && window.oldestIpAt) {
      waits.push(window.oldestIpAt.getTime() + WINDOW_MS - now.getTime());
    }

    if (waits.length === 0) {
      return null;
    }

    return Math.max(1, Math.ceil(Math.max(...waits) / 1000));
  }
}
