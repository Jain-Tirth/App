import { createVerify, generateKeyPairSync } from 'node:crypto';
import { DisabledNativePushSender, FcmPushSender } from './native-push';
import { PushDeliveryError } from './push.types';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const target = { deviceId: 'dev-12345678', platform: 'android' as const, pushToken: 'fcm-token-1' };
const payload = { title: 'New interest', body: 'Someone liked you', url: '/app/interests', tag: 'n-1' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function sender(fetchImpl: jest.Mock, now = () => 1_800_000_000_000) {
  return new FcmPushSender({ projectId: 'proj-1', clientEmail: 'svc@proj-1.iam.gserviceaccount.com', privateKey: pem.replace(/\n/g, '\\n') }, fetchImpl as unknown as typeof fetch, now);
}

describe('FcmPushSender', () => {
  it('signs a service-account assertion, exchanges it for a token and posts the message', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(json(200, { access_token: 'ya29.token', expires_in: 3600 }))
      .mockResolvedValueOnce(json(200, { name: 'projects/proj-1/messages/1' }));
    await sender(fetchImpl).send(target, payload, { urgent: true });

    const [tokenUrl, tokenInit] = fetchImpl.mock.calls[0];
    expect(tokenUrl).toBe('https://oauth2.googleapis.com/token');
    const assertion = new URLSearchParams(tokenInit.body as string).get('assertion') as string;
    const [h, c, s] = assertion.split('.');
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toMatchObject({ iss: 'svc@proj-1.iam.gserviceaccount.com', aud: 'https://oauth2.googleapis.com/token', exp: 1_800_003_600 });
    expect(createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(s, 'base64url'))).toBe(true);

    const [sendUrl, sendInit] = fetchImpl.mock.calls[1];
    expect(sendUrl).toBe('https://fcm.googleapis.com/v1/projects/proj-1/messages:send');
    expect(sendInit.headers.authorization).toBe('Bearer ya29.token');
    const message = JSON.parse(sendInit.body as string).message;
    expect(message).toMatchObject({ token: 'fcm-token-1', notification: { title: 'New interest' }, data: { url: '/app/interests', tag: 'n-1' }, android: { priority: 'HIGH' }, apns: { headers: { 'apns-priority': '10' } } });
  });

  it('reuses the access token until shortly before it expires', async () => {
    let now = 1_800_000_000_000;
    const fetchImpl = jest.fn().mockImplementation(async (url: string) => (url.includes('oauth2') ? json(200, { access_token: 't', expires_in: 3600 }) : json(200, {})));
    const fcm = sender(fetchImpl, () => now);
    await fcm.send(target, payload, { urgent: false });
    await fcm.send(target, payload, { urgent: false });
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes('oauth2'))).toHaveLength(1);
    now += 3600 * 1000;
    await fcm.send(target, payload, { urgent: false });
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes('oauth2'))).toHaveLength(2);
  });

  it('treats an unregistered or invalid token as gone, and other refusals as retryable', async () => {
    const auth = () => json(200, { access_token: 't', expires_in: 3600 });
    const unregistered = jest.fn().mockResolvedValueOnce(auth()).mockResolvedValueOnce(json(404, { error: { status: 'NOT_FOUND' } }));
    await expect(sender(unregistered).send(target, payload, { urgent: false })).rejects.toMatchObject({ gone: true });
    const invalid = jest.fn().mockResolvedValueOnce(auth()).mockResolvedValueOnce(json(400, { error: { status: 'INVALID_ARGUMENT' } }));
    await expect(sender(invalid).send(target, payload, { urgent: false })).rejects.toMatchObject({ gone: true });
    const busy = jest.fn().mockResolvedValueOnce(auth()).mockResolvedValueOnce(json(503, {}));
    const error = await sender(busy).send(target, payload, { urgent: false }).catch((e) => e);
    expect(error).toBeInstanceOf(PushDeliveryError);
    expect(error).toMatchObject({ status: 503, gone: false });
  });

  it('reports an unreachable service as a transient failure with no status', async () => {
    const down = jest.fn().mockRejectedValue(new Error('network'));
    await expect(sender(down).send(target, payload, { urgent: false })).rejects.toMatchObject({ status: null, gone: false });
  });
});

describe('DisabledNativePushSender', () => {
  it('is off and refuses to send', async () => {
    const off = new DisabledNativePushSender();
    expect(off.enabled).toBe(false);
    await expect(off.send()).rejects.toBeInstanceOf(PushDeliveryError);
  });
});
