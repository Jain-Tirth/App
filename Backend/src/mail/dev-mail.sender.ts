import { Logger } from '@nestjs/common';
import { maskEmail } from '../password-reset/dev-password-reset.sender';
import type { MailMessage, MailSender } from './mail.types';

/**
 * Development only: delivers nothing. It logs the masked recipient and the
 * subject, never the body, because the body may hold a one-time code.
 */
export class DevMailSender implements MailSender {
  private readonly logger = new Logger(DevMailSender.name);

  async send(message: MailMessage): Promise<void> {
    this.logger.log(
      `Email "${message.subject}" to ${maskEmail(message.to)} not delivered (development sender).`,
    );
  }
}
