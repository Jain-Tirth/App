import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { BiodataService } from './biodata.service';
import { BiodataPreferencesDto, BiodataQueryDto } from './dto/biodata.dto';

function sendPdf(response: Response, file: { pdf: Buffer; filename: string }, disposition: 'inline' | 'attachment'): void {
  response
    .status(200)
    .set({
      'Content-Type': 'application/pdf',
      'Content-Length': String(file.pdf.length),
      'Content-Disposition': `${disposition}; filename="${file.filename}"`,
      // Personal data: never cached by the browser or a shared proxy.
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    .send(file.pdf);
}

/** The member's own biodata. Available only after the profile is approved. */
@UseGuards(JwtAuthGuard)
@Controller('biodata')
export class BiodataController {
  constructor(private readonly biodata: BiodataService) {}

  @Get('preferences')
  preferences(@CurrentUser() user: AuthenticatedUser) {
    return this.biodata.getPreferences(user.sub);
  }

  @Put('preferences')
  setPreferences(@CurrentUser() user: AuthenticatedUser, @Body() dto: BiodataPreferencesDto) {
    return this.biodata.setPreferences(user.sub, dto);
  }

  /** Preview (inline) and download (attachment) are the same bytes. */
  @Get('me/pdf')
  async pdf(@CurrentUser() user: AuthenticatedUser, @Query() query: BiodataQueryDto, @Res() response: Response) {
    const { download, ...options } = query;
    const file = await this.biodata.download(user.sub, options);
    sendPdf(response, file, download === true ? 'attachment' : 'inline');
  }

  @HttpCode(201)
  @Post('share')
  share(@CurrentUser() user: AuthenticatedUser, @Body() dto: BiodataPreferencesDto) {
    return this.biodata.createShareLink(user.sub, dto);
  }
}

/** A forwarded biodata link: no login, a signed expiring token is the credential. */
@Controller('biodata/shared')
export class SharedBiodataController {
  constructor(private readonly biodata: BiodataService) {}

  @Get(':token')
  @Header('Referrer-Policy', 'no-referrer')
  async open(@Param('token') token: string, @Res() response: Response) {
    sendPdf(response, await this.biodata.openShared(token), 'inline');
  }
}

@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/biodata')
export class BiodataAdminController {
  constructor(private readonly biodata: BiodataService) {}

  @Get('stats')
  stats(@Query('days') days: string | undefined) {
    const parsed = Number(days);
    return this.biodata.stats(Number.isInteger(parsed) && parsed > 0 && parsed <= 365 ? parsed : 7);
  }
}
