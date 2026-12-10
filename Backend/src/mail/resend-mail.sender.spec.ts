import { MailDeliveryError } from './mail.types';
import { RESEND_API_URL, RESEND_TIMEOUT_MS, ResendMailSender } from './resend-mail.sender';

describe('ResendMailSender', () => {
  const config = { apiKey: 're_test_key', from: 'Dhobi Matrimony <no-reply@example.com>' };

  it('posts one email to the Resend API with the key, sender and timeout', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(new Response('{"id":"abc"}', { status: 200 }));
    const sender = new ResendMailSender(config, fetchImpl as unknown as typeof fetch);

    await sender.send({ to: 'member@example.com', subject: 'Code', text: 'Your code is 1234' });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(RESEND_API_URL);
    expect(init.method).toBe('POST');
    expect(init.headers.authorization).toBe('Bearer re_test_key');
    expect(JSON.parse(init.body)).toEqual({
      from: config.from,
      to: ['member@example.com'],
      subject: 'Code',
      text: 'Your code is 1234',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(RESEND_TIMEOUT_MS).toBe(10_000);
  });

  it('includes html only when given', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    const sender = new ResendMailSender(config, fetchImpl as unknown as typeof fetch);

    await sender.send({ to: 'a@example.com', subject: 's', text: 't', html: '<p>t</p>' });

    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).html).toBe('<p>t</p>');
  });

  it('throws MailDeliveryError with the status when Resend refuses', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(new Response('{"message":"domain not verified"}', { status: 403 }));
    const sender = new ResendMailSender(config, fetchImpl as unknown as typeof fetch);

    const failure = sender.send({ to: 'a@example.com', subject: 's', text: 't' });

    await expect(failure).rejects.toBeInstanceOf(MailDeliveryError);
    await expect(failure).rejects.toMatchObject({ status: 403 });
  });

  it('throws MailDeliveryError without a status when the network fails', async () => {
    const fetchImpl = jest.fn().mockRejectedValue(new Error('The operation was aborted due to timeout'));
    const sender = new ResendMailSender(config, fetchImpl as unknown as typeof fetch);

    await expect(
      sender.send({ to: 'a@example.com', subject: 's', text: 't' }),
    ).rejects.toMatchObject({ name: 'MailDeliveryError', status: null });
  });
});
