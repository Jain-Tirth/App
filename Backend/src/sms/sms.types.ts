export const SMS_SENDER = Symbol('SMS_SENDER');

/** One plain text SMS to an E.164 number. */
export interface SmsMessage {
  to: string;
  text: string;
}

/** Sends critical-event SMS (spec/06 section 6.1). The provider is decision D4. */
export interface SmsSender {
  readonly enabled: boolean;
  send(message: SmsMessage): Promise<void>;
}

/** The provider refused the message or could not be reached. */
export class SmsDeliveryError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'SmsDeliveryError';
  }
}
