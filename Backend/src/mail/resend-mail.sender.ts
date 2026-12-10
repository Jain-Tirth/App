import { MailDeliveryError, type MailMessage, type MailSender } from './mail.types';

export const RESEND_API_URL = 'https://api.resend.com/emails';

/**
 * Timeout policy for the Resend boundary: one attempt, abandoned after this
 * many milliseconds. There is no retry; the caller surfaces the failure and the
 * member can ask for a new code.
 */
export const RESEND_TIMEOUT_MS = 10_000;

export interface ResendConfig {
  apiKey: string;
  from: string;
}

/** Sends through the Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export class ResendMailSender implements MailSender {
  constructor(
    private readonly config: ResendConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(message: MailMessage): Promise<void> {
    let response: Response;

    try {
      response = await this.fetchImpl(RESEND_API_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from: this.config.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        }),
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      });
    } catch (error) {
      throw new MailDeliveryError(
        `Resend could not be reached: ${(error as Error).message}`,
        null,
      );
    }

    if (!response.ok) {
      // The body names the problem (bad key, unverified domain) and never echoes the message.
      const detail = (await response.text()).slice(0, 300);
      throw new MailDeliveryError(
        `Resend refused the message with status ${response.status}: ${detail}`,
        response.status,
      );
    }
  }
}
