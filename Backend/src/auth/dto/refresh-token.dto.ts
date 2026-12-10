import { IsJWT, IsString, IsIn, IsOptional } from 'class-validator';

export class RefreshTokenDto {
  @IsString()
  @IsJWT()
  refreshToken!: string;

  /** 'native' for the phone app: it keeps its own session, separate from the website's. Left out means the website. */
  @IsOptional()
  @IsIn(['web', 'native'])
  clientType?: 'web' | 'native';
}
