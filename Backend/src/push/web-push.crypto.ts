import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';

/**
 * Web Push message encryption (RFC 8291, aes128gcm content coding, RFC 8188)
 * and VAPID authentication (RFC 8292), on Node's built-in crypto only.
 */

/** One record carries the whole payload; push services accept up to 4096 bytes. */
export const RECORD_SIZE = 4096;
export const MAX_PAYLOAD_BYTES = 3_000;

export function fromBase64Url(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export function toBase64Url(value: Buffer): string {
  return value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function hkdf(ikm: Buffer, salt: Buffer, info: Buffer, length: number): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, salt, info, length));
}

export interface PushKeys {
  /** The subscription's P-256 public key, 65 bytes uncompressed, base64url. */
  p256dh: string;
  /** The subscription's 16 byte authentication secret, base64url. */
  auth: string;
}

/**
 * Encrypts `payload` for one subscription. `salt` and `senderKeys` are
 * parameters only so the RFC 8291 test vector can be reproduced.
 */
export function encryptPayload(
  payload: Buffer,
  keys: PushKeys,
  salt: Buffer = randomBytes(16),
  senderPrivateKey?: Buffer,
): Buffer {
  if (payload.length > MAX_PAYLOAD_BYTES) throw new Error('Push payload too large');
  const uaPublic = fromBase64Url(keys.p256dh);
  const authSecret = fromBase64Url(keys.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('Invalid p256dh key');
  if (authSecret.length !== 16) throw new Error('Invalid auth secret');

  const sender = createECDH('prime256v1');
  if (senderPrivateKey) sender.setPrivateKey(senderPrivateKey);
  else sender.generateKeys();
  const asPublic = sender.getPublicKey();
  const ecdhSecret = sender.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdf(ecdhSecret, authSecret, keyInfo, 32);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 marks the last (and only) record; no padding.
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([0x02])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

export interface VapidKeys {
  /** 65 byte uncompressed P-256 public key, base64url. */
  publicKey: string;
  /** 32 byte P-256 private scalar, base64url. */
  privateKey: string;
  /** mailto: or https: contact for the push service operator. */
  subject: string;
}

/** The `Authorization: vapid t=..., k=...` header for one push service origin. */
export function vapidAuthorization(endpoint: string, vapid: VapidKeys, now: Date, ttlSeconds = 12 * 3600): string {
  const publicKey = fromBase64Url(vapid.publicKey);
  if (publicKey.length !== 65) throw new Error('Invalid VAPID public key');
  const key = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: vapid.privateKey,
      x: toBase64Url(publicKey.subarray(1, 33)),
      y: toBase64Url(publicKey.subarray(33, 65)),
    },
    format: 'jwk',
  });
  const header = toBase64Url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = toBase64Url(
    Buffer.from(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(now.getTime() / 1000) + ttlSeconds,
        sub: vapid.subject,
      }),
    ),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${toBase64Url(signature)}, k=${vapid.publicKey}`;
}

/** Generates a VAPID key pair (used by scripts/generate-vapid-keys.ts). */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: toBase64Url(ecdh.getPublicKey()), privateKey: toBase64Url(ecdh.getPrivateKey()) };
}
