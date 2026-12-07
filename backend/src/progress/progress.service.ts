import { ConflictException, Injectable, NotFoundException, UnauthorizedException, UnprocessableEntityException } from '@nestjs/common';
import { MAX_RUN_DURATION_MS } from '../common/limits';
import { DatabaseService } from '../database/database.service';
import { MissionsRepository } from '../missions/missions.repository';
import { PlayersRepository } from '../players/players.repository';
import { PlayerDto, toPlayerDto } from '../players/player.model';

export interface Reward {
  cash: number;
  reputation: number;
  xp: number;
}

export interface CompleteMissionResult {
  player: PlayerDto;
  reward: Reward;
  alreadyRecorded: boolean;
}

interface CompletionRow {
  mission_id: string;
  reward_cash: number;
  reward_reputation: number;
  reward_xp: number;
}

@Injectable()
export class ProgressService {
  constructor(
    private readonly db: DatabaseService,
    private readonly missions: MissionsRepository,
    private readonly players: PlayersRepository,
  ) {}

  /**
   * Records a mission completion and credits the server-side reward exactly once per (player, runId).
   * The completion insert and the balance update happen in one transaction.
   */
  async completeMission(playerId: string, missionId: string, runId: string, durationMs: number): Promise<CompleteMissionResult> {
    const mission = await this.missions.findById(missionId);
    if (!mission) throw new NotFoundException(`Unknown mission: ${missionId}`);
    if (durationMs < mission.min_duration_ms || durationMs > MAX_RUN_DURATION_MS) {
      throw new UnprocessableEntityException(
        `durationMs must be between ${mission.min_duration_ms} and ${MAX_RUN_DURATION_MS} for ${missionId}`,
      );
    }

    const reward: Reward = { cash: mission.reward_cash, reputation: mission.reward_reputation, xp: mission.reward_xp };

    return this.db.transaction(async (tx) => {
      // Lock the player row so concurrent completions serialise cleanly.
      const locked = await tx.query('SELECT id FROM players WHERE id = $1 FOR UPDATE', [playerId]);
      if (locked.rowCount === 0) throw new UnauthorizedException('Player no longer exists');

      const inserted = await tx.query(
        `INSERT INTO mission_completions
           (player_id, run_id, mission_id, duration_ms, reward_cash, reward_reputation, reward_xp)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (player_id, run_id) DO NOTHING
         RETURNING id`,
        [playerId, runId, missionId, durationMs, reward.cash, reward.reputation, reward.xp],
      );

      if (inserted.rowCount === 0) {
        const { rows } = await tx.query<CompletionRow>(
          'SELECT mission_id, reward_cash, reward_reputation, reward_xp FROM mission_completions WHERE player_id = $1 AND run_id = $2',
          [playerId, runId],
        );
        const existing = rows[0];
        if (existing.mission_id !== missionId) {
          throw new ConflictException('runId was already used for a different mission');
        }
        const player = await this.players.findById(playerId, tx);
        return {
          player: toPlayerDto(player!),
          reward: { cash: existing.reward_cash, reputation: existing.reward_reputation, xp: existing.reward_xp },
          alreadyRecorded: true,
        };
      }

      const player = await this.players.addRewards(playerId, reward, tx);
      return { player: toPlayerDto(player), reward, alreadyRecorded: false };
    });
  }
}
