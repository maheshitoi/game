import { IsString, Length, Matches } from 'class-validator';

export class CredentialsDto {
  /** 3–20 chars of letters, digits and underscore. Uniqueness is case-insensitive. */
  @IsString()
  @Matches(/^[A-Za-z0-9_]{3,20}$/, { message: 'username must be 3-20 characters: letters, digits or underscore' })
  username: string;

  /** 8–72 chars. */
  @IsString()
  @Length(8, 72)
  password: string;
}
