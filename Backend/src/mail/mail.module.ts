import { Global, Module } from '@nestjs/common';
import { env } from '../config/env';
import { DevMailSender } from './dev-mail.sender';
import { MAIL_SENDER, type MailSender } from './mail.types';
import { ResendMailSender } from './resend-mail.sender';
import { SmtpMailSender } from './smtp-mail.sender';

/** One mail sender for the whole API. The env schema forbids the dev sender in production. */
@Global()
@Module({
  providers: [
    {
      provide: MAIL_SENDER,
      useFactory: (): MailSender => {
        const mail = env.mail;

        if (mail.provider === 'resend') return new ResendMailSender({ apiKey: mail.resendApiKey, from: mail.from });
        if (mail.provider === 'smtp') return SmtpMailSender.create({ ...mail.smtp, from: mail.from });
        return new DevMailSender();
      },
    },
  ],
  exports: [MAIL_SENDER],
})
export class MailModule {}
