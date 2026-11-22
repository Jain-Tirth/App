/**
 * Typed error thrown by the reopen, clear cooldown and password reset calls. It
 * carries structured data; pages never render its fields, they pass the error to
 * a mapper in `messages.ts`.
 */
export class AdminApiError extends Error {
  readonly code: string;
  readonly status: number;
  /** Seconds from the Retry-After header, or null when absent or invalid. */
  readonly retryAfter: number | null;
  /** Sentences the server listed for a validation error; used as keys, never shown. */
  readonly issues: string[];

  constructor(init: { code: string; status: number; retryAfter?: number | null; issues?: string[] }) {
    super('Request failed');
    this.name = 'AdminApiError';
    this.code = init.code;
    this.status = init.status;
    this.retryAfter = init.retryAfter ?? null;
    this.issues = init.issues ?? [];
  }
}
