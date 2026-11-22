import { Injectable, Logger } from '@nestjs/common';
import type { PasswordResetMessage, PasswordResetSender } from './password-reset.types';

/** `jane.doe@example.com` becomes `j***@example.com`. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');

  if (at < 1) {
    return '***';
  }

  return `${email[0]}***${email.slice(at)}`;
}

/**
 * Development only: delivers nothing. It logs a masked line (never the code);
 * the API response carries the code when the dev flag is on.
 */
@Injectable()
export class DevPasswordResetSender implements PasswordResetSender {
  private readonly logger = new Logger(DevPasswordResetSender.name);

  async send(message: PasswordResetMessage): Promise<void> {
    this.logger.log(
      `Password reset code issued for ${maskEmail(message.email)} (${message.kind}); not delivered (development sender).`,
    );
  }
}
