import { describe, it, expect } from 'vitest';
import { flatWorld, addWall } from './helpers';
import { FIXED_DT } from '../shared/physics';
import { VehiclePhysics, NEUTRAL_INPUT, type ImpactEvent } from '../shared/vehicle/VehiclePhysics';
import { NIGHTSHADE_R } from '../shared/vehicle/VehicleConfig';
import { TurnSignal, turnDirection } from '../src/vehicle/TurnSignal';
import { applyDent, sagBumper, dentSize, physicsToVisual, cornerHit, nextCarCamera, blinkOn, steeringWheelAngle, Corner } from '../src/vehicle/DamageModel';

function grid(): Float32Array {
  // a 2 m x 1 m panel of vertices on the car's front face (z = 2), 5 cm spacing
  const pts: number[] = [];
  for (let x = -1; x <= 1.0001; x += 0.05) for (let y = 0; y <= 1.0001; y += 0.05) pts.push(x, y, 2);
  return new Float32Array(pts);
}

describe('DamageModel', () => {
  it('dents vertices near the hit inward with a smooth falloff and leaves far ones alone', () => {
    const orig = grid();
    const pos = orig.slice();
    const nor = new Float32Array(orig.length);
    for (let i = 0; i < nor.length; i += 3) nor[i + 2] = 1;
    const moved = applyDent(pos, orig, { hit: { x: 0, y: 0.5, z: 2 }, push: { x: 0, y: 0, z: -1 }, radius: 0.6, depth: 0.15, maxDent: 0.2 }, nor);
    expect(moved).toBeGreaterThan(10);
    let centreDz = 0;
    let edgeDz = 0;
    for (let i = 0; i < pos.length; i += 3) {
      const d = Math.hypot(orig[i] - 0, orig[i + 1] - 0.5);
      const dz = orig[i + 2] - pos[i + 2];
      if (d < 0.03) centreDz = dz;
      if (Math.abs(d - 0.45) < 0.03) edgeDz = Math.max(edgeDz, dz);
      if (d > 0.6) expect(pos[i + 2]).toBe(orig[i + 2]); // outside the radius: untouched
      // normals stay unit length
      expect(Math.hypot(nor[i], nor[i + 1], nor[i + 2])).toBeCloseTo(1, 4);
    }
    expect(centreDz).toBeGreaterThan(0.08); // pushed in (toward -z)
    expect(edgeDz).toBeLessThan(centreDz);
  });

  it('caps the total deformation no matter how many hits land on the same spot', () => {
    const orig = grid();
    const pos = orig.slice();
    for (let k = 0; k < 40; k++) applyDent(pos, orig, { hit: { x: 0, y: 0.5, z: 2 }, push: { x: 0, y: 0, z: -1 }, radius: 0.8, depth: 0.2, maxDent: 0.22 });
    for (let i = 0; i < pos.length; i += 3) {
      const e = Math.hypot(pos[i] - orig[i], pos[i + 1] - orig[i + 1], pos[i + 2] - orig[i + 2]);
      expect(e).toBeLessThanOrEqual(0.22 + 1e-5);
    }
  });

  it('is deterministic per position, so seams shared by two meshes stay closed', () => {
    const a = new Float32Array([0.1, 0.4, 2, 0.12, 0.45, 2]);
    const b = new Float32Array([0.12, 0.45, 2]);
    const pa = a.slice();
    const pb = b.slice();
    const d = { hit: { x: 0, y: 0.5, z: 2 }, push: { x: 0, y: 0, z: -1 }, radius: 0.6, depth: 0.15, maxDent: 0.2 };
    applyDent(pa, a, d);
    applyDent(pb, b, d);
    expect(pa[3]).toBe(pb[0]);
    expect(pa[4]).toBe(pb[1]);
    expect(pa[5]).toBe(pb[2]);
  });

  it('sags the bumper at the damaged end only', () => {
    const bounds = { min: { x: -1, y: 0, z: -2.3 }, max: { x: 1, y: 1.2, z: 2.3 } };
    const orig = new Float32Array([0.8, 0.2, 2.28, 0.8, 0.2, -2.28, 0.8, 1.0, 2.28]);
    const pos = orig.slice();
    sagBumper(pos, orig, bounds, 1, 1, 0.1, 0.22);
    expect(pos[1]).toBeLessThan(orig[1] - 0.05); // front-left low vertex droops
    expect(pos[4]).toBe(orig[4]); // rear untouched
    expect(pos[7]).toBe(orig[7]); // high (bonnet) vertex untouched
  });

  it('scales dent size with impact strength and caps it', () => {
    const weak = dentSize(5);
    const hard = dentSize(15);
    const huge = dentSize(80);
    expect(hard.depth).toBeGreaterThan(weak.depth);
    expect(hard.radius).toBeGreaterThan(weak.radius);
    expect(huge.depth).toBeLessThanOrEqual(0.2);
    expect(huge.radius).toBeLessThanOrEqual(1.15);
  });

  it('maps physics box points onto the visual bounds', () => {
    const h = { x: 1, y: 0.5, z: 2 };
    const bounds = { min: { x: -0.9, y: 0, z: -2.3 }, max: { x: 0.9, y: 1.2, z: 2.3 } };
    const p = physicsToVisual({ x: 1, y: 0, z: 2 }, h, bounds);
    expect(p.x).toBeCloseTo(0.9);
    expect(p.z).toBeCloseTo(2.3);
    expect(p.y).toBeCloseTo(0.6);
  });

  it('breaks the lamp of the corner that was hit, not on door hits or soft bumps', () => {
    expect(cornerHit({ x: 0.8, y: 0, z: 2.1 }, 2.25, 10)).toBe(Corner.FL);
    expect(cornerHit({ x: -0.8, y: 0, z: 2.1 }, 2.25, 10)).toBe(Corner.FR);
    expect(cornerHit({ x: 0.5, y: 0, z: -2.2 }, 2.25, 10)).toBe(Corner.RL);
    expect(cornerHit({ x: -0.5, y: 0, z: -2.2 }, 2.25, 10)).toBe(Corner.RR);
    expect(cornerHit({ x: 0.98, y: 0, z: 0.2 }, 2.25, 20)).toBe(-1); // door
    expect(cornerHit({ x: 0.8, y: 0, z: 2.1 }, 2.25, 4)).toBe(-1); // parking bump
  });

  it('cycles car cameras chase -> hood -> cockpit only when the car has an interior', () => {
    expect(nextCarCamera('car', true)).toBe('hood');
    expect(nextCarCamera('hood', true)).toBe('cockpit');
    expect(nextCarCamera('cockpit', true)).toBe('car');
    expect(nextCarCamera('hood', false)).toBe('car');
    expect(nextCarCamera('foot', false)).toBe('car');
  });

  it('blinks indicators and turns the steering wheel with steer input', () => {
    let on = 0;
    for (let t = 0; t < 7.2; t += 0.01) if (blinkOn(t)) on++;
    expect(on / 720).toBeGreaterThan(0.5);
    expect(on / 720).toBeLessThan(0.6);
    expect(steeringWheelAngle(0.55, 0.55)).toBeCloseTo(2.4);
    expect(steeringWheelAngle(-2, 0.55)).toBeCloseTo(-2.4);
    expect(steeringWheelAngle(0, 0.55)).toBe(0);
  });
});

describe('VehiclePhysics impact contact estimate', () => {
  async function crash(x: number, yaw: number) {
    const world = await flatWorld();
    addWall(world, x, 2, 30, 6, 2, 1); // wall face at z = 29
    const car = new VehiclePhysics(world, NIGHTSHADE_R, { x: 0, y: 1.2, z: 0 }, yaw);
    const seen: ImpactEvent[] = [];
    car.onImpact = (e) => seen.push(e);
    for (let i = 0; i < 60 * 6; i++) {
      car.step({ ...NEUTRAL_INPUT, throttle: 1 }, FIXED_DT);
      world.step();
    }
    const taken = car.takeImpacts();
    return { seen, taken };
  }

  it('reports the front of the car for a head-on wall hit, without consuming impacts', async () => {
    const { seen, taken } = await crash(0, 0);
    expect(seen.length).toBeGreaterThan(0);
    expect(taken.length).toBe(seen.length); // listener does not steal events from takeImpacts()
    const big = seen.reduce((a, b) => (b.strength > a.strength ? b : a));
    expect(big.dir!.z).toBeGreaterThan(0.7);
    expect(big.point!.z).toBeCloseTo(NIGHTSHADE_R.halfExtents.z, 1);
  });

  it('puts an offset hit on the struck side of the nose', async () => {
    // wall only covers x > 0.4 (the car's left, +X), so the front-left corner hits it
    const { seen } = await crash(6.4, 0);
    const big = seen.reduce((a, b) => (b.strength > a.strength ? b : a));
    expect(big.point!.z).toBeGreaterThan(1.5);
    expect(big.point!.x).toBeGreaterThan(0.2);
  });
});

describe('TurnSignal (AI indicators)', () => {
  // heading +Z along x = 0; +X is the driver's left
  const from = { x: 0, z: 0 };
  const to = { x: 0, z: 60 };
  it('classifies left / right / straight turns', () => {
    expect(turnDirection(from, to, { x: 60, z: 60 })).toBe(-1);
    expect(turnDirection(from, to, { x: -60, z: 60 })).toBe(1);
    expect(turnDirection(from, to, { x: 0, z: 120 })).toBe(0);
  });

  it('signals ~2 s before the junction and holds through the corner', () => {
    const lane = { from, to, nextNode: { x: -60, z: 60 } };
    const s = new TurnSignal();
    expect(s.update(lane, 0, 10, 10, 0.1)).toBe(0); // 50 m out at 10 m/s: too early
    expect(s.update(lane, 0, 38, 10, 0.1)).toBe(1); // 22 m (~2 s) out: right indicator on
    // follower switches to the new segment mid-corner: keep blinking for a while, then cancel
    const after = { from: to, to: { x: -60, z: 60 }, nextNode: { x: -120, z: 60 } };
    expect(s.update(after, -2, 60, 6, 0.5)).toBe(1);
    expect(s.update(after, -6, 60, 6, 0.5)).toBe(1);
    for (let i = 0; i < 4; i++) s.update(after, -10, 60, 8, 0.5);
    expect(s.update(after, -12, 60, 8, 0.5)).toBe(0);
  });
});
