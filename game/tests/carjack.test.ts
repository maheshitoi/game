import { describe, it, expect } from 'vitest';
import { pickEnterTarget, theftOutcome, enterVerb, doorPoint, yawOf, hornReaction, victimFrame, VICTIM_TIMELINE, JACK_MAX_KMH, type EnterCandidate } from '../src/vehicle/Carjack';

const P = { x: 0, y: 1, z: 0 };
const cand = (item: string, x: number, z: number, kind: EnterCandidate<string>['kind'], speedKmh = 0, destroyed = false): EnterCandidate<string> => ({
  item, pos: { x, y: 0.8, z }, kind, speedKmh, destroyed,
});

describe('pickEnterTarget', () => {
  it('picks the nearest car in range', () => {
    const r = pickEnterTarget(P, [cand('far', 3.4, 0, 'parked'), cand('near', 2.2, 0, 'traffic'), cand('out', 6, 0, 'own')]);
    expect(r?.item).toBe('near');
  });
  it('returns null when nothing is in range', () => {
    expect(pickEnterTarget(P, [cand('a', 5, 0, 'own')])).toBeNull();
  });
  it('skips destroyed cars and fast moving occupied cars', () => {
    expect(pickEnterTarget(P, [cand('wreck', 2, 0, 'parked', 0, true)])).toBeNull();
    expect(pickEnterTarget(P, [cand('moving', 2, 0, 'traffic', JACK_MAX_KMH + 5)])).toBeNull();
    expect(pickEnterTarget(P, [cand('cop', 2, 0, 'police', JACK_MAX_KMH - 5)])?.item).toBe('cop');
    // the player's own car can be entered even while it rolls
    expect(pickEnterTarget(P, [cand('mine', 2, 0, 'own', 40)])?.item).toBe('mine');
  });
  it('prefers the own car on a tie and ignores cars on another level', () => {
    expect(pickEnterTarget(P, [cand('stranger', 2, 0, 'parked'), cand('mine', -2, 0, 'own')])?.item).toBe('mine');
    expect(pickEnterTarget(P, [{ ...cand('bridge', 1, 0, 'parked'), pos: { x: 1, y: 9, z: 0 } }])).toBeNull();
  });
});

describe('theftOutcome', () => {
  it('own car is never an offence', () => {
    expect(theftOutcome('own', true, true)).toMatchObject({ heat: 0, delayedWitness: false });
  });
  it('theft seen by police is heat 1 now', () => {
    expect(theftOutcome('parked', true, false).heat).toBe(1);
    expect(theftOutcome('traffic', true, true)).toMatchObject({ heat: 1, delayedWitness: false });
  });
  it('theft seen only by civilians is a delayed call', () => {
    expect(theftOutcome('traffic', false, true)).toMatchObject({ heat: 0, delayedWitness: true });
    expect(theftOutcome('parked', false, false)).toMatchObject({ heat: 0, delayedWitness: false });
  });
  it('jacking a police cruiser is always heat 2', () => {
    expect(theftOutcome('police', false, false).heat).toBe(2);
  });
  it('has a prompt verb for every kind', () => {
    for (const k of ['own', 'parked', 'traffic', 'police'] as const) expect(enterVerb(k).length).toBeGreaterThan(2);
  });
});

describe('door geometry', () => {
  it('driver door is on the car local +X side', () => {
    // car facing +Z (yaw 0): local +X is world +X
    const d = doorPoint({ x: 10, y: 0, z: 5 }, 0, 2);
    expect(d.x).toBeCloseTo(12);
    expect(d.z).toBeCloseTo(5);
    // car facing +X (yaw 90°): local +X is world -Z
    const e = doorPoint({ x: 0, y: 0, z: 0 }, Math.PI / 2, 2);
    expect(e.x).toBeCloseTo(0);
    expect(e.z).toBeCloseTo(-2);
  });
  it('yawOf inverts the forward vector', () => {
    expect(yawOf({ x: 0, y: 0, z: 1 })).toBeCloseTo(0);
    expect(yawOf({ x: 1, y: 0, z: 0 })).toBeCloseTo(Math.PI / 2);
  });
});

describe('hornReaction', () => {
  const fwd = { x: 0, y: 0, z: 1 };
  it('car ahead going the same way yields', () => {
    expect(hornReaction({ x: 0, y: 0, z: 12 }, fwd, P, fwd)).toBe('yield');
  });
  it('oncoming car close by honks back', () => {
    expect(hornReaction({ x: 3, y: 0, z: 10 }, { x: 0, y: 0, z: -1 }, P, fwd)).toBe('honkBack');
  });
  it('far cars ignore the horn', () => {
    expect(hornReaction({ x: 0, y: 0, z: 60 }, fwd, P, fwd)).toBe('none');
  });
});

describe('victim timeline', () => {
  it('runs pulled -> down -> getup -> flee -> gone', () => {
    const T = VICTIM_TIMELINE;
    expect(victimFrame(0.1).phase).toBe('pulled');
    expect(victimFrame(T.pulled + 0.4)).toMatchObject({ phase: 'down', pose: 'down' });
    expect(victimFrame(T.down + 0.1).phase).toBe('getup');
    const flee = victimFrame(T.getup + 1);
    expect(flee.phase).toBe('flee');
    expect(flee.speed).toBeGreaterThan(4);
    expect(victimFrame(T.flee + 0.1).phase).toBe('gone');
  });
});
