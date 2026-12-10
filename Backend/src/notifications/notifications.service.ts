import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import type { DatabaseClient } from '../database/database.types';
import {
  channelsOf,
  DELIVERED_CHANNELS,
  isCritical,
  LEGACY_TYPE_BY_CODE,
  MANDATORY_CODES,
  NOTIFICATION_CODES,
  TEMPLATE_LOCALE,
  type Channel,
  type NotificationCode,
} from './notification-catalogue';
import { quietHoursEnd, renderTemplate, type QuietHours } from './notification-delivery';
import { notificationEvents, type EmitInput, type NotificationData } from './notification-events';
import {
  changedFields,
  type NotificationType,
  type NotificationView,
  type ProfileSnapshot,
} from './notifications.types';

export const NOTIFICATIONS_REPOSITORY = Symbol('NOTIFICATIONS_REPOSITORY');
export const NOTIFICATIONS_CLOCK = Symbol('NOTIFICATIONS_CLOCK');
/** Which of push and sms have a working sender (PUSH_PROVIDER, SMS_PROVIDER). */
export const DELIVERY_CHANNELS = Symbol('DELIVERY_CHANNELS');

export interface DeliveryChannels {
  push: boolean;
  sms: boolean;
}

export interface NotificationTemplate {
  title: string;
  body: string;
  emailSubject: string;
  emailText: string;
}

/** The recipient's quiet hours and the channel choices they saved for one code. */
export interface RecipientSettings {
  quietHours: QuietHours;
  choices: Partial<Record<Channel, boolean>>;
  /** Live Web Push subscriptions; push is queued only when there is at least one. */
  pushSubscriptions?: number;
  /** E.164 mobile number, for critical-event SMS. */
  mobile?: string | null;
}

export interface NewNotification {
  userId: string;
  code: NotificationCode;
  type: NotificationType | null;
  title: string;
  body: string;
  data: NotificationData;
  idempotencyKey: string;
  inApp: boolean;
  createdAt: Date;
}

export interface StoredPreference {
  code: string;
  channel: Channel;
  enabled: boolean;
}

export interface PreferenceInput {
  code: NotificationCode;
  channel: Channel;
  enabled: boolean;
}

export interface PreferencesView {
  preferences: Array<{
    code: NotificationCode;
    channel: Channel;
    enabled: boolean;
    mandatory: boolean;
  }>;
  quietHours: QuietHours;
}

/** Persistence port; PostgresNotificationsRepository is the production adapter. */
export interface NotificationsRepository {
  /** Runs `work` in the caller's transaction, or in a new one when none is given. */
  inTransaction<T>(
    client: DatabaseClient | undefined,
    work: (client: DatabaseClient) => Promise<T>,
  ): Promise<T>;
  recipientSettings(
    client: DatabaseClient,
    userId: string,
    code: NotificationCode,
  ): Promise<RecipientSettings | null>;
  template(
    client: DatabaseClient,
    code: NotificationCode,
    locale: string,
  ): Promise<NotificationTemplate | null>;
  /** Inserts unless (userId, idempotencyKey) exists; then returns the existing id. */
  insertNotification(
    client: DatabaseClient,
    notification: NewNotification,
  ): Promise<{ id: string; created: boolean }>;
  /** Queues one outbox row inside a savepoint; throws with the savepoint rolled back. */
  queueDelivery(
    client: DatabaseClient,
    delivery: { notificationId: string; channel: Channel; nextAttemptAt: Date; now: Date },
  ): Promise<void>;
  snapshot(userId: string): Promise<ProfileSnapshot | null>;
  /** Active members with a pending or accepted interest with the subject. */
  interestCounterparts(subjectId: string): Promise<string[]>;
  list(userId: string): Promise<NotificationView[]>;
  unreadCount(userId: string): Promise<number>;
  markRead(userId: string, notificationId: string, now: Date): Promise<boolean>;
  markAllRead(userId: string, now: Date): Promise<number>;
  preferences(userId: string): Promise<{ choices: StoredPreference[]; quietHours: QuietHours }>;
  savePreferences(
    userId: string,
    choices: readonly PreferenceInput[],
    quietHours: QuietHours | undefined,
    now: Date,
  ): Promise<void>;
}

/** What other modules depend on to emit inside their own transactions. */
export type NotificationEmitter = Pick<NotificationsService, 'emit'>;

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @Inject(NOTIFICATIONS_REPOSITORY) private readonly repository: NotificationsRepository,
    @Inject(NOTIFICATIONS_CLOCK) private readonly clock: () => Date,
    @Optional()
    @Inject(DELIVERY_CHANNELS)
    private readonly channels: DeliveryChannels = { push: false, sms: false },
  ) {}

  /**
   * The channels a new notification is queued on, besides in-app (spec/06 6.1):
   * email when wanted; push when wanted and the member has a live browser
   * subscription; SMS only for critical events, and only when push is not
   * queued (the worker adds the SMS fallback if push later dies).
   */
  private deliveryChannels(code: NotificationCode, settings: RecipientSettings, wants: (c: Channel) => boolean): Channel[] {
    const out: Channel[] = [];
    if (DELIVERED_CHANNELS.includes('email') && wants('email')) out.push('email');
    const push = this.channels.push && wants('push') && (settings.pushSubscriptions ?? 0) > 0;
    if (push) out.push('push');
    if (!push && this.channels.sms && isCritical(code) && wants('sms') && settings.mobile) out.push('sms');
    return out;
  }

  /**
   * The only way any module creates a notification. Writes the in-app row
   * (inside `client`'s transaction when given) and queues the email delivery.
   * A repeat with the same idempotency key is a no-op returning the first row.
   * A failure to queue the email is logged and never fails the caller.
   */
  async emit(
    input: EmitInput,
    client?: DatabaseClient,
  ): Promise<{ id: string; created: boolean }> {
    const now = this.clock();

    return this.repository.inTransaction(client, async (tx) => {
      const settings = await this.repository.recipientSettings(tx, input.recipientId, input.code);

      if (!settings) {
        throw new Error(`Notification recipient ${input.recipientId} does not exist.`);
      }

      const template = await this.repository.template(tx, input.code, TEMPLATE_LOCALE);

      if (!template) {
        throw new Error(`No ${TEMPLATE_LOCALE} notification template for ${input.code}.`);
      }

      const mandatory = MANDATORY_CODES.has(input.code);
      const wants = (channel: Channel) =>
        channelsOf(input.code).includes(channel) &&
        (mandatory || settings.choices[channel] !== false);

      const stored = await this.repository.insertNotification(tx, {
        userId: input.recipientId,
        code: input.code,
        type: (LEGACY_TYPE_BY_CODE[input.code] as NotificationType | undefined) ?? null,
        title: renderTemplate(template.title, input.data),
        body: renderTemplate(template.body, input.data),
        data: input.data,
        idempotencyKey: input.idempotencyKey,
        inApp: wants('in_app'),
        createdAt: now,
      });

      if (stored.created) {
        for (const channel of this.deliveryChannels(input.code, settings, wants)) {
          await this.queue(tx, stored.id, channel, input.code, settings.quietHours, now);
        }
      }

      return stored;
    });
  }

  private async queue(
    client: DatabaseClient,
    notificationId: string,
    channel: Channel,
    code: NotificationCode,
    quietHours: QuietHours,
    now: Date,
  ): Promise<void> {
    const nextAttemptAt = isCritical(code) ? now : (quietHoursEnd(now, quietHours) ?? now);

    try {
      await this.repository.queueDelivery(client, { notificationId, channel, nextAttemptAt, now });
    } catch (error) {
      // AC2: the domain action and the in-app row still commit.
      this.logger.error(
        `Could not queue the ${channel} delivery of notification ${notificationId}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Runs a profile save and, when the member is approved and a tracked field
   * changed, notifies everyone with a pending or accepted interest with them.
   * Draft and in-review edits notify no one: nobody can see those profiles.
   */
  async trackProfileChanges<T>(userId: string, save: () => Promise<T>): Promise<T> {
    const before = await this.repository.snapshot(userId);
    const result = await save();
    const after = await this.repository.snapshot(userId);

    if (!before || !after || after.reviewStatus !== 'approved') {
      return result;
    }

    const fields = changedFields(before, after);

    if (fields.length > 0) {
      const changedAt = this.clock();

      for (const recipientId of await this.repository.interestCounterparts(userId)) {
        await this.emit(
          notificationEvents.profileUpdated(
            recipientId,
            { profileRef: after.profileRef, fields },
            changedAt,
          ),
        );
      }
    }

    return result;
  }

  async list(userId: string): Promise<{ items: NotificationView[] }> {
    return { items: await this.repository.list(userId) };
  }

  async unreadCount(userId: string): Promise<{ count: number }> {
    return { count: await this.repository.unreadCount(userId) };
  }

  async markRead(userId: string, notificationId: string): Promise<{ ok: true }> {
    const found = await this.repository.markRead(userId, notificationId, this.clock());

    if (!found) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        'NOTIFICATION_NOT_FOUND',
        'That notification does not exist.',
      );
    }

    return { ok: true };
  }

  async markAllRead(userId: string): Promise<{ updated: number }> {
    return { updated: await this.repository.markAllRead(userId, this.clock()) };
  }

  /** Every code and channel of the catalogue, with the caller's choice or the default. */
  async preferences(userId: string): Promise<PreferencesView> {
    const stored = await this.repository.preferences(userId);
    const chosen = new Map(
      stored.choices.map((choice) => [`${choice.code}/${choice.channel}`, choice.enabled]),
    );

    return {
      preferences: NOTIFICATION_CODES.flatMap((code) =>
        channelsOf(code).map((channel) => {
          const mandatory = MANDATORY_CODES.has(code);

          return {
            code,
            channel,
            enabled: mandatory || (chosen.get(`${code}/${channel}`) ?? true),
            mandatory,
          };
        }),
      ),
      quietHours: stored.quietHours,
    };
  }

  async updatePreferences(
    userId: string,
    update: { preferences?: PreferenceInput[]; quietHours?: QuietHours },
  ): Promise<PreferencesView> {
    const choices = update.preferences ?? [];
    const unknown = choices.filter(
      (choice) => !channelsOf(choice.code).includes(choice.channel),
    );

    if (unknown.length > 0) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Request validation failed.', {
        issues: unknown.map(
          (choice) => `${choice.code} has no ${choice.channel} channel`,
        ),
      });
    }

    const mandatory = choices.filter(
      (choice) => MANDATORY_CODES.has(choice.code) && !choice.enabled,
    );

    if (mandatory.length > 0) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'NOTIFICATION_MANDATORY',
        'Security and account notifications cannot be turned off.',
        { codes: [...new Set(mandatory.map((choice) => choice.code))] },
      );
    }

    await this.repository.savePreferences(userId, choices, update.quietHours, this.clock());

    return this.preferences(userId);
  }
}
