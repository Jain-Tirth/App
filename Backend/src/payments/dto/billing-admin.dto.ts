import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsDateString,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ENTITLEMENT_KEYS } from '../../entitlements/entitlement.types';

export const PRICE_INTERVALS = ['month', 'quarter', 'halfYear', 'year'] as const;

export class UpdatePlanDto {
  @IsOptional() @IsObject() name?: Record<string, string>;
  @IsOptional() @IsObject() description?: Record<string, string>;
  @IsOptional() @IsArray() @ArrayMaxSize(ENTITLEMENT_KEYS.length) @IsIn(ENTITLEMENT_KEYS, { each: true }) entitlements?: string[];
  @IsOptional() @IsObject() limits?: Record<string, number | null>;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) sortOrder?: number;
}

export class CreatePriceDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(10_000_000) amountMinor!: number;
  @IsIn(PRICE_INTERVALS) interval!: (typeof PRICE_INTERVALS)[number];
  @Type(() => Number) @IsInt() @Min(1) @Max(3660) durationDays!: number;
  @Type(() => Number) @Min(0) @Max(100) taxRate!: number;
  @IsBoolean() taxIncluded!: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class SetPriceActiveDto {
  @IsBoolean() isActive!: boolean;
}

export class GrantDto {
  @IsUUID() userId!: string;
  @IsString() @MaxLength(32) planCode!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(3650) days!: number;
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
}

export class RevokeGrantDto {
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
}

export class RefundDto {
  @IsUUID() orderId!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000_000) amountMinor?: number;
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
}

export class SellerDto {
  @IsString() @MaxLength(160) legalName!: string;
  @IsString() @MaxLength(400) address!: string;
  @IsString() @MaxLength(60) state!: string;
  @IsString() @Matches(/^([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])?$/) gstin!: string;
}

export class CreateCouponDto {
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_-]{2,29}$/, { message: 'code must be 3-30 letters, digits, - or _' }) code!: string;
  @IsIn(['percent', 'amount']) kind!: 'percent' | 'amount';
  /** Percent (1-90) or an amount in minor units. */
  @Type(() => Number) @IsInt() @Min(1) @Max(10_000_000) value!: number;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) planCodes?: string[];
  @IsOptional() @IsDateString() validFrom?: string;
  @IsOptional() @IsDateString() validUntil?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000) maxRedemptions?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) perUserLimit?: number;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
}

export class SetCouponActiveDto {
  @IsBoolean() isActive!: boolean;
}
