import { createTransport } from 'nodemailer';
import { MailDeliveryError, type MailMessage, type MailSender } from './mail.types';

/** Same policy as the Resend boundary: one attempt, abandoned after this many milliseconds. */
export const SMTP_TIMEOUT_MS = 10_000;

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  /** Shown to members, for example `Dhobi Matrimony <dhobi2230@gmail.com>`. Gmail sends as the signed-in account. */
  from: string;
}

/** The part of a nodemailer transport this sender uses; tests pass a fake. */
export interface SmtpTransport {
  sendMail(mail: { from: string; to: string; subject: string; text: string; html?: string }): Promise<unknown>;
}

/** nodemailer options for a config: implicit TLS on 465, STARTTLS required elsewhere (587). */
export function smtpTransportOptions(config: SmtpConfig) {
  const implicitTls = config.port === 465;
  return {
    host: config.host,
    port: config.port,
    secure: implicitTls,
    requireTLS: !implicitTls,
    auth: { user: config.user, pass: config.password },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  };
}

/** Sends through an SMTP server (for example Gmail with a Google App Password). */
export class SmtpMailSender implements MailSender {
  constructor(
    private readonly from: string,
    private readonly transport: SmtpTransport,
  ) {}

  static create(config: SmtpConfig): SmtpMailSender {
    return new SmtpMailSender(config.from, createTransport(smtpTransportOptions(config)));
  }

  async send(message: MailMessage): Promise<void> {
    try {
      await this.transport.sendMail({
        from: this.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      });
    } catch (error) {
      // Only the SMTP code and nodemailer's error code: never the credentials or the message body.
      const failure = error as { responseCode?: number; code?: string };
      const status = typeof failure.responseCode === 'number' ? failure.responseCode : null;
      throw new MailDeliveryError(
        `SMTP delivery failed${status === null ? '' : ` with status ${status}`}${failure.code ? ` (${failure.code})` : ''}`,
        status,
      );
    }
  }
}
