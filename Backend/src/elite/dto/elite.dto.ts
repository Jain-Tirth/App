import { IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class EnrolClientDto {
  /** The member's profile ID, as shown on their profile. */
  @IsString()
  @MaxLength(40)
  profileRef!: string;

  /** Defaults to the admin doing the enrolment. */
  @IsOptional()
  @IsUUID()
  rmId?: string;
}

export class SetClientStatusDto {
  @IsIn(['active', 'paused', 'ended'])
  status!: 'active' | 'paused' | 'ended';
}

export class ProposeIntroductionDto {
  @IsString()
  @MaxLength(40)
  candidateProfileRef!: string;

  /** Why the RM thinks they suit each other. Both members read it; no contact details. */
  @IsString()
  @Length(10, 500)
  note!: string;
}

export class ScheduleMeetingDto {
  @IsDateString()
  scheduledAt!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(15)
  @Max(180)
  durationMinutes?: number;

  @IsIn(['phone', 'video', 'in_person'])
  mode!: 'phone' | 'video' | 'in_person';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  agenda?: string;
}

export class UpdateMeetingDto {
  @IsOptional()
  @IsIn(['scheduled', 'done', 'cancelled'])
  status?: 'scheduled' | 'done' | 'cancelled';

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string;
}

export class ClientListQuery {
  @IsOptional()
  @IsIn(['active', 'paused', 'ended'])
  status?: string;

  @IsOptional()
  @IsIn(['mine', 'all'])
  scope?: 'mine' | 'all';
}
