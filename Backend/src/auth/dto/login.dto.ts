import { IsEmail, IsString, Length, IsIn, IsOptional } from 'class-validator';

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @Length(8, 20)
  password!: string;

  /** 'native' for the phone app: it keeps its own session, separate from the website's. Left out means the website. */
  @IsOptional()
  @IsIn(['web', 'native'])
  clientType?: 'web' | 'native';
}
