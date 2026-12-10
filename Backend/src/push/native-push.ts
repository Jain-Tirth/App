import { createSign } from 'node:crypto';
import { PushDeliveryError, type PushPayload } from './push.types';

export const NATIVE_PUSH_SENDER = Symbol('NATIVE_PUSH_SENDER');

/** A phone app install that can be pushed to (a row of NativeDevices with a token). */
export interface NativePushTarget {
  deviceId: string;
  platform: 'ios' | 'android';
  pushToken: string;
}

export interface NativePushSender {
  readonly enabled: boolean;
  /** Throws PushDeliveryError; `gone` (token no longer valid) means the device's token must be dropped. */
  send(target: NativePushTarget, payload: PushPayload, options: { urgent: boolean }): Promise<void>;
}

export class DisabledNativePushSender implements NativePushSender {
  readonly enabled = false;
  async send(): Promise<void> {
    throw new PushDeliveryError('native push is not configured', null);
  }
}

export interface FcmConfig {
  projectId: string;
  clientEmail: string;
  /** PEM private key of the Firebase service account (newlines may arrive as the two characters \n). */
  privateKey: string;
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const REQUEST_TIMEOUT_MS = 10_000;

const b64url = (input: Buffer | string) => Buffer.from(input).toString('base64url');

/**
 * Firebase Cloud Messaging (HTTP v1). One sender serves Android directly and iOS through the APNs key uploaded to the
 * Firebase project, so the API never talks to Apple itself. Signs a short-lived service-account assertion, exchanges it
 * for an access token (cached until shortly before it expires) and posts one message per device token.
 */
export class FcmPushSender implements NativePushSender {
  readonly enabled = true;
  private cached: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly config: FcmConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private assertion(): string {
    const issuedAt = Math.floor(this.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
      JSON.stringify({ iss: this.config.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: issuedAt, exp: issuedAt + 3600 }),
    )}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(this.config.privateKey.replace(/\\n/g, '\n'));
    return `${unsigned}.${b64url(signature)}`;
  }

  private async accessToken(): Promise<string> {
    if (this.cached && this.cached.expiresAt > this.now()) return this.cached.token;
    let response: Response;
    try {
      response = await this.fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: this.assertion() }).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new PushDeliveryError('FCM token request failed', null);
    }
    if (!response.ok) throw new PushDeliveryError('FCM token request refused', response.status);
    const body = (await response.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
    if (!body?.access_token) throw new PushDeliveryError('FCM token response had no token', 502);
    this.cached = { token: body.access_token, expiresAt: this.now() + Math.max(60, (body.expires_in ?? 3600) - 60) * 1000 };
    return body.access_token;
  }

  async send(target: NativePushTarget, payload: PushPayload, options: { urgent: boolean }): Promise<void> {
    const token = await this.accessToken();
    let response: Response;
    try {
      response = await this.fetchImpl(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.config.projectId)}/messages:send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          message: {
            token: target.pushToken,
            notification: { title: payload.title, body: payload.body },
            // The app opens this backend deep link when the notification is tapped.
            data: { url: payload.url, tag: payload.tag },
            android: { priority: options.urgent ? 'HIGH' : 'NORMAL', notification: { tag: payload.tag } },
            apns: { headers: { 'apns-priority': options.urgent ? '10' : '5' }, payload: { aps: { 'thread-id': payload.tag } } },
          },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new PushDeliveryError('FCM unreachable', null);
    }
    if (response.ok) return;
    if (response.status === 401) this.cached = null;
    const detail = (await response.json().catch(() => null)) as { error?: { status?: string } } | null;
    // 404 UNREGISTERED and 400 INVALID_ARGUMENT both mean this token will never work again.
    const dead = response.status === 404 || (response.status === 400 && detail?.error?.status === 'INVALID_ARGUMENT');
    throw new PushDeliveryError(`FCM refused with ${response.status}`, dead ? 410 : response.status);
  }
}
