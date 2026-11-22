import * as bcrypt from 'bcrypt';
import { ApiException } from '../common/api-error';
import {
  InMemoryPasswordResetRepository,
  type MemoryAccount,
} from './in-memory-password-reset.repository';
import { FORGOT_PASSWORD_MESSAGE, PasswordResetService } from './password-reset.service';
import type {
  PasswordResetConfig,
  PasswordResetMessage,
  PasswordResetSender,
} from './password-reset.types';
import { generateResetCode, hashResetCode } from './reset-code';

const CONFIG: PasswordResetConfig = {
  codeMinutes: 15,
  maxAttempts: 5,
  requestsPerEmailPerHour: 5,
  requestsPerIpPerHour: 20,
  hashKey: 'unit-test-key',
};
const CONTEXT = { ip: '203.0.113.7', userAgent: 'jest', requestId: 'req-1' };
const OLD_PASSWORD = 'Old-password-1';
const NEW_PASSWORD = 'New-password-2';

class FakeSender implements PasswordResetSender {
  sent: PasswordResetMessage[] = [];
  async send(message: PasswordResetMessage) {
    this.sent.push(message);
  }
}

async function failure(promise: Promise<unknown>): Promise<ApiException> {
  try {
    await promise;
  } catch (error) {
    return error as ApiException;
  }
  throw new Error('expected a rejection');
}

describe('PasswordResetService', () => {
  let repo: InMemoryPasswordResetRepository;
  let sender: FakeSender;
  let now: Date;
  let member: MemoryAccount;
  let admin: MemoryAccount;

  const build = (options: { sender?: PasswordResetSender | null; expose?: boolean } = {}) =>
    new PasswordResetService(
      repo,
      CONFIG,
      () => now,
      options.expose ?? true,
      options.sender === undefined ? sender : options.sender,
    );

  beforeEach(() => {
    now = new Date('2026-11-22T10:00:00.000Z');
    repo = new InMemoryPasswordResetRepository();
    sender = new FakeSender();
    member = {
      id: 'member-1',
      email: 'member@example.com',
      role: 'user',
      passwordHash: bcrypt.hashSync(OLD_PASSWORD, 4),
      sessionVersion: 0,
    };
    admin = {
      id: 'admin-1',
      email: 'admin@example.com',
      role: 'admin',
      passwordHash: bcrypt.hashSync(OLD_PASSWORD, 4),
      sessionVersion: 0,
    };
    repo.accounts.push(member, admin);
  });

  describe('forgot password', () => {
    it('hands the sender the recipient, kind and code exactly once, and stores only a hash', async () => {
      const result = await build().requestReset('member', 'Member@Example.com ', CONTEXT);

      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]).toEqual({
        email: 'member@example.com',
        kind: 'member',
        code: expect.stringMatching(/^\d{6}$/),
      });
      expect(result).toEqual({
        message: FORGOT_PASSWORD_MESSAGE,
        resetCode: sender.sent[0].code,
      });
      expect(repo.codes).toHaveLength(1);
      expect(repo.codes[0].codeHash).not.toContain(sender.sent[0].code);
      expect(repo.codes[0].codeHash).toBe(
        hashResetCode(CONFIG.hashKey, 'member-1', sender.sent[0].code),
      );
      expect(repo.codes[0].expiresAt).toEqual(new Date('2026-11-22T10:15:00.000Z'));
    });

    it('answers unknown, other-role and existing emails with the same body (no dev code field when off)', async () => {
      const service = build({ expose: false });
      const existing = await service.requestReset('member', 'member@example.com', CONTEXT);
      const unknown = await service.requestReset('member', 'nobody@example.com', CONTEXT);
      const otherRole = await service.requestReset('member', 'admin@example.com', CONTEXT);

      expect(JSON.stringify(unknown)).toBe(JSON.stringify(existing));
      expect(JSON.stringify(otherRole)).toBe(JSON.stringify(existing));
      expect(sender.sent).toHaveLength(1);
      expect(repo.audits).toEqual([
        { kind: 'member', action: 'password_reset_requested', userId: 'member-1' },
      ]);
    });

    it('serves admins only through the admin kind', async () => {
      await build().requestReset('admin', 'admin@example.com', CONTEXT);
      await build().requestReset('admin', 'member@example.com', CONTEXT);

      expect(sender.sent).toEqual([
        { email: 'admin@example.com', kind: 'admin', code: expect.any(String) },
      ]);
      expect(repo.audits[0].kind).toBe('admin');
    });

    it('invalidates earlier unused codes when a new one is requested', async () => {
      const service = build();
      await service.requestReset('member', 'member@example.com', CONTEXT);
      await service.requestReset('member', 'member@example.com', CONTEXT);

      expect(repo.codes).toHaveLength(2);
      expect(repo.codes[0].usedAt).not.toBeNull();
      expect(repo.codes[1].usedAt).toBeNull();
    });

    it('fails closed with no sender: 503 for every email, nothing stored, counted or sent', async () => {
      const service = build({ sender: null });
      const bodies: string[] = [];

      for (const email of ['member@example.com', 'nobody@example.com', 'admin@example.com']) {
        const error = await failure(service.requestReset('member', email, CONTEXT));
        expect(error.status).toBe(503);
        expect(error.code).toBe('PASSWORD_RESET_UNAVAILABLE');
        bodies.push(JSON.stringify({ code: error.code, message: error.message, details: error.details }));
      }

      const reset = await failure(
        service.resetPassword('member', 'member@example.com', '123456', NEW_PASSWORD, CONTEXT),
      );

      expect(reset.code).toBe('PASSWORD_RESET_UNAVAILABLE');
      expect(new Set(bodies).size).toBe(1);
      expect(repo.codes).toHaveLength(0);
      expect(repo.requests).toHaveLength(0);
      expect(repo.audits).toHaveLength(0);
      expect(sender.sent).toHaveLength(0);
    });

    it('swallows a delivery failure so the answer does not reveal the account', async () => {
      const failing: PasswordResetSender = {
        send: async () => {
          throw new Error('smtp down');
        },
      };

      await expect(
        build({ sender: failing }).requestReset('member', 'member@example.com', CONTEXT),
      ).resolves.toEqual(expect.objectContaining({ message: FORGOT_PASSWORD_MESSAGE }));
    });

    describe('rate limits', () => {
      it('blocks the sixth request for one email within the hour, identically for unknown emails', async () => {
        const service = build();

        for (const email of ['member@example.com', 'nobody@example.com']) {
          for (let i = 0; i < 5; i += 1) {
            now = new Date(now.getTime() + 60_000);
            await service.requestReset('member', email, CONTEXT);
          }

          const limited = await failure(service.requestReset('member', email, CONTEXT));

          expect(limited.status).toBe(429);
          expect(limited.code).toBe('RATE_LIMITED');
          // The oldest of the five left in 55 minutes after the fifth, i.e. 55 min + 0.
          expect(Number(limited.headers['Retry-After'])).toBeGreaterThan(0);
          expect(Number(limited.headers['Retry-After'])).toBeLessThanOrEqual(3600);
        }
      });

      it('reports Retry-After as the time until the oldest counted request leaves the window', async () => {
        const service = build();
        const start = now;

        for (let i = 0; i < 5; i += 1) {
          await service.requestReset('member', 'member@example.com', CONTEXT);
        }

        now = new Date(start.getTime() + 10 * 60_000);
        const limited = await failure(service.requestReset('member', 'member@example.com', CONTEXT));

        expect(limited.headers['Retry-After']).toBe(String(50 * 60));
      });

      it('allows requests again after the hour', async () => {
        const service = build();

        for (let i = 0; i < 5; i += 1) {
          await service.requestReset('member', 'member@example.com', CONTEXT);
        }

        now = new Date(now.getTime() + 61 * 60_000);

        await expect(
          service.requestReset('member', 'member@example.com', CONTEXT),
        ).resolves.toBeDefined();
      });

      it('limits twenty requests per client IP across different emails', async () => {
        const service = build();

        for (let i = 0; i < 20; i += 1) {
          await service.requestReset('member', `user${i}@example.com`, CONTEXT);
        }

        const limited = await failure(
          service.requestReset('member', 'another@example.com', CONTEXT),
        );
        const otherIp = service.requestReset('member', 'another@example.com', {
          ...CONTEXT,
          ip: '198.51.100.2',
        });

        expect(limited.code).toBe('RATE_LIMITED');
        await expect(otherIp).resolves.toBeDefined();
      });

      it('writes no audit row and sends nothing for a limited request', async () => {
        const service = build();

        for (let i = 0; i < 5; i += 1) {
          await service.requestReset('member', 'member@example.com', CONTEXT);
        }

        const audits = repo.audits.length;
        const sent = sender.sent.length;
        await failure(service.requestReset('member', 'member@example.com', CONTEXT));

        expect(repo.audits).toHaveLength(audits);
        expect(sender.sent).toHaveLength(sent);
      });
    });
  });

  describe('reset password', () => {
    async function issue(kind: 'member' | 'admin' = 'member') {
      const email = kind === 'member' ? 'member@example.com' : 'admin@example.com';
      await build().requestReset(kind, email, CONTEXT);

      return { email, code: sender.sent.at(-1)!.code };
    }

    function wrongCode(code: string): string {
      return code === '000000' ? '000001' : '000000';
    }

    it('sets the password, ends sessions, uses the code and audits', async () => {
      const { email, code } = await issue();

      await build().resetPassword('member', email, code, NEW_PASSWORD, CONTEXT);

      expect(await bcrypt.compare(NEW_PASSWORD, member.passwordHash)).toBe(true);
      expect(await bcrypt.compare(OLD_PASSWORD, member.passwordHash)).toBe(false);
      expect(member.sessionVersion).toBe(1);
      expect(repo.sessionsDeleted).toEqual(['member-1']);
      expect(repo.codes.every((c) => c.usedAt)).toBe(true);
      expect(repo.audits.at(-1)).toEqual({
        kind: 'member',
        action: 'password_reset_completed',
        userId: 'member-1',
      });
    });

    it('is single use', async () => {
      const { email, code } = await issue();
      await build().resetPassword('member', email, code, NEW_PASSWORD, CONTEXT);

      const error = await failure(
        build().resetPassword('member', email, code, 'Third-password-3', CONTEXT),
      );

      expect(error.code).toBe('INVALID_RESET_CODE');
    });

    it('gives one identical 400 for wrong, expired, used, unknown and wrong-role', async () => {
      const { email, code } = await issue();
      const service = build();
      const shapes: string[] = [];
      const record = async (promise: Promise<unknown>) => {
        const error = await failure(promise);
        expect(error.status).toBe(400);
        shapes.push(JSON.stringify({ code: error.code, message: error.message, details: error.details }));
      };

      await record(service.resetPassword('member', email, wrongCode(code), NEW_PASSWORD, CONTEXT));
      await record(service.resetPassword('member', 'nobody@example.com', code, NEW_PASSWORD, CONTEXT));
      await record(service.resetPassword('admin', email, code, NEW_PASSWORD, CONTEXT));
      now = new Date(now.getTime() + 16 * 60_000);
      await record(service.resetPassword('member', email, code, NEW_PASSWORD, CONTEXT));

      expect(new Set(shapes).size).toBe(1);
      expect(JSON.parse(shapes[0]).code).toBe('INVALID_RESET_CODE');
    });

    it('kills the code on the fifth wrong attempt, but a correct code after four still works', async () => {
      const first = await issue();

      for (let i = 0; i < 4; i += 1) {
        await failure(build().resetPassword('member', first.email, wrongCode(first.code), NEW_PASSWORD, CONTEXT));
      }
      await expect(
        build().resetPassword('member', first.email, first.code, NEW_PASSWORD, CONTEXT),
      ).resolves.toBeDefined();

      repo.accounts[0].passwordHash = bcrypt.hashSync(OLD_PASSWORD, 4);
      const second = await issue();

      for (let i = 0; i < 5; i += 1) {
        await failure(build().resetPassword('member', second.email, wrongCode(second.code), NEW_PASSWORD, CONTEXT));
      }

      const error = await failure(
        build().resetPassword('member', second.email, second.code, NEW_PASSWORD, CONTEXT),
      );

      expect(error.code).toBe('INVALID_RESET_CODE');
    });

    it('refuses the current password without using the code', async () => {
      const { email, code } = await issue();

      const error = await failure(
        build().resetPassword('member', email, code, OLD_PASSWORD, CONTEXT),
      );

      expect(error.code).toBe('PASSWORD_UNCHANGED');
      expect(error.status).toBe(400);
      expect(member.sessionVersion).toBe(0);
      await expect(
        build().resetPassword('member', email, code, NEW_PASSWORD, CONTEXT),
      ).resolves.toBeDefined();
    });

    it('resets an admin through the admin kind and leaves the member alone', async () => {
      const { email, code } = await issue('admin');

      await build().resetPassword('admin', email, code, NEW_PASSWORD, CONTEXT);

      expect(admin.sessionVersion).toBe(1);
      expect(member.sessionVersion).toBe(0);
      expect(repo.audits.at(-1)).toEqual({
        kind: 'admin',
        action: 'password_reset_completed',
        userId: 'admin-1',
      });
    });
  });

  describe('code generation', () => {
    it('produces six digits and not a constant', () => {
      const codes = new Set(Array.from({ length: 50 }, () => generateResetCode()));

      expect([...codes].every((code) => /^\d{6}$/.test(code))).toBe(true);
      expect(codes.size).toBeGreaterThan(1);
    });
  });
});
