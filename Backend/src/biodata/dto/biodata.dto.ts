import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import { LANGUAGES, TEMPLATES } from '../biodata.types';

const toBoolean = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : value);

export class BiodataPreferencesDto {
  @IsOptional() @IsIn(TEMPLATES) template?: (typeof TEMPLATES)[number];
  @IsOptional() @IsIn(LANGUAGES) language?: (typeof LANGUAGES)[number];
  @IsOptional() @IsBoolean() includeContact?: boolean;
}

/** Query of a preview or download: anything omitted falls back to the stored choice. */
export class BiodataQueryDto {
  @IsOptional() @IsIn(TEMPLATES) template?: (typeof TEMPLATES)[number];
  @IsOptional() @IsIn(LANGUAGES) language?: (typeof LANGUAGES)[number];
  @IsOptional() @Transform(toBoolean) @IsBoolean() includeContact?: boolean;
  /** `true` asks for an attachment instead of an inline preview; the bytes are the same. */
  @IsOptional() @Transform(toBoolean) @IsBoolean() download?: boolean;
}
