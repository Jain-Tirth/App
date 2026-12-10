import { createHmac } from 'node:crypto';
import { Module } from '@nestjs/common';
import { env } from '../config/env';
import { MAIL_SENDER, type MailSender } from '../mail/mail.types';
import { DevPasswordResetSender } from './dev-password-reset.sender';
import { MailPasswordResetSender } from './mail-password-reset.sender';
import {
  AdminPasswordResetController,
  MemberPasswordResetController,
} from './password-reset.controller';
import { PasswordResetService } from './password-reset.service';
import {
  PASSWORD_RESET_CLOCK,
  PASSWORD_RESET_CONFIG,
  PASSWORD_RESET_EXPOSE_CODE,
  PASSWORD_RESET_REPOSITORY,
  PASSWORD_RESET_SENDER,
  type PasswordResetSender,
} from './password-reset.types';
import { PostgresPasswordResetRepository } from './postgres-password-reset.repository';

@Module({
  controllers: [MemberPasswordResetController, AdminPasswordResetController],
  providers: [
    PasswordResetService,
    PostgresPasswordResetRepository,
    { provide: PASSWORD_RESET_REPOSITORY, useExisting: PostgresPasswordResetRepository },
    {
      provide: PASSWORD_RESET_CONFIG,
      useFactory: () => ({
        ...env.passwordReset,
        hashKey: createHmac('sha256', env.jwt.secret).update('password-reset-v1').digest('hex'),
      }),
    },
    { provide: PASSWORD_RESET_CLOCK, useValue: () => new Date() },
    // The same dev flag registration OTPs use (`!isProduction`). It only has
    // an effect while a sender exists, which is development only.
    { provide: PASSWORD_RESET_EXPOSE_CODE, useFactory: () => !env.isProduction },
    {
      // A real mail provider (Resend or SMTP) delivers by email wherever it is configured. Without one, only
      // development gets the dev sender; elsewhere the sender is null and the
      // flow fails closed.
      provide: PASSWORD_RESET_SENDER,
      inject: [MAIL_SENDER],
      useFactory: (mail: MailSender): PasswordResetSender | null =>
        env.mail.provider !== 'dev'
          ? new MailPasswordResetSender(mail, env.passwordReset.codeMinutes)
          : env.nodeEnv === 'development'
            ? new DevPasswordResetSender()
            : null,
    },
  ],
})
export class PasswordResetModule {}
