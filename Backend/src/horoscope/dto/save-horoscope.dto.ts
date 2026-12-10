import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import {
  BIRTH_TIME_ACCURACIES,
  CHART_STYLES,
  HOROSCOPE_VISIBILITIES,
  NAKSHATRAS,
  RASHIS,
  type BirthTimeAccuracy,
  type ChartStyle,
  type HoroscopeVisibility,
  type Nakshatra,
  type Rashi,
} from '../horoscope.codes';

/**
 * The member's own horoscope section, saved as a whole: an omitted field is cleared.
 * The birth date is never taken here; it is always the verified date of birth.
 */
export class SaveHoroscopeDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  birthCountry?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  birthState?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  birthCity?: string;

  /** Where in the world the birth was, for the computed chart. Both or neither; private to the member. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(-90)
  @Max(90)
  birthLatitude?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(-180)
  @Max(180)
  birthLongitude?: number;

  /** IANA time zone name of the birth place, for example Asia/Kolkata. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  birthTimezone?: string;

  /** 24-hour HH:mm. */
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'birthTime must be HH:mm (24-hour)' })
  birthTime?: string;

  @IsOptional()
  @IsIn(BIRTH_TIME_ACCURACIES)
  birthTimeAccuracy?: BirthTimeAccuracy;

  @IsOptional()
  @IsIn(RASHIS)
  rashi?: Rashi;

  @IsOptional()
  @IsIn(NAKSHATRAS)
  nakshatra?: Nakshatra;

  /** The quarter of the star, 1-4, from the kundli. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(4)
  nakshatraPada?: number;

  @IsOptional()
  @IsIn(CHART_STYLES)
  chartStyle?: ChartStyle;

  @IsOptional()
  @IsBoolean()
  matchMust?: boolean;

  @IsOptional()
  @IsIn(HOROSCOPE_VISIBILITIES)
  visibility?: HoroscopeVisibility;
}
