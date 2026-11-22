import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { getClientIp, getUserAgent } from '../common/request-context';
import { ForgotPasswordDto, ResetPasswordDto } from './dto/password-reset.dto';
import { PasswordResetService } from './password-reset.service';
import type { AccountKind, ResetRequestContext } from './password-reset.types';

function contextOf(request: Request & { requestId?: string }): ResetRequestContext {
  return {
    ip: getClientIp(request),
    userAgent: getUserAgent(request),
    requestId: request.requestId ?? '',
  };
}

abstract class BasePasswordResetController {
  protected abstract readonly kind: AccountKind;

  constructor(protected readonly service: PasswordResetService) {}

  protected forgot(dto: ForgotPasswordDto, request: Request) {
    return this.service.requestReset(this.kind, dto.email, contextOf(request));
  }

  protected reset(dto: ResetPasswordDto, request: Request) {
    return this.service.resetPassword(
      this.kind,
      dto.email,
      dto.code,
      dto.newPassword,
      contextOf(request),
    );
  }
}

@Controller('auth')
export class MemberPasswordResetController extends BasePasswordResetController {
  protected readonly kind = 'member' as const;

  // Explicit so Nest emits the injection metadata for this concrete class.
  constructor(service: PasswordResetService) {
    super(service);
  }

  @HttpCode(202)
  @Post('forgot-password')
  forgotPassword(@Body() dto: ForgotPasswordDto, @Req() request: Request) {
    return this.forgot(dto, request);
  }

  @HttpCode(200)
  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordDto, @Req() request: Request) {
    return this.reset(dto, request);
  }
}

@Controller('admin/auth')
export class AdminPasswordResetController extends BasePasswordResetController {
  protected readonly kind = 'admin' as const;

  constructor(service: PasswordResetService) {
    super(service);
  }

  @HttpCode(202)
  @Post('forgot-password')
  forgotPassword(@Body() dto: ForgotPasswordDto, @Req() request: Request) {
    return this.forgot(dto, request);
  }

  @HttpCode(200)
  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordDto, @Req() request: Request) {
    return this.reset(dto, request);
  }
}
