import { IsInt, IsNotEmpty, IsString, Matches, MaxLength, Min } from 'class-validator';

/** The type and size the browser declares before it is given an upload URL; both are checked again on the stored bytes. */
export class JanampatriUploadDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  contentType!: string;

  @IsInt()
  @Min(1)
  sizeBytes!: number;
}

export class JanampatriCompleteDto {
  @Matches(/^[a-fA-F0-9]{64}$/, { message: 'checksum must be a 64 character SHA-256 hex digest' })
  checksum!: string;
}
