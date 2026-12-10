import { Body, Controller, Delete, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { getUserAgent } from '../common/request-context';
import { PushSubscriptionDto, PushUnsubscribeDto } from './dto/push-subscription.dto';
import { PushSubscriptionsService } from './push-subscriptions.service';

/** Web Push subscription management for the signed-in member. */
@UseGuards(JwtAuthGuard)
@Controller('push')
export class PushSubscriptionsController {
  constructor(private readonly subscriptions: PushSubscriptionsService) {}

  @Get('config')
  config() {
    return this.subscriptions.config();
  }

  @Post('subscriptions')
  subscribe(@CurrentUser() user: AuthenticatedUser, @Body() dto: PushSubscriptionDto, @Req() request: Request) {
    return this.subscriptions.subscribe(user.sub, dto, getUserAgent(request));
  }

  @HttpCode(204)
  @Delete('subscriptions')
  async unsubscribe(@CurrentUser() user: AuthenticatedUser, @Body() dto: PushUnsubscribeDto): Promise<void> {
    await this.subscriptions.unsubscribe(user.sub, dto.endpoint);
  }
}
