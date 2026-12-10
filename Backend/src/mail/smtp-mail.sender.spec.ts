import { MailDeliveryError } from './mail.types';
import { SMTP_TIMEOUT_MS, SmtpMailSender, smtpTransportOptions, type SmtpTransport } from './smtp-mail.sender';

const config = { host: 'smtp.gmail.com', port: 465, user: 'dhobi2230@gmail.com', password: 'app-password-secret', from: 'Dhobi Matrimony <dhobi2230@gmail.com>' };

describe('SmtpMailSender', () => {
  it('sends one message with the configured sender', async () => {
    const sent: unknown[] = [];
    const transport: SmtpTransport = { sendMail: async (mail) => { sent.push(mail); return {}; } };
    await new SmtpMailSender(config.from, transport).send({ to: 'member@example.test', subject: 'Your code', text: 'Code 123456' });
    expect(sent).toEqual([{ from: config.from, to: 'member@example.test', subject: 'Your code', text: 'Code 123456' }]);
  });

  it('passes html only when there is some', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const transport: SmtpTransport = { sendMail: async (mail) => { sent.push(mail); return {}; } };
    await new SmtpMailSender(config.from, transport).send({ to: 'a@example.test', subject: 's', text: 't', html: '<p>t</p>' });
    expect(sent[0].html).toBe('<p>t</p>');
  });

  it('turns a refusal into MailDeliveryError with the SMTP code and no secret', async () => {
    const transport: SmtpTransport = {
      sendMail: async () => {
        throw Object.assign(new Error(`Invalid login for ${config.user} with ${config.password}`), { responseCode: 535, code: 'EAUTH' });
      },
    };
    const failure = await new SmtpMailSender(config.from, transport).send({ to: 'a@example.test', subject: 's', text: 'Code 123456' }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(MailDeliveryError);
    expect((failure as MailDeliveryError).status).toBe(535);
    expect((failure as MailDeliveryError).message).toBe('SMTP delivery failed with status 535 (EAUTH)');
    expect((failure as MailDeliveryError).message).not.toContain(config.password);
    expect((failure as MailDeliveryError).message).not.toContain('123456');
  });

  it('reports a network failure with a null status', async () => {
    const transport: SmtpTransport = { sendMail: async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); } };
    const failure = (await new SmtpMailSender(config.from, transport).send({ to: 'a@example.test', subject: 's', text: 't' }).catch((e: unknown) => e)) as MailDeliveryError;
    expect(failure.status).toBeNull();
    expect(failure.message).toBe('SMTP delivery failed (ETIMEDOUT)');
  });

  it('uses implicit TLS on 465 and requires STARTTLS on 587, with bounded timeouts', () => {
    expect(smtpTransportOptions(config)).toMatchObject({ secure: true, requireTLS: false, auth: { user: config.user, pass: config.password } });
    expect(smtpTransportOptions({ ...config, port: 587 })).toMatchObject({ secure: false, requireTLS: true });
    expect(smtpTransportOptions(config)).toMatchObject({ connectionTimeout: SMTP_TIMEOUT_MS, greetingTimeout: SMTP_TIMEOUT_MS, socketTimeout: SMTP_TIMEOUT_MS });
  });
});
