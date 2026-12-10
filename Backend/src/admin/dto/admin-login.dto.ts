import { IsEmail, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';

export class AdminLoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @Length(8, 20)
  password!: string;

  /** A random id the admin panel keeps for this browser (SEC-17 new-device step-up). Stored only as a keyed hash. */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{16,128}$/)
  deviceId?: string;
}

export class AdminLoginVerifyDto {
  @IsUUID()
  challengeId!: string;

  @IsString()
  @Length(1, 16)
  code!: string;

  @IsString()
  @Matches(/^[A-Za-z0-9_-]{16,128}$/)
  deviceId!: string;
}
