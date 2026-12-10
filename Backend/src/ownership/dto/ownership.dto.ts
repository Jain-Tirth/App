import { IsEmail, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { IDENTITY_PROOFS, type IdentityProof } from '../contact-changes.service';

export class StartOwnershipTransferDto {
  /** The manager re-enters their password: handing over an account is not a one-click action. */
  @IsString()
  @Length(1, 72)
  currentPassword!: string;

  @IsEmail()
  @MaxLength(150)
  newEmail!: string;

  @IsString()
  @Matches(/^\+\d{1,4}$/)
  countryCode!: string;

  @IsString()
  @Matches(/^\d{10}$/)
  mobileNumber!: string;
}

export class AcceptOwnershipTransferDto {
  @IsUUID()
  transferId!: string;

  /** Not format-checked: a malformed code is just a wrong code. */
  @IsString()
  @Length(1, 16)
  code!: string;

  /** The same rule as registration. */
  @IsString()
  @Length(8, 20)
  newPassword!: string;
}

export class RevertContactChangeDto {
  /** The value of the "t" parameter in the undo link. */
  @IsString()
  @Length(40, 120)
  token!: string;
}

export class SupportRecoveryDto {
  @IsEmail()
  @MaxLength(150)
  newEmail!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\+\d{1,4}$/)
  countryCode?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{10}$/)
  mobileNumber?: string;

  /** How the account holder's identity was checked (SEC-36). */
  @IsIn(IDENTITY_PROOFS as unknown as string[])
  identityProof!: IdentityProof;

  /** What was checked and by whom; kept in the audit trail. */
  @IsString()
  @Length(10, 500)
  proofNote!: string;
}
