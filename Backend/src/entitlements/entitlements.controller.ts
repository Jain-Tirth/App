import { Body, Controller, Get, Param, Patch, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { getClientIp, getUserAgent } from '../common/request-context';
import { BillingSettingsDto, EntitlementConfigDto } from './dto/entitlement-config.dto';
import type { AuditTrail } from './entitlement.types';
import { EntitlementsService } from './entitlements.service';

function trail(request: Request & { requestId?: string }): AuditTrail {
  return { requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) };
}

/** Member view: the caller's own resolved entitlements and the active plan catalogue. */
@UseGuards(JwtAuthGuard)
@Controller()
export class EntitlementsController {
  constructor(private readonly entitlements: EntitlementsService) {}

  @Get('entitlements/me')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.entitlements.resolve(user.sub);
  }

  @Get('billing/plans')
  plans() {
    return this.entitlements.catalogue();
  }
}

/** Admin configuration: the launch-mode switch and per-capability freeInLaunchMode (audited). */
@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/billing')
export class AdminEntitlementsController {
  constructor(private readonly entitlements: EntitlementsService) {}

  @Get('config')
  config() {
    return this.entitlements.config();
  }

  @Patch('settings')
  settings(@CurrentUser() admin: AuthenticatedUser, @Body() dto: BillingSettingsDto, @Req() request: Request) {
    return this.entitlements.setBillingEnabled(dto.billingEnabled, admin.sub, trail(request));
  }

  @Patch('entitlements/:key')
  entitlement(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('key') key: string,
    @Body() dto: EntitlementConfigDto,
    @Req() request: Request,
  ) {
    return this.entitlements.setFreeInLaunchMode(key, dto.freeInLaunchMode, admin.sub, trail(request));
  }
}
