import { HttpStatus } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiException } from '../common/api-error';
import { MailDeliveryError, type MailMessage, type MailSender } from '../mail/mail.types';
import { OtpService } from './otp.service';

jest.mock('../config/env', () => ({
  env: { jwt: { secret: 'test-secret' } },
}));

function harness(send: MailSender['send']) {
  const sent: MailMessage[] = [];
  const mail: MailSender = {
    send: async (message) => {
      sent.push(message);
      return send(message);
    },
  };
  const service = new OtpService(new JwtService({ secret: 'test-secret' }), mail);

  return { service, sent };
}

describe('OtpService', () => {
  it('emails the code to the member', async () => {
    const { service, sent } = harness(async () => undefined);

    await service.deliver('asha@example.com', '4821');

    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('asha@example.com');
    expect(sent[0].subject).toContain('4821');
    expect(sent[0].text).toContain('4821');
  });

  it('turns a provider failure into 503 OTP_DELIVERY_FAILED', async () => {
    const { service } = harness(async () => {
      throw new MailDeliveryError('Resend refused the message with status 403', 403);
    });

    const failure = service.deliver('asha@example.com', '4821');

    await expect(failure).rejects.toBeInstanceOf(ApiException);
    await expect(failure).rejects.toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: 'OTP_DELIVERY_FAILED',
    });
  });

  it('lets unexpected errors propagate unchanged', async () => {
    const { service } = harness(async () => {
      throw new TypeError('bug');
    });

    await expect(service.deliver('asha@example.com', '4821')).rejects.toBeInstanceOf(TypeError);
  });

  it('verifies a code only against the token it was issued with', async () => {
    const { service } = harness(async () => undefined);
    const issued = await service.issueOtp({ id: 'user-1', mobile: '+919876543210' });

    expect(service.verifyOtpToken(issued.otpToken, '+919876543210', issued.otpCode)).toBe('user-1');
    const wrong = issued.otpCode === '1111' ? '2222' : '1111';
    expect(() => service.verifyOtpToken(issued.otpToken, '+919876543210', wrong)).toThrow('Invalid OTP.');
  });
});
