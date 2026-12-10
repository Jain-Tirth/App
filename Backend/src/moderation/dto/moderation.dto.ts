import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export const REPORT_STATUSES = ['open', 'upheld', 'dismissed'] as const;

export class ReportQueueQueryDto {
  @IsOptional() @IsIn(REPORT_STATUSES) status?: (typeof REPORT_STATUSES)[number];
}

export class ResolveReportDto {
  @IsIn(['upheld', 'dismissed']) outcome!: 'upheld' | 'dismissed';
  @Transform(trimmed) @IsString() @MinLength(5) @MaxLength(1000) note!: string;
}

export class UnhideDto {
  @Transform(trimmed) @IsString() @MinLength(5) @MaxLength(1000) note!: string;
}
