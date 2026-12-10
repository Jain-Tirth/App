import { Type } from 'class-transformer';
import { IsString, Matches, MaxLength, ValidateNested } from 'class-validator';

const BASE64URL = /^[A-Za-z0-9_-]+$/;

export class PushKeysDto {
  /** 65 byte uncompressed P-256 key: 87 base64url characters. */
  @IsString()
  @Matches(BASE64URL)
  @MaxLength(128)
  p256dh!: string;

  /** 16 byte secret: 22 base64url characters. */
  @IsString()
  @Matches(BASE64URL)
  @MaxLength(64)
  auth!: string;
}

/** The browser's PushSubscription.toJSON() minus expirationTime. */
export class PushSubscriptionDto {
  @IsString()
  @MaxLength(1024)
  endpoint!: string;

  @ValidateNested()
  @Type(() => PushKeysDto)
  keys!: PushKeysDto;
}

export class PushUnsubscribeDto {
  @IsString()
  @MaxLength(1024)
  endpoint!: string;
}
