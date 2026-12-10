import { createHash, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { PostgresPurgeRepository } from '../account/postgres-purge.repository';
import { FakeStorageProvider } from '../storage/fake-storage.provider';
import { JanampatriService } from './janampatri.service';

/**
 * Real test database and the in-memory object store, so the whole upload runs with real bytes:
 * ticket, PUT to the signed URL, checks on the stored object, and the swap into "janampatriKey".
 */
const pool = new Pool({ connectionString: 'postgresql://postgres:postgres@localhost:5428/dhobi_matrimony_test' });
const db = {
  query: (sql: string, params?: unknown[]) => pool.query(sql, params),
  transaction: async (callback: (client: unknown) => Promise<unknown>) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },
};

const storage = new FakeStorageProvider();
const removed: string[] = [];
const watchedStorage = Object.assign(Object.create(storage), {
  remove: async (key: string) => {
    removed.push(key);
    await storage.remove(key);
  },
});
const entitlements = { assert: async () => undefined, can: async () => true };
const service = new JanampatriService(db as never, watchedStorage, entitlements as never);

const tag = randomBytes(4).toString('hex');
const digits = String(parseInt(randomBytes(4).toString('hex'), 16) % 1e9).padStart(9, '0');
let sequence = 0;
const seeded: string[] = [];

async function seedMember(withProfile = true): Promise<{ sub: string }> {
  sequence += 1;
  const user = await pool.query(
    `INSERT INTO "Users" ("name", "email", "passwordHash", "mobile", "mobileVerified", "gender", "accountStatus", "profileReviewStatus")
     VALUES ('Jp Member', $1, 'x', $2, true, 'male', 'active', 'approved') RETURNING "id"`,
    [`jp-${tag}${sequence}@itest.example`, `8${digits.slice(0, 7)}${String(sequence).padStart(2, "0")}`],
  );
  const userId = user.rows[0].id as string;
  seeded.push(userId);
  if (withProfile) {
    const profile = await pool.query(`INSERT INTO "Profiles" ("userId", "profileUid") VALUES ($1, $2) RETURNING "id"`, [userId, `JP${tag}${sequence}`.slice(0, 15)]);
    await pool.query(`INSERT INTO "ProfilePersonal" ("profileId", "dateOfBirth") VALUES ($1, '1992-03-04')`, [profile.rows[0].id]);
  }
  return { sub: userId };
}

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(400)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(300)]);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function upload(user: { sub: string }, bytes: Buffer, contentType: string, declaredSize = bytes.length) {
  const ticket = await service.requestUpload(user as never, { contentType, sizeBytes: declaredSize });
  expect(storage.putViaUrl(ticket.uploadUrl, bytes)).toBe(200);
  return ticket;
}

async function row(userId: string) {
  return (
    await pool.query(
      `SELECT ho.* FROM "ProfileHoroscope" ho JOIN "Profiles" p ON p."id" = ho."profileId" WHERE p."userId" = $1`,
      [userId],
    )
  ).rows[0];
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'none';
  } catch (error) {
    const e = error as { getResponse?: () => { error?: { code?: string } }; code?: string; message?: string };
    return e.getResponse?.()?.error?.code ?? e.code ?? e.message ?? 'OTHER';
  }
}

afterAll(async () => {
  await pool.query(`DELETE FROM "AdminAuditLog" WHERE "adminId" = ANY($1::uuid[]) OR "targetId" = ANY($1::uuid[])`, [seeded]);
  await pool.query(`DELETE FROM "Users" WHERE "id" = ANY($1::uuid[])`, [seeded]);
  await pool.end();
});

describe('janampatri upload', () => {
  it('stores a PDF under the member\'s horoscope prefix and marks the source as uploaded', async () => {
    const member = await seedMember();
    const ticket = await upload(member, PDF, 'application/pdf');
    expect(ticket.method).toBe('PUT');
    expect(ticket.headers).toEqual({ 'Content-Type': 'application/pdf' });

    await service.completeUpload(member as never, sha(PDF).toUpperCase());
    const stored = await row(member.sub);
    expect(stored.janampatriKey).toMatch(new RegExp(`^horoscope/${member.sub}/[0-9a-f-]{36}$`));
    expect(stored.janampatriContentType).toBe('application/pdf');
    expect(stored.janampatriUploadedAt).toBeInstanceOf(Date);
    expect(stored.source).toBe('uploaded');
    expect(stored.janampatriPendingKey).toBeNull();

    const link = await service.ownLink(member as never);
    expect(link.contentType).toBe('application/pdf');
    expect(storage.getViaUrl(link.url).body?.equals(PDF)).toBe(true);
  });

  it('refuses a declared type or size it does not accept, before any URL is given', async () => {
    const member = await seedMember();
    expect(await codeOf(service.requestUpload(member as never, { contentType: 'image/webp', sizeBytes: 100 }))).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(await codeOf(service.requestUpload(member as never, { contentType: 'application/pdf', sizeBytes: 10 * 1024 * 1024 + 1 }))).toBe('FILE_TOO_LARGE');
    expect(await row(member.sub)).toBeUndefined();
  });

  it('needs a profile first', async () => {
    const member = await seedMember(false);
    expect(await codeOf(service.requestUpload(member as never, { contentType: 'application/pdf', sizeBytes: 100 }))).toBe('PROFILE_INCOMPLETE');
  });

  it('rejects bytes that are not what was declared, and throws the object away', async () => {
    const member = await seedMember();
    await upload(member, PNG, 'application/pdf');
    const pendingKey = (await row(member.sub)).janampatriPendingKey as string;
    expect(await codeOf(service.completeUpload(member as never, sha(PNG)))).toBe('FILE_CONTENT_MISMATCH');
    expect(await storage.inspect(pendingKey, 10)).toBeNull();
    expect((await row(member.sub)).janampatriPendingKey).toBeNull();
    expect((await row(member.sub)).janampatriKey).toBeNull();
  });

  it('rejects a wrong checksum and a wrong size', async () => {
    const member = await seedMember();
    await upload(member, PDF, 'application/pdf');
    expect(await codeOf(service.completeUpload(member as never, 'a'.repeat(64)))).toBe('CHECKSUM_MISMATCH');
    await upload(member, PDF, 'application/pdf', PDF.length + 5);
    expect(await codeOf(service.completeUpload(member as never, sha(PDF)))).toBe('SIZE_MISMATCH');
  });

  it('keeps the ticket when nothing has arrived yet, so the PUT can be retried', async () => {
    const member = await seedMember();
    const ticket = await service.requestUpload(member as never, { contentType: 'image/png', sizeBytes: PNG.length });
    expect(await codeOf(service.completeUpload(member as never, sha(PNG)))).toBe('UPLOAD_NOT_FOUND');
    expect(storage.putViaUrl(ticket.uploadUrl, PNG)).toBe(200);
    await service.completeUpload(member as never, sha(PNG));
    expect((await row(member.sub)).janampatriContentType).toBe('image/png');
  });

  it('a new ticket abandons the unfinished one, and a new upload replaces and removes the old file', async () => {
    const member = await seedMember();
    await upload(member, PDF, 'application/pdf');
    await service.completeUpload(member as never, sha(PDF));
    const first = (await row(member.sub)).janampatriKey as string;

    await service.requestUpload(member as never, { contentType: 'image/png', sizeBytes: PNG.length });
    const abandoned = (await row(member.sub)).janampatriPendingKey as string;
    await upload(member, PNG, 'image/png');
    expect(removed).toContain(abandoned);

    await service.completeUpload(member as never, sha(PNG));
    const second = await row(member.sub);
    expect(second.janampatriKey).not.toBe(first);
    expect(second.janampatriContentType).toBe('image/png');
    expect(removed).toContain(first);
    expect(await storage.inspect(first, 10)).toBeNull();
  });

  it('removing clears the file and falls back to the manual source when codes are entered', async () => {
    const member = await seedMember();
    await upload(member, PDF, 'application/pdf');
    await service.completeUpload(member as never, sha(PDF));
    await pool.query(
      `UPDATE "ProfileHoroscope" ho SET "rashi" = 'mesha' FROM "Profiles" p WHERE p."id" = ho."profileId" AND p."userId" = $1`,
      [member.sub],
    );
    const key = (await row(member.sub)).janampatriKey as string;

    await service.remove(member as never);
    const after = await row(member.sub);
    expect(after.janampatriKey).toBeNull();
    expect(after.janampatriContentType).toBeNull();
    expect(after.source).toBe('manual');
    expect(await storage.inspect(key, 10)).toBeNull();
    expect(await codeOf(service.ownLink(member as never))).toBe('JANAMPATRI_NOT_FOUND');
    await service.remove(member as never);
  });

  it('the account purge finds the janampatri and any unfinished upload', async () => {
    const member = await seedMember();
    await upload(member, PDF, 'application/pdf');
    await service.completeUpload(member as never, sha(PDF));
    await service.requestUpload(member as never, { contentType: 'image/png', sizeBytes: 10 });
    const r = await row(member.sub);
    const keys = await new PostgresPurgeRepository(db as never).findStorageKeys(member.sub);
    expect(keys.sort()).toEqual([r.janampatriKey, r.janampatriPendingKey].sort());
  });

  it('an admin opening is audited', async () => {
    const member = await seedMember();
    const admin = await seedMember(false);
    expect(await codeOf(service.adminLink(member.sub, admin.sub, { requestId: 'r', ip: null, userAgent: null }))).toBe('JANAMPATRI_NOT_FOUND');
    await upload(member, PDF, 'application/pdf');
    await service.completeUpload(member as never, sha(PDF));
    const link = await service.adminLink(member.sub, admin.sub, { requestId: `req-${tag}`, ip: '203.0.113.5', userAgent: 'itest' });
    expect(storage.getViaUrl(link.url).status).toBe(200);
    const audit = await pool.query(`SELECT "action", "targetId", "requestId" FROM "AdminAuditLog" WHERE "adminId" = $1`, [admin.sub]);
    expect(audit.rows).toEqual([{ action: 'VIEW_JANAMPATRI', targetId: member.sub, requestId: `req-${tag}` }]);
  });
});
