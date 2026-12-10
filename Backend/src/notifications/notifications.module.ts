import { Module } from '@nestjs/common';
import { env } from '../config/env';
import {
  DELIVERY_REPOSITORY,
  NOTIFICATION_LINK_ORIGIN,
  NotificationDeliveryWorker,
} from './notification-delivery.worker';
import { NotificationsController } from './notifications.controller';
import { PUSH_SENDER, type PushSender } from '../push/push.types';
import { NATIVE_PUSH_SENDER, type NativePushSender } from '../push/native-push';
import { SMS_SENDER, type SmsSender } from '../sms/sms.types';
import {
  DELIVERY_CHANNELS,
  NOTIFICATIONS_CLOCK,
  NOTIFICATIONS_REPOSITORY,
  NotificationsService,
} from './notifications.service';
import { PostgresNotificationsRepository } from './postgres-notifications.repository';

@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationDeliveryWorker,
    PostgresNotificationsRepository,
    { provide: NOTIFICATIONS_REPOSITORY, useExisting: PostgresNotificationsRepository },
    { provide: DELIVERY_REPOSITORY, useExisting: PostgresNotificationsRepository },
    { provide: NOTIFICATIONS_CLOCK, useValue: () => new Date() },
    { provide: NOTIFICATION_LINK_ORIGIN, useFactory: () => env.mail.appPublicUrl },
    {
      provide: DELIVERY_CHANNELS,
      useFactory: (push: PushSender, sms: SmsSender, nativePush: NativePushSender) => ({ push: push.enabled || nativePush.enabled, sms: sms.enabled }),
      inject: [PUSH_SENDER, SMS_SENDER, NATIVE_PUSH_SENDER],
    },
  ],
  exports: [NotificationsService, NotificationDeliveryWorker],
})
export class NotificationsModule {}
