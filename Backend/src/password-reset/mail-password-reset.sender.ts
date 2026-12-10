import type { MailSender } from '../mail/mail.types';
import type { PasswordResetMessage, PasswordResetSender } from './password-reset.types';

/** Delivers the reset code by email through the shared mail sender. */
export class MailPasswordResetSender implements PasswordResetSender {
  constructor(
    private readonly mail: MailSender,
    private readonly codeMinutes: number,
  ) {}

  async send(message: PasswordResetMessage): Promise<void> {
    await this.mail.send({
      to: message.email,
      subject: 'Your Dhobi Matrimony password reset code',
      text:
        `Your password reset code is ${message.code}.\n\n` +
        `It expires in ${this.codeMinutes} minutes. If you did not ask to reset your password, ignore this email.`,
    });
  }
}
