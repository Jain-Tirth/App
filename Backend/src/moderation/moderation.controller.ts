import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { getClientIp, getUserAgent } from '../common/request-context';
import type { AuditTrail } from '../entitlements/entitlement.types';
import { ReportQueueQueryDto, ResolveReportDto, UnhideDto } from './dto/moderation.dto';
import { ModerationService } from './moderation.service';

function trail(request: Request & { requestId?: string }): AuditTrail {
  return { requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) };
}

@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin')
export class ModerationAdminController {
  constructor(private readonly moderation: ModerationService) {}

  @Get('reports')
  queue(@Query() query: ReportQueueQueryDto) {
    return this.moderation.queue(query.status);
  }

  @Get('reports/:id')
  report(@Param('id', ParseUUIDPipe) id: string) {
    return this.moderation.get(id);
  }

  @HttpCode(200)
  @Post('reports/:id/resolve')
  resolve(@CurrentUser() admin: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveReportDto, @Req() request: Request) {
    return this.moderation.resolve(admin.sub, id, dto.outcome, dto.note, trail(request));
  }

  @HttpCode(200)
  @Post('members/:userId/unhide')
  unhide(@CurrentUser() admin: AuthenticatedUser, @Param('userId', ParseUUIDPipe) userId: string, @Body() dto: UnhideDto, @Req() request: Request) {
    return this.moderation.unhide(admin.sub, userId, dto.note, trail(request));
  }
}
