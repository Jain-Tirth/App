import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { getClientIp, getUserAgent } from '../common/request-context';
import { CreateEventDto, EventReportDto, ParticipantActionDto, ReportDto, StartCallDto, UpdateEventDto } from './dto/video.dto';
import { EventsService } from './events.service';
import { VideoService } from './video.service';

const trail = (request: Request & { requestId?: string }) => ({ requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) });

@UseGuards(JwtAuthGuard)
@Controller('video')
export class VideoController {
  constructor(private readonly video: VideoService) {}

  @Get('status')
  status() {
    return this.video.status();
  }

  @Get('calls')
  history(@CurrentUser() user: AuthenticatedUser) {
    return this.video.history(user.sub);
  }

  @Get('calls/incoming')
  incoming(@CurrentUser() user: AuthenticatedUser) {
    return this.video.incoming(user.sub);
  }

  @Post('calls')
  start(@CurrentUser() user: AuthenticatedUser, @Body() dto: StartCallDto) {
    return this.video.start(user.sub, dto.conversationId, dto.mode ?? 'video');
  }

  @Get('calls/:id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.video.get(user.sub, id);
  }

  @HttpCode(200)
  @Post('calls/:id/accept')
  accept(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.video.accept(user.sub, id);
  }

  @HttpCode(200)
  @Post('calls/:id/decline')
  decline(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.video.decline(user.sub, id);
  }

  @HttpCode(200)
  @Post('calls/:id/cancel')
  cancel(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.video.cancel(user.sub, id);
  }

  @HttpCode(200)
  @Post('calls/:id/end')
  end(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.video.end(user.sub, id);
  }

  @HttpCode(200)
  @Post('calls/:id/token')
  token(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.video.token(user.sub, id);
  }

  @Post('calls/:id/report')
  report(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ReportDto) {
    return this.video.report(user.sub, id, dto);
  }
}

@UseGuards(JwtAuthGuard)
@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.events.list(user.sub);
  }

  @HttpCode(200)
  @Post(':id/register')
  register(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.events.register(user.sub, id);
  }

  @Delete(':id/register')
  withdraw(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.events.withdraw(user.sub, id);
  }

  @Get(':id/gallery')
  gallery(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.events.gallery(user.sub, id);
  }

  @HttpCode(200)
  @Post(':id/token')
  token(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.events.token(user.sub, id);
  }

  @Post(':id/report')
  report(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: EventReportDto) {
    return this.events.report(user.sub, id, dto);
  }
}

@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/events')
export class EventsAdminController {
  constructor(private readonly events: EventsService) {}

  @Get()
  list() {
    return this.events.adminList();
  }

  @Post()
  create(@CurrentUser() admin: AuthenticatedUser, @Body() dto: CreateEventDto, @Req() request: Request) {
    return this.events.create(admin.sub, dto, trail(request));
  }

  @Get(':id')
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.events.adminDetail(id);
  }

  @Patch(':id')
  update(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateEventDto, @Req() request: Request) {
    return this.events.update(admin.sub, id, dto, trail(request));
  }

  @HttpCode(200)
  @Post(':id/participants/:userId/mute')
  mute(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Param('userId', new ParseUUIDPipe()) userId: string, @Body() dto: ParticipantActionDto, @Req() request: Request) {
    return this.events.moderate(admin.sub, id, userId, dto.muted === false ? 'unmute' : 'mute', trail(request));
  }

  @HttpCode(200)
  @Post(':id/participants/:userId/remove')
  remove(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Param('userId', new ParseUUIDPipe()) userId: string, @Req() request: Request) {
    return this.events.moderate(admin.sub, id, userId, 'remove', trail(request));
  }
}
