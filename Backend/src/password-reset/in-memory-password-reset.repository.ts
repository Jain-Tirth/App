import {
  ROLE_BY_KIND,
  type AccountKind,
  type LiveCode,
  type PasswordResetRepository,
  type RequestTx,
  type ResetTx,
} from './password-reset.types';

export interface MemoryAccount {
  id: string;
  email: string;
  role: 'user' | 'admin';
  passwordHash: string;
  sessionVersion: number;
}

export interface MemoryCode {
  id: string;
  userId: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  usedAt: Date | null;
}

/** Test double for the repository port: same contract, no database. */
export class InMemoryPasswordResetRepository implements PasswordResetRepository {
  accounts: MemoryAccount[] = [];
  codes: MemoryCode[] = [];
  requests: { kind: AccountKind; emailKey: string; ip: string; createdAt: Date }[] = [];
  audits: { kind: AccountKind; action: string; userId: string }[] = [];
  sessionsDeleted: string[] = [];
  private sequence = 0;

  async runRequest<T>(_lockKeys: string[], work: (tx: RequestTx) => Promise<T>): Promise<T> {
    const tx: RequestTx = {
      countRequestsSince: async (emailKey, ip, since) => {
        const inWindow = this.requests.filter((r) => r.createdAt > since);
        const byEmail = inWindow.filter((r) => r.emailKey === emailKey);
        const byIp = inWindow.filter((r) => r.ip === ip);
        const oldest = (rows: typeof inWindow) =>
          rows.length ? new Date(Math.min(...rows.map((r) => r.createdAt.getTime()))) : null;

        return {
          byEmail: byEmail.length,
          byIp: byIp.length,
          oldestEmailAt: oldest(byEmail),
          oldestIpAt: oldest(byIp),
        };
      },
      recordRequest: async (kind, emailKey, ip, now) => {
        this.requests.push({ kind, emailKey, ip, createdAt: now });
      },
      findAccount: async (kind, email) => this.find(kind, email),
      invalidateOpenCodes: async (userId, now) => {
        this.codes.filter((c) => c.userId === userId && !c.usedAt).forEach((c) => (c.usedAt = now));
      },
      insertCode: async ({ userId, codeHash, expiresAt }) => {
        this.sequence += 1;
        this.codes.push({
          id: `code-${this.sequence}`,
          userId,
          codeHash,
          attempts: 0,
          expiresAt,
          usedAt: null,
        });
      },
      recordAudit: async (kind, action, userId) => {
        this.audits.push({ kind, action, userId });
      },
      simulateIssue: async () => undefined,
    };

    return work(tx);
  }

  async runReset<T>(work: (tx: ResetTx) => Promise<T>): Promise<T> {
    const tx: ResetTx = {
      findAccount: async (kind, email) => this.find(kind, email),
      lockLiveCode: async (userId, now): Promise<LiveCode | null> => {
        const live = this.codes
          .filter((c) => c.userId === userId && !c.usedAt && c.expiresAt > now)
          .at(-1);

        return live ? { id: live.id, codeHash: live.codeHash, attempts: live.attempts } : null;
      },
      recordWrongAttempt: async (codeId, maxAttempts, now) => {
        const code = this.codes.find((c) => c.id === codeId)!;
        code.attempts += 1;

        if (code.attempts >= maxAttempts) {
          code.usedAt = now;
        }
      },
      findPasswordHash: async (userId) =>
        this.accounts.find((a) => a.id === userId)?.passwordHash ?? null,
      completeReset: async ({ kind, userId, codeId, passwordHash, now }) => {
        const account = this.accounts.find((a) => a.id === userId)!;
        account.passwordHash = passwordHash;
        account.sessionVersion += 1;
        this.sessionsDeleted.push(userId);
        this.codes.find((c) => c.id === codeId)!.usedAt = now;
        this.codes.filter((c) => c.userId === userId && !c.usedAt).forEach((c) => (c.usedAt = now));
        this.audits.push({ kind, action: 'password_reset_completed', userId });
      },
    };

    return work(tx);
  }

  private find(kind: AccountKind, email: string) {
    const account = this.accounts.find(
      (a) => a.email === email && a.role === ROLE_BY_KIND[kind],
    );

    return account ? { id: account.id } : null;
  }
}
