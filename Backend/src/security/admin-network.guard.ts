import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { isAllowed, parseAllowlist } from './ip-allowlist';

/**
 * Optional network restriction for the admin API (SEC-17): when ADMIN_IP_ALLOWLIST is set, only those
 * addresses may call `/admin/*`. The client address is Express's `request.ip`, which honours TRUST_PROXY_HOPS;
 * the raw X-Forwarded-For header is never read here because anyone can send it.
 */
@Injectable()
export class AdminNetworkGuard implements CanActivate {
  private readonly list = env.security.adminIpAllowlist.length > 0 ? parseAllowlist(env.security.adminIpAllowlist) : null;

  canActivate(context: ExecutionContext): boolean {
    if (this.list === null || context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<Request>();
    // Express routes case-insensitively, so /API/V1/Admin/... reaches the admin controllers too.
    if (!/^\/api\/v1\/admin(\/|$)/i.test(request.path)) return true;
    if (isAllowed(request.ip ?? '', this.list)) return true;
    throw new ApiException(HttpStatus.FORBIDDEN, 'ADMIN_NETWORK_DENIED', 'The admin panel cannot be used from this network.', null);
  }
}
