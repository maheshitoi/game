/**
 * End-to-end tests against the real Postgres from .env, isolated in a throwaway
 * schema (`test_<random>`) that is migrated before and dropped after the run.
 * Real data in the `public` schema is never read or written.
 *
 * If the database is unreachable, every test logs a skip message and passes.
 */
import 'reflect-metadata';
import * as path from 'path';
import { randomBytes, randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env'), quiet: true });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { migrate } = require('../scripts/migrate');

const SCHEMA = `test_${randomBytes(6).toString('hex')}`;
const DATABASE_URL = process.env.DATABASE_URL;

let app: INestApplication;
let dbAvailable = false;

/** `it` that turns into a logged no-op when the database could not be reached. */
const itDb = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    if (!dbAvailable) {
      console.warn(`[e2e] SKIPPED "${name}": database unreachable at DATABASE_URL`);
      return;
    }
    await fn();
  });

async function canConnect(): Promise<boolean> {
  if (!DATABASE_URL) return false;
  const client = new Client({ connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

beforeAll(async () => {
  dbAvailable = await canConnect();
  if (!dbAvailable) return;

  await migrate({ connectionString: DATABASE_URL, schema: SCHEMA, log: () => undefined });
  process.env.DB_SCHEMA = SCHEMA;
  process.env.JWT_SECRET ??= randomBytes(48).toString('base64url');

  // Imported after env is set so ConfigModule sees DB_SCHEMA.
  const { AppModule } = await import('../src/app.module');
  const { configureApp } = await import('../src/app.setup');
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
});

afterAll(async () => {
  if (app) await app.close();
  if (!dbAvailable) return;
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await client.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await client.end();
});

const api = () => request(app.getHttpServer());
const uname = (prefix: string) => `${prefix}_${randomBytes(3).toString('hex')}`;

describe('PROJECT OVERDRIVE API (e2e)', () => {
  const alice = { username: uname('Alice'), password: 'alice-password-1' };
  const bob = { username: uname('Bob'), password: 'bob-password-1' };
  let aliceToken = '';
  let bobToken = '';

  itDb('GET /api/health reports the database as up', async () => {
    const res = await api().get('/api/health').expect(200);
    expect(res.body).toEqual({ status: 'ok', db: 'up', version: expect.any(String) });
  });

  itDb('GET /api/missions lists the seeded mission', async () => {
    const res = await api().get('/api/missions').expect(200);
    expect(res.body).toContainEqual({
      id: 'midnight_escape',
      name: 'Midnight Escape',
      rewardCash: 2500,
      rewardReputation: 150,
      rewardXp: 400,
      minDurationMs: 60000,
    });
    expect(res.body.map((m: { id: string }) => m.id)).toEqual(expect.arrayContaining(['heat_signature', 'saints_toll', 'static_line']));
  });

  itDb('registers players and rejects duplicates case-insensitively', async () => {
    const res = await api().post('/api/auth/register').send(alice).expect(201);
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.player).toEqual(
      expect.objectContaining({ username: alice.username, cash: 0, reputation: 0, xp: 0, level: 1 }),
    );
    expect(res.body.player).not.toHaveProperty('password_hash');
    aliceToken = res.body.accessToken;

    bobToken = (await api().post('/api/auth/register').send(bob).expect(201)).body.accessToken;

    await api()
      .post('/api/auth/register')
      .send({ username: alice.username.toUpperCase(), password: 'another-password' })
      .expect(409);
  });

  itDb('validates registration input and rejects unknown fields', async () => {
    await api().post('/api/auth/register').send({ username: 'no spaces!', password: 'longenough' }).expect(400);
    await api().post('/api/auth/register').send({ username: uname('x'), password: 'short' }).expect(400);
    await api()
      .post('/api/auth/register')
      .send({ username: uname('Rich'), password: 'longenough', cash: 999999 })
      .expect(400);
  });

  itDb('logs in and rejects a wrong password', async () => {
    const res = await api().post('/api/auth/login').send(alice).expect(200);
    expect(res.body.player.username).toBe(alice.username);
    await api().post('/api/auth/login').send({ ...alice, password: 'wrong-password' }).expect(401);
  });

  itDb('GET /api/profile/me needs a valid token', async () => {
    await api().get('/api/profile/me').expect(401);
    await api().get('/api/profile/me').set('Authorization', 'Bearer not.a.token').expect(401);
    const res = await api().get('/api/profile/me').set('Authorization', `Bearer ${aliceToken}`).expect(200);
    expect(res.body.username).toBe(alice.username);
  });

  describe('mission completion', () => {
    const runId = randomUUID();
    const complete = (body: object, token = aliceToken) =>
      api().post('/api/progress/missions/complete').set('Authorization', `Bearer ${token}`).send(body);

    itDb('requires authentication', async () => {
      await api().post('/api/progress/missions/complete').send({ missionId: 'midnight_escape', runId, durationMs: 90000 }).expect(401);
    });

    itDb('refuses client-supplied reward amounts', async () => {
      await complete({ missionId: 'midnight_escape', runId, durationMs: 90000, cash: 1_000_000 }).expect(400);
    });

    itDb('rejects implausible durations with 422 and unknown missions with 404', async () => {
      await complete({ missionId: 'midnight_escape', runId, durationMs: 5000 }).expect(422);
      await complete({ missionId: 'midnight_escape', runId, durationMs: 3 * 3600_000 }).expect(422);
      await complete({ missionId: 'no_such_mission', runId, durationMs: 90000 }).expect(404);
      await complete({ missionId: 'midnight_escape', runId: 'not-a-uuid', durationMs: 90000 }).expect(400);
    });

    itDb('credits the server-side reward once, even when the run is resubmitted', async () => {
      const first = await complete({ missionId: 'midnight_escape', runId, durationMs: 90000 }).expect(200);
      expect(first.body).toEqual({
        player: expect.objectContaining({ cash: 2500, reputation: 150, xp: 400, level: 3 }),
        reward: { cash: 2500, reputation: 150, xp: 400 },
        alreadyRecorded: false,
      });

      const second = await complete({ missionId: 'midnight_escape', runId, durationMs: 90000 }).expect(200);
      expect(second.body.alreadyRecorded).toBe(true);
      expect(second.body.player.cash).toBe(2500);

      const me = await api().get('/api/profile/me').set('Authorization', `Bearer ${aliceToken}`).expect(200);
      expect(me.body.cash).toBe(2500);
    });

    itDb('credits exactly once under concurrent duplicate submissions', async () => {
      const raceRun = randomUUID();
      const results = await Promise.all(
        Array.from({ length: 5 }, () => complete({ missionId: 'midnight_escape', runId: raceRun, durationMs: 80000 }, bobToken)),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(results.filter((r) => r.body.alreadyRecorded === false)).toHaveLength(1);
      const me = await api().get('/api/profile/me').set('Authorization', `Bearer ${bobToken}`).expect(200);
      expect(me.body.cash).toBe(2500);
    });
  });

  describe('leaderboards', () => {
    const board = '/api/leaderboards/midnight_escape_time';
    const submit = (token: string, timeMs: number, runId = randomUUID()) =>
      api().post(`${board}/entries`).set('Authorization', `Bearer ${token}`).send({ runId, timeMs });
    /** Records a mission run server-side and returns its runId (the board is bound to midnight_escape). */
    const completeRun = async (token: string, durationMs: number) => {
      const runId = randomUUID();
      await api()
        .post('/api/progress/missions/complete')
        .set('Authorization', `Bearer ${token}`)
        .send({ missionId: 'midnight_escape', runId, durationMs })
        .expect(200);
      return runId;
    };

    itDb('rejects a runId that has no recorded mission completion', async () => {
      const res = await submit(aliceToken, 75_000).expect(422);
      expect(res.body.message).toBe('No completed run for this runId');
    });

    itDb("rejects another player's runId", async () => {
      const bobsRun = await completeRun(bobToken, 75_000);
      const res = await submit(aliceToken, 75_000, bobsRun).expect(422);
      expect(res.body.message).toBe('No completed run for this runId');
    });

    itDb('rejects a timeMs that does not match the recorded run', async () => {
      const runId = await completeRun(aliceToken, 90_000);
      const res = await submit(aliceToken, 61_000, runId).expect(422);
      expect(res.body.message).toBe('timeMs does not match the recorded run');
    });

    itDb('ranks players by personal best using recorded run times', async () => {
      const a1 = await completeRun(aliceToken, 95_000);
      const b1 = await completeRun(bobToken, 72_000);
      const a2 = await completeRun(aliceToken, 80_000);
      expect((await submit(aliceToken, 95_000, a1).expect(201)).body).toEqual({ rank: 1, personalBest: 95_000 });
      expect((await submit(bobToken, 72_000, b1).expect(201)).body).toEqual({ rank: 1, personalBest: 72_000 });
      // Within the 1 ms tolerance; the stored time is the recorded 80000.
      expect((await submit(aliceToken, 80_001, a2).expect(201)).body).toEqual({ rank: 2, personalBest: 80_000 });

      const top = await api().get(`${board}?limit=10`).expect(200);
      expect(top.body.map((r: any) => [r.rank, r.username, r.timeMs])).toEqual([
        [1, bob.username, 72_000],
        [2, alice.username, 80_000],
      ]);
    });

    itDb('returns 404 for unknown boards and 400 for a bad limit', async () => {
      await api().get('/api/leaderboards/unknown_board').expect(404);
      await api().get(`${board}?limit=0`).expect(400);
      await api().get(`${board}?limit=abc`).expect(400);
    });
  });

  // Runs last: it exhausts the per-IP auth budget for this app instance.
  itDb('rate-limits auth routes to 10 per minute per IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await api().post('/api/auth/login').send({ username: 'nobody_here', password: 'whatever1' })).status);
    }
    expect(statuses).toContain(429);
    expect(statuses.filter((s) => s !== 429).every((s) => s === 401)).toBe(true);
  });
});
