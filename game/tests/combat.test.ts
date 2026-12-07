import { describe, it, expect } from 'vitest';
import { Arsenal, WEAPONS, carDamageAt, shotHeat, policeHitChance, POLICE_ENGAGE_RANGE } from '../src/combat/weapons';
import { rayCapsule, raySphere, spreadDir, inMeleeReach, closestT } from '../src/combat/ballistics';

const tick = (a: Arsenal, seconds: number, trigger: boolean, dt = 1 / 60) => {
  const out: string[] = [];
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    const r = a.tick(dt, trigger);
    if (r) out.push(r);
  }
  return out;
};

describe('Arsenal', () => {
  it('starts with fists and full magazines', () => {
    const a = new Arsenal();
    expect(a.current).toBe('fists');
    expect(a.armed).toBe(false);
    expect(a.ammo.pistol.mag).toBe(WEAPONS.pistol.magSize);
    expect(a.ammo.smg.mag).toBe(WEAPONS.smg.magSize);
  });

  it('cycles in both directions and wraps', () => {
    const a = new Arsenal();
    expect(a.cycle(1)).toBe('pistol');
    expect(a.cycle(1)).toBe('smg');
    expect(a.cycle(1)).toBe('fists');
    expect(a.cycle(-1)).toBe('smg');
    expect(a.armed).toBe(true);
  });

  it('pistol is semi-automatic: holding the trigger fires once', () => {
    const a = new Arsenal();
    a.select('pistol');
    const shots = tick(a, 2, true).filter((r) => r === 'fire').length;
    expect(shots).toBe(1);
    expect(a.ammo.pistol.mag).toBe(WEAPONS.pistol.magSize - 1);
  });

  it('smg is automatic and respects its fire rate', () => {
    const a = new Arsenal();
    a.select('smg');
    tick(a, 0.3, false); // draw time
    const shots = tick(a, 1, true).filter((r) => r === 'fire').length;
    // 0.075 s cooldown -> ~13 shots per second (frame-quantised)
    expect(shots).toBeGreaterThanOrEqual(11);
    expect(shots).toBeLessThanOrEqual(14);
  });

  it('empty magazine auto-reloads from reserve, then fires again', () => {
    const a = new Arsenal();
    a.select('pistol');
    a.ammo.pistol.mag = 0;
    a.ammo.pistol.reserve = 5;
    tick(a, 0.3, false);
    a.tick(1 / 60, true); // trigger pull on empty -> reload starts
    expect(a.reloading).toBe(true);
    const ev = tick(a, WEAPONS.pistol.reloadTime + 0.1, false);
    expect(ev).toContain('reloaded');
    expect(a.ammo.pistol.mag).toBe(5);
    expect(a.ammo.pistol.reserve).toBe(0);
  });

  it('a semi-auto press during the draw/cooldown is buffered, not lost', () => {
    const a = new Arsenal();
    a.select('pistol');
    a.tick(1 / 60, true); // pressed during draw time
    const ev = tick(a, 0.3, false);
    expect(ev).toContain('fire');
  });

  it('no ammo at all gives a dry click', () => {
    const a = new Arsenal();
    a.select('pistol');
    a.ammo.pistol.mag = 0;
    a.ammo.pistol.reserve = 0;
    tick(a, 0.3, false);
    expect(a.tick(1 / 60, true)).toBe('empty');
  });

  it('manual reload only when it makes sense; switching cancels it', () => {
    const a = new Arsenal();
    a.select('smg');
    expect(a.startReload()).toBe(false); // full
    a.ammo.smg.mag = 10;
    expect(a.startReload()).toBe(true);
    expect(a.startReload()).toBe(false); // already reloading
    a.select('pistol');
    expect(a.reloading).toBe(false);
    expect(a.ammo.smg.mag).toBe(10);
  });

  it('fists never use ammo and are never "armed"', () => {
    const a = new Arsenal();
    expect(a.startReload()).toBe(false);
    expect(tick(a, 1, true).filter((r) => r === 'fire').length).toBe(1);
    expect(a.armed).toBe(false);
  });

  it('spread blooms with fire and recovers; hip fire is wider than aiming', () => {
    const a = new Arsenal();
    a.select('smg');
    tick(a, 0.3, false);
    const s0 = a.spread(true, 0);
    tick(a, 0.5, true);
    const s1 = a.spread(true, 0);
    expect(s1).toBeGreaterThan(s0);
    tick(a, 2, false);
    expect(a.spread(true, 0)).toBeCloseTo(s0, 5);
    expect(a.spread(false, 0)).toBeGreaterThan(a.spread(true, 0));
    expect(a.spread(true, 5)).toBeGreaterThan(a.spread(true, 0));
  });

  it('addAmmo clamps to the reserve max', () => {
    const a = new Arsenal();
    a.addAmmo('pistol', 10000);
    expect(a.ammo.pistol.reserve).toBe(WEAPONS.pistol.maxReserve);
  });
});

describe('damage and crime rules', () => {
  it('car damage falls off with distance and is zero out of range', () => {
    const d = WEAPONS.pistol;
    expect(carDamageAt(d, 5)).toBe(d.carDamage);
    expect(carDamageAt(d, d.range * 0.9)).toBeLessThan(d.carDamage);
    expect(carDamageAt(d, d.range * 0.9)).toBeGreaterThan(0);
    expect(carDamageAt(d, d.range + 1)).toBe(0);
  });

  it('shooting = heat 2 near people or police, hitting police = heat 3', () => {
    expect(shotHeat(false, false, false, false)).toBe(0);
    expect(shotHeat(false, false, true, false)).toBe(2);
    expect(shotHeat(false, false, false, true)).toBe(2);
    expect(shotHeat(true, false, false, false)).toBe(3);
    expect(shotHeat(false, true, true, true)).toBe(3);
  });

  it('police hit chance falls with distance and target speed, and is bounded', () => {
    const near = policeHitChance(5, 0, 2);
    const far = policeHitChance(24, 0, 2);
    const running = policeHitChance(5, 7.6, 2);
    expect(near).toBeGreaterThan(far);
    expect(running).toBeLessThan(near);
    expect(policeHitChance(POLICE_ENGAGE_RANGE * 2, 0, 3)).toBe(0);
    for (const d of [0, 5, 10, 20, 30]) for (const s of [0, 3, 8]) for (const h of [1, 2, 3]) {
      const p = policeHitChance(d, s, h);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(0.7);
    }
  });
});

describe('ballistics', () => {
  const O = { x: 0, y: 1.5, z: 0 };
  const FWD = { x: 0, y: 0, z: 1 };

  it('ray hits an upright capsule in front at the right distance', () => {
    const t = rayCapsule({ x: 0, y: 1.0, z: 0 }, FWD, { x: 0, y: 0, z: 10 }, 1.75, 0.3, 100);
    expect(t).toBeCloseTo(9.7, 3);
  });

  it('ray misses a capsule off to the side, behind, too far, or overhead', () => {
    expect(rayCapsule(O, FWD, { x: 1, y: 0, z: 10 }, 1.75, 0.3, 100)).toBe(-1);
    expect(rayCapsule(O, FWD, { x: 0, y: 0, z: -10 }, 1.75, 0.3, 100)).toBe(-1);
    expect(rayCapsule(O, FWD, { x: 0, y: 0, z: 10 }, 1.75, 0.3, 5)).toBe(-1);
    expect(rayCapsule({ x: 0, y: 3, z: 0 }, FWD, { x: 0, y: 0, z: 10 }, 1.75, 0.3, 100)).toBe(-1);
  });

  it('ray hits the head cap when grazing the top', () => {
    const t = rayCapsule({ x: 0, y: 1.6, z: 0 }, FWD, { x: 0, y: 0, z: 10 }, 1.75, 0.3, 100);
    expect(t).toBeGreaterThan(9.6);
    expect(t).toBeLessThan(10);
  });

  it('raySphere from inside returns the exit distance', () => {
    expect(raySphere({ x: 0, y: 0, z: 0 }, FWD, { x: 0, y: 0, z: 0 }, 1, 10)).toBeCloseTo(1, 5);
  });

  it('spreadDir stays normalised and within the cone', () => {
    for (let i = 0; i < 50; i++) {
      const d = spreadDir(FWD, 0.05, (i * 0.137) % 1, (i * 0.618) % 1);
      expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1, 6);
      const ang = Math.acos(Math.min(1, d.z));
      expect(ang).toBeLessThanOrEqual(0.05 + 1e-6);
    }
    expect(spreadDir(FWD, 0, 0.5, 0.5)).toEqual(FWD);
    // works for a vertical direction too
    const up = spreadDir({ x: 0, y: 1, z: 0 }, 0.1, 1, 0.25);
    expect(Math.hypot(up.x, up.y, up.z)).toBeCloseTo(1, 6);
  });

  it('melee reach: in front and close only', () => {
    const P = { x: 0, y: 0, z: 0 };
    expect(inMeleeReach(P, 0, { x: 0, y: 0, z: 1.2 }, 1.7)).toBe(true);
    expect(inMeleeReach(P, 0, { x: 0, y: 0, z: -1.2 }, 1.7)).toBe(false);
    expect(inMeleeReach(P, 0, { x: 0, y: 0, z: 2.5 }, 1.7)).toBe(false);
    expect(inMeleeReach(P, Math.PI / 2, { x: 1.2, y: 0, z: 0 }, 1.7)).toBe(true);
    expect(inMeleeReach(P, 0, { x: 0, y: 3, z: 1 }, 1.7)).toBe(false);
  });

  it('closestT projects onto the ray and clamps behind the origin', () => {
    expect(closestT({ x: 0, y: 0, z: 0 }, FWD, { x: 3, y: 0, z: 4 })).toBeCloseTo(4, 6);
    expect(closestT({ x: 0, y: 0, z: 0 }, FWD, { x: 0, y: 0, z: -4 })).toBe(0);
  });
});
