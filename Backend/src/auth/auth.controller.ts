import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { getClientIp, getClientRequestContext } from '../common/request-context';
import { AuthService } from './auth.service';
import { EmailVerifyDto, MobileLoginRequestDto, MobileLoginVerifyDto } from './dto/login-codes.dto';
import { LoginCodesService } from './login-codes.service';
import { AllowWhileDeletionPending } from './decorators/allow-while-deletion-pending.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import type { AuthenticatedUser } from './auth.types';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly loginCodes: LoginCodesService,
  ) {}

  /** Whether the sign-in page should offer "Sign in with a mobile code". */
  @Get('login/otp/status')
  mobileLoginStatus() {
    return this.loginCodes.mobileLoginStatus();
  }

  @HttpCode(200)
  @Post('login/otp/request')
  requestMobileLogin(@Body() dto: MobileLoginRequestDto, @Req() request: Request) {
    return this.loginCodes.requestMobileLogin(dto.countryCode, dto.mobileNumber, getClientIp(request));
  }

  @HttpCode(200)
  @Post('login/otp/verify')
  verifyMobileLogin(@Body() dto: MobileLoginVerifyDto) {
    return this.loginCodes.verifyMobileLogin(dto.countryCode, dto.mobileNumber, dto.code, dto.clientType === 'native');
  }

  @UseGuards(JwtAuthGuard)
  @Get('email/verification')
  emailStatus(@CurrentUser() user: AuthenticatedUser) {
    return this.loginCodes.emailStatus(user.sub);
  }

  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @Post('email/verification')
  requestEmailVerification(@CurrentUser() user: AuthenticatedUser, @Req() request: Request) {
    return this.loginCodes.requestEmailVerification(user.sub, getClientIp(request));
  }

  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @Post('email/verify')
  verifyEmail(@CurrentUser() user: AuthenticatedUser, @Body() dto: EmailVerifyDto) {
    return this.loginCodes.verifyEmail(user.sub, dto.code);
  }

  @Post('register')
  register(@Body() registerDto: RegisterDto, @Req() request: Request) {
    return this.authService.register(
      registerDto,
      getClientRequestContext(request, registerDto.language),
    );
  }

  @Post('otp/resend')
  resendOtp(@Body() resendOtpDto: ResendOtpDto) {
    return this.authService.resendOtp(resendOtpDto);
  }

  @Post('otp/verify')
  verifyOtp(@Body() verifyOtpDto: VerifyOtpDto) {
    return this.authService.verifyOtp(verifyOtpDto);
  }

  @Post('login')
  login(@Body() loginDto: LoginDto) {
    return this.authService.login(loginDto);
  }

  @Post('refresh')
  refresh(@Body() refreshTokenDto: RefreshTokenDto) {
    return this.authService.refreshTokens(refreshTokenDto);
  }

  @AllowWhileDeletionPending()
  @UseGuards(JwtAuthGuard)
  @Post('logout')
  logout(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.logout(user);
  }
}
