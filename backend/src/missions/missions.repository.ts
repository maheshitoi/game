import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

export interface MissionRow {
  id: string;
  name: string;
  reward_cash: number;
  reward_reputation: number;
  reward_xp: number;
  min_duration_ms: number;
}

export interface MissionDto {
  id: string;
  name: string;
  rewardCash: number;
  rewardReputation: number;
  rewardXp: number;
  minDurationMs: number;
}

export function toMissionDto(row: MissionRow): MissionDto {
  return {
    id: row.id,
    name: row.name,
    rewardCash: row.reward_cash,
    rewardReputation: row.reward_reputation,
    rewardXp: row.reward_xp,
    minDurationMs: row.min_duration_ms,
  };
}

/** The `missions` table is the server's source of truth for rewards. */
@Injectable()
export class MissionsRepository {
  constructor(private readonly db: DatabaseService) {}

  async findAll(): Promise<MissionRow[]> {
    const { rows } = await this.db.query<MissionRow>('SELECT * FROM missions ORDER BY id');
    return rows;
  }

  async findById(id: string): Promise<MissionRow | null> {
    const { rows } = await this.db.query<MissionRow>('SELECT * FROM missions WHERE id = $1', [id]);
    return rows[0] ?? null;
  }
}
