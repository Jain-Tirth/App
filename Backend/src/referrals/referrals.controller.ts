import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { IsString, MaxLength } from 'class-validator';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { ReferralsService } from './referrals.service';

export class ReferralVisitDto {
  @IsString()
  @MaxLength(20)
  code!: string;
}

@Controller('referrals')
export class ReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  @UseGuards(JwtAuthGuard)
  @Get('me')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.referrals.mine(user.sub);
  }

  /** Public: the signup page reports that an invite link was opened. Always 204, whatever the code. */
  @Post('visits')
  @HttpCode(204)
  async visit(@Body() dto: ReferralVisitDto) {
    await this.referrals.recordVisit(dto.code);
  }
}

@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/referrals')
export class ReferralsAdminController {
  constructor(private readonly referrals: ReferralsService) {}

  @Get('summary')
  summary() {
    return this.referrals.summary();
  }
}
