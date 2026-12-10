import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { getClientIp, getUserAgent } from '../common/request-context';
import { ClientListQuery, EnrolClientDto, ProposeIntroductionDto, ScheduleMeetingDto, SetClientStatusDto, UpdateMeetingDto } from './dto/elite.dto';
import { EliteService } from './elite.service';

const trail = (request: Request & { requestId?: string }) => ({ requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) });

@UseGuards(JwtAuthGuard)
@Controller('elite')
export class EliteController {
  constructor(private readonly elite: EliteService) {}

  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.elite.me(user.sub);
  }

  @HttpCode(200)
  @Post('introductions/:id/accept')
  accept(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.elite.respond(user.sub, id, true);
  }

  @HttpCode(200)
  @Post('introductions/:id/decline')
  decline(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.elite.respond(user.sub, id, false);
  }
}

/** The relationship-manager workspace. Works while the member switch is off, so RMs can prepare. */
@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/elite')
export class EliteAdminController {
  constructor(private readonly elite: EliteService) {}

  @Get('clients')
  clients(@CurrentUser() admin: AuthenticatedUser, @Query() query: ClientListQuery) {
    return this.elite.listClients(admin.sub, query.scope ?? 'all', query.status);
  }

  @Post('clients')
  enrol(@CurrentUser() admin: AuthenticatedUser, @Body() dto: EnrolClientDto, @Req() request: Request) {
    return this.elite.enrol(admin.sub, dto, trail(request));
  }

  @Get('clients/:userId')
  detail(@CurrentUser() admin: AuthenticatedUser, @Param('userId', new ParseUUIDPipe()) userId: string, @Req() request: Request) {
    return this.elite.clientDetail(userId, admin.sub, trail(request));
  }

  @Patch('clients/:userId')
  setStatus(@CurrentUser() admin: AuthenticatedUser, @Param('userId', new ParseUUIDPipe()) userId: string, @Body() dto: SetClientStatusDto, @Req() request: Request) {
    return this.elite.setClientStatus(admin.sub, userId, dto.status, trail(request));
  }

  @Post('clients/:userId/introductions')
  propose(@CurrentUser() admin: AuthenticatedUser, @Param('userId', new ParseUUIDPipe()) userId: string, @Body() dto: ProposeIntroductionDto, @Req() request: Request) {
    return this.elite.propose(admin.sub, userId, dto, trail(request));
  }

  @Post('clients/:userId/meetings')
  schedule(@CurrentUser() admin: AuthenticatedUser, @Param('userId', new ParseUUIDPipe()) userId: string, @Body() dto: ScheduleMeetingDto, @Req() request: Request) {
    return this.elite.scheduleMeeting(admin.sub, userId, dto, trail(request));
  }

  @Patch('meetings/:id')
  updateMeeting(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateMeetingDto, @Req() request: Request) {
    return this.elite.updateMeeting(id, dto, admin.sub, trail(request));
  }
}
