import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { UserIdPipe } from '../admin/review/user-id.pipe';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { getClientIp, getUserAgent } from '../common/request-context';
import { ProfileRefPipe } from '../discovery/profile-ref.pipe';
import { ApprovedProfileGuard } from '../profiles/profile-status.guards';
import { JanampatriCompleteDto, JanampatriUploadDto } from './dto/janampatri.dto';
import { SaveHoroscopeDto } from './dto/save-horoscope.dto';
import { GunaMilanService } from './guna-milan.service';
import { HoroscopeService } from './horoscope.service';
import { JanampatriService } from './janampatri.service';

/** The member's own horoscope section; editable at any time (spec/03 section 11: Edit "Free"). */
@UseGuards(JwtAuthGuard)
@Controller('profiles/me/horoscope')
export class OwnHoroscopeController {
  constructor(
    private readonly horoscope: HoroscopeService,
    private readonly janampatri: JanampatriService,
  ) {}

  @Get()
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.horoscope.getOwn(user);
  }

  @Put()
  save(@CurrentUser() user: AuthenticatedUser, @Body() dto: SaveHoroscopeDto) {
    return this.horoscope.saveOwn(user, dto);
  }

  /** Step 1 of an upload: a short-lived URL the browser PUTs the file to. */
  @Post('janampatri/uploads')
  requestUpload(@CurrentUser() user: AuthenticatedUser, @Body() dto: JanampatriUploadDto) {
    return this.janampatri.requestUpload(user, dto);
  }

  /** Step 2: the stored bytes are checked, then become the janampatri. Returns the horoscope section. */
  @Post('janampatri/complete')
  @HttpCode(200)
  async complete(@CurrentUser() user: AuthenticatedUser, @Body() dto: JanampatriCompleteDto) {
    await this.janampatri.completeUpload(user, dto.checksum);
    return this.horoscope.getOwn(user);
  }

  @Get('janampatri')
  open(@CurrentUser() user: AuthenticatedUser) {
    return this.janampatri.ownLink(user);
  }

  @Delete('janampatri')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthenticatedUser) {
    await this.janampatri.remove(user);
  }
}

/** Another member's horoscope, for approved members, under the profile's visibility rules. */
@UseGuards(JwtAuthGuard, ApprovedProfileGuard)
@Controller('profiles')
export class ViewedHoroscopeController {
  constructor(
    private readonly horoscope: HoroscopeService,
    private readonly janampatri: JanampatriService,
    private readonly gunaMilan: GunaMilanService,
  ) {}

  /** Guna Milan between the viewer and this member; {enabled:false} while the flag is off. */
  @Get(':profileRef/horoscope/match')
  match(@CurrentUser() user: AuthenticatedUser, @Param('profileRef', ProfileRefPipe) profileRef: string) {
    return this.gunaMilan.match(user, profileRef);
  }

  @Get(':profileRef/horoscope')
  view(@CurrentUser() user: AuthenticatedUser, @Param('profileRef', ProfileRefPipe) profileRef: string) {
    return this.horoscope.view(user, profileRef);
  }

  @Get(':profileRef/horoscope/janampatri')
  openJanampatri(@CurrentUser() user: AuthenticatedUser, @Param('profileRef', ProfileRefPipe) profileRef: string) {
    return this.janampatri.viewerLink(user, profileRef);
  }
}

/** Admins open a member's janampatri; each opening is audited. */
@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/profiles')
export class AdminHoroscopeController {
  constructor(private readonly janampatri: JanampatriService) {}

  @Get(':userId/janampatri')
  open(
    @Param('userId', UserIdPipe) userId: string,
    @CurrentUser() admin: AuthenticatedUser,
    @Req() request: Request & { requestId?: string },
  ) {
    return this.janampatri.adminLink(userId, admin.sub, {
      requestId: request.requestId ?? '',
      ip: getClientIp(request),
      userAgent: getUserAgent(request),
    });
  }
}
