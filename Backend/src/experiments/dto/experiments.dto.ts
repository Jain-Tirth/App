import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { ANALYTICS_EVENTS } from '../experiments.domain';

export class VariantDto {
  @IsString()
  @MaxLength(40)
  name!: string;

  @IsInt()
  @Min(1)
  @Max(100)
  weight!: number;
}

export class CreateExperimentDto {
  @Matches(/^[a-z0-9][a-z0-9._-]{2,59}$/, { message: 'key must be 3-60 lowercase letters, digits, dots, dashes or underscores' })
  key!: string;

  @IsIn(['ranking', 'paywall'])
  surface!: 'ranking' | 'paywall';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @ValidateNested({ each: true })
  @Type(() => VariantDto)
  @ArrayMinSize(2)
  @ArrayMaxSize(5)
  variants!: VariantDto[];
}

export class AnalyticsEventDto {
  @IsIn(ANALYTICS_EVENTS as unknown as string[])
  name!: string;

  @IsOptional()
  @IsObject()
  props?: Record<string, unknown>;
}

export class FunnelQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;
}

export class CohortQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(26)
  weeks?: number;
}
