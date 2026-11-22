/**
 * Holds the development-only reset code between the forgot page and the reset
 * page, in module memory only. It is never written to any storage, the URL or
 * the router state, so a reload or Back cannot bring it back.
 */
let devCode: string | null = null;

export const resetHandoff = {
  set(code: string | null): void {
    devCode = code;
  },
  peek(): string | null {
    return devCode;
  },
  clear(): void {
    devCode = null;
  },
};
