import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { MAX_RUN_DURATION_MS } from '../common/limits';
import { DatabaseService } from '../database/database.service';
import { LeaderboardRowDto, SubmitEntryResult } from './leaderboards.dto';

interface BoardRow {
  id: string;
  name: string;
  min_time_ms: number;
  /** When set, entries must reference a recorded completion of this mission. */
  mission_id: string | null;
}

/** Allowed difference between the client's timeMs and the recorded run duration. */
const TIME_MATCH_TOLERANCE_MS = 1;

/**
 * Leaderboards rank each player by their single best (lowest) time.
 * Ties share a rank (SQL RANK()); earlier entries are listed first.
 */
@Injectable()
export class LeaderboardsService {
  constructor(private readonly db: DatabaseService) {}

  private async getBoard(boardId: string): Promise<BoardRow> {
    const { rows } = await this.db.query<BoardRow>('SELECT * FROM leaderboards WHERE id = $1', [boardId]);
    if (!rows[0]) throw new NotFoundException(`Unknown leaderboard: ${boardId}`);
    return rows[0];
  }

  async top(boardId: string, limit: number): Promise<LeaderboardRowDto[]> {
    await this.getBoard(boardId);
    const { rows } = await this.db.query<{ rank: string; username: string; time_ms: number; created_at: Date }>(
      `WITH best AS (
         SELECT DISTINCT ON (player_id) player_id, time_ms, created_at
           FROM leaderboard_entries
          WHERE board_id = $1
          ORDER BY player_id, time_ms ASC, created_at ASC
       )
       SELECT RANK() OVER (ORDER BY b.time_ms ASC) AS rank, p.username, b.time_ms, b.created_at
         FROM best b
         JOIN players p ON p.id = b.player_id
        ORDER BY b.time_ms ASC, b.created_at ASC
        LIMIT $2`,
      [boardId, limit],
    );
    return rows.map((r) => ({
      rank: Number(r.rank),
      username: r.username,
      timeMs: r.time_ms,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  /**
   * For mission-bound boards the entry time is the server-recorded run duration;
   * the client's timeMs is only cross-checked against it.
   */
  async submit(playerId: string, boardId: string, runId: string, clientTimeMs: number): Promise<SubmitEntryResult> {
    const board = await this.getBoard(boardId);
    let timeMs = clientTimeMs;
    if (board.mission_id) {
      const { rows } = await this.db.query<{ duration_ms: number }>(
        'SELECT duration_ms FROM mission_completions WHERE player_id = $1 AND run_id = $2 AND mission_id = $3',
        [playerId, runId, board.mission_id],
      );
      if (!rows[0]) throw new UnprocessableEntityException('No completed run for this runId');
      if (Math.abs(rows[0].duration_ms - clientTimeMs) > TIME_MATCH_TOLERANCE_MS) {
        throw new UnprocessableEntityException('timeMs does not match the recorded run');
      }
      timeMs = rows[0].duration_ms;
    }
    if (timeMs < board.min_time_ms || timeMs > MAX_RUN_DURATION_MS) {
      throw new UnprocessableEntityException(
        `timeMs must be between ${board.min_time_ms} and ${MAX_RUN_DURATION_MS} for ${boardId}`,
      );
    }

    const inserted = await this.db.query(
      `INSERT INTO leaderboard_entries (player_id, board_id, run_id, time_ms)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (player_id, run_id) DO NOTHING
       RETURNING id`,
      [playerId, boardId, runId, timeMs],
    );
    if (inserted.rowCount === 0) {
      const { rows } = await this.db.query<{ board_id: string; time_ms: number }>(
        'SELECT board_id, time_ms FROM leaderboard_entries WHERE player_id = $1 AND run_id = $2',
        [playerId, runId],
      );
      if (rows[0].board_id !== boardId || rows[0].time_ms !== timeMs) {
        throw new ConflictException('runId was already submitted with different data');
      }
    }

    const { rows } = await this.db.query<{ personal_best: number; rank: string }>(
      `WITH best AS (
         SELECT player_id, MIN(time_ms) AS time_ms
           FROM leaderboard_entries
          WHERE board_id = $1
          GROUP BY player_id
       )
       SELECT me.time_ms AS personal_best,
              1 + (SELECT COUNT(*) FROM best o WHERE o.time_ms < me.time_ms) AS rank
         FROM best me
        WHERE me.player_id = $2`,
      [boardId, playerId],
    );
    return { rank: Number(rows[0].rank), personalBest: rows[0].personal_best };
  }
}
