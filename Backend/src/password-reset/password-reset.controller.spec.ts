import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import { ApiExceptionFilter } from '../common/api-exception.filter';
import { RequestIdInterceptor } from '../common/request-id.interceptor';
import { InMemoryPasswordResetRepository } from './in-memory-password-reset.repository';
import {
  AdminPasswordResetController,
  MemberPasswordResetController,
} from './password-reset.controller';
import { PasswordResetService } from './password-reset.service';
import {
  PASSWORD_RESET_CLOCK,
  PASSWORD_RESET_CONFIG,
  PASSWORD_RESET_EXPOSE_CODE,
  PASSWORD_RESET_REPOSITORY,
  PASSWORD_RESET_SENDER,
  type PasswordResetMessage,
} from './password-reset.types';

const CONFIG = {
  codeMinutes: 15,
  maxAttempts: 5,
  requestsPerEmailPerHour: 5,
  requestsPerIpPerHour: 20,
  hashKey: 'controller-test-key',
};

async function buildApp(options: { sender: boolean }) {
  const repo = new InMemoryPasswordResetRepository();
  const sent: PasswordResetMessage[] = [];

  repo.accounts.push(
    { id: 'm1', email: 'member@example.com', role: 'user', passwordHash: bcrypt.hashSync('Old-password-1', 4), sessionVersion: 0 },
    { id: 'a1', email: 'admin@example.com', role: 'admin', passwordHash: bcrypt.hashSync('Old-password-1', 4), sessionVersion: 0 },
  );

  const moduleRef = await Test.createTestingModule({
    controllers: [MemberPasswordResetController, AdminPasswordResetController],
    providers: [
      PasswordResetService,
      { provide: APP_FILTER, useClass: ApiExceptionFilter },
      { provide: PASSWORD_RESET_REPOSITORY, useValue: repo },
      { provide: PASSWORD_RESET_CONFIG, useValue: CONFIG },
      { provide: PASSWORD_RESET_CLOCK, useValue: () => new Date() },
      { provide: PASSWORD_RESET_EXPOSE_CODE, useValue: true },
      {
        provide: PASSWORD_RESET_SENDER,
        useValue: options.sender ? { send: async (m: PasswordResetMessage) => void sent.push(m) } : null,
      },
    ],
  }).compile();

  const app: INestApplication = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalInterceptors(new RequestIdInterceptor());
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  await app.init();

  return { app, repo, sent };
}

describe('Password reset (HTTP contract)', () => {
  describe('with a sender (development)', () => {
    let app: INestApplication;
    let sent: PasswordResetMessage[];

    beforeEach(async () => {
      ({ app, sent } = await buildApp({ sender: true }));
    });

    afterEach(async () => {
      await app.close();
    });

    it.each(['/api/v1/auth/forgot-password', '/api/v1/admin/auth/forgot-password'])(
      '%s answers 202 and rejects a malformed email or unknown keys with 400',
      async (path) => {
        const ok = await request(app.getHttpServer()).post(path).send({ email: 'x@example.com' });
        const malformed = await request(app.getHttpServer()).post(path).send({ email: 'nope' });
        const extra = await request(app.getHttpServer())
          .post(path)
          .send({ email: 'x@example.com', role: 'admin' });

        expect(ok.status).toBe(202);
        expect(malformed.status).toBe(400);
        expect(extra.status).toBe(400);
        expect(extra.body.code).toBe('VALIDATION_ERROR');
      },
    );

    it('answers the same body for existing, unknown and other-role emails, with the code only for the real one', async () => {
      const post = (email: string) =>
        request(app.getHttpServer()).post('/api/v1/auth/forgot-password').send({ email });
      const existing = await post('member@example.com');
      const unknown = await post('nobody@example.com');
      const otherRole = await post('admin@example.com');

      expect(existing.status).toBe(202);
      expect(unknown.status).toBe(202);
      expect(otherRole.status).toBe(202);
      expect(unknown.body).toEqual({ message: expect.any(String) });
      expect(otherRole.body).toEqual(unknown.body);
      expect(existing.body).toEqual({ message: unknown.body.message, resetCode: sent[0].code });
    });

    it('resets through the member endpoint and reports field-level issues without echoing values', async () => {
      const forgot = await request(app.getHttpServer())
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'member@example.com' });
      const short = await request(app.getHttpServer())
        .post('/api/v1/auth/reset-password')
        .send({ email: 'member@example.com', code: forgot.body.resetCode, newPassword: 'short' });
      const unknownKey = await request(app.getHttpServer())
        .post('/api/v1/auth/reset-password')
        .send({ email: 'member@example.com', code: forgot.body.resetCode, newPassword: 'New-password-2', extra: 1 });
      const ok = await request(app.getHttpServer())
        .post('/api/v1/auth/reset-password')
        .send({ email: 'member@example.com', code: forgot.body.resetCode, newPassword: 'New-password-2' });
      const reuse = await request(app.getHttpServer())
        .post('/api/v1/auth/reset-password')
        .send({ email: 'member@example.com', code: forgot.body.resetCode, newPassword: 'Third-password-3' });

      expect(short.status).toBe(400);
      expect(short.body.details.issues.join(' ')).toContain('newPassword');
      expect(JSON.stringify(short.body)).not.toContain('short"');
      expect(unknownKey.status).toBe(400);
      expect(ok.status).toBe(200);
      expect(reuse.status).toBe(400);
      expect(reuse.body.code).toBe('INVALID_RESET_CODE');
      expect(JSON.stringify(reuse.body)).not.toContain(forgot.body.resetCode);
    });

    it('returns 429 RATE_LIMITED with Retry-After on the sixth request', async () => {
      let last = await request(app.getHttpServer())
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'member@example.com' });

      for (let i = 0; i < 5; i += 1) {
        last = await request(app.getHttpServer())
          .post('/api/v1/auth/forgot-password')
          .send({ email: 'member@example.com' });
      }

      expect(last.status).toBe(429);
      expect(last.body.code).toBe('RATE_LIMITED');
      expect(last.headers['retry-after']).toMatch(/^\d+$/);
    });

    it('returns PASSWORD_UNCHANGED for the current password', async () => {
      const forgot = await request(app.getHttpServer())
        .post('/api/v1/admin/auth/forgot-password')
        .send({ email: 'admin@example.com' });
      const res = await request(app.getHttpServer())
        .post('/api/v1/admin/auth/reset-password')
        .send({ email: 'admin@example.com', code: forgot.body.resetCode, newPassword: 'Old-password-1' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('PASSWORD_UNCHANGED');
    });
  });

  describe('without a sender (staging or production)', () => {
    it('fails closed with identical 503 bodies on all four endpoints and stores nothing', async () => {
      const { app, repo } = await buildApp({ sender: false });
      const bodies: unknown[] = [];

      for (const path of ['/api/v1/auth/forgot-password', '/api/v1/admin/auth/forgot-password']) {
        for (const email of ['member@example.com', 'nobody@example.com', 'admin@example.com']) {
          const res = await request(app.getHttpServer()).post(path).send({ email });
          expect(res.status).toBe(503);
          expect(res.body.code).toBe('PASSWORD_RESET_UNAVAILABLE');
          bodies.push({ ...res.body, requestId: undefined });
        }
      }

      for (const path of ['/api/v1/auth/reset-password', '/api/v1/admin/auth/reset-password']) {
        const res = await request(app.getHttpServer())
          .post(path)
          .send({ email: 'member@example.com', code: '123456', newPassword: 'New-password-2' });
        expect(res.status).toBe(503);
        bodies.push({ ...res.body, requestId: undefined });
      }

      expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
      expect(repo.codes).toHaveLength(0);
      expect(repo.requests).toHaveLength(0);
      await app.close();
    });
  });
});
