import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards, HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ApiException } from '../common/api-error';
import { getClientIp, getUserAgent } from '../common/request-context';
import { DatabaseService } from '../database/database.service';
import { writeAudit } from '../operations/admin-audit';
import { SecurityMonitor } from './security-monitor.service';

@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/security')
export class SecurityAdminController {
  constructor(
    private readonly monitor: SecurityMonitor,
    private readonly db: DatabaseService,
  ) {}

  @Get('alerts')
  alerts(@Query('status') status?: string) {
    return this.monitor.listAlerts(status === 'open' || status === 'acknowledged' ? status : undefined);
  }

  /** Checks the rules right now (the scheduler does this every minute); handy after changing a threshold. */
  @HttpCode(HttpStatus.OK)
  @Post('evaluate')
  async evaluate(@CurrentUser() admin: AuthenticatedUser, @Req() request: Request & { requestId?: string }) {
    const raised = await this.monitor.evaluate();
    await this.db.transaction((client) =>
      writeAudit(client, admin.sub, 'security.evaluate', `raised ${raised.length}`, { requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) }, new Date()),
    );
    return { raised: raised.map((alert) => ({ id: alert.id, type: alert.rule.type, count: alert.count })) };
  }

  @HttpCode(HttpStatus.OK)
  @Post('alerts/:id/acknowledge')
  async acknowledge(@CurrentUser() admin: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Req() request: Request & { requestId?: string }) {
    const done = await this.monitor.acknowledge(id, admin.sub);
    if (!done) throw new ApiException(HttpStatus.NOT_FOUND, 'ALERT_NOT_FOUND', 'That alert does not exist or was already acknowledged.', null);
    await this.db.transaction((client) =>
      writeAudit(client, admin.sub, 'security.alert.acknowledge', `alert ${id}`, { requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) }, new Date()),
    );
    return { status: 'acknowledged' as const };
  }
}
