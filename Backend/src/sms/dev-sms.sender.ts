import { Logger } from '@nestjs/common';
import type { SmsMessage, SmsSender } from './sms.types';

/** "+919876543210" becomes "+91******3210". */
export function maskMobile(value: string): string {
  return value.length <= 6 ? '******' : `${value.slice(0, 3)}${'*'.repeat(value.length - 7)}${value.slice(-4)}`;
}

/**
 * Development only: delivers nothing and logs the masked number, never the
 * text. The env schema refuses it in production.
 */
export class DevSmsSender implements SmsSender {
  readonly enabled = true;
  private readonly logger = new Logger(DevSmsSender.name);

  async send(message: SmsMessage): Promise<void> {
    this.logger.log(`SMS to ${maskMobile(message.to)} not delivered (development sender).`);
  }
}

/** SMS switched off (SMS_PROVIDER=none): nothing is queued for the sms channel. */
export class DisabledSmsSender implements SmsSender {
  readonly enabled = false;

  async send(): Promise<void> {
    throw new Error('SMS is disabled');
  }
}
