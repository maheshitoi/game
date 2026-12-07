import { Injectable } from '@nestjs/common';
import { DatabaseService, Queryable } from '../database/database.service';
import { PlayerRow } from './player.model';

/** Postgres unique-violation SQLSTATE. */
export const PG_UNIQUE_VIOLATION = '23505';

@Injectable()
export class PlayersRepository {
  constructor(private readonly db: DatabaseService) {}

  async findById(id: string, q: Queryable = this.db): Promise<PlayerRow | null> {
    const { rows } = await q.query<PlayerRow>('SELECT * FROM players WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  async findByUsername(username: string): Promise<PlayerRow | null> {
    const { rows } = await this.db.query<PlayerRow>('SELECT * FROM players WHERE lower(username) = lower($1)', [username]);
    return rows[0] ?? null;
  }

  /** Throws a pg error with code 23505 when the username is taken (case-insensitive). */
  async create(username: string, passwordHash: string): Promise<PlayerRow> {
    const { rows } = await this.db.query<PlayerRow>(
      'INSERT INTO players (username, password_hash) VALUES ($1, $2) RETURNING *',
      [username, passwordHash],
    );
    return rows[0];
  }

  /** Adds server-computed rewards to a player inside the caller's transaction. */
  async addRewards(playerId: string, reward: { cash: number; reputation: number; xp: number }, q: Queryable): Promise<PlayerRow> {
    const { rows } = await q.query<PlayerRow>(
      `UPDATE players
          SET cash = cash + $2, reputation = reputation + $3, xp = xp + $4
        WHERE id = $1
        RETURNING *`,
      [playerId, reward.cash, reward.reputation, reward.xp],
    );
    return rows[0];
  }
}
