import { IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { REPORT_REASONS, type ReportReason } from '../../chat/chat-rules';

export class StartCallDto {
  @IsUUID()
  conversationId!: string;

  @IsOptional()
  @IsIn(['video', 'audio'])
  mode?: 'video' | 'audio';
}

export class ReportDto {
  @IsIn(REPORT_REASONS)
  reasonCode!: ReportReason;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  details?: string;
}

export class EventReportDto extends ReportDto {
  /** The participant being reported. */
  @IsString()
  @MaxLength(40)
  profileRef!: string;
}

export class CreateEventDto {
  @IsString()
  @Length(3, 120)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsDateString()
  startsAt!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(15)
  @Max(240)
  durationMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(20)
  capacity?: number;
}

export class UpdateEventDto {
  @IsOptional()
  @IsString()
  @Length(3, 120)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(20)
  capacity?: number;

  @IsOptional()
  @IsIn(['scheduled', 'cancelled', 'ended'])
  status?: 'scheduled' | 'cancelled' | 'ended';
}

export class ParticipantActionDto {
  @IsOptional()
  @IsIn([true, false])
  muted?: boolean;
}
