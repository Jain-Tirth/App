import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

export class MobileLoginRequestDto {
  @IsString()
  @Matches(/^\+\d{1,4}$/)
  countryCode!: string;

  @IsString()
  @Matches(/^\d{10}$/)
  mobileNumber!: string;
}

export class MobileLoginVerifyDto extends MobileLoginRequestDto {
  /** Not format-checked beyond length: a malformed code is just a wrong code. */
  @IsString()
  @Length(1, 10)
  code!: string;

  /** 'native' for the phone app (its own session, separate from the website's). */
  @IsOptional()
  @IsIn(['web', 'native'])
  clientType?: 'web' | 'native';
}

export class EmailVerifyDto {
  @IsString()
  @Length(1, 10)
  code!: string;
}
