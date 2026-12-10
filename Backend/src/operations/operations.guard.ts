import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ApiException } from '../common/api-error';
import { OpsSettingsService } from './ops-settings.service';
import { isOlder } from './version';

/**
 * Paths that keep working in maintenance mode and for old clients: the admin API (so the team can switch
 * maintenance off), the public config the apps read to learn the state, payment webhooks (a dropped webhook
 * is a lost payment), and health checks.
 */
const ALWAYS_OPEN = [/^\/api\/v1\/admin(\/|$)/, /^\/api\/v1\/app\/config$/, /^\/api\/v1\/billing\/webhooks(\/|$)/, /^\/api\/v1\/health(\/|$)/, /^\/\.well-known\//];

const PLATFORMS = ['web', 'android', 'ios'] as const;

/**
 * Maintenance mode answers 503 with `Retry-After`; a client that says it is too old
 * (`X-App-Platform` + `X-App-Version` below the minimum) gets 426. A client that sends neither header is not
 * blocked: the gate can only stop apps that identify themselves.
 */
@Injectable()
export class OperationsGate implements CanActivate {
  constructor(private readonly settings: OpsSettingsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<Request>();
    if (ALWAYS_OPEN.some((pattern) => pattern.test(request.path))) return true;
    const { maintenance, minVersion } = await this.settings.snapshot();
    if (maintenance.enabled) {
      throw new ApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'MAINTENANCE',
        maintenance.message || 'We are making improvements and will be back shortly.',
        { until: maintenance.until },
        { 'Retry-After': '60' },
      );
    }
    const platform = String(request.header('x-app-platform') ?? '').toLowerCase();
    const version = String(request.header('x-app-version') ?? '');
    if ((PLATFORMS as readonly string[]).includes(platform) && isOlder(version, minVersion[platform as (typeof PLATFORMS)[number]])) {
      throw new ApiException(426 as HttpStatus, 'UPGRADE_REQUIRED', 'Please update the app to keep using it.', { minimum: minVersion[platform as (typeof PLATFORMS)[number]] });
    }
    return true;
  }
}
