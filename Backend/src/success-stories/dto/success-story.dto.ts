import { IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

export class SubmitSuccessStoryDto {
  /** The partner's profile ID, as shown on their profile. */
  @IsString()
  @MaxLength(40)
  partnerProfileRef!: string;

  /** First names only, e.g. "Riya & Amit". */
  @IsString()
  @Length(3, 80)
  displayNames!: string;

  @IsString()
  @Length(30, 2000)
  story!: string;

  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'weddingMonth must be YYYY-MM' })
  weddingMonth?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;
}

export class RejectSuccessStoryDto {
  @IsString()
  @Length(5, 300)
  reason!: string;
}
