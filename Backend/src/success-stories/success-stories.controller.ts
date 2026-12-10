import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { IsIn, IsOptional } from 'class-validator';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { getClientIp, getUserAgent } from '../common/request-context';
import { RejectSuccessStoryDto, SubmitSuccessStoryDto } from './dto/success-story.dto';
import { SuccessStoriesService } from './success-stories.service';

export class StoryStatusQuery {
  @IsOptional()
  @IsIn(['pendingReview', 'published', 'rejected', 'withdrawn', 'awaitingPartner', 'declined'])
  status?: string;
}

const trail = (request: Request & { requestId?: string }) => ({ requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) });

@UseGuards(JwtAuthGuard)
@Controller('success-stories')
export class SuccessStoriesController {
  constructor(private readonly stories: SuccessStoriesService) {}

  @Post()
  submit(@CurrentUser() user: AuthenticatedUser, @Body() dto: SubmitSuccessStoryDto) {
    return this.stories.submit(user.sub, dto);
  }

  @Get('mine')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.stories.mine(user.sub);
  }

  @HttpCode(200)
  @Post(':id/consent')
  consent(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.stories.consent(user.sub, id, true);
  }

  @HttpCode(200)
  @Post(':id/decline')
  decline(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.stories.consent(user.sub, id, false);
  }

  @HttpCode(200)
  @Post(':id/withdraw')
  withdraw(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.stories.withdraw(user.sub, id);
  }
}

/** Public page data: no sign-in, first names only. */
@Controller('public/success-stories')
export class PublicSuccessStoriesController {
  constructor(private readonly stories: SuccessStoriesService) {}

  @Get()
  list() {
    return this.stories.published();
  }
}

@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/success-stories')
export class SuccessStoriesAdminController {
  constructor(private readonly stories: SuccessStoriesService) {}

  @Get()
  list(@Query() query: StoryStatusQuery) {
    return this.stories.adminList(query.status ?? 'pendingReview');
  }

  @HttpCode(200)
  @Post(':id/approve')
  approve(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() request: Request) {
    return this.stories.review(admin.sub, id, { approve: true }, trail(request));
  }

  @HttpCode(200)
  @Post(':id/reject')
  reject(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: RejectSuccessStoryDto, @Req() request: Request) {
    return this.stories.review(admin.sub, id, { approve: false, reason: dto.reason }, trail(request));
  }
}
