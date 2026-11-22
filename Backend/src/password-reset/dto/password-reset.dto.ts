import { IsEmail, IsString, Length, MaxLength } from 'class-validator';

export class ForgotPasswordDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class ResetPasswordDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  /**
   * Deliberately not format-checked: a malformed code is an invalid code and
   * gets the same 400 INVALID_RESET_CODE as every other cause.
   */
  @IsString()
  @Length(1, 32)
  code!: string;

  /** The same rule as registration (`RegisterDto.password`). */
  @IsString()
  @Length(8, 20)
  newPassword!: string;
}
