import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { PostgresAccountRepository } from '../account/postgres-account.repository';
import { PostgresInterestsRepository } from '../interests/postgres-interests.repository';
import { MailDeliveryError, type MailMessage } from '../mail/mail.types';
import type { NotificationCode } from './notification-catalogue';
import { renderTemplate } from './notification-delivery';
import { NotificationDeliveryWorker } from './notification-delivery.worker';
import { notificationEvents, type EmitInput } from './notification-events';
import { NotificationsService } from './notifications.service';
import { TRACKED_PROFILE_FIELDS } from './notifications.types';
import { PostgresNotificationsRepository } from './postgres-notifications.repository';

/** Real database prepared by `npm run test:env`. */
const TEST_DATABASE_URL =
  'postgresql://postgres:postgres@localhost:5428/dhobi_matrimony_test';
const pool = new Pool({ connectionString: TEST_DATABASE_URL });
const db = {
  query: (sql: string, params?: any[]) => pool.query(sql, params),
  transaction: async (callback: (client: any) => Promise<any>) => {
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

// 13:30 in Asia/Kolkata: outside the default quiet hours.
let now = new Date('2026-12-06T08:00:00Z');
const clock = () => now;
const repository = new PostgresNotificationsRepository(db as any);
const service = new NotificationsService(repository, clock);
const interests = new PostgresInterestsRepository(db as any, service);
const accounts = new PostgresAccountRepository(db as any, service);

const tag = randomBytes(4).toString('hex');
const tagDigits = String(parseInt(randomBytes(4).toString('hex'), 16) % 1e9).padStart(9, '0');
const seeded: string[] = [];

/** Distinct values the payload scan looks for in every rendered notification. */
const SUBJECT = {
  name: 'Ishaan Vadodariya',
  dateOfBirth: '1991-07-15',
  heightCm: '173',
  religion: 'Jainism',
  caste: 'Dhobi',
  subcaste: 'Rajak',
  country: 'India',
  state: 'Gujarat',
  city: 'Vadodara',
  education: 'B.Arch',
  occupation: 'Architect',
  annualIncomeRange: '10-15 LPA',
  idNumber: 'ABCDE1234F',
};

async function seed(name = `Member${seeded.length + 1} Surname`) {
  const unique = `${tag}${seeded.length + 1}`;
  const mobile = `9${tagDigits}${String(seeded.length + 1).padStart(3, '0')}`.slice(0, 13);
  const email = `notif-${unique}@itest.example`;
  const user = await pool.query(
    `INSERT INTO "Users" ("name", "email", "passwordHash", "mobile", "mobileVerified",
                          "gender", "accountStatus", "profileReviewStatus")
     VALUES ($1, $2, 'x', $3, true, 'male', 'active', 'approved') RETURNING "id"`,
    [name, email, mobile],
  );
  const userId: string = user.rows[0].id;
  const profile = await pool.query(
    `INSERT INTO "Profiles" ("userId", "profileUid") VALUES ($1, $2)
     RETURNING "id", "profileRef"`,
    [userId, `NT${unique}`.slice(0, 15)],
  );
  const profileId: string = profile.rows[0].id;

  await pool.query(
    `INSERT INTO "ProfilePersonal" ("profileId", "dateOfBirth", "heightCm") VALUES ($1, $2, $3)`,
    [profileId, SUBJECT.dateOfBirth, Number(SUBJECT.heightCm)],
  );
  await pool.query(
    `INSERT INTO "ProfileReligious" ("profileId", "religion", "caste", "subcaste")
     VALUES ($1, $2, $3, $4)`,
    [profileId, SUBJECT.religion, SUBJECT.caste, SUBJECT.subcaste],
  );
  await pool.query(
    `INSERT INTO "ProfileLocations" ("profileId", "country", "state", "city")
     VALUES ($1, $2, $3, $4)`,
    [profileId, SUBJECT.country, SUBJECT.state, SUBJECT.city],
  );
  await pool.query(
    `INSERT INTO "ProfileProfessional" ("profileId", "education", "occupation", "annualIncomeRange")
     VALUES ($1, $2, $3, $4)`,
    [profileId, SUBJECT.education, SUBJECT.occupation, SUBJECT.annualIncomeRange],
  );
  seeded.push(userId);

  return { userId, profileId, profileRef: profile.rows[0].profileRef as string, email, mobile };
}

async function notifications(userId: string, code?: string) {
  const result = await pool.query(
    `SELECT "id", "code", "title", "body", "data", "inApp" FROM "Notifications"
     WHERE "userId" = $1 ${code ? 'AND "code" = $2' : ''} ORDER BY "createdAt", "id"`,
    code ? [userId, code] : [userId],
  );

  return result.rows;
}

async function deliveries(notificationId: string) {
  const result = await pool.query(
    `SELECT "id", "channel", "status", "attempts", "nextAttemptAt", "lastError", "sentAt"
     FROM "NotificationDeliveries" WHERE "notificationId" = $1`,
    [notificationId],
  );

  return result.rows;
}

const send = (senderId: string, receiverId: string) =>
  interests.send({ senderId, receiverId, now }, () => undefined);

const answer = (interestId: string, actorId: string, to: 'accepted' | 'declined') =>
  interests.transition(
    { interestId, actorId, action: to === 'accepted' ? 'accept' : 'decline', now },
    () => ({ to, changed: true }),
  );

function mailbox(fail: (message: MailMessage) => Error | null = () => null) {
  const sent: MailMessage[] = [];

  return {
    sent,
    sender: {
      send: async (message: MailMessage) => {
        const error = fail(message);

        if (error) {
          throw error;
        }
        sent.push(message);
      },
    },
  };
}

/** Rows in the year 2000 are due only for a clock in 2000, so other suites' rows never interfere. */
const EPOCH = new Date('2000-01-01T00:00:00Z');

async function queueEpochDeliveries(count: number): Promise<string[]> {
  // Rows an earlier test left in the 2000 window must not be claimed again.
  await pool.query(
    `UPDATE "NotificationDeliveries" SET "status" = 'dead'
     WHERE "nextAttemptAt" < '2001-01-01' AND "status" IN ('queued', 'failed')`,
  );
  const recipient = await seed();
  const ids: string[] = [];

  for (let index = 0; index < count; index += 1) {
    const stored = await service.emit({
      code: 'interest.received',
      recipientId: recipient.userId,
      data: { url: '/app/interests?tab=received', interestId: `epoch-${tag}-${index}` },
      idempotencyKey: `epoch:${tag}:${index}:${Math.random()}`,
    });
    const updated = await pool.query(
      `UPDATE "NotificationDeliveries" SET "nextAttemptAt" = $2
       WHERE "notificationId" = $1 RETURNING "id"`,
      [stored.id, EPOCH],
    );
    ids.push(updated.rows[0].id);
  }

  return ids;
}

beforeAll(async () => {
  await pool.query(
    `DELETE FROM "NotificationDeliveries" WHERE "nextAttemptAt" < '2001-01-01'`,
  );
});

beforeEach(() => {
  now = new Date('2026-12-06T08:00:00Z');
});

afterAll(async () => {
  await pool.query(`DELETE FROM "Interests" WHERE "senderId" = ANY($1) OR "receiverId" = ANY($1)`, [
    seeded,
  ]);
  await pool.query(`DELETE FROM "Notifications" WHERE "userId" = ANY($1)`, [seeded]);
  await pool.end();
});

describe('AC1 wired events and idempotency', () => {
  it('interest send, accept and decline notify the right members exactly once', async () => {
    const a = await seed();
    const b = await seed();
    const c = await seed();

    const sent = await send(a.userId, b.userId);
    if (sent.kind !== 'created') throw new Error('interest not created');
    expect(await notifications(b.userId, 'interest.received')).toHaveLength(1);
    expect(await notifications(a.userId)).toHaveLength(0);

    await answer(sent.interest.id, b.userId, 'accepted');
    expect(await notifications(a.userId, 'interest.accepted')).toHaveLength(1);
    expect(await notifications(a.userId, 'match.mutual')).toHaveLength(1);
    expect(await notifications(b.userId, 'match.mutual')).toHaveLength(1);

    const second = await send(c.userId, b.userId);
    if (second.kind !== 'created') throw new Error('interest not created');
    await answer(second.interest.id, b.userId, 'declined');
    expect(await notifications(c.userId, 'interest.declined')).toHaveLength(1);
    expect(await notifications(b.userId, 'interest.received')).toHaveLength(2);

    // The same domain event again is a no-op.
    const again = await service.emit(
      notificationEvents.interestReceived(b.userId, sent.interest.id),
    );
    expect(again.created).toBe(false);
    expect(await notifications(b.userId, 'interest.received')).toHaveLength(2);
  });

  it('scheduling deletion notifies the member with the purge date', async () => {
    const member = await seed();

    await accounts.scheduleDeletion(
      member.userId,
      now,
      new Date('2027-01-05T08:00:00Z'),
      { ip: '203.0.113.9', userAgent: 'itest' },
    );

    const rows = await notifications(member.userId, 'account.deletion_scheduled');
    expect(rows).toHaveLength(1);
    expect(rows[0].body).toContain('2027-01-05');
    expect(rows[0].data.url).toBe('/app/settings');
  });

  it('a profile change notifies each interest counterpart through emit', async () => {
    const subject = await seed();
    const other = await seed();

    await send(other.userId, subject.userId);
    await service.trackProfileChanges(subject.userId, async () => {
      await pool.query(`UPDATE "ProfileLocations" SET "city" = 'Surat' WHERE "profileId" = $1`, [
        subject.profileId,
      ]);
    });

    const rows = await notifications(other.userId, 'profile.updated');
    expect(rows).toHaveLength(1);
    expect(rows[0].body).toBe('Updated: city.');
    expect(rows[0].data.url).toBe(`/app/profile/${subject.profileRef}`);
  });

  it('two connections emitting the same key concurrently leave one row', async () => {
    const member = await seed();
    const event = notificationEvents.interestReceived(member.userId, `race-${tag}`);
    const first: PoolClient = await pool.connect();
    const second: PoolClient = await pool.connect();

    try {
      await first.query('BEGIN');
      await second.query('BEGIN');
      const one = await service.emit(event, first);
      // Blocks on the unique index until the first transaction commits.
      const pending = service.emit(event, second);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await first.query('COMMIT');
      const two = await pending;
      await second.query('COMMIT');

      expect(one.created).toBe(true);
      expect(two).toEqual({ id: one.id, created: false });
      expect(await notifications(member.userId, 'interest.received')).toHaveLength(1);
      expect(await deliveries(one.id)).toHaveLength(1);
    } finally {
      first.release();
      second.release();
    }
  });
});

describe('AC2 email failures never undo the domain action', () => {
  it('a failed queue insert keeps the interest and the in-app row', async () => {
    class BrokenQueue extends PostgresNotificationsRepository {
      async queueDelivery(client: any, delivery: any) {
        // A real constraint violation inside the savepoint.
        await super.queueDelivery(client, { ...delivery, channel: 'fax' });
      }
    }
    const broken = new PostgresInterestsRepository(
      db as any,
      new NotificationsService(new BrokenQueue(db as any), clock),
    );
    const a = await seed();
    const b = await seed();

    const sent = await broken.send({ senderId: a.userId, receiverId: b.userId, now }, () => undefined);

    expect(sent.kind).toBe('created');
    const stored = await pool.query(`SELECT count(*)::int AS n FROM "Interests" WHERE "senderId" = $1`, [
      a.userId,
    ]);
    expect(stored.rows[0].n).toBe(1);
    const rows = await notifications(b.userId, 'interest.received');
    expect(rows).toHaveLength(1);
    expect(await deliveries(rows[0].id)).toHaveLength(0);
  });

  it('a failed send records the failure on the delivery row only', async () => {
    const [id] = await queueEpochDeliveries(1);
    const box = mailbox(() => new MailDeliveryError('refused', 422));
    const worker = new NotificationDeliveryWorker(repository, box.sender, () => EPOCH, '');

    await worker.runOnce();

    const row = await pool.query(
      `SELECT d."status", d."lastError", n."id" AS "notificationId"
       FROM "NotificationDeliveries" d JOIN "Notifications" n ON n."id" = d."notificationId"
       WHERE d."id" = $1`,
      [id],
    );
    expect(row.rows[0]).toMatchObject({ status: 'failed', lastError: 'MAIL_REFUSED_422' });
  });
});

describe('AC3 delivery worker', () => {
  it('never claims a row another worker holds (SKIP LOCKED) and two workers send each row once', async () => {
    const ids = await queueEpochDeliveries(6);
    const holder: PoolClient = await pool.connect();

    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT "id" FROM "NotificationDeliveries" WHERE "id" = ANY($1) FOR UPDATE`,
        [ids.slice(0, 2)],
      );

      const claimed = await repository.claimDue(EPOCH, new Date(EPOCH.getTime() + 60_000), 50);
      expect(claimed.map((row) => row.id).sort()).toEqual(ids.slice(2).sort());
      await holder.query('ROLLBACK');
    } finally {
      holder.release();
    }

    // The first claim leased four rows; reopen them, then race two workers.
    await pool.query(
      `UPDATE "NotificationDeliveries" SET "nextAttemptAt" = $2 WHERE "id" = ANY($1)`,
      [ids, EPOCH],
    );
    const box = mailbox();
    const one = new NotificationDeliveryWorker(repository, box.sender, () => EPOCH, '');
    const two = new NotificationDeliveryWorker(repository, box.sender, () => EPOCH, '');

    const results = await Promise.all([one.runOnce(), two.runOnce()]);

    expect(results[0].sent + results[1].sent).toBe(6);
    expect(box.sent).toHaveLength(6);
    const statuses = await pool.query(
      `SELECT "status", "attempts", "sentAt" FROM "NotificationDeliveries" WHERE "id" = ANY($1)`,
      [ids],
    );
    expect(statuses.rows.every((row) => row.status === 'sent' && row.attempts === 1 && row.sentAt)).toBe(
      true,
    );
  });

  it('retries a MailDeliveryError with backoff and marks the row dead after the fifth failure', async () => {
    const [id] = await queueEpochDeliveries(1);
    const box = mailbox(() => new MailDeliveryError('timeout', null));
    let at = EPOCH;
    const worker = new NotificationDeliveryWorker(repository, box.sender, () => at, '');
    const expectedDelays = [60_000, 120_000, 240_000, 480_000];

    for (const [index, delay] of expectedDelays.entries()) {
      await worker.runOnce();
      const row = (await pool.query(`SELECT * FROM "NotificationDeliveries" WHERE "id" = $1`, [id]))
        .rows[0];

      expect(row.status).toBe('failed');
      expect(row.attempts).toBe(index + 1);
      expect(new Date(row.nextAttemptAt)).toEqual(new Date(at.getTime() + delay));
      expect(row.lastError).toBe('MAIL_UNREACHABLE');

      // Not due one millisecond early.
      at = new Date(at.getTime() + delay - 1);
      expect(await repository.claimDue(at, at, 50)).toHaveLength(0);
      at = new Date(at.getTime() + 1);
    }

    await worker.runOnce();
    const dead = (await pool.query(`SELECT * FROM "NotificationDeliveries" WHERE "id" = $1`, [id]))
      .rows[0];
    expect(dead).toMatchObject({ status: 'dead', attempts: 5 });
    expect(await repository.claimDue(new Date('2001-01-01'), new Date('2001-01-01'), 50)).toEqual(
      [],
    );
  });

  it('marks a successful send as sent with the absolute deep link', async () => {
    const [id] = await queueEpochDeliveries(1);
    const box = mailbox();
    const worker = new NotificationDeliveryWorker(
      repository,
      box.sender,
      () => EPOCH,
      'https://app.example.com',
    );

    await expect(worker.runOnce()).resolves.toEqual({ sent: 1, failed: 0, dead: 0 });

    const row = (await pool.query(`SELECT * FROM "NotificationDeliveries" WHERE "id" = $1`, [id]))
      .rows[0];
    expect(row).toMatchObject({ status: 'sent', attempts: 1, lastError: null });
    expect(box.sent[0].text).toContain('https://app.example.com/app/interests?tab=received');
  });
});

describe('AC4 preferences', () => {
  it('an opted-out channel gets no delivery row; mandatory codes ignore opt-outs', async () => {
    const member = await seed();

    await service.updatePreferences(member.userId, {
      preferences: [{ code: 'interest.received', channel: 'email', enabled: false }],
    });
    // PUT refuses this; a row written before a code became mandatory must still be ignored.
    await pool.query(
      `INSERT INTO "NotificationPreferences" ("userId", "code", "channel", "enabled")
       VALUES ($1, 'account.deletion_scheduled', 'email', false),
              ($1, 'account.deletion_scheduled', 'in_app', false)`,
      [member.userId],
    );

    const optedOut = await service.emit(notificationEvents.interestReceived(member.userId, `p-${tag}`));
    const mandatory = await service.emit(
      notificationEvents.deletionScheduled(member.userId, now, new Date('2027-01-05')),
    );

    expect(await deliveries(optedOut.id)).toHaveLength(0);
    expect(await deliveries(mandatory.id)).toHaveLength(1);
    const rows = await notifications(member.userId, 'account.deletion_scheduled');
    expect(rows[0].inApp).toBe(true);
  });

  it('reads and writes only the caller rows', async () => {
    const one = await seed();
    const two = await seed();

    await service.updatePreferences(one.userId, {
      preferences: [{ code: 'match.mutual', channel: 'email', enabled: false }],
      quietHours: { start: '23:00', end: '06:30', timeZone: 'Asia/Dubai' },
    });

    const mine = await service.preferences(one.userId);
    const theirs = await service.preferences(two.userId);
    const pick = (view: typeof mine) =>
      view.preferences.find((entry) => entry.code === 'match.mutual' && entry.channel === 'email');

    expect(pick(mine)?.enabled).toBe(false);
    expect(mine.quietHours).toEqual({ start: '23:00', end: '06:30', timeZone: 'Asia/Dubai' });
    expect(pick(theirs)?.enabled).toBe(true);
    expect(theirs.quietHours).toEqual({ start: '22:00', end: '08:00', timeZone: 'Asia/Kolkata' });
  });

  it('the account settings toggles read and write the in-app channel', async () => {
    const member = await seed();

    await accounts.updateSettings(member.userId, { notifications: { interestReceived: false } });

    const view = await service.preferences(member.userId);
    expect(
      view.preferences.find(
        (entry) => entry.code === 'interest.received' && entry.channel === 'in_app',
      )?.enabled,
    ).toBe(false);

    const stored = await service.emit(notificationEvents.interestReceived(member.userId, `s-${tag}`));
    expect((await notifications(member.userId))[0]).toMatchObject({ id: stored.id, inApp: false });
    expect(await repository.list(member.userId)).toHaveLength(0);
    expect(await repository.unreadCount(member.userId)).toBe(0);
  });
});

describe('AC5 quiet hours in the member time zone', () => {
  it('delays non-critical email to 08:00 IST across midnight; critical codes bypass', async () => {
    const member = await seed();
    now = new Date('2026-12-06T18:00:00Z'); // 23:30 IST

    const quiet = await service.emit(notificationEvents.interestReceived(member.userId, `q-${tag}`));
    const critical = await service.emit(notificationEvents.mutualMatch(member.userId, `q-${tag}`));

    expect(new Date((await deliveries(quiet.id))[0].nextAttemptAt)).toEqual(
      new Date('2026-12-07T02:30:00Z'),
    );
    expect(new Date((await deliveries(critical.id))[0].nextAttemptAt)).toEqual(now);
    // In-app is never delayed.
    expect(await notifications(member.userId, 'interest.received')).toHaveLength(1);
  });
});

describe('AC6 payload scan', () => {
  it('no template, rendered for a seeded member, contains their contact, ID or profile values', async () => {
    const subject = await seed(SUBJECT.name);
    const recipient = await seed();
    const snapshot = await repository.snapshot(subject.userId);
    if (!snapshot) throw new Error('no snapshot');

    const events: Record<string, EmitInput> = {
      'profile.submitted': notificationEvents.profileSubmitted(subject.userId, now),
      'profile.approved': notificationEvents.profileDecision('profile.approved', subject.userId, now),
      'profile.needs_changes': notificationEvents.profileDecision(
        'profile.needs_changes',
        subject.userId,
        now,
      ),
      'profile.rejected': notificationEvents.profileDecision('profile.rejected', subject.userId, now),
      'interest.received': notificationEvents.interestReceived(recipient.userId, `scan-${tag}`),
      'interest.accepted': notificationEvents.interestAnswered(
        'interest.accepted',
        recipient.userId,
        `scan-${tag}`,
      ),
      'interest.declined': notificationEvents.interestAnswered(
        'interest.declined',
        recipient.userId,
        `scan-${tag}`,
      ),
      'match.mutual': notificationEvents.mutualMatch(recipient.userId, `scan-${tag}`),
      'membership.renewed': notificationEvents.membershipActivated(recipient.userId, `ord-${tag}`, 'Prime', now),
      'membership.expiring': notificationEvents.membershipExpiring(recipient.userId, `mem-${tag}`, '3d', 'Prime', now),
      'payment.failed': notificationEvents.paymentFailed(recipient.userId, `pay-${tag}`),
      'membership.refunded': notificationEvents.refundIssued(recipient.userId, `rf-${tag}`, 'INR 499.00'),
      'support.reply': notificationEvents.supportReply(recipient.userId, `00000000-0000-4000-8000-${tag.padStart(12, '0').slice(-12)}`, `m-${tag}`, 'Charged twice'),
      'system.broadcast': notificationEvents.broadcast(recipient.userId, `b-${tag}`, 'Holiday hours', 'Support is closed on Diwali.'),
      'message.new': notificationEvents.newMessage(recipient.userId, `conv-${tag}`, `msg-${tag}`),
      'account.deletion_scheduled': notificationEvents.deletionScheduled(
        subject.userId,
        now,
        new Date('2027-01-05'),
      ),
      'profile.updated': notificationEvents.profileUpdated(
        recipient.userId,
        { profileRef: snapshot.profileRef, fields: [...TRACKED_PROFILE_FIELDS] },
        now,
      ),
    };
    const forbidden = [
      subject.email,
      subject.mobile,
      SUBJECT.idNumber,
      ...SUBJECT.name.split(' '),
      ...Object.values(snapshot.values).filter((value): value is string => value !== null),
    ];
    const templates = await pool.query(
      `SELECT "code", "title", "body", "emailSubject", "emailText" FROM "NotificationTemplates"`,
    );

    expect(templates.rows.length).toBeGreaterThanOrEqual(10);
    expect(forbidden).toEqual(expect.arrayContaining(['Vadodara', '1991-07-15', 'Architect']));

    for (const template of templates.rows) {
      const event = events[template.code as NotificationCode];
      expect({ code: template.code, wired: Boolean(event) }).toEqual({
        code: template.code,
        wired: true,
      });

      const values = { ...event.data, link: `https://app.example.com${event.data.url}` };
      const stored = await service.emit(event);
      const row = (
        await pool.query(`SELECT "title", "body", "data" FROM "Notifications" WHERE "id" = $1`, [
          stored.id,
        ])
      ).rows[0];
      const output = [
        renderTemplate(template.emailSubject, values),
        renderTemplate(template.emailText, values),
        JSON.stringify(row),
      ].join('\n');

      for (const value of forbidden) {
        expect({ code: template.code, leaked: output.includes(value) ? value : null }).toEqual({
          code: template.code,
          leaked: null,
        });
      }
      expect(event.data.url.startsWith('/app')).toBe(true);
    }
  });
});

describe('AC7 migration', () => {
  const text = readFileSync(
    join(__dirname, '../../migrations/1789661600000_notification-pipeline.sql'),
    'utf8',
  );
  const [upPart, downPart] = text.split('-- Down Migration');
  const UP = upPart.replace('-- Up Migration', '');

  it('reverts and reapplies, preserving the phase 1 toggles both ways', async () => {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      await client.query(downPart);

      const user = await client.query(
        `INSERT INTO "Users" ("name", "email", "passwordHash", "mobile", "notificationPrefs")
         VALUES ('Migration Member', $1, 'x', $2,
                 '{"interestReceived":false,"interestAccepted":true,"profileApproved":true,"newMessage":false,"profileViewed":true}')
         RETURNING "id"`,
        [`mig-${tag}@itest.example`, `8${tagDigits}999`],
      );
      const userId = user.rows[0].id;

      await client.query(UP);

      const prefs = await client.query(
        `SELECT "code", "channel", "enabled" FROM "NotificationPreferences"
         WHERE "userId" = $1 ORDER BY "code"`,
        [userId],
      );
      expect(prefs.rows).toEqual([
        { code: 'interest.accepted', channel: 'in_app', enabled: true },
        { code: 'interest.received', channel: 'in_app', enabled: false },
        { code: 'message.new', channel: 'in_app', enabled: false },
        { code: 'profile.approved', channel: 'in_app', enabled: true },
        { code: 'profile.viewed', channel: 'in_app', enabled: true },
      ]);

      await client.query(downPart);
      const restored = await client.query(`SELECT "notificationPrefs" FROM "Users" WHERE "id" = $1`, [
        userId,
      ]);
      expect(restored.rows[0].notificationPrefs).toMatchObject({
        interestReceived: false,
        newMessage: false,
        profileViewed: true,
      });

      await client.query(UP);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('indexes every new foreign key column', async () => {
    const result = await pool.query(
      `SELECT c.relname AS "table", a.attname AS "column"
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
       WHERE k.contype = 'f'
         AND c.relname IN ('NotificationPreferences', 'NotificationDeliveries')
         AND NOT EXISTS (
           SELECT 1 FROM pg_index i
           WHERE i.indrelid = k.conrelid AND i.indkey[0] = k.conkey[1]
         )`,
    );

    expect(result.rows).toEqual([]);
  });
});
