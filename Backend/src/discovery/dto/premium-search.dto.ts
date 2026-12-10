import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { MAX_PAGE_SIZE } from './search-query.dto';

const MARITAL_STATUSES = ['neverMarried', 'widower', 'awaitingDivorce', 'divorced'] as const;
const DIETS = ['vegetarian', 'nonVegetarian', 'eggetarian'] as const;

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const toBoolean = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : value);

const Text = (max: number) => applyDecorators(Transform(trimmed), IsString(), MinLength(1), MaxLength(max));

/** Every search filter, basic and Prime. Saved searches store exactly this shape. */
export class SearchFiltersDto {
  @IsOptional() @IsIn(MARITAL_STATUSES) maritalStatus?: string;
  @IsOptional() @Text(50) religion?: string;
  @IsOptional() @Text(100) community?: string;
  @IsOptional() @Text(100) state?: string;
  @IsOptional() @Text(100) city?: string;
  @IsOptional() @IsIn(DIETS) diet?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(18) @Max(80) ageMin?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(18) @Max(80) ageMax?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(100) @Max(250) heightMinCm?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(100) @Max(250) heightMaxCm?: number;
  @IsOptional() @Text(100) education?: string;
  @IsOptional() @Text(100) profession?: string;
  @IsOptional() @Text(50) language?: string;
  @IsOptional() @Transform(toBoolean) @IsBoolean() verifiedOnly?: boolean;
  @IsOptional() @Transform(toBoolean) @IsBoolean() withPhoto?: boolean;
}

export class AdvancedSearchQueryDto extends SearchFiltersDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_PAGE_SIZE) limit?: number;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(512) cursor?: string;
}

export class SaveSearchDto {
  @Transform(trimmed) @IsString() @MinLength(1) @MaxLength(60) name!: string;
  @IsObject() @ValidateNested() @Type(() => SearchFiltersDto) filters!: SearchFiltersDto;
}

export class RunSavedSearchQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_PAGE_SIZE) limit?: number;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(512) cursor?: string;
  /** Only what appeared since the previous run. */
  @IsOptional() @Transform(toBoolean) @IsBoolean() onlyNew?: boolean;
}
