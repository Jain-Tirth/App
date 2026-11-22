export const PASSWORD_RESET_REPOSITORY = Symbol('PASSWORD_RESET_REPOSITORY');
export const PASSWORD_RESET_SENDER = Symbol('PASSWORD_RESET_SENDER');
export const PASSWORD_RESET_CONFIG = Symbol('PASSWORD_RESET_CONFIG');
export const PASSWORD_RESET_CLOCK = Symbol('PASSWORD_RESET_CLOCK');
export const PASSWORD_RESET_EXPOSE_CODE = Symbol('PASSWORD_RESET_EXPOSE_CODE');

/** Members and admins are both `Users` rows; the role picks the kind. */
export type AccountKind = 'member' | 'admin';

export const ROLE_BY_KIND: Record<AccountKind, 'user' | 'admin'> = {
  member: 'user',
  admin: 'admin',
};

export type Clock = () => Date;

export interface PasswordResetConfig {
  codeMinutes: number;
  maxAttempts: number;
  requestsPerEmailPerHour: number;
  requestsPerIpPerHour: number;
  /** Server-side key for the code and email HMACs. */
  hashKey: string;
}

export interface PasswordResetMessage {
  email: string;
  kind: AccountKind;
  /** The plain one-time code. Only a sender may ever see it. */
  code: string;
}

/**
 * Delivery port. Implementations deliver the code to the recipient; they must
 * never log or persist it. There is no real provider yet: the module wires
 * none outside development, which makes the whole flow fail closed.
 */
export interface PasswordResetSender {
  send(message: PasswordResetMessage): Promise<void>;
}

/** Where a request came from; `requestId` is client-supplied, so not trusted. */
export interface ResetRequestContext {
  ip: string;
  userAgent: string;
  requestId: string;
}

export interface ResetAccount {
  id: string;
}

export interface RequestWindow {
  byEmail: number;
  byIp: number;
  oldestEmailAt: Date | null;
  oldestIpAt: Date | null;
}

export interface LiveCode {
  id: string;
  codeHash: string;
  attempts: number;
}

/** Work done inside the one transaction (one connection) of a forgot request. */
export interface RequestTx {
  countRequestsSince(emailKey: string, ip: string, since: Date): Promise<RequestWindow>;
  recordRequest(kind: AccountKind, emailKey: string, ip: string, now: Date): Promise<void>;
  findAccount(kind: AccountKind, email: string): Promise<ResetAccount | null>;
  invalidateOpenCodes(userId: string, now: Date): Promise<void>;
  insertCode(code: {
    userId: string;
    codeHash: string;
    expiresAt: Date;
    requestIp: string;
    now: Date;
  }): Promise<void>;
  recordAudit(
    kind: AccountKind,
    action: 'password_reset_requested' | 'password_reset_completed',
    userId: string,
    context: ResetRequestContext,
  ): Promise<void>;
  /**
   * Runs the same statements the issuing path runs, against no row, so an
   * unknown email costs the database the same work as a known one.
   */
  simulateIssue(): Promise<void>;
}

export interface ResetTx {
  findAccount(kind: AccountKind, email: string): Promise<ResetAccount | null>;
  /** The newest unused, unexpired code, row-locked for the transaction. */
  lockLiveCode(userId: string, now: Date): Promise<LiveCode | null>;
  /** Counts a wrong attempt; the attempt that reaches `maxAttempts` kills the code. */
  recordWrongAttempt(codeId: string, maxAttempts: number, now: Date): Promise<void>;
  findPasswordHash(userId: string): Promise<string | null>;
  /**
   * Sets the password, marks the code used, invalidates every other open
   * code, bumps the session version, deletes the refresh session and writes
   * the audit row, all in the caller's transaction.
   */
  completeReset(input: {
    kind: AccountKind;
    userId: string;
    codeId: string;
    passwordHash: string;
    now: Date;
    context: ResetRequestContext;
  }): Promise<void>;
}

export interface PasswordResetRepository {
  /** Serialises requests that share any of `lockKeys`, then runs `work`. */
  runRequest<T>(lockKeys: string[], work: (tx: RequestTx) => Promise<T>): Promise<T>;
  runReset<T>(work: (tx: ResetTx) => Promise<T>): Promise<T>;
}
