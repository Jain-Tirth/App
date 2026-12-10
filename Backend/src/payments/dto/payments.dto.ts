import { IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { GSTIN_PATTERN } from '../payment-rules';

export class CreateOrderDto {
  @IsUUID()
  planPriceId!: string;

  /** Optional buyer GSTIN, printed on the invoice. */
  @IsOptional()
  @Matches(GSTIN_PATTERN)
  gstin?: string;

  /** Optional coupon code; checked again on the server, never trusted for an amount. */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  couponCode?: string;
}

export class CheckCouponDto {
  @IsUUID()
  planPriceId!: string;

  @IsString()
  @MaxLength(30)
  code!: string;
}

export class VerifyPaymentDto {
  @IsUUID()
  orderId!: string;

  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9_]+$/)
  providerPaymentId!: string;

  @IsString()
  @MaxLength(128)
  signature!: string;
}

export class SimulatePaymentDto {
  @IsUUID()
  orderId!: string;
}
