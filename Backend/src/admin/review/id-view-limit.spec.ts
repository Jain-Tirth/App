import { InMemoryReviewRepository } from './in-memory-review.repository';
import { AdminReviewService, type IdViewPolicy } from './review.service';
import type { ReviewSubject } from './review.types';
import type { ObjectStorage } from '../../storage/object-storage';
import { ApiException } from '../../common/api-error';

const NOW = new Date('2026-11-09T04:00:00.000Z');
const AUDIT = { requestId: 'r', ip: '10.0.0.1', userAgent: 'test' };

function subject(userId: string): ReviewSubject {
  return {
    userId,
    profileUid: `P-${userId}`,
    name: 'Member',
    gender: 'female',
    dateOfBirth: '1998-01-01',
    accountStatus: 'pending',
    profileReviewStatus: 'submitted',
    kycStatus: 'pending_review',
    documentType: 'aadhaar',
    idNumberLast4: '1234',
    photo: { storageKey: 'photo-key', contentType: 'image/jpeg' },
    idDocument: { storageKey: 'id-key', contentType: 'image/jpeg' },
    submittedAt: NOW,
  };
}

function build(perHour: number, now: () => Date = () => NOW) {
  const repository = new InMemoryReviewRepository();
  repository.addSubject(subject('u1'));
  const signals: string[] = [];
  const policy: IdViewPolicy = { perHour, onBeyondLimit: async () => void signals.push('admin.bulk_id_view') };
  const storage = { createReadUrl: async () => ({ url: 'https://files.test/id', expiresAt: new Date(NOW.getTime() + 300_000) }) } as unknown as ObjectStorage;
  const hours = { slaHours: 48, days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1080, timeZone: 'Asia/Kolkata' };
  const service = new AdminReviewService(repository, storage, now, hours, { male: 21, female: 18 }, policy);
  return { service, repository, signals };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof ApiException ? error.code : 'other';
  }
}

describe('SEC-17 bulk ID views', () => {
  it('lets an admin open ID documents freely up to the hourly limit, with no signal', async () => {
    const { service, repository, signals } = build(3);
    for (let i = 0; i < 3; i++) await service.openIdDocument('u1', 'admin-a', AUDIT);
    expect(repository.auditLog.filter((row) => row.action === 'VIEW_DOCUMENT')).toHaveLength(3);
    expect(signals).toEqual([]);
  });

  it('past the limit, refuses a view without a reason and records nothing', async () => {
    const { service, repository } = build(2);
    await service.openIdDocument('u1', 'admin-a', AUDIT);
    await service.openIdDocument('u1', 'admin-a', AUDIT);
    expect(await code(service.openIdDocument('u1', 'admin-a', AUDIT))).toBe('ID_VIEW_REASON_REQUIRED');
    expect(await code(service.openIdDocument('u1', 'admin-a', AUDIT, '  no '))).toBe('ID_VIEW_REASON_REQUIRED');
    expect(repository.auditLog.filter((row) => row.action === 'VIEW_DOCUMENT')).toHaveLength(2);
  });

  it('past the limit, a reason opens the document, is kept in the audit row and raises the signal', async () => {
    const { service, repository, signals } = build(1);
    await service.openIdDocument('u1', 'admin-a', AUDIT);
    const opened = await service.openIdDocument('u1', 'admin-a', AUDIT, '  Second look for a fraud report  ');
    expect(opened.url).toBe('https://files.test/id');
    expect(repository.auditLog.at(-1)?.notes).toBe('Second look for a fraud report');
    expect(signals).toEqual(['admin.bulk_id_view']);
  });

  it('counts per admin and per rolling hour', async () => {
    let clock = NOW;
    const { service, signals } = build(1, () => clock);
    await service.openIdDocument('u1', 'admin-a', AUDIT);
    await service.openIdDocument('u1', 'admin-b', AUDIT);
    expect(await code(service.openIdDocument('u1', 'admin-a', AUDIT))).toBe('ID_VIEW_REASON_REQUIRED');
    clock = new Date(NOW.getTime() + 61 * 60_000);
    expect(await code(service.openIdDocument('u1', 'admin-a', AUDIT))).toBe('resolved');
    expect(signals).toEqual([]);
  });
});
