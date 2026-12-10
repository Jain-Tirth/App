import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto';
import {
  encryptPayload,
  fromBase64Url,
  generateVapidKeys,
  toBase64Url,
  vapidAuthorization,
} from './web-push.crypto';

/** Receiver side of RFC 8291, written independently of the sender for the round trip. */
function decrypt(body: Buffer, uaPrivate: Buffer, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idlen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const ua = createECDH('prime256v1');
  ua.setPrivateKey(uaPrivate);
  const shared = ua.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  expect(plain[plain.length - 1]).toBe(0x02);
  return plain.subarray(0, plain.length - 1);
}

// RFC 8291 section 5 test vector.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
};

describe('encryptPayload (RFC 8291)', () => {
  it('reproduces the RFC 8291 header and decrypts with the RFC receiver keys', () => {
    const body = encryptPayload(
      Buffer.from(RFC.plaintext),
      { p256dh: RFC.uaPublic, auth: RFC.auth },
      fromBase64Url(RFC.salt),
      fromBase64Url(RFC.asPrivate),
    );
    expect(toBase64Url(body.subarray(0, 16))).toBe(RFC.salt);
    expect(body.readUInt32BE(16)).toBe(4096);
    expect(body.readUInt8(20)).toBe(65);
    // The sender public key in the RFC header.
    expect(toBase64Url(body.subarray(21, 86))).toBe(
      'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    );
    expect(decrypt(body, fromBase64Url(RFC.uaPrivate), fromBase64Url(RFC.auth)).toString()).toBe(RFC.plaintext);
  });

  it('round-trips a random payload with fresh keys and a fresh salt each time', () => {
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    const auth = Buffer.alloc(16, 7);
    const keys = { p256dh: toBase64Url(ua.getPublicKey()), auth: toBase64Url(auth) };
    const a = encryptPayload(Buffer.from('{"title":"x"}'), keys);
    const b = encryptPayload(Buffer.from('{"title":"x"}'), keys);
    expect(a.equals(b)).toBe(false);
    expect(decrypt(a, ua.getPrivateKey(), auth).toString()).toBe('{"title":"x"}');
  });

  it('refuses malformed subscription keys and oversized payloads', () => {
    expect(() => encryptPayload(Buffer.from('x'), { p256dh: 'AAAA', auth: RFC.auth })).toThrow('Invalid p256dh key');
    expect(() => encryptPayload(Buffer.from('x'), { p256dh: RFC.uaPublic, auth: 'AAAA' })).toThrow('Invalid auth secret');
    expect(() => encryptPayload(Buffer.alloc(3001), { p256dh: RFC.uaPublic, auth: RFC.auth })).toThrow('too large');
  });
});

describe('vapidAuthorization (RFC 8292)', () => {
  it('signs an ES256 JWT for the endpoint origin that verifies with the public key', () => {
    const keys = generateVapidKeys();
    const now = new Date('2026-12-06T10:00:00.000Z');
    const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', { ...keys, subject: 'mailto:ops@example.test' }, now);
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, h, c, s, k] = match as RegExpExecArray;
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(fromBase64Url(h).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(fromBase64Url(c).toString())).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: now.getTime() / 1000 + 12 * 3600,
      sub: 'mailto:ops@example.test',
    });
    const pub = fromBase64Url(keys.publicKey);
    const key = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: toBase64Url(pub.subarray(1, 33)), y: toBase64Url(pub.subarray(33)) },
      format: 'jwk',
    });
    expect(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, fromBase64Url(s))).toBe(true);
  });
});
