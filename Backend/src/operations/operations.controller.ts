import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { getClientIp, getUserAgent } from '../common/request-context';
import type { AuditTrail } from '../entitlements/entitlement.types';
import { BroadcastService } from './broadcast.service';
import {
  BroadcastDto,
  CreateTaxonomyDto,
  CreateTicketDto,
  MaintenanceDto,
  MinVersionDto,
  ReplyDto,
  SetFlagDto,
  TicketQueueQueryDto,
  UpdateTaxonomyDto,
  UpdateTicketDto,
} from './dto/operations.dto';
import { OperationsAdminService } from './operations-admin.service';
import { SupportService } from './support.service';
import { TaxonomyService } from './taxonomy.service';

function trail(request: Request & { requestId?: string }): AuditTrail {
  return { requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) };
}

/** What every app asks on start-up. Public, tiny, cacheable for a few seconds. */
@Controller('app')
export class AppConfigController {
  constructor(private readonly operations: OperationsAdminService) {}

  @Get('config')
  @Header('Cache-Control', 'public, max-age=10')
  config() {
    return this.operations.publicConfig();
  }
}

@Controller('taxonomy')
export class TaxonomyController {
  constructor(private readonly taxonomy: TaxonomyService) {}

  @Get(':kind')
  @Header('Cache-Control', 'public, max-age=60')
  list(@Param('kind') kind: string) {
    return this.taxonomy.publicList(kind);
  }
}

@UseGuards(JwtAuthGuard)
@Controller('support/tickets')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @HttpCode(201)
  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTicketDto) {
    return this.support.create(user.sub, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.support.listMine(user.sub);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.getMine(user.sub, id);
  }

  @HttpCode(201)
  @Post(':id/replies')
  reply(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyDto) {
    return this.support.reply(user.sub, id, dto.message);
  }

  @Post(':id/close')
  close(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.close(user.sub, id);
  }
}

@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/operations')
export class OperationsAdminController {
  constructor(
    private readonly operations: OperationsAdminService,
    private readonly taxonomy: TaxonomyService,
    private readonly broadcasts: BroadcastService,
    private readonly support: SupportService,
  ) {}

  @Get('state')
  state() {
    return this.operations.current();
  }

  @Get('flags')
  flags() {
    return this.operations.listFlags();
  }

  @Put('flags/:key')
  setFlag(@CurrentUser() admin: AuthenticatedUser, @Param('key') key: string, @Body() dto: SetFlagDto, @Req() request: Request) {
    return this.operations.setFlag(admin.sub, key, dto.enabled, dto.description, trail(request));
  }

  @HttpCode(204)
  @Delete('flags/:key')
  async deleteFlag(@CurrentUser() admin: AuthenticatedUser, @Param('key') key: string, @Req() request: Request): Promise<void> {
    await this.operations.deleteFlag(admin.sub, key, trail(request));
  }

  @Put('maintenance')
  maintenance(@CurrentUser() admin: AuthenticatedUser, @Body() dto: MaintenanceDto, @Req() request: Request) {
    return this.operations.setMaintenance(admin.sub, dto, trail(request));
  }

  @Put('min-version')
  minVersion(@CurrentUser() admin: AuthenticatedUser, @Body() dto: MinVersionDto, @Req() request: Request) {
    return this.operations.setMinVersion(admin.sub, dto, trail(request));
  }

  // ----- support queue -----

  @Get('support/tickets')
  queue(@Query() query: TicketQueueQueryDto) {
    return this.support.queue(query);
  }

  @Get('support/tickets/:id')
  ticket(@CurrentUser() admin: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Req() request: Request) {
    return this.support.getForTeam(id, admin.sub, trail(request));
  }

  @HttpCode(201)
  @Post('support/tickets/:id/replies')
  teamReply(@CurrentUser() admin: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyDto, @Req() request: Request) {
    return this.support.teamReply(admin.sub, id, dto.message, trail(request));
  }

  @Patch('support/tickets/:id')
  updateTicket(@CurrentUser() admin: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTicketDto, @Req() request: Request) {
    return this.support.teamUpdate(admin.sub, id, dto, trail(request));
  }

  // ----- taxonomy -----

  @Get('taxonomy')
  taxonomyList(@Query('kind') kind?: string) {
    return this.taxonomy.adminList(kind);
  }

  @HttpCode(201)
  @Post('taxonomy')
  taxonomyCreate(@CurrentUser() admin: AuthenticatedUser, @Body() dto: CreateTaxonomyDto, @Req() request: Request) {
    return this.taxonomy.create(admin.sub, dto, trail(request));
  }

  @Patch('taxonomy/:id')
  taxonomyUpdate(@CurrentUser() admin: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTaxonomyDto, @Req() request: Request) {
    return this.taxonomy.update(admin.sub, id, dto, trail(request));
  }

  // ----- broadcasts -----

  @HttpCode(202)
  @Post('broadcasts')
  broadcast(@CurrentUser() admin: AuthenticatedUser, @Body() dto: BroadcastDto, @Req() request: Request) {
    return this.broadcasts.create(admin.sub, dto, trail(request));
  }

  @Get('broadcasts')
  broadcastList() {
    return this.broadcasts.list();
  }

  @Get('broadcasts/:id')
  broadcastGet(@Param('id', ParseUUIDPipe) id: string) {
    return this.broadcasts.get(id);
  }
}
