import { MailDeliveryError, type MailMessage } from '../mail/mail.types';
import { PushDeliveryError, type PushPayload, type PushSender, type PushTarget } from '../push/push.types';
import { SmsDeliveryError, type SmsMessage, type SmsSender } from '../sms/sms.types';
import type { NativePushSender, NativePushTarget } from '../push/native-push';
import type { Channel, NotificationCode } from './notification-catalogue';
import {
  NotificationDeliveryWorker,
  type ClaimedDelivery,
  type DeliveryOutcome,
  type DeliveryRepository,
} from './notification-delivery.worker';

const T0 = new Date('2026-12-06T08:00:00Z');

function delivery(attempts: number, channel: Channel = 'email', code: NotificationCode = 'interest.accepted'): ClaimedDelivery {
  return {
    id: 'd-1',
    notificationId: 'n-1',
    userId: 'u-1',
    code,
    channel,
    attempts,
    email: 'member@example.com',
    mobile: '+919876543210',
    title: 'Interest accepted',
    body: 'Your interest was accepted.',
    emailSubject: 'Your interest was accepted',
    emailText: 'See it here: {link}',
    data: { url: '/app/interests?tab=sent' },
  };
}

const PHONE: NativePushTarget = { deviceId: 'dev-12345678', platform: 'android', pushToken: 'fcm-token-1' };
const TARGET_A: PushTarget = { endpoint: 'https://fcm.googleapis.com/fcm/send/a', p256dh: 'k', auth: 'a' };
const TARGET_B: PushTarget = { endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/b', p256dh: 'k', auth: 'a' };

function harness(
  claimed: ClaimedDelivery[],
  send: (message: MailMessage) => Promise<void>,
  options: {
    targets?: PushTarget[];
    nativeTargets?: NativePushTarget[];
    native?: (target: NativePushTarget) => Promise<void>;
    push?: (target: PushTarget, payload: PushPayload) => Promise<void>;
    sms?: (message: SmsMessage) => Promise<void>;
  } = {},
) {
  const outcomes: Array<{ id: string; outcome: DeliveryOutcome }> = [];
  const repository = {
    claimDue: jest.fn(async () => claimed),
    recordOutcome: jest.fn(async (id, outcome) => {
      outcomes.push({ id, outcome });
    }),
    pushTargets: jest.fn(async () => options.targets ?? []),
    nativePushTargets: jest.fn(async () => options.nativeTargets ?? []),
    dropNativeToken: jest.fn(async () => undefined),
    revokePushEndpoint: jest.fn(async () => undefined),
    markPushSuccess: jest.fn(async () => undefined),
    queueFallback: jest.fn(async () => true),
  } as unknown as jest.Mocked<DeliveryRepository>;
  const pushed: Array<{ target: PushTarget; payload: PushPayload; urgent: boolean }> = [];
  const pushSender: PushSender = {
    enabled: true,
    publicKey: 'pk',
    send: async (target, payload, { urgent }) => {
      pushed.push({ target, payload, urgent });
      await (options.push ?? (async () => undefined))(target, payload);
    },
  };
  const phoned: NativePushTarget[] = [];
  const nativeSender: NativePushSender = {
    enabled: true,
    send: async (target) => {
      phoned.push(target);
      await (options.native ?? (async () => undefined))(target);
    },
  };
  const texts: SmsMessage[] = [];
  const smsSender: SmsSender = {
    enabled: true,
    send: async (message) => {
      texts.push(message);
      await (options.sms ?? (async () => undefined))(message);
    },
  };
  const sent: MailMessage[] = [];
  const worker = new NotificationDeliveryWorker(
    repository,
    {
      send: async (message) => {
        sent.push(message);
        await send(message);
      },
    },
    () => T0,
    'https://app.example.com',
    pushSender,
    smsSender,
    nativeSender,
  );

  return { worker, repository, outcomes, sent, pushed, texts, phoned };
}

describe('NotificationDeliveryWorker', () => {
  it('claims with a lease and sends the rendered email with an absolute link', async () => {
    const { worker, repository, outcomes, sent } = harness([delivery(0)], async () => undefined);

    await expect(worker.runOnce()).resolves.toEqual({ sent: 1, failed: 0, dead: 0 });

    expect(repository.claimDue).toHaveBeenCalledWith(
      T0,
      new Date('2026-12-06T08:05:00Z'),
      50,
    );
    expect(sent).toEqual([
      {
        to: 'member@example.com',
        subject: 'Your interest was accepted',
        text: 'See it here: https://app.example.com/app/interests?tab=sent',
      },
    ]);
    expect(outcomes).toEqual([
      {
        id: 'd-1',
        outcome: { status: 'sent', attempts: 1, nextAttemptAt: T0, lastError: null, now: T0 },
      },
    ]);
  });

  it('retries a MailDeliveryError with exponential backoff and an error code only', async () => {
    const { worker, outcomes } = harness([delivery(2)], async () => {
      throw new MailDeliveryError('Resend refused: domain not verified for a@b.c', 403);
    });

    await expect(worker.runOnce()).resolves.toEqual({ sent: 0, failed: 1, dead: 0 });
    expect(outcomes[0].outcome).toEqual({
      status: 'failed',
      attempts: 3,
      nextAttemptAt: new Date('2026-12-06T08:04:00Z'),
      lastError: 'MAIL_REFUSED_403',
      now: T0,
    });
  });

  it('marks the row dead after the fifth failure', async () => {
    const { worker, outcomes } = harness([delivery(4)], async () => {
      throw new MailDeliveryError('timeout', null);
    });

    await expect(worker.runOnce()).resolves.toEqual({ sent: 0, failed: 0, dead: 1 });
    expect(outcomes[0].outcome).toMatchObject({
      status: 'dead',
      attempts: 5,
      lastError: 'MAIL_UNREACHABLE',
    });
  });

  it('ends a delivery that fails in an unplanned way as dead and keeps the batch going', async () => {
    // One poison row (a malformed subscription key, a template missing a value) must not stall everyone else's delivery.
    let calls = 0;
    const { worker, outcomes } = harness([delivery(0), delivery(0)], async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('bug');
    });

    await expect(worker.runOnce()).resolves.toEqual({ sent: 1, failed: 0, dead: 1 });
    expect(outcomes).toHaveLength(2);
    expect(outcomes[0].outcome).toMatchObject({ status: 'dead', lastError: 'UNEXPECTED_ERROR' });
  });

  it('push: sends to every live subscription, marks success, high urgency for critical codes', async () => {
    const { worker, outcomes, pushed, repository } = harness([delivery(0, 'push')], async () => undefined, {
      targets: [TARGET_A, TARGET_B],
    });

    await expect(worker.runOnce()).resolves.toEqual({ sent: 1, failed: 0, dead: 0 });
    expect(pushed.map((p) => p.target.endpoint)).toEqual([TARGET_A.endpoint, TARGET_B.endpoint]);
    expect(pushed[0].payload).toEqual({
      title: 'Interest accepted',
      body: 'Your interest was accepted.',
      url: '/app/interests?tab=sent',
      tag: 'n-1',
    });
    expect(pushed[0].urgent).toBe(true);
    expect(repository.markPushSuccess).toHaveBeenCalledTimes(2);
    expect(outcomes[0].outcome.status).toBe('sent');
  });

  it('push: a phone app install is pushed to as well as browsers; one success is enough', async () => {
    const { worker, outcomes, pushed, phoned } = harness([delivery(0, 'push')], async () => undefined, { targets: [TARGET_A], nativeTargets: [PHONE] });
    await expect(worker.runOnce()).resolves.toEqual({ sent: 1, failed: 0, dead: 0 });
    expect(pushed).toHaveLength(1);
    expect(phoned).toEqual([PHONE]);
    expect(outcomes[0].outcome.status).toBe('sent');
  });

  it('push: a member with only the phone app is reached; a refused token is dropped and the delivery ends', async () => {
    const ok = harness([delivery(0, 'push')], async () => undefined, { nativeTargets: [PHONE] });
    await expect(ok.worker.runOnce()).resolves.toEqual({ sent: 1, failed: 0, dead: 0 });

    const gone = harness([delivery(0, 'push')], async () => undefined, {
      nativeTargets: [PHONE],
      native: async () => {
        throw new PushDeliveryError('unregistered', 410);
      },
    });
    await expect(gone.worker.runOnce()).resolves.toEqual({ sent: 0, failed: 0, dead: 1 });
    expect(gone.repository.dropNativeToken).toHaveBeenCalledWith(PHONE.deviceId);
  });

  it('push: a 410 revokes that endpoint; one other success still counts as sent', async () => {
    const { worker, outcomes, repository } = harness([delivery(0, 'push', 'interest.received')], async () => undefined, {
      targets: [TARGET_A, TARGET_B],
      push: async (target) => {
        if (target === TARGET_A) throw new PushDeliveryError('gone', 410);
      },
    });

    await worker.runOnce();
    expect(repository.revokePushEndpoint).toHaveBeenCalledWith(TARGET_A.endpoint, T0);
    expect(outcomes[0].outcome.status).toBe('sent');
    expect(repository.queueFallback).not.toHaveBeenCalled();
  });

  it('push: a transient failure is retried with backoff', async () => {
    const { worker, outcomes } = harness([delivery(1, 'push')], async () => undefined, {
      targets: [TARGET_A],
      push: async () => {
        throw new PushDeliveryError('busy', 503);
      },
    });

    await expect(worker.runOnce()).resolves.toEqual({ sent: 0, failed: 1, dead: 0 });
    expect(outcomes[0].outcome).toMatchObject({ status: 'failed', attempts: 2, lastError: 'PUSH_REFUSED_503' });
  });

  it('push: every endpoint gone kills the delivery at once and queues the SMS fallback for a critical code', async () => {
    const { worker, outcomes, repository } = harness([delivery(0, 'push', 'match.mutual')], async () => undefined, {
      targets: [TARGET_A],
      push: async () => {
        throw new PushDeliveryError('gone', 404);
      },
    });

    await expect(worker.runOnce()).resolves.toEqual({ sent: 0, failed: 0, dead: 1 });
    expect(outcomes[0].outcome).toMatchObject({ status: 'dead', attempts: 1, lastError: 'PUSH_SUBSCRIPTION_GONE' });
    expect(repository.queueFallback).toHaveBeenCalledWith('n-1', 'sms', T0);
  });

  it('push: no SMS fallback for a non-critical code', async () => {
    const { worker, repository } = harness([delivery(0, 'push', 'interest.received')], async () => undefined, { targets: [] });

    await worker.runOnce();
    expect(repository.queueFallback).not.toHaveBeenCalled();
  });

  it('push: dead after the last transient failure also falls back to SMS for a critical code', async () => {
    const { worker, repository } = harness([delivery(4, 'push', 'profile.approved')], async () => undefined, {
      targets: [TARGET_A],
      push: async () => {
        throw new PushDeliveryError('down', null);
      },
    });

    await expect(worker.runOnce()).resolves.toEqual({ sent: 0, failed: 0, dead: 1 });
    expect(repository.queueFallback).toHaveBeenCalledWith('n-1', 'sms', T0);
  });

  it('sms: sends the title and the absolute link to the stored number', async () => {
    const { worker, texts, outcomes } = harness([delivery(0, 'sms', 'match.mutual')], async () => undefined);

    await worker.runOnce();
    expect(texts).toEqual([{ to: '+919876543210', text: 'Interest accepted https://app.example.com/app/interests?tab=sent' }]);
    expect(outcomes[0].outcome.status).toBe('sent');
  });

  it('sms: a provider failure is retried with an error code only', async () => {
    const { worker, outcomes } = harness([delivery(0, 'sms', 'match.mutual')], async () => undefined, {
      sms: async () => {
        throw new SmsDeliveryError('refused for +919876543210', 400);
      },
    });

    await worker.runOnce();
    expect(outcomes[0].outcome).toMatchObject({ status: 'failed', lastError: 'SMS_REFUSED_400' });
  });
});
