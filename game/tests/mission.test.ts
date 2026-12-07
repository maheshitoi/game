import { describe, it, expect, beforeEach } from 'vitest';
import { MissionRunner, type MissionResult } from '../src/mission/MissionRunner';
import type { MissionContext, MissionAction, CheckpointSpec, LocationId } from '../src/mission/MissionTypes';
import { MIDNIGHT_ESCAPE } from '../src/mission/missions/midnightEscape';
import { HEAT_SIGNATURE, SAINTS_TOLL, STATIC_LINE, SAINTS_RACE_ROUTE, STATIC_RELAYS } from '../src/mission/missions/chapterTwo';
import { STORY, nextStoryIndex, isUnlocked } from '../src/mission/missions/index';
import { MISSION_REWARDS } from '../shared/economy';
import { CityLayout } from '../src/world/CityLayout';
import type { V3 } from '../shared/math';

const LOC: Record<LocationId, V3> = {
  cellarSpawn: { x: 0, y: 0, z: 0 },
  cellarCar: { x: 5, y: 0, z: 0 },
  cellarGarage: { x: 10, y: 0, z: 0 },
  pier9: { x: 300, y: 0, z: 300 },
  pier9Car: { x: 295, y: 0, z: 300 },
  nightMarket: { x: 100, y: 0, z: 100 },
  marketCar: { x: 95, y: 0, z: 100 },
  craneTower: { x: -40, y: 0, z: -80 },
  towerCar: { x: -30, y: 0, z: -80 },
  saintsYard: { x: 200, y: 0, z: 270 },
  yardCar: { x: 190, y: 0, z: 262 },
};

class FakeWorld implements MissionContext {
  pos: V3 = { ...LOC.cellarSpawn };
  inCar = false;
  kmh = 0;
  destroyed = false;
  heat = 0;
  isBusted = false;
  cutscene = false;
  actions: MissionAction[] = [];
  restored: CheckpointSpec[] = [];
  objective = '';
  rivalDone = false;
  passed: number[] = [];
  opponentFinished() { return this.rivalDone; }
  raceCheckpoint(i: number) { this.passed.push(i); }
  playerPosition() { return this.pos; }
  isInMissionVehicle() { return this.inCar; }
  vehicleSpeedKmh() { return this.kmh; }
  vehicleDestroyed() { return this.destroyed; }
  heatLevel() { return this.heat; }
  busted() { return this.isBusted; }
  location(id: LocationId) { return LOC[id]; }
  cutsceneDone() { return !this.cutscene; }
  playCutscene() { this.cutscene = true; }
  runAction(a: MissionAction) {
    this.actions.push(a);
    if (a.type === 'setHeat') this.heat = a.level;
  }
  restoreCheckpoint(spec: CheckpointSpec) {
    this.restored.push(spec);
    this.pos = { ...LOC[spec.player] };
    this.inCar = spec.inVehicle;
    this.destroyed = false;
    this.isBusted = false;
    this.heat = 0;
  }
  setObjective(text: string) { this.objective = text; }
}

const tick = (r: MissionRunner, s = 0.1) => r.update(s);

describe('MissionRunner – Midnight Escape', () => {
  let w: FakeWorld;
  let r: MissionRunner;
  let result: MissionResult | null;

  beforeEach(() => {
    w = new FakeWorld();
    r = new MissionRunner(MIDNIGHT_ESCAPE, w);
    result = null;
    r.onFinished = (x) => (result = x);
    r.start();
  });

  const finishCutscene = () => {
    w.cutscene = false;
    tick(r);
  };

  it('plays the full mission to completion', () => {
    expect(r.stage?.id).toBe('intro');
    finishCutscene();
    expect(r.stage?.id).toBe('get_to_car');
    expect(w.objective).toMatch(/Nightshade/);
    w.inCar = true;
    tick(r);
    expect(r.stage?.id).toBe('drive_to_docks');
    w.pos = { ...LOC.pier9 };
    w.kmh = 50; // too fast: hold doesn't count
    for (let i = 0; i < 30; i++) tick(r);
    expect(r.stage?.id).toBe('drive_to_docks');
    w.kmh = 0;
    for (let i = 0; i < 21; i++) tick(r);
    expect(w.actions.some((a) => a.type === 'collectItem')).toBe(true);
    expect(r.stage?.id).toBe('setup_reveal');
    finishCutscene();
    expect(r.stage?.id).toBe('escape');
    expect(w.heat).toBe(3);
    expect(w.actions.some((a) => a.type === 'spawnAmbush')).toBe(true);
    w.heat = 0;
    tick(r);
    expect(r.stage?.id).toBe('home_clean');
    w.pos = { ...LOC.cellarGarage };
    for (let i = 0; i < 11; i++) tick(r);
    expect(r.stage?.id).toBe('outro');
    finishCutscene();
    expect(r.status).toBe('completed');
    expect(result?.status).toBe('completed');
    expect(result!.durationMs).toBeGreaterThan(0);
  });

  it('refuses to finish at the garage while heat > 0', () => {
    finishCutscene();
    w.inCar = true;
    tick(r);
    // jump to home stage via the data path
    w.pos = { ...LOC.pier9 };
    for (let i = 0; i < 21; i++) tick(r);
    finishCutscene();
    w.heat = 0;
    tick(r);
    expect(r.stage?.id).toBe('home_clean');
    w.heat = 1;
    w.pos = { ...LOC.cellarGarage };
    for (let i = 0; i < 30; i++) tick(r);
    expect(r.stage?.id).toBe('home_clean');
    expect(w.actions.filter((a) => a.type === 'notify').length).toBe(1); // shown once, not spammed
  });

  it('fails when the car is destroyed and retries from the last checkpoint', () => {
    finishCutscene();
    w.inCar = true;
    tick(r);
    w.destroyed = true;
    tick(r);
    expect(r.status).toBe('failed');
    expect(result?.reason).toBe('vehicle_destroyed');
    r.retryFromCheckpoint();
    expect(r.status).toBe('running');
    expect(r.stage?.id).toBe('get_to_car');
    expect(w.restored[0]).toMatchObject({ player: 'cellarSpawn', inVehicle: false });
  });

  it('busted during the escape retries at the ambush checkpoint with heat restored', () => {
    finishCutscene();
    w.inCar = true;
    tick(r);
    w.pos = { ...LOC.pier9 };
    for (let i = 0; i < 21; i++) tick(r);
    finishCutscene();
    expect(r.stage?.id).toBe('escape');
    w.isBusted = true;
    tick(r);
    expect(result?.reason).toBe('busted');
    r.retryFromCheckpoint();
    expect(r.stage?.id).toBe('escape');
    expect(w.restored.at(-1)).toMatchObject({ car: 'pier9Car', inVehicle: true });
    expect(w.heat).toBe(3); // onStart re-applied
  });

  it('times out after the limit (cutscenes do not count)', () => {
    for (let i = 0; i < 100; i++) tick(r, 10); // still in intro cutscene
    expect(r.status).toBe('running');
    finishCutscene();
    for (let i = 0; i < 61; i++) tick(r, 10);
    expect(r.status).toBe('failed');
    expect(result?.reason).toBe('time_up');
  });

  it('mission data is well formed', () => {
    const ids = MIDNIGHT_ESCAPE.stages.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(MIDNIGHT_ESCAPE.stages[0].objective.type).toBe('cutscene');
    expect(MIDNIGHT_ESCAPE.stages.filter((s) => s.checkpoint).length).toBe(2);
    expect(MIDNIGHT_ESCAPE.reward).toEqual({ cash: 2500, reputation: 150, xp: 400 });
  });
});

describe('Story campaign', () => {
  const done = new Set<string>();
  const completed = (id: string) => done.has(id);

  it('is ordered, unique and every mission has rewards on both client tables', () => {
    expect(STORY.map((m) => m.id)).toEqual(['midnight_escape', 'heat_signature', 'saints_toll', 'static_line']);
    for (const m of STORY) {
      expect(MISSION_REWARDS[m.id]).toBeDefined();
      expect(m.reward).toEqual(MISSION_REWARDS[m.id]);
      const ids = m.stages.map((st) => st.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(m.stages.some((st) => st.checkpoint)).toBe(true);
      expect(m.outroText.length).toBeGreaterThan(10);
    }
  });

  it('unlocks missions in order and points at the next unfinished one', () => {
    done.clear();
    expect(nextStoryIndex(completed)).toBe(0);
    expect(isUnlocked(1, completed)).toBe(false);
    done.add('midnight_escape');
    expect(nextStoryIndex(completed)).toBe(1);
    expect(isUnlocked(1, completed)).toBe(true);
    expect(isUnlocked(2, completed)).toBe(false);
    STORY.forEach((m) => done.add(m.id));
    expect(nextStoryIndex(completed)).toBe(STORY.length);
  });

  it('race checkpoints and relays are real road intersections or dock ground', () => {
    const city = new CityLayout();
    for (const p of [...SAINTS_RACE_ROUTE.slice(0, -1), ...STATIC_RELAYS]) {
      expect(city.isOnRoad(p.x, p.z)).toBe(true);
    }
    // consecutive checkpoints share a road (straight legs, no driving through blocks)
    const legs = (pts: { x: number; z: number }[]) => pts.slice(1).every((p, i) => p.x === pts[i].x || p.z === pts[i].z);
    expect(legs(SAINTS_RACE_ROUTE.slice(0, -1))).toBe(true);
    expect(legs(STATIC_RELAYS)).toBe(true);
  });
});

describe('MissionRunner – race objectives', () => {
  const play = (def: typeof SAINTS_TOLL) => {
    const w = new FakeWorld();
    const r = new MissionRunner(def, w);
    let result: MissionResult | null = null;
    r.onFinished = (x) => (result = x);
    r.start();
    return { w, r, res: () => result };
  };
  const toStage = (w: FakeWorld, r: MissionRunner, id: string) => {
    for (let guard = 0; guard < 50 && r.stage?.id !== id; guard++) {
      const o = r.stage!.objective;
      if (o.type === 'cutscene') w.cutscene = false;
      if (o.type === 'enterVehicle') w.inCar = true;
      if (o.type === 'reach') { w.pos = { ...LOC[o.target] }; w.kmh = 0; w.heat = 0; }
      if (o.type === 'loseHeat') w.heat = 0;
      for (let i = 0; i < 25; i++) tick(r);
    }
    expect(r.stage?.id).toBe(id);
  };

  it("Saints' Toll: passing every checkpoint in order wins the race", () => {
    const { w, r, res } = play(SAINTS_TOLL);
    toStage(w, r, 'race');
    expect(w.actions.some((a) => a.type === 'placeCar')).toBe(true);
    expect(w.actions.some((a) => a.type === 'spawnRival')).toBe(true);
    // skipping ahead to a later checkpoint does not count
    w.pos = { ...SAINTS_RACE_ROUTE[3] };
    tick(r);
    expect(r.raceIndex).toBe(0);
    for (const cp of SAINTS_RACE_ROUTE) {
      w.pos = { ...cp };
      tick(r);
    }
    expect(w.passed).toEqual(SAINTS_RACE_ROUTE.map((_, i) => i));
    expect(r.stage?.id).toBe('outro');
    w.cutscene = false;
    tick(r);
    expect(res()?.status).toBe('completed');
  });

  it("Saints' Toll: losing to Rook fails the mission and retries at the start grid", () => {
    const { w, r, res } = play(SAINTS_TOLL);
    toStage(w, r, 'race');
    w.pos = { ...SAINTS_RACE_ROUTE[0] };
    tick(r);
    w.rivalDone = true;
    tick(r);
    expect(res()?.reason).toBe('race_lost');
    w.rivalDone = false;
    r.retryFromCheckpoint();
    expect(r.stage?.id).toBe('race');
    expect(r.raceIndex).toBe(0);
    expect(w.restored.at(-1)).toMatchObject({ car: 'yardCar', inVehicle: true });
  });

  it('Static on the Line: the relay run has its own clock', () => {
    const { w, r, res } = play(STATIC_LINE);
    toStage(w, r, 'relay_run');
    expect(w.heat).toBe(1);
    expect(r.stageTimeLeft).toBeGreaterThan(145);
    expect(r.stageTimeLeft).toBeLessThanOrEqual(150);
    for (let i = 0; i < 151; i++) tick(r, 1);
    expect(res()?.reason).toBe('time_up');
  });

  it('Heat Signature: plays through the market raid to Crane Tower', () => {
    const { w, r, res } = play(HEAT_SIGNATURE);
    toStage(w, r, 'escape_raid');
    expect(w.heat).toBe(2);
    toStage(w, r, 'outro');
    w.cutscene = false;
    tick(r);
    expect(res()?.status).toBe('completed');
    expect(w.actions.filter((a) => a.type === 'spawnNpc').length).toBeGreaterThanOrEqual(2);
  });
});
