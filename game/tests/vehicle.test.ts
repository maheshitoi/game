import { describe, it, expect } from 'vitest';
import { flatWorld, addWall } from './helpers';
import { FIXED_DT } from '../shared/physics';
import { VehiclePhysics, NEUTRAL_INPUT, HOLD_INPUT, type VehicleInput } from '../shared/vehicle/VehiclePhysics';
import { NIGHTSHADE_R, applyUpgrades } from '../shared/vehicle/VehicleConfig';
import { rotate, headingOf } from '../shared/math';

async function setup() {
  const world = await flatWorld();
  const car = new VehiclePhysics(world, NIGHTSHADE_R, { x: 0, y: 1.2, z: 0 }, 0);
  const run = (input: VehicleInput, seconds: number) => {
    const steps = Math.round(seconds / FIXED_DT);
    for (let i = 0; i < steps; i++) {
      car.step(input, FIXED_DT);
      world.step();
    }
  };
  run(NEUTRAL_INPUT, 2); // settle on suspension
  return { world, car, run };
}

const up = (car: VehiclePhysics) => rotate(car.rotation, { x: 0, y: 1, z: 0 });

describe('VehiclePhysics', () => {
  it('settles on all four wheels at a stable ride height', async () => {
    const { car, run } = await setup();
    expect(car.groundedWheels).toBe(4);
    expect(car.position.y).toBeGreaterThan(0.5);
    expect(car.position.y).toBeLessThan(1.0);
    const p0 = car.position;
    run(NEUTRAL_INPUT, 3);
    const p1 = car.position;
    expect(Math.hypot(p1.x - p0.x, p1.z - p0.z)).toBeLessThan(0.05); // parked car does not creep
    expect(Math.abs(p1.y - p0.y)).toBeLessThan(0.02);
    expect(car.health).toBe(NIGHTSHADE_R.maxHealth);
  });

  it('accelerates in a straight line and shifts gears', async () => {
    const { car, run } = await setup();
    run({ ...NEUTRAL_INPUT, throttle: 1 }, 6);
    expect(car.forwardSpeed).toBeGreaterThan(25); // > 90 km/h in 6 s
    expect(car.gear).toBeGreaterThanOrEqual(2);
    expect(Math.abs(car.position.x)).toBeLessThan(1.5); // tracks straight
    expect(up(car).y).toBeGreaterThan(0.95);
  });

  it('brakes to a stop from speed without reversing', async () => {
    const { car, run } = await setup();
    run({ ...NEUTRAL_INPUT, throttle: 1 }, 4);
    const v0 = car.forwardSpeed;
    const z0 = car.position.z;
    let t = 0;
    while (car.forwardSpeed > 0.5 && t < 6) {
      run({ ...NEUTRAL_INPUT, brake: 1 }, 1 / 60);
      t += 1 / 60;
    }
    expect(v0).toBeGreaterThan(20);
    expect(t).toBeLessThan(3.5); // ~1g braking
    expect(car.position.z - z0).toBeLessThan(60);
    expect(Math.abs(car.position.x)).toBeLessThan(2); // stable under braking
  });

  it('reverses when brake is held at standstill', async () => {
    const { car, run } = await setup();
    run({ ...NEUTRAL_INPUT, brake: 1 }, 2);
    expect(car.gear).toBe(-1);
    expect(car.forwardSpeed).toBeLessThan(-2);
  });

  it('HOLD_INPUT stops the car and never engages reverse', async () => {
    const { car, run } = await setup();
    run({ ...NEUTRAL_INPUT, throttle: 1 }, 2);
    run(HOLD_INPUT, 4);
    expect(car.gear).toBe(1);
    expect(Math.abs(car.forwardSpeed)).toBeLessThan(0.3);
    const z = car.position.z;
    run(HOLD_INPUT, 2);
    expect(Math.abs(car.position.z - z)).toBeLessThan(0.05);
  });

  it('corners while staying upright', async () => {
    const { car, run } = await setup();
    run({ ...NEUTRAL_INPUT, throttle: 0.8 }, 2.5);
    const h0 = headingOf(car.forward);
    run({ ...NEUTRAL_INPUT, throttle: 0.4, steer: 1 }, 2);
    const h1 = headingOf(car.forward);
    expect(Math.abs(h1 - h0)).toBeGreaterThan(0.5);
    expect(up(car).y).toBeGreaterThan(0.85);
  });

  it('positive steer turns right (toward -X when facing +Z)', async () => {
    const { car, run } = await setup();
    run({ ...NEUTRAL_INPUT, throttle: 0.6 }, 2);
    run({ ...NEUTRAL_INPUT, throttle: 0.4, steer: 1 }, 1);
    expect(car.position.x).toBeLessThan(-0.5);
  });

  it('handbrake at speed with steering produces a drift', async () => {
    const { car, run } = await setup();
    run({ ...NEUTRAL_INPUT, throttle: 1 }, 3.5);
    let drifted = false;
    for (let i = 0; i < 90; i++) {
      run({ ...NEUTRAL_INPUT, throttle: 0.6, steer: 1, handbrake: i < 30 }, 1 / 60);
      if (car.drifting) drifted = true;
    }
    expect(drifted).toBe(true);
    expect(up(car).y).toBeGreaterThan(0.8);
  });

  it('nitro increases acceleration and drains the tank', async () => {
    const a = await setup();
    const b = await setup();
    a.run({ ...NEUTRAL_INPUT, throttle: 1 }, 3);
    b.run({ ...NEUTRAL_INPUT, throttle: 1, nitro: true }, 3);
    expect(b.car.forwardSpeed).toBeGreaterThan(a.car.forwardSpeed + 1);
    expect(b.car.nitro).toBeLessThan(0.5);
  });

  it('takes damage when crashing into a wall', async () => {
    const world = await flatWorld();
    addWall(world, 0, 2, 60, 10, 2, 1);
    const car = new VehiclePhysics(world, NIGHTSHADE_R, { x: 0, y: 1.2, z: 0 }, 0);
    let impacts = 0;
    for (let i = 0; i < 60 * 8; i++) {
      car.step({ ...NEUTRAL_INPUT, throttle: 1 }, FIXED_DT);
      world.step();
      impacts += car.takeImpacts().length;
    }
    expect(impacts).toBeGreaterThan(0);
    expect(car.health).toBeLessThan(NIGHTSHADE_R.maxHealth - 10);
  });

  it('upgrades change the handling profile', () => {
    const up3 = applyUpgrades(NIGHTSHADE_R, { engine: 3, nitro: 2, tires: 2 });
    expect(up3.peakTorque).toBeCloseTo(NIGHTSHADE_R.peakTorque * 1.3);
    expect(up3.nitroDuration).toBeCloseTo(NIGHTSHADE_R.nitroDuration * 1.7);
    expect(up3.gripRear).toBeGreaterThan(NIGHTSHADE_R.gripRear);
    const clamped = applyUpgrades(NIGHTSHADE_R, { engine: 99, nitro: -1, tires: 0 });
    expect(clamped.peakTorque).toBeCloseTo(NIGHTSHADE_R.peakTorque * 1.3);
    expect(clamped.nitroDuration).toBe(NIGHTSHADE_R.nitroDuration);
  });
});
