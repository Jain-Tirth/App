export const MAIL_SENDER = Symbol('MAIL_SENDER');

/** One plain transactional email. `text` is always sent; `html` is optional. */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Delivers transactional email (OTP codes, reminders). */
export interface MailSender {
  send(message: MailMessage): Promise<void>;
}

/** The provider refused the message or could not be reached. */
export class MailDeliveryError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'MailDeliveryError';
  }
}
