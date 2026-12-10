import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ContactChangesService } from './contact-changes.service';
import type { Request } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { getClientIp, getUserAgent } from '../common/request-context';
import { AcceptOwnershipTransferDto, RevertContactChangeDto, StartOwnershipTransferDto, SupportRecoveryDto } from './dto/ownership.dto';
import { OwnershipService } from './ownership.service';

const context = (request: Request) => ({ ip: getClientIp(request), userAgent: getUserAgent(request) });

@UseGuards(JwtAuthGuard)
@Controller('account/ownership-transfer')
export class OwnershipController {
  constructor(private readonly ownership: OwnershipService) {}

  @Get()
  current(@CurrentUser() user: AuthenticatedUser) {
    return this.ownership.current(user.sub);
  }

  @Post()
  start(@CurrentUser() user: AuthenticatedUser, @Body() dto: StartOwnershipTransferDto, @Req() request: Request) {
    return this.ownership.start(user.sub, dto, context(request));
  }

  @HttpCode(204)
  @Delete()
  async cancel(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.ownership.cancel(user.sub);
  }
}

/** The new owner is not signed in yet: the transfer id plus the emailed code are the credential. */
@Controller('ownership-transfer')
export class PublicOwnershipController {
  constructor(private readonly ownership: OwnershipService) {}

  @HttpCode(200)
  @Post('accept')
  accept(@Body() dto: AcceptOwnershipTransferDto, @Req() request: Request) {
    return this.ownership.accept(dto, context(request));
  }
}

/** The undo link from the "your login details were changed" email. Public: the link is the credential. */
@Controller('account/contact-change')
export class PublicContactChangeController {
  constructor(private readonly contactChanges: ContactChangesService) {}

  @HttpCode(200)
  @Post('revert')
  revert(@Body() dto: RevertContactChangeDto, @Req() request: Request) {
    return this.contactChanges.revert(dto.token, context(request));
  }
}

/** Support-assisted account recovery (SEC-36): needs a recorded proof of identity; audited. */
@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/users')
export class AdminRecoveryController {
  constructor(private readonly contactChanges: ContactChangesService) {}

  @HttpCode(200)
  @Post(':member/recover-contact')
  recover(@CurrentUser() admin: AuthenticatedUser, @Param('member') member: string, @Body() dto: SupportRecoveryDto, @Req() request: Request & { requestId?: string }) {
    return this.contactChanges.supportRecover(admin.sub, member, dto, { requestId: request.requestId ?? '', ...context(request) });
  }
}
