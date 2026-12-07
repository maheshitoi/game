import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { LeaderboardsService } from './leaderboards.service';

/** Board without a mission binding: the client's time is used (after range checks). */
const BOARD = { id: 'free_board', name: 'Free', min_time_ms: 60_000, mission_id: null as string | null };
/** Board bound to a mission: the time must come from a recorded completion. */
const BOUND = { id: 'midnight_escape_time', name: 'Fastest', min_time_ms: 60_000, mission_id: 'midnight_escape' };
const BOARDS = [BOARD, BOUND];
const RUN = '22222222-2222-4222-8222-222222222222';

/**
 * In-memory leaderboard that answers the service's SQL so that best-time ranking
 * is exercised, not just stubbed. (The real SQL is also covered by the e2e test.)
 */
function makeFakeDb() {
  const entries: { player_id: string; board_id: string; run_id: string; time_ms: number }[] = [];
  const completions: { player_id: string; run_id: string; mission_id: string; duration_ms: number }[] = [];
  const bestByPlayer = (board: string) => {
    const best = new Map<string, number>();
    for (const e of entries.filter((x) => x.board_id === board)) {
      best.set(e.player_id, Math.min(best.get(e.player_id) ?? Infinity, e.time_ms));
    }
    return best;
  };
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    if (sql.includes('FROM leaderboards WHERE id')) {
      const b = BOARDS.find((x) => x.id === params[0]);
      return b ? { rows: [b], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM mission_completions')) {
      const c = completions.find((x) => x.player_id === params[0] && x.run_id === params[1] && x.mission_id === params[2]);
      return { rows: c ? [c] : [], rowCount: c ? 1 : 0 };
    }
    if (sql.includes('INSERT INTO leaderboard_entries')) {
      const [player_id, board_id, run_id, time_ms] = params;
      if (entries.some((e) => e.player_id === player_id && e.run_id === run_id)) return { rows: [], rowCount: 0 };
      entries.push({ player_id, board_id, run_id, time_ms });
      return { rows: [{ id: entries.length }], rowCount: 1 };
    }
    if (sql.includes('SELECT board_id, time_ms FROM leaderboard_entries')) {
      const e = entries.find((x) => x.player_id === params[0] && x.run_id === params[1])!;
      return { rows: [e], rowCount: 1 };
    }
    if (sql.includes('personal_best')) {
      const best = bestByPlayer(params[0]);
      const mine = best.get(params[1])!;
      const better = [...best.values()].filter((t) => t < mine).length;
      return { rows: [{ personal_best: mine, rank: String(1 + better) }], rowCount: 1 };
    }
    if (sql.includes('RANK() OVER')) {
      return {
        rows: [
          { rank: '1', username: 'ace', time_ms: 61_000, created_at: new Date('2026-12-01T00:00:00Z') },
          { rank: '2', username: 'kai', time_ms: 70_000, created_at: new Date('2026-12-02T00:00:00Z') },
        ],
        rowCount: 2,
      };
    }
    throw new Error(`Unexpected SQL in test: ${sql}`);
  });
  return { db: { query } as unknown as DatabaseService, query, completions };
}

describe('LeaderboardsService', () => {
  let fake: ReturnType<typeof makeFakeDb>;
  let service: LeaderboardsService;

  beforeEach(() => {
    fake = makeFakeDb();
    service = new LeaderboardsService(fake.db);
  });

  it('rejects times below the board minimum with 422 and stores nothing', async () => {
    await expect(service.submit('p1', BOARD.id, RUN, 59_999)).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(fake.query.mock.calls.some(([sql]) => String(sql).includes('INSERT'))).toBe(false);
  });

  it('rejects times above two hours with 422', async () => {
    await expect(service.submit('p1', BOARD.id, RUN, 7_200_001)).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('returns 404 for an unknown board', async () => {
    await expect(service.submit('p1', 'nope', RUN, 70_000)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.top('nope', 10)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('ranks players by their personal best', async () => {
    expect(await service.submit('slow', BOARD.id, '00000000-0000-4000-8000-000000000001', 90_000)).toEqual({ rank: 1, personalBest: 90_000 });
    expect(await service.submit('fast', BOARD.id, '00000000-0000-4000-8000-000000000002', 65_000)).toEqual({ rank: 1, personalBest: 65_000 });
    // "slow" improves but is still behind "fast".
    expect(await service.submit('slow', BOARD.id, '00000000-0000-4000-8000-000000000003', 70_000)).toEqual({ rank: 2, personalBest: 70_000 });
    // A worse run does not lower the personal best.
    expect(await service.submit('slow', BOARD.id, '00000000-0000-4000-8000-000000000004', 99_000)).toEqual({ rank: 2, personalBest: 70_000 });
  });

  it('treats a repeated identical submission as idempotent and a changed one as a conflict', async () => {
    await service.submit('p1', BOARD.id, RUN, 70_000);
    await expect(service.submit('p1', BOARD.id, RUN, 70_000)).resolves.toEqual({ rank: 1, personalBest: 70_000 });
    await expect(service.submit('p1', BOARD.id, RUN, 61_000)).rejects.toBeInstanceOf(ConflictException);
  });

  describe('mission-bound board', () => {
    const insertedTimes = () =>
      fake.query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO leaderboard_entries')).map(([, p]) => (p as any[])[3]);

    it('rejects a runId with no recorded completion with 422', async () => {
      await expect(service.submit('p1', BOUND.id, RUN, 70_000)).rejects.toThrow('No completed run for this runId');
      expect(insertedTimes()).toEqual([]);
    });

    it('rejects a completion that belongs to another player or mission', async () => {
      fake.completions.push({ player_id: 'someone_else', run_id: RUN, mission_id: 'midnight_escape', duration_ms: 70_000 });
      fake.completions.push({ player_id: 'p1', run_id: RUN, mission_id: 'other_mission', duration_ms: 70_000 });
      await expect(service.submit('p1', BOUND.id, RUN, 70_000)).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('rejects a timeMs that differs from the recorded run by more than 1 ms', async () => {
      fake.completions.push({ player_id: 'p1', run_id: RUN, mission_id: 'midnight_escape', duration_ms: 70_000 });
      await expect(service.submit('p1', BOUND.id, RUN, 65_000)).rejects.toThrow('timeMs does not match the recorded run');
      await expect(service.submit('p1', BOUND.id, RUN, 69_998)).rejects.toThrow('timeMs does not match the recorded run');
      expect(insertedTimes()).toEqual([]);
    });

    it('stores the recorded duration, not the client value, within the 1 ms tolerance', async () => {
      fake.completions.push({ player_id: 'p1', run_id: RUN, mission_id: 'midnight_escape', duration_ms: 70_000 });
      await expect(service.submit('p1', BOUND.id, RUN, 70_001)).resolves.toEqual({ rank: 1, personalBest: 70_000 });
      expect(insertedTimes()).toEqual([70_000]);
    });
  });

  it('maps top-N rows to the API shape', async () => {
    const rows = await service.top(BOARD.id, 10);
    expect(rows).toEqual([
      { rank: 1, username: 'ace', timeMs: 61_000, createdAt: '2026-12-01T00:00:00.000Z' },
      { rank: 2, username: 'kai', timeMs: 70_000, createdAt: '2026-12-02T00:00:00.000Z' },
    ]);
  });
});
