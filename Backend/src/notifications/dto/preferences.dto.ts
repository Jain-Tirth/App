import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsTimeZone,
  Matches,
  ValidateNested,
} from 'class-validator';
import {
  CHANNELS,
  NOTIFICATION_CODES,
  type Channel,
  type NotificationCode,
} from '../notification-catalogue';

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class PreferenceDto {
  @IsIn(NOTIFICATION_CODES)
  code!: NotificationCode;

  @IsIn(CHANNELS)
  channel!: Channel;

  @IsBoolean()
  enabled!: boolean;
}

export class QuietHoursDto {
  @Matches(HH_MM, { message: 'start must be HH:MM' })
  start!: string;

  @Matches(HH_MM, { message: 'end must be HH:MM' })
  end!: string;

  @IsTimeZone()
  timeZone!: string;
}

/** Body of PUT /notifications/preferences. Only these keys are accepted. */
export class UpdatePreferencesDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PreferenceDto)
  preferences?: PreferenceDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => QuietHoursDto)
  quietHours?: QuietHoursDto;
}
