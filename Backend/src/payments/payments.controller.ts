import { Body, Controller, Get, Headers, HttpCode, Inject, NotFoundException, Optional, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards, type RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiException } from '../common/api-error';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { getClientIp, getUserAgent } from '../common/request-context';
import type { AuditTrail } from '../entitlements/entitlement.types';
import { BillingAdminService } from './billing-admin.service';
import { CreatePriceDto, GrantDto, RefundDto, RevokeGrantDto, SellerDto, SetPriceActiveDto, UpdatePlanDto, CreateCouponDto, SetCouponActiveDto } from './dto/billing-admin.dto';
import { CheckCouponDto, CreateOrderDto, SimulatePaymentDto, VerifyPaymentDto } from './dto/payments.dto';
import { hmacSha256Hex } from './payment-rules';
import { FAKE_PAYMENT_SECRET } from './fake-payment.provider';
import { PaymentsService } from './payments.service';
import { PAYMENT_PROVIDER, type PaymentProvider } from './payments.types';
import { RefundsService } from './refunds.service';
import { StorePurchasesService } from './store-purchases.service';

function trail(request: Request & { requestId?: string }): AuditTrail {
  return { requestId: request.requestId ?? '', ip: getClientIp(request), userAgent: getUserAgent(request) };
}

/** Member checkout. Amounts are never taken from the client. */
@UseGuards(JwtAuthGuard)
@Controller('billing')
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    @Optional() @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
  ) {}

  @Post('orders')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateOrderDto) {
    return this.payments.createOrder(user.sub, dto.planPriceId, dto.gstin, dto.couponCode);
  }

  @HttpCode(200)
  @Post('coupons/check')
  checkCoupon(@CurrentUser() user: AuthenticatedUser, @Body() dto: CheckCouponDto) {
    return this.payments.checkCoupon(user.sub, dto.planPriceId, dto.code);
  }

  @HttpCode(200)
  @Post('verify')
  verify(@CurrentUser() user: AuthenticatedUser, @Body() dto: VerifyPaymentDto) {
    return this.payments.verifyCheckout(user.sub, dto.orderId, dto.providerPaymentId, dto.signature);
  }

  @Get('orders')
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.payments.listOrders(user.sub);
  }

  @Get('invoices')
  invoices(@CurrentUser() user: AuthenticatedUser) {
    return this.payments.listInvoices(user.sub);
  }

  @Get('invoices/:id')
  invoice(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.payments.getInvoice(user.sub, id);
  }

  @HttpCode(200)
  @Post('membership/cancel')
  cancel(@CurrentUser() user: AuthenticatedUser) {
    return this.payments.cancelMembership(user.sub);
  }

  /** Development only: signs a "payment" the way the gateway would, so checkout can be exercised without one. */
  @HttpCode(200)
  @Post('dev/simulate-payment')
  simulate(@CurrentUser() user: AuthenticatedUser, @Body() dto: SimulatePaymentDto) {
    if (this.provider?.name !== 'fake') throw new NotFoundException();
    return this.payments.simulatePayment(user.sub, dto.orderId, hmacSha256Hex);
  }
}

/** Provider callbacks: no member login, authenticated by the signature over the raw body. */
@Controller('billing/webhooks')
export class PaymentWebhooksController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly storePurchases: StorePurchasesService,
  ) {}

  /** App Store / Google Play purchases, reported by RevenueCat (shared secret in Authorization; 404 until configured). */
  @HttpCode(200)
  @Post('revenuecat')
  revenuecat(@Body() body: unknown, @Headers('authorization') authorization: string | undefined) {
    return this.storePurchases.handle(body, authorization);
  }

  @HttpCode(200)
  @Post('razorpay')
  razorpay(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-razorpay-signature') signature: string | undefined,
    @Headers('x-razorpay-event-id') eventId: string | undefined,
  ) {
    if (!request.rawBody) throw new ApiException(400, 'VALIDATION_ERROR', 'Request validation failed.');
    return this.payments.handleWebhook(request.rawBody, signature, eventId);
  }
}

/** Admin: what is sold, who was granted what, and refunds. Every change is audited. */
@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/billing')
export class BillingAdminController {
  constructor(
    private readonly admin: BillingAdminService,
    private readonly refunds: RefundsService,
    private readonly payments: PaymentsService,
  ) {}

  @Get('plans')
  plans() {
    return this.admin.listPlans();
  }

  @Get('coupons')
  coupons() {
    return this.admin.listCoupons();
  }

  @Post('coupons')
  createCoupon(@CurrentUser() admin: AuthenticatedUser, @Body() dto: CreateCouponDto, @Req() request: Request) {
    return this.admin.createCoupon(admin.sub, dto, trail(request));
  }

  @Patch('coupons/:id')
  setCouponActive(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: SetCouponActiveDto, @Req() request: Request) {
    return this.admin.setCouponActive(admin.sub, id, dto.isActive, trail(request));
  }

  @Patch('plans/:code')
  updatePlan(@CurrentUser() admin: AuthenticatedUser, @Param('code') code: string, @Body() dto: UpdatePlanDto, @Req() request: Request) {
    return this.admin.updatePlan(admin.sub, code, dto, trail(request));
  }

  @Post('plans/:code/prices')
  createPrice(@CurrentUser() admin: AuthenticatedUser, @Param('code') code: string, @Body() dto: CreatePriceDto, @Req() request: Request) {
    return this.admin.createPrice(admin.sub, code, dto, trail(request));
  }

  @Patch('prices/:id')
  setPriceActive(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: SetPriceActiveDto, @Req() request: Request) {
    return this.admin.setPriceActive(admin.sub, id, dto.isActive, trail(request));
  }

  @Get('seller')
  seller() {
    return this.admin.getSeller();
  }

  @Patch('seller')
  setSeller(@CurrentUser() admin: AuthenticatedUser, @Body() dto: SellerDto, @Req() request: Request) {
    return this.admin.setSeller(admin.sub, dto, trail(request));
  }

  @Get('members/:userId')
  member(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.admin.memberOrders(userId);
  }

  @Post('grants')
  grant(@CurrentUser() admin: AuthenticatedUser, @Body() dto: GrantDto, @Req() request: Request) {
    return this.admin.grant(admin.sub, dto.userId, dto.planCode, dto.days, dto.reason, trail(request));
  }

  @HttpCode(200)
  @Post('grants/:membershipId/revoke')
  revoke(@CurrentUser() admin: AuthenticatedUser, @Param('membershipId', new ParseUUIDPipe()) id: string, @Body() dto: RevokeGrantDto, @Req() request: Request) {
    return this.admin.revokeGrant(admin.sub, id, dto.reason, trail(request));
  }

  @Post('refunds')
  refund(@CurrentUser() admin: AuthenticatedUser, @Body() dto: RefundDto, @Req() request: Request) {
    return this.refunds.issue(admin.sub, dto.orderId, dto.amountMinor, dto.reason, trail(request));
  }
}
