import { IsNotEmpty, IsString, Length, Matches, IsIn, IsOptional } from 'class-validator';

export class VerifyOtpDto {
  @IsString()
  @Matches(/^\+\d{1,4}$/)
  countryCode!: string;

  @IsString()
  @Matches(/^\d{10}$/)
  mobileNumber!: string;

  @IsString()
  @Length(4, 4)
  @Matches(/^\d{4}$/)
  otpCode!: string;

  /** Issued with the code at registration or resend; the code is checked against it. */
  @IsString()
  @IsNotEmpty()
  otpToken!: string;

  /** 'native' for the phone app: it keeps its own session, separate from the website's. Left out means the website. */
  @IsOptional()
  @IsIn(['web', 'native'])
  clientType?: 'web' | 'native';
}
