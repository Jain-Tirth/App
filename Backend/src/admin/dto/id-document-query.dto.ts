import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ID_VIEW_REASON_MAX, ID_VIEW_REASON_MIN } from '../review/review.service';

/** SEC-17: a reason is needed once an admin is past the hourly ID-view limit. */
export class IdDocumentQueryDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(ID_VIEW_REASON_MIN)
  @MaxLength(ID_VIEW_REASON_MAX)
  reason?: string;
}
