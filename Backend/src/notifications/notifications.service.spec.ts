import { ApiException } from '../common/api-error';
import type { Channel, NotificationCode } from './notification-catalogue';
import { notificationEvents } from './notification-events';
import {
  NotificationsService,
  type NewNotification,
  type NotificationsRepository,
  type PreferenceInput,
} from './notifications.service';
import {
  changedFields,
  describeFields,
  TRACKED_PROFILE_FIELDS,
  type ProfileSnapshot,
} from './notifications.types';

const TX = { query: jest.fn() };
const TEMPLATE = {
  title: 'Title',
  body: 'Body',
  emailSubject: 'Subject',
  emailText: 'Text {link}',
};

function snapshot(
  overrides: Partial<ProfileSnapshot['values']> = {},
  reviewStatus = 'approved',
): ProfileSnapshot {
  const values = Object.fromEntries(
    TRACKED_PROFILE_FIELDS.map((field) => [field, null]),
  ) as ProfileSnapshot['values'];

  return {
    firstName: 'Asha',
    profileRef: 'a'.repeat(32),
    reviewStatus,
    values: { ...values, dateOfBirth: '1996-04-02', city: 'Pune', ...overrides },
  };
}

interface Options {
  snapshots?: Array<ProfileSnapshot | null>;
  choices?: Partial<Record<Channel, boolean>>;
  now?: string;
  failQueue?: boolean;
  template?: typeof TEMPLATE | null;
  recipientExists?: boolean;
  pushSubscriptions?: number;
  mobile?: string | null;
  channels?: { push: boolean; sms: boolean };
}

function harness(options: Options = {}) {
  const snapshots = [...(options.snapshots ?? [])];
  const rows: Array<NewNotification & { id: string }> = [];
  const deliveries: Array<{ notificationId: string; channel: Channel; nextAttemptAt: Date }> =
    [];
  const saved: { choices: readonly PreferenceInput[] | null } = { choices: null };
  const repository: NotificationsRepository = {
    inTransaction: jest.fn(async (client, work) => work(client ?? TX)),
    recipientSettings: jest.fn(async () =>
      options.recipientExists === false
        ? null
        : {
            quietHours: { start: '22:00', end: '08:00', timeZone: 'Asia/Kolkata' },
            choices: options.choices ?? {},
            pushSubscriptions: options.pushSubscriptions ?? 0,
            mobile: options.mobile === undefined ? '+919876543210' : options.mobile,
          },
    ),
    template: jest.fn(async (_client, code) => {
      if (options.template !== undefined) {
        return options.template;
      }
      return code === 'profile.updated' ? { ...TEMPLATE, body: 'Body {changed}' } : TEMPLATE;
    }),
    insertNotification: jest.fn(async (_client, notification) => {
      const existing = rows.find(
        (row) =>
          row.userId === notification.userId &&
          row.idempotencyKey === notification.idempotencyKey,
      );

      if (existing) {
        return { id: existing.id, created: false };
      }

      const id = `n-${rows.length + 1}`;
      rows.push({ ...notification, id });
      return { id, created: true };
    }),
    queueDelivery: jest.fn(async (_client, delivery) => {
      if (options.failQueue) {
        throw new Error('relation "NotificationDeliveries" is locked');
      }
      deliveries.push(delivery);
    }),
    snapshot: jest.fn(async () => snapshots.shift() ?? null),
    interestCounterparts: jest.fn(async () => ['user-2', 'user-3']),
    list: jest.fn(async () => []),
    unreadCount: jest.fn(async () => 3),
    markRead: jest.fn(async () => false),
    markAllRead: jest.fn(async () => 4),
    preferences: jest.fn(async () => ({
      choices: [{ code: 'interest.received', channel: 'email' as Channel, enabled: false }],
      quietHours: { start: '22:00', end: '08:00', timeZone: 'Asia/Kolkata' },
    })),
    savePreferences: jest.fn(async (_userId, choices) => {
      saved.choices = choices;
    }),
  };
  const now = new Date(options.now ?? '2026-12-06T08:00:00Z');
  const service = new NotificationsService(repository, () => now, options.channels);

  return { service, repository, rows, deliveries, saved };
}

describe('changedFields and describeFields', () => {
  it('lists only the tracked fields that differ', () => {
    expect(changedFields(snapshot(), snapshot({ dateOfBirth: '1995-04-02' }))).toEqual([
      'dateOfBirth',
    ]);
    expect(changedFields(snapshot(), snapshot())).toEqual([]);
  });

  it('joins labels into one readable phrase', () => {
    expect(describeFields(['dateOfBirth'])).toBe('Date of birth');
    expect(describeFields(['dateOfBirth', 'city'])).toBe('Date of birth and city');
    expect(describeFields(['dateOfBirth', 'city', 'education'])).toBe(
      'Date of birth, city and education',
    );
  });
});

describe('NotificationsService.emit', () => {
  // 08:00Z is 13:30 in Asia/Kolkata: outside quiet hours.
  it('writes one in-app row with the rendered template and queues email', async () => {
    const { service, rows, deliveries } = harness();

    const result = await service.emit(notificationEvents.interestReceived('user-2', 'i-1'));

    expect(result).toEqual({ id: 'n-1', created: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: 'user-2',
      code: 'interest.received',
      type: 'interestReceived',
      title: 'Title',
      inApp: true,
      idempotencyKey: 'interest.received:i-1',
      data: { url: '/app/interests?tab=received', interestId: 'i-1' },
    });
    expect(deliveries).toEqual([
      {
        notificationId: 'n-1',
        channel: 'email',
        nextAttemptAt: new Date('2026-12-06T08:00:00Z'),
        now: new Date('2026-12-06T08:00:00Z'),
      },
    ]);
  });

  it('uses the caller transaction when one is given', async () => {
    const { service, repository } = harness();
    const callerClient = { query: jest.fn() };

    await service.emit(notificationEvents.interestReceived('user-2', 'i-1'), callerClient);

    expect(repository.inTransaction).toHaveBeenCalledWith(callerClient, expect.any(Function));
    expect(repository.insertNotification).toHaveBeenCalledWith(
      callerClient,
      expect.anything(),
    );
  });

  it('is a no-op returning the first row when the idempotency key repeats', async () => {
    const { service, rows, deliveries } = harness();
    const event = notificationEvents.interestReceived('user-2', 'i-1');

    await service.emit(event);
    const again = await service.emit(event);

    expect(again).toEqual({ id: 'n-1', created: false });
    expect(rows).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
  });

  it('stores a null type for a code the phase 1 enum cannot name', async () => {
    const { service, rows } = harness();

    await service.emit(
      notificationEvents.profileDecision('profile.rejected', 'user-1', new Date()),
    );

    expect(rows[0]).toMatchObject({ code: 'profile.rejected', type: null });
  });

  it('queues no delivery for an opted-out channel', async () => {
    const { service, rows, deliveries } = harness({ choices: { email: false } });

    await service.emit(notificationEvents.interestReceived('user-2', 'i-1'));

    expect(rows).toHaveLength(1);
    expect(deliveries).toHaveLength(0);
  });

  it('hides the in-app row when the in-app channel is off, still queuing email', async () => {
    const { service, rows, deliveries } = harness({ choices: { in_app: false } });

    await service.emit(notificationEvents.interestReceived('user-2', 'i-1'));

    expect(rows[0].inApp).toBe(false);
    expect(deliveries).toHaveLength(1);
  });

  it('ignores opt-outs for a mandatory code', async () => {
    const { service, rows, deliveries } = harness({
      choices: { in_app: false, email: false },
    });

    await service.emit(
      notificationEvents.deletionScheduled(
        'user-1',
        new Date('2026-12-06T08:00:00Z'),
        new Date('2027-01-05T08:00:00Z'),
      ),
    );

    expect(rows[0].inApp).toBe(true);
    expect(deliveries).toHaveLength(1);
  });

  it('queues no email for a code without an email channel', async () => {
    const { service, deliveries } = harness();

    await service.emit(notificationEvents.interestAnswered('interest.declined', 'user-1', 'i-1'));

    expect(deliveries).toHaveLength(0);
  });

  // 18:00Z is 23:30 in Asia/Kolkata; quiet hours end at 08:00 IST = 02:30Z.
  it('delays non-critical email to the end of quiet hours, across midnight', async () => {
    const { service, rows, deliveries } = harness({ now: '2026-12-06T18:00:00Z' });

    await service.emit(notificationEvents.interestReceived('user-2', 'i-1'));

    expect(rows[0].createdAt).toEqual(new Date('2026-12-06T18:00:00Z'));
    expect(deliveries[0].nextAttemptAt).toEqual(new Date('2026-12-07T02:30:00Z'));
  });

  it('sends a critical code immediately inside quiet hours', async () => {
    const { service, deliveries } = harness({ now: '2026-12-06T18:00:00Z' });

    await service.emit(notificationEvents.mutualMatch('user-2', 'i-1'));

    expect(deliveries[0].nextAttemptAt).toEqual(new Date('2026-12-06T18:00:00Z'));
  });

  it('never fails the caller when the email cannot be queued (AC2)', async () => {
    const { service, rows } = harness({ failQueue: true });

    await expect(
      service.emit(notificationEvents.interestReceived('user-2', 'i-1')),
    ).resolves.toEqual({ id: 'n-1', created: true });
    expect(rows).toHaveLength(1);
  });

  it('fails loudly for a code with no template or an unknown recipient', async () => {
    await expect(
      harness({ template: null }).service.emit(
        notificationEvents.interestReceived('user-2', 'i-1'),
      ),
    ).rejects.toThrow('No en notification template for interest.received.');
    await expect(
      harness({ recipientExists: false }).service.emit(
        notificationEvents.interestReceived('user-2', 'i-1'),
      ),
    ).rejects.toThrow('Notification recipient user-2 does not exist.');
  });
});

describe('NotificationsService.emit on push and sms (story 3)', () => {
  const ON = { push: true, sms: true };
  const channels = (deliveries: Array<{ channel: Channel }>) => deliveries.map((d) => d.channel).sort();

  it('queues push when the member has a live subscription; no SMS then', async () => {
    const { service, deliveries } = harness({ channels: ON, pushSubscriptions: 1 });
    await service.emit(notificationEvents.mutualMatch('user-2', 'i-1'));
    expect(channels(deliveries)).toEqual(['email', 'push']);
  });

  it('a critical event without a push subscription goes straight to SMS', async () => {
    const { service, deliveries } = harness({ channels: ON, pushSubscriptions: 0 });
    await service.emit(notificationEvents.mutualMatch('user-2', 'i-1'));
    expect(channels(deliveries)).toEqual(['email', 'sms']);
  });

  it('a non-critical event never uses SMS', async () => {
    const { service, deliveries } = harness({ channels: ON, pushSubscriptions: 0 });
    await service.emit(notificationEvents.interestReceived('user-2', 'i-1'));
    expect(channels(deliveries)).toEqual(['email']);
  });

  it('respects push and sms opt-outs', async () => {
    const pushOff = harness({ channels: ON, pushSubscriptions: 2, choices: { push: false } });
    await pushOff.service.emit(notificationEvents.mutualMatch('user-2', 'i-1'));
    expect(channels(pushOff.deliveries)).toEqual(['email', 'sms']);
    const bothOff = harness({ channels: ON, pushSubscriptions: 2, choices: { push: false, sms: false } });
    await bothOff.service.emit(notificationEvents.mutualMatch('user-2', 'i-1'));
    expect(channels(bothOff.deliveries)).toEqual(['email']);
  });

  it('queues nothing on a channel whose sender is off, or SMS without a number', async () => {
    const off = harness({ channels: { push: false, sms: false }, pushSubscriptions: 3 });
    await off.service.emit(notificationEvents.mutualMatch('user-2', 'i-1'));
    expect(channels(off.deliveries)).toEqual(['email']);
    const noNumber = harness({ channels: ON, pushSubscriptions: 0, mobile: null });
    await noNumber.service.emit(notificationEvents.mutualMatch('user-2', 'i-1'));
    expect(channels(noNumber.deliveries)).toEqual(['email']);
  });

  it('sends critical push and SMS immediately inside quiet hours, non-critical push waits', async () => {
    const critical = harness({ channels: ON, pushSubscriptions: 1, now: '2026-12-06T18:00:00Z' });
    await critical.service.emit(notificationEvents.mutualMatch('user-2', 'i-1'));
    expect(critical.deliveries.every((d) => d.nextAttemptAt.toISOString() === '2026-12-06T18:00:00.000Z')).toBe(true);
    const normal = harness({ channels: ON, pushSubscriptions: 1, now: '2026-12-06T18:00:00Z' });
    await normal.service.emit(notificationEvents.interestReceived('user-2', 'i-1'));
    const push = normal.deliveries.find((d) => d.channel === 'push');
    expect(push?.nextAttemptAt.toISOString()).toBe('2026-12-07T02:30:00.000Z');
  });
});

describe('NotificationsService.trackProfileChanges', () => {
  it('emits profile.updated to each interest counterpart when a tracked field changes', async () => {
    const { service, rows } = harness({
      snapshots: [snapshot(), snapshot({ dateOfBirth: '1995-04-02' })],
    });

    const result = await service.trackProfileChanges('user-1', async () => 'saved');

    expect(result).toBe('saved');
    expect(rows.map((row) => row.userId)).toEqual(['user-2', 'user-3']);
    expect(rows[0]).toMatchObject({
      code: 'profile.updated',
      type: 'profileUpdated',
      body: 'Body date of birth',
      data: {
        url: `/app/profile/${'a'.repeat(32)}`,
        profileRef: 'a'.repeat(32),
        fields: ['dateOfBirth'],
        changed: 'date of birth',
      },
    });
  });

  it('never puts the old or new value or the name in the notification', async () => {
    const { service, rows } = harness({
      snapshots: [snapshot(), snapshot({ dateOfBirth: '1995-04-02' })],
    });

    await service.trackProfileChanges('user-1', async () => undefined);

    const text = JSON.stringify(rows);
    expect(text).not.toContain('1995-04-02');
    expect(text).not.toContain('1996-04-02');
    expect(text).not.toContain('Asha');
  });

  it('notifies no one when nothing tracked changed', async () => {
    const { service, repository } = harness({ snapshots: [snapshot(), snapshot()] });

    await service.trackProfileChanges('user-1', async () => undefined);

    expect(repository.insertNotification).not.toHaveBeenCalled();
  });

  it('notifies no one while the profile is not approved', async () => {
    const { service, repository } = harness({
      snapshots: [snapshot({}, 'draft'), snapshot({ city: 'Mumbai' }, 'draft')],
    });

    await service.trackProfileChanges('user-1', async () => undefined);

    expect(repository.insertNotification).not.toHaveBeenCalled();
  });

  it('notifies no one for the first save that creates the profile', async () => {
    const { service, repository } = harness({ snapshots: [null, snapshot()] });

    await service.trackProfileChanges('user-1', async () => undefined);

    expect(repository.insertNotification).not.toHaveBeenCalled();
  });

  it('notifies no one and propagates the error when the save fails', async () => {
    const { service, repository } = harness({
      snapshots: [snapshot(), snapshot({ city: 'Mumbai' })],
    });

    await expect(
      service.trackProfileChanges('user-1', async () => {
        throw new Error('AGE_BELOW_MINIMUM');
      }),
    ).rejects.toThrow('AGE_BELOW_MINIMUM');
    expect(repository.insertNotification).not.toHaveBeenCalled();
  });
});

describe('NotificationsService reads and marks', () => {
  it('answers 404 NOTIFICATION_NOT_FOUND for an unknown or foreign id', async () => {
    const { service } = harness();

    await expect(service.markRead('user-1', 'missing')).rejects.toMatchObject({
      code: 'NOTIFICATION_NOT_FOUND',
    });
    await expect(service.markRead('user-1', 'missing')).rejects.toBeInstanceOf(ApiException);
  });

  it('returns the unread count and the number marked read', async () => {
    const { service } = harness();

    await expect(service.unreadCount('user-1')).resolves.toEqual({ count: 3 });
    await expect(service.markAllRead('user-1')).resolves.toEqual({ updated: 4 });
  });
});

describe('NotificationsService preferences', () => {
  it('lists every catalogue channel with the saved choice, the default and the mandatory flag', async () => {
    const { service } = harness();

    const view = await service.preferences('user-1');
    const find = (code: NotificationCode, channel: Channel) =>
      view.preferences.find((entry) => entry.code === code && entry.channel === channel);

    expect(find('interest.received', 'email')).toEqual({
      code: 'interest.received',
      channel: 'email',
      enabled: false,
      mandatory: false,
    });
    expect(find('interest.received', 'in_app')?.enabled).toBe(true);
    expect(find('account.deletion_scheduled', 'email')).toMatchObject({
      enabled: true,
      mandatory: true,
    });
    expect(find('interest.declined', 'email')).toBeUndefined();
    expect(view.quietHours).toEqual({ start: '22:00', end: '08:00', timeZone: 'Asia/Kolkata' });
  });

  it('rejects a channel the code does not have with VALIDATION_ERROR', async () => {
    const { service, repository } = harness();

    await expect(
      service.updatePreferences('user-1', {
        preferences: [{ code: 'interest.declined', channel: 'email', enabled: false }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
    expect(repository.savePreferences).not.toHaveBeenCalled();
  });

  it('refuses to disable a mandatory event with NOTIFICATION_MANDATORY', async () => {
    const { service, repository } = harness();

    await expect(
      service.updatePreferences('user-1', {
        preferences: [{ code: 'account.deletion_scheduled', channel: 'email', enabled: false }],
      }),
    ).rejects.toMatchObject({
      code: 'NOTIFICATION_MANDATORY',
      status: 400,
      details: { codes: ['account.deletion_scheduled'] },
    });
    expect(repository.savePreferences).not.toHaveBeenCalled();
  });

  it('saves valid choices and quiet hours for the caller only', async () => {
    const { service, repository, saved } = harness();
    const choices: PreferenceInput[] = [
      { code: 'interest.received', channel: 'email', enabled: false },
      { code: 'account.deletion_scheduled', channel: 'email', enabled: true },
    ];
    const quietHours = { start: '23:00', end: '07:00', timeZone: 'Asia/Dubai' };

    await service.updatePreferences('user-1', { preferences: choices, quietHours });

    expect(saved.choices).toEqual(choices);
    expect(repository.savePreferences).toHaveBeenCalledWith(
      'user-1',
      choices,
      quietHours,
      new Date('2026-12-06T08:00:00Z'),
    );
  });
});
