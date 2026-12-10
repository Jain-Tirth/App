import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { AdminJwtAuthGuard } from '../../admin/admin-jwt-auth.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { ApiException } from '../../common/api-error';
import { computeChart, MANGLIK_RULE_SETS, type ChartResult, type ManglikRuleSet } from './chart-engine';

export class ChartPreviewDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  time?: string;

  @IsString()
  timezone!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;

  @IsOptional()
  @IsIn(['northIndian', 'southIndian'])
  style?: 'northIndian' | 'southIndian';

  @IsOptional()
  @IsIn(MANGLIK_RULE_SETS as unknown as string[])
  manglikRules?: ManglikRuleSet;
}

/**
 * Support tool for the dispute path (spec/07 section 3.3): recompute a chart from birth details and compare it with what the
 * member entered. It computes only; it never changes a member's profile. Members' own rashi and nakshatra stay as entered.
 */
@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/horoscope')
export class ChartAdminController {
  @HttpCode(200)
  @Post('chart-preview')
  preview(@Body() dto: ChartPreviewDto): ChartResult {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: dto.timezone });
    } catch {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'CHART_TIMEZONE_INVALID', 'That time zone is not recognised. Use a name like Asia/Kolkata.', null);
    }
    const parsed = Date.parse(`${dto.date}T00:00:00Z`);
    if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== dto.date) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'CHART_DATE_INVALID', 'That date does not exist.', null);
    }
    return computeChart({ date: dto.date, time: dto.time, timezone: dto.timezone, latitude: dto.latitude, longitude: dto.longitude, style: dto.style ?? 'northIndian', manglikRules: dto.manglikRules });
  }
}
