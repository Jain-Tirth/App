import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, IsInt, Max, Min, IsObject } from 'class-validator';

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const SEMVER = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

export class SetFlagDto {
  @IsBoolean() enabled!: boolean;
  @IsOptional() @Transform(trimmed) @IsString() @MaxLength(200) description?: string;
}

export class MaintenanceDto {
  @IsBoolean() enabled!: boolean;
  @IsOptional() @Transform(trimmed) @IsString() @MaxLength(300) message?: string;
  @IsOptional() @IsISO8601() until?: string;
}

export class MinVersionDto {
  @IsOptional() @Matches(SEMVER, { message: 'web must look like 1.2.3' }) web?: string;
  @IsOptional() @Matches(SEMVER, { message: 'android must look like 1.2.3' }) android?: string;
  @IsOptional() @Matches(SEMVER, { message: 'ios must look like 1.2.3' }) ios?: string;
}

export const TICKET_CATEGORIES = ['account', 'payment', 'profile', 'safety', 'technical', 'other'] as const;
export const TICKET_STATUSES = ['open', 'pending', 'resolved', 'closed'] as const;

export class CreateTicketDto {
  @IsIn(TICKET_CATEGORIES) category!: (typeof TICKET_CATEGORIES)[number];
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(120) subject!: string;
  @Transform(trimmed) @IsString() @MinLength(5) @MaxLength(4000) message!: string;
}

export class ReplyDto {
  @Transform(trimmed) @IsString() @MinLength(1) @MaxLength(4000) message!: string;
}

export class UpdateTicketDto {
  @IsOptional() @IsIn(TICKET_STATUSES) status?: (typeof TICKET_STATUSES)[number];
  @IsOptional() @IsUUID() assignedTo?: string;
}

export class TicketQueueQueryDto {
  @IsOptional() @IsIn(TICKET_STATUSES) status?: (typeof TICKET_STATUSES)[number];
  @IsOptional() @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)) @IsBoolean() priority?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export const TAXONOMY_KINDS = ['religion', 'community', 'education', 'occupation', 'language'] as const;

export class CreateTaxonomyDto {
  @IsIn(TAXONOMY_KINDS) kind!: (typeof TAXONOMY_KINDS)[number];
  @Transform(trimmed) @IsString() @MinLength(1) @MaxLength(100) value!: string;
  @IsOptional() @IsObject() labels?: Record<string, string>;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) sortOrder?: number;
}

export class UpdateTaxonomyDto {
  @IsOptional() @IsObject() labels?: Record<string, string>;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) sortOrder?: number;
}

export class BroadcastDto {
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(100) title!: string;
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(1000) message!: string;
  @IsIn(['all', 'prime', 'free']) segment!: 'all' | 'prime' | 'free';
}
