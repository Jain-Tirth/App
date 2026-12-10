import { Inject, Injectable, Optional } from '@nestjs/common';
import { MAIL_SENDER, MailDeliveryError, type MailSender } from '../mail/mail.types';
import { PUSH_SENDER, PushDeliveryError, type PushSender, type PushTarget } from '../push/push.types';
import { NATIVE_PUSH_SENDER, type NativePushSender, type NativePushTarget } from '../push/native-push';
import { SMS_SENDER, SmsDeliveryError, type SmsSender } from '../sms/sms.types';
import { isCritical, type Channel, type NotificationCode } from './notification-catalogue';
import { DELIVERY_POLICY, nextRetryAt, renderTemplate } from './notification-delivery';
import { NOTIFICATIONS_CLOCK } from './notifications.service';

export const DELIVERY_REPOSITORY = Symbol('DELIVERY_REPOSITORY');
/** Origin the /app/... deep links are made absolute against in email and SMS. */
export const NOTIFICATION_LINK_ORIGIN = Symbol('NOTIFICATION_LINK_ORIGIN');

export interface ClaimedDelivery {
  id: string;
  notificationId: string;
  userId: string;
  code: NotificationCode;
  channel: Channel;
  attempts: number;
  email: string;
  mobile: string | null;
  title: string;
  body: string;
  emailSubject: string;
  emailText: string;
  data: Record<string, unknown>;
}

export interface DeliveryOutcome {
  status: 'sent' | 'failed' | 'dead';
  attempts: number;
  nextAttemptAt: Date;
  /** An error code only, never a provider message, an address or an endpoint. */
  lastError: string | null;
  now: Date;
}

/** Outbox port; PostgresNotificationsRepository is the production adapter. */
export interface DeliveryRepository {
  claimDue(now: Date, leaseUntil: Date, limit: number): Promise<ClaimedDelivery[]>;
  recordOutcome(id: string, outcome: DeliveryOutcome): Promise<void>;
  /** The member's live push subscriptions. */
  pushTargets(userId: string): Promise<PushTarget[]>;
  /** The member's phone app installs that have a push token. */
  nativePushTargets(userId: string): Promise<NativePushTarget[]>;
  /** The push service refused the token for good. */
  dropNativeToken(deviceId: string): Promise<void>;
  /** 404/410 from the push service: the subscription is dead. */
  revokePushEndpoint(endpoint: string, now: Date): Promise<void>;
  markPushSuccess(endpoint: string, now: Date): Promise<void>;
  /** Adds a delivery on another channel unless one exists; true when added. */
  queueFallback(notificationId: string, channel: Channel, now: Date): Promise<boolean>;
}

export interface DeliveryRunResult {
  sent: number;
  failed: number;
  dead: number;
}

/** A send failure the outbox retries (or kills after the last attempt). */
class RetryableFailure extends Error {
  constructor(readonly code: string, readonly final = false) {
    super(code);
  }
}

const OFF_PUSH: PushSender = { enabled: false, publicKey: null, send: async () => undefined };
const OFF_SMS: SmsSender = { enabled: false, send: async () => undefined };
const OFF_NATIVE_PUSH: NativePushSender = { enabled: false, send: async () => undefined };

/** Sends due outbox rows on email, push and sms; run by `npm run notifications:deliver`. */
@Injectable()
export class NotificationDeliveryWorker {
  constructor(
    @Inject(DELIVERY_REPOSITORY) private readonly repository: DeliveryRepository,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    @Inject(NOTIFICATIONS_CLOCK) private readonly clock: () => Date,
    @Inject(NOTIFICATION_LINK_ORIGIN) private readonly linkOrigin: string,
    @Optional() @Inject(PUSH_SENDER) private readonly push: PushSender = OFF_PUSH,
    @Optional() @Inject(SMS_SENDER) private readonly sms: SmsSender = OFF_SMS,
    @Optional() @Inject(NATIVE_PUSH_SENDER) private readonly nativePush: NativePushSender = OFF_NATIVE_PUSH,
  ) {}

  /** Claims one batch of due rows and sends each once. */
  async runOnce(): Promise<DeliveryRunResult> {
    const claimedAt = this.clock();
    const claimed = await this.repository.claimDue(
      claimedAt,
      new Date(claimedAt.getTime() + DELIVERY_POLICY.claimLeaseMs),
      DELIVERY_POLICY.batchSize,
    );
    const result: DeliveryRunResult = { sent: 0, failed: 0, dead: 0 };

    for (const delivery of claimed) {
      const outcome = await this.deliver(delivery);

      result[outcome.status] += 1;
      await this.repository.recordOutcome(delivery.id, outcome);

      // Critical events fall back to SMS when push cannot reach the member.
      if (outcome.status === 'dead' && delivery.channel === 'push' && isCritical(delivery.code) && this.sms.enabled && delivery.mobile) {
        await this.repository.queueFallback(delivery.notificationId, 'sms', outcome.now);
      }
    }

    return result;
  }

  private async deliver(delivery: ClaimedDelivery): Promise<DeliveryOutcome> {
    const attempts = delivery.attempts + 1;

    try {
      if (delivery.channel === 'email') await this.sendEmail(delivery);
      else if (delivery.channel === 'push') await this.sendPush(delivery);
      else if (delivery.channel === 'sms') await this.sendSms(delivery);
      else throw new RetryableFailure('CHANNEL_UNSUPPORTED', true);
    } catch (error) {
      const now = this.clock();
      // An error nobody planned for (a malformed subscription key, a template with a missing value) must not abort the
      // whole batch and leave the same row to be claimed again forever: it ends this delivery as dead.
      if (!(error instanceof RetryableFailure)) {
        return { status: 'dead', attempts, nextAttemptAt: now, lastError: 'UNEXPECTED_ERROR', now };
      }

      const dead = error.final || attempts >= DELIVERY_POLICY.maxAttempts;

      return {
        status: dead ? 'dead' : 'failed',
        attempts,
        nextAttemptAt: dead ? now : nextRetryAt(now, attempts),
        lastError: error.code,
        now,
      };
    }

    const now = this.clock();

    return { status: 'sent', attempts, nextAttemptAt: now, lastError: null, now };
  }

  private link(delivery: ClaimedDelivery): string {
    return `${this.linkOrigin}${String(delivery.data.url)}`;
  }

  private async sendEmail(delivery: ClaimedDelivery): Promise<void> {
    const values = { ...delivery.data, link: this.link(delivery) };
    try {
      await this.mail.send({
        to: delivery.email,
        subject: renderTemplate(delivery.emailSubject, values),
        text: renderTemplate(delivery.emailText, values),
      });
    } catch (error) {
      if (!(error instanceof MailDeliveryError)) throw error;
      throw new RetryableFailure(error.status === null ? 'MAIL_UNREACHABLE' : `MAIL_REFUSED_${error.status}`);
    }
  }

  /**
   * Sends to every live subscription. One success is enough; dead endpoints
   * are revoked; with none left the delivery is dead at once (no retries).
   */
  private async sendPush(delivery: ClaimedDelivery): Promise<void> {
    if (!this.push.enabled && !this.nativePush.enabled) throw new RetryableFailure('PUSH_DISABLED', true);
    const webTargets = this.push.enabled ? await this.repository.pushTargets(delivery.userId) : [];
    const phoneTargets = this.nativePush.enabled ? await this.repository.nativePushTargets(delivery.userId) : [];
    if (webTargets.length === 0 && phoneTargets.length === 0) throw new RetryableFailure('PUSH_NO_SUBSCRIPTION', true);

    const payload = {
      title: delivery.title,
      body: delivery.body,
      url: String(delivery.data.url ?? '/app'),
      tag: delivery.notificationId,
    };
    let delivered = false;
    let transient: string | null = null;
    let live = 0;

    // Browsers (Web Push) and phone apps (FCM) are tried the same way: one success is enough, dead ones are dropped.
    const attempts = [
      ...webTargets.map((target) => ({
        send: () => this.push.send(target, payload, { urgent: isCritical(delivery.code) }),
        succeeded: () => this.repository.markPushSuccess(target.endpoint, this.clock()),
        dead: () => this.repository.revokePushEndpoint(target.endpoint, this.clock()),
      })),
      ...phoneTargets.map((target) => ({
        send: () => this.nativePush.send(target, payload, { urgent: isCritical(delivery.code) }),
        succeeded: async () => undefined,
        dead: () => this.repository.dropNativeToken(target.deviceId),
      })),
    ];
    for (const attempt of attempts) {
      try {
        await attempt.send();
        delivered = true;
        live += 1;
        await attempt.succeeded();
      } catch (error) {
        if (!(error instanceof PushDeliveryError)) throw error;
        if (error.gone) {
          await attempt.dead();
        } else {
          live += 1;
          transient = error.status === null ? 'PUSH_UNREACHABLE' : `PUSH_REFUSED_${error.status}`;
        }
      }
    }

    if (delivered) return;
    if (live === 0) throw new RetryableFailure('PUSH_SUBSCRIPTION_GONE', true);
    throw new RetryableFailure(transient ?? 'PUSH_UNREACHABLE');
  }

  private async sendSms(delivery: ClaimedDelivery): Promise<void> {
    if (!this.sms.enabled) throw new RetryableFailure('SMS_DISABLED', true);
    if (!delivery.mobile) throw new RetryableFailure('SMS_NO_NUMBER', true);
    try {
      await this.sms.send({ to: delivery.mobile, text: `${delivery.title} ${this.link(delivery)}` });
    } catch (error) {
      if (!(error instanceof SmsDeliveryError)) throw error;
      throw new RetryableFailure(error.status === null ? 'SMS_UNREACHABLE' : `SMS_REFUSED_${error.status}`);
    }
  }
}
