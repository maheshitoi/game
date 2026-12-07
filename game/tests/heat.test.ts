import { describe, it, expect } from 'vitest';
import { HeatSystem, SLICE_HEAT_TUNING } from '../shared/ai/HeatSystem';

const P = { x: 0, y: 0, z: 0 };
const obs = (seen: boolean, dist: number, kmh = 80) => ({ seen, nearestUnitDistance: dist, playerSpeedKmh: kmh, playerPos: P });
const run = (h: HeatSystem, seconds: number, o: ReturnType<typeof obs>) => {
  const events: string[] = [];
  for (let t = 0; t < seconds; t += 0.1) events.push(...h.update(0.1, o));
  return events;
};

describe('HeatSystem', () => {
  it('starts clear and ignores updates at heat 0', () => {
    const h = new HeatSystem();
    expect(run(h, 5, obs(true, 5, 0))).toEqual([]);
    expect(h.phase).toBe('clear');
  });

  it('offence starts a pursuit', () => {
    const h = new HeatSystem();
    expect(h.reportOffence(2, P)).toContain('pursuit_started');
    expect(h.heat).toBe(2);
    expect(h.phase).toBe('pursuit');
  });

  it('losing sight moves to search; out of radius for the cooldown escapes', () => {
    const h = new HeatSystem();
    h.setHeat(3, P);
    expect(run(h, 0.2, obs(false, 500))).toContain('lost_sight');
    expect(h.phase).toBe('search');
    const events = run(h, SLICE_HEAT_TUNING.cooldown[3] + 0.5, obs(false, 500));
    expect(events).toContain('escaped');
    expect(h.heat).toBe(0);
    expect(h.phase).toBe('clear');
  });

  it('cooldown does not progress while a unit is inside the escape radius', () => {
    const h = new HeatSystem();
    h.setHeat(3, P);
    run(h, 30, obs(false, SLICE_HEAT_TUNING.escapeRadius[3] - 10));
    expect(h.heat).toBe(3);
    expect(h.escapeProgress).toBe(0);
  });

  it('being seen again resets the cooldown', () => {
    const h = new HeatSystem();
    h.setHeat(2, P);
    run(h, 5, obs(false, 500));
    expect(h.escapeProgress).toBeGreaterThan(0.3);
    expect(run(h, 0.1, obs(true, 50))).toContain('reacquired');
    expect(h.cooldown).toBe(0);
  });

  it('hiding doubles cooldown speed', () => {
    const a = new HeatSystem();
    const b = new HeatSystem();
    a.setHeat(1, P);
    b.setHeat(1, P);
    run(a, 4, obs(false, 500));
    for (let t = 0; t < 4; t += 0.1) b.update(0.1, { ...obs(false, 500), hidden: true });
    expect(b.cooldown).toBeCloseTo(a.cooldown * 2, 1);
  });

  it('busted after 4 s stopped next to a unit; recovers if you get away', () => {
    const h = new HeatSystem();
    h.setHeat(2, P);
    run(h, 2, obs(true, 4, 2));
    expect(h.bustProgress).toBeGreaterThan(0.4);
    run(h, 2, obs(true, 30, 60));
    expect(h.bustProgress).toBe(0);
    const events = run(h, 4.2, obs(true, 4, 2));
    expect(events).toContain('busted');
    expect(h.phase).toBe('busted');
  });

  it('escalates with sustained pursuit but not beyond maxAutoHeat', () => {
    const h = new HeatSystem();
    h.setHeat(1, P);
    run(h, 61, obs(true, 60));
    expect(h.heat).toBe(2);
    run(h, 61, obs(true, 60));
    run(h, 61, obs(true, 60));
    expect(h.heat).toBe(SLICE_HEAT_TUNING.maxAutoHeat);
  });
});
