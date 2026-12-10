import { Logger } from '@nestjs/common';
import type { PushPayload, PushSender, PushTarget } from './push.types';

/** Development only: delivers nothing; logs the endpoint host and the tag. */
export class DevPushSender implements PushSender {
  readonly enabled = true;
  private readonly logger = new Logger(DevPushSender.name);

  constructor(readonly publicKey: string) {}

  async send(target: PushTarget, payload: PushPayload): Promise<void> {
    this.logger.log(`Push ${payload.tag} to ${new URL(target.endpoint).hostname} not delivered (development sender).`);
  }
}

/** PUSH_PROVIDER=none: no subscriptions are accepted and nothing is queued for push. */
export class DisabledPushSender implements PushSender {
  readonly enabled = false;
  readonly publicKey = null;

  async send(): Promise<void> {
    throw new Error('Push is disabled');
  }
}
