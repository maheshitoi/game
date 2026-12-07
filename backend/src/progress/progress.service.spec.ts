import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DatabaseService, Queryable } from '../database/database.service';
import { MissionRow, MissionsRepository } from '../missions/missions.repository';
import { PlayersRepository } from '../players/players.repository';
import { PlayerRow } from '../players/player.model';
import { ProgressService } from './progress.service';

const PLAYER_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';

const MISSION: MissionRow = {
  id: 'midnight_escape',
  name: 'Midnight Escape',
  reward_cash: 2500,
  reward_reputation: 150,
  reward_xp: 400,
  min_duration_ms: 60_000,
};

function playerRow(cash: number, reputation: number, xp: number): PlayerRow {
  return { id: PLAYER_ID, username: 'kai', password_hash: 'x', cash: String(cash), reputation, xp, created_at: new Date() };
}

/**
 * In-memory stand-in for the completion table so idempotency is tested end-to-end through the service.
 * It answers exactly the statements ProgressService issues.
 */
function makeFakeDb() {
  const completions = new Map<string, { mission_id: string; reward_cash: number; reward_reputation: number; reward_xp: number }>();
  const tx: Queryable = {
    query: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('FOR UPDATE')) return { rows: [{ id: params[0] }], rowCount: 1 };
      if (sql.includes('INSERT INTO mission_completions')) {
        const key = `${params[0]}:${params[1]}`;
        if (completions.has(key)) return { rows: [], rowCount: 0 };
        completions.set(key, { mission_id: params[2], reward_cash: params[4], reward_reputation: params[5], reward_xp: params[6] });
        return { rows: [{ id: 1 }], rowCount: 1 };
      }
      if (sql.includes('FROM mission_completions')) {
        const c = completions.get(`${params[0]}:${params[1]}`);
        return { rows: c ? [c] : [], rowCount: c ? 1 : 0 };
      }
      throw new Error(`Unexpected SQL in test: ${sql}`);
    }) as any,
  };
  const db = { transaction: jest.fn((fn: (q: Queryable) => Promise<unknown>) => fn(tx)) };
  return { db: db as unknown as DatabaseService, completions };
}

describe('ProgressService', () => {
  let service: ProgressService;
  let fake: ReturnType<typeof makeFakeDb>;
  let missions: jest.Mocked<Pick<MissionsRepository, 'findById'>>;
  let players: jest.Mocked<Pick<PlayersRepository, 'addRewards' | 'findById'>>;
  let balance: { cash: number; reputation: number; xp: number };

  beforeEach(() => {
    fake = makeFakeDb();
    balance = { cash: 100, reputation: 0, xp: 0 };
    missions = { findById: jest.fn(async (id: string) => (id === MISSION.id ? MISSION : null)) };
    players = {
      addRewards: jest.fn(async (_id: string, r: { cash: number; reputation: number; xp: number }, _q: Queryable) => {
        balance = { cash: balance.cash + r.cash, reputation: balance.reputation + r.reputation, xp: balance.xp + r.xp };
        return playerRow(balance.cash, balance.reputation, balance.xp);
      }),
      findById: jest.fn(async (_id: string, _q?: Queryable) => playerRow(balance.cash, balance.reputation, balance.xp)),
    };
    service = new ProgressService(fake.db, missions as unknown as MissionsRepository, players as unknown as PlayersRepository);
  });

  it('credits the reward from the server mission table', async () => {
    const result = await service.completeMission(PLAYER_ID, 'midnight_escape', RUN_ID, 95_000);
    expect(result.alreadyRecorded).toBe(false);
    expect(result.reward).toEqual({ cash: 2500, reputation: 150, xp: 400 });
    expect(players.addRewards).toHaveBeenCalledWith(PLAYER_ID, { cash: 2500, reputation: 150, xp: 400 }, expect.anything());
    expect(result.player).toEqual(expect.objectContaining({ cash: 2600, reputation: 150, xp: 400, level: 3 }));
  });

  it('is idempotent per runId: the second call credits nothing', async () => {
    await service.completeMission(PLAYER_ID, 'midnight_escape', RUN_ID, 95_000);
    const again = await service.completeMission(PLAYER_ID, 'midnight_escape', RUN_ID, 95_000);
    expect(again.alreadyRecorded).toBe(true);
    expect(again.reward).toEqual({ cash: 2500, reputation: 150, xp: 400 });
    expect(again.player.cash).toBe(2600);
    expect(players.addRewards).toHaveBeenCalledTimes(1);
  });

  it('rejects reusing a runId for a different mission', async () => {
    await service.completeMission(PLAYER_ID, 'midnight_escape', RUN_ID, 95_000);
    fake.completions.get(`${PLAYER_ID}:${RUN_ID}`)!.mission_id = 'other_mission';
    await expect(service.completeMission(PLAYER_ID, 'midnight_escape', RUN_ID, 95_000)).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects durations below the mission minimum with 422', async () => {
    await expect(service.completeMission(PLAYER_ID, 'midnight_escape', RUN_ID, 59_999)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(fake.db.transaction).not.toHaveBeenCalled();
  });

  it('rejects durations above two hours with 422', async () => {
    await expect(service.completeMission(PLAYER_ID, 'midnight_escape', RUN_ID, 2 * 3600_000 + 1)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('accepts the exact boundary values', async () => {
    await expect(service.completeMission(PLAYER_ID, 'midnight_escape', RUN_ID, 60_000)).resolves.toBeDefined();
    await expect(
      service.completeMission(PLAYER_ID, 'midnight_escape', '33333333-3333-4333-8333-333333333333', 2 * 3600_000),
    ).resolves.toBeDefined();
  });

  it('returns 404 for an unknown mission', async () => {
    await expect(service.completeMission(PLAYER_ID, 'nope', RUN_ID, 95_000)).rejects.toBeInstanceOf(NotFoundException);
  });
});
