import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export const DEVICE_PLATFORMS = ['ios', 'android'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/** What the native app sends once after sign-in, and again when its push token changes. */
export class RegisterDeviceDto {
  /** Random id the app creates on first launch and keeps; it is not a hardware identifier. */
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9._-]+$/)
  deviceId!: string;

  @IsIn(DEVICE_PLATFORMS)
  platform!: DevicePlatform;

  /** FCM or APNs token. Left out (or null) when the member has not allowed notifications. */
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(4096)
  pushToken?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  appVersion?: string;
}
