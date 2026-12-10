import { Global, Module } from '@nestjs/common';
import { env } from '../config/env';
import { PushSubscriptionsController } from './push-subscriptions.controller';
import { PushSubscriptionsService } from './push-subscriptions.service';
import { DevPushSender, DisabledPushSender } from './dev-push.sender';
import { PUSH_SENDER, type PushSender } from './push.types';
import { DisabledNativePushSender, FcmPushSender, NATIVE_PUSH_SENDER, type NativePushSender } from './native-push';
import { generateVapidKeys } from './web-push.crypto';
import { WebPushSender } from './web-push.sender';

/** One push sender for the whole API (PUSH_PROVIDER). */
@Global()
@Module({
  controllers: [PushSubscriptionsController],
  providers: [
    PushSubscriptionsService,
    {
      provide: NATIVE_PUSH_SENDER,
      useFactory: (): NativePushSender => {
        const native = env.nativePush;
        if (native.provider === 'fcm') {
          return new FcmPushSender(env.fcm);
        }
        return new DisabledNativePushSender();
      },
    },
    {
      provide: PUSH_SENDER,
      useFactory: (): PushSender => {
        const push = env.push;
        if (push.provider === 'webpush') {
          return new WebPushSender({
            publicKey: push.vapidPublicKey,
            privateKey: push.vapidPrivateKey,
            subject: push.vapidSubject,
          });
        }
        if (push.provider === 'dev') {
          // Browsers need a real key to subscribe even when nothing is delivered.
          return new DevPushSender(push.vapidPublicKey || generateVapidKeys().publicKey);
        }
        return new DisabledPushSender();
      },
    },
  ],
  exports: [PUSH_SENDER, NATIVE_PUSH_SENDER],
})
export class PushModule {}
