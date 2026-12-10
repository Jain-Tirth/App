import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { getClientIp, getUserAgent } from '../common/request-context';
import { AnalyticsEventDto, CohortQuery, CreateExperimentDto, FunnelQuery } from './dto/experiments.dto';
import { ExperimentsService } from './experiments.service';

const trail = (request: Request & { requestId?: string }) => ({ requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) });

@UseGuards(JwtAuthGuard)
@Controller()
export class ExperimentsController {
  constructor(private readonly experiments: ExperimentsService) {}

  /** The member's variant per surface ("ranking", "paywall") for experiments running now. */
  @Get('experiments/me')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.experiments.mine(user.sub);
  }

  @HttpCode(204)
  @Post('analytics/events')
  async event(@CurrentUser() user: AuthenticatedUser, @Body() dto: AnalyticsEventDto): Promise<void> {
    await this.experiments.recordEvent(user.sub, dto.name, dto.props);
  }
}

@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin')
export class ExperimentsAdminController {
  constructor(private readonly experiments: ExperimentsService) {}

  @Get('experiments')
  list() {
    return this.experiments.list();
  }

  @Post('experiments')
  create(@CurrentUser() admin: AuthenticatedUser, @Body() dto: CreateExperimentDto, @Req() request: Request) {
    return this.experiments.create(admin.sub, dto, trail(request));
  }

  @HttpCode(200)
  @Post('experiments/:id/start')
  start(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() request: Request) {
    return this.experiments.setStatus(admin.sub, id, 'running', trail(request));
  }

  @HttpCode(200)
  @Post('experiments/:id/stop')
  stop(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() request: Request) {
    return this.experiments.setStatus(admin.sub, id, 'stopped', trail(request));
  }

  @Get('analytics/funnel')
  funnel(@Query() query: FunnelQuery) {
    return this.experiments.funnel(query.days ?? 30);
  }

  @Get('analytics/cohorts')
  cohorts(@Query() query: CohortQuery) {
    return this.experiments.cohorts(query.weeks ?? 8);
  }
}
