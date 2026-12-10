import { Global, Module } from '@nestjs/common';
import { env } from '../config/env';
import { DevSmsSender, DisabledSmsSender } from './dev-sms.sender';
import { SMS_SENDER, type SmsSender } from './sms.types';

/** One SMS sender for the whole API. A real provider adapter is added once D4 is decided. */
@Global()
@Module({
  providers: [
    {
      provide: SMS_SENDER,
      useFactory: (): SmsSender => (env.sms.provider === 'dev' ? new DevSmsSender() : new DisabledSmsSender()),
    },
  ],
  exports: [SMS_SENDER],
})
export class SmsModule {}
