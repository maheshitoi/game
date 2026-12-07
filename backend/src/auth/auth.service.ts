import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PG_UNIQUE_VIOLATION, PlayersRepository } from '../players/players.repository';
import { PlayerDto, PlayerRow, toPlayerDto } from '../players/player.model';
import { PasswordService } from './password.service';

export interface AuthResult {
  accessToken: string;
  player: PlayerDto;
}

/** Shape of the JWT payload. `sub` is the player id. */
export interface AccessTokenPayload {
  sub: string;
  username: string;
}

@Injectable()
export class AuthService {
  /** Hash of a random password, used so unknown-username logins cost the same as real ones. Created lazily. */
  private dummyHash?: Promise<string>;

  constructor(
    private readonly players: PlayersRepository,
    private readonly passwords: PasswordService,
    private readonly jwt: JwtService,
  ) {}

  private getDummyHash(): Promise<string> {
    return (this.dummyHash ??= this.passwords.hash('timing-equaliser-' + Math.random()));
  }

  async register(username: string, password: string): Promise<AuthResult> {
    const hash = await this.passwords.hash(password);
    let row: PlayerRow;
    try {
      row = await this.players.create(username, hash);
    } catch (err) {
      if ((err as { code?: string }).code === PG_UNIQUE_VIOLATION) {
        throw new ConflictException('Username is already taken');
      }
      throw err;
    }
    return this.issue(row);
  }

  async login(username: string, password: string): Promise<AuthResult> {
    const row = await this.players.findByUsername(username);
    const ok = await this.passwords.verify(password, row?.password_hash ?? (await this.getDummyHash()));
    if (!row || !ok) throw new UnauthorizedException('Invalid username or password');
    return this.issue(row);
  }

  private async issue(row: PlayerRow): Promise<AuthResult> {
    const payload: AccessTokenPayload = { sub: row.id, username: row.username };
    return { accessToken: await this.jwt.signAsync(payload), player: toPlayerDto(row) };
  }
}
