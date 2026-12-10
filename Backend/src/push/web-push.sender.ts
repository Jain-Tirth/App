import { encryptPayload, vapidAuthorization, type VapidKeys } from './web-push.crypto';
import { PushDeliveryError, type PushPayload, type PushSender, type PushTarget } from './push.types';

/** How long the push service keeps an undelivered message (seconds). */
export const PUSH_TTL_SECONDS = 24 * 3600;
const REQUEST_TIMEOUT_MS = 10_000;

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: Buffer; signal: AbortSignal }) => Promise<{ status: number }>;

/** Sends one encrypted message to a browser push service with VAPID auth. */
export class WebPushSender implements PushSender {
  readonly enabled = true;
  readonly publicKey: string;

  constructor(
    private readonly vapid: VapidKeys,
    private readonly clock: () => Date = () => new Date(),
    private readonly fetchImpl: Fetch = fetch as unknown as Fetch,
  ) {
    this.publicKey = vapid.publicKey;
  }

  async send(target: PushTarget, payload: PushPayload, options: { urgent: boolean }): Promise<void> {
    const body = encryptPayload(Buffer.from(JSON.stringify(payload)), target);
    let status: number;
    try {
      const response = await this.fetchImpl(target.endpoint, {
        method: 'POST',
        headers: {
          Authorization: vapidAuthorization(target.endpoint, this.vapid, this.clock()),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: String(PUSH_TTL_SECONDS),
          Urgency: options.urgent ? 'high' : 'normal',
          Topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32),
        },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      status = response.status;
    } catch {
      throw new PushDeliveryError('Push service unreachable', null);
    }
    if (status < 200 || status >= 300) {
      throw new PushDeliveryError(`Push service answered ${status}`, status);
    }
  }
}
