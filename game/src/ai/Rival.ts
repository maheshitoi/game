/**
 * Rival racer (Rook Navarro, Hollow Saints): a physics car driven by AiDriver along a list of
 * checkpoints. It brakes for corners from the distance it needs at its current speed, cuts toward
 * the next checkpoint when close, and applies light catch-up so a race stays close without
 * being decided by the AI cheating (it never exceeds its own car's physics).
 */
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import type * as THREE from 'three';
import { NIGHTSHADE_R, type VehicleConfig } from '../../shared/vehicle/VehicleConfig';
import { HOLD_INPUT } from '../../shared/vehicle/VehiclePhysics';
import type { V3 } from '../../shared/math';
import { Car } from '../vehicle/Car';
import { AiDriver } from './AiDriver';

/** Saints drift car: a little less power than the Nightshade, same chassis dynamics. */
export const SAINTS_RACER: VehicleConfig = {
  ...NIGHTSHADE_R,
  id: 'saints_racer',
  name: 'Hollow Saints Racer',
  peakTorque: 600,
  nitroBoost: 1,
  maxHealth: 130,
};

const CORNER_SPEED = 15; // m/s through a 90Â° intersection
const BRAKE_DECEL = 8.5; // m/sÂ² the AI plans with
const TOP_SPEED = 52;

export class RivalRacer {
  car: Car | null = null;
  private route: V3[] = [];
  index = 0;
  private driver = new AiDriver();
  private holdTimer = 0;

  constructor(private world: RAPIER_NS.World, private scene: THREE.Scene) {}

  get racing(): boolean {
    return this.route.length > 0;
  }

  get finished(): boolean {
    return !!this.car && this.route.length > 0 && this.index >= this.route.length;
  }

  /** Place the car; it waits (handbrake) until start() is called with a route. */
  spawn(pos: V3, yaw: number): void {
    this.remove();
    this.car = new Car(this.world, this.scene, SAINTS_RACER, 'racer', 0xe4e4e0, 'traffic', pos, yaw);
    this.car.visual.paint.roughness = 0.6; // the Saints run matte white
    this.car.visual.paint.metalness = 0.05;
    this.route = [];
    this.index = 0;
  }

  /** Begin racing after a short countdown hold. */
  start(route: V3[], countdown = 1.2): void {
    this.route = route;
    this.index = 0;
    this.holdTimer = countdown;
  }

  remove(): void {
    this.car?.dispose();
    this.car = null;
    this.route = [];
    this.index = 0;
  }

  /**
   * @param playerIndex next checkpoint index of the player (for catch-up)
   * @param playerPos player position (distance to that checkpoint)
   */
  think(dt: number, playerIndex: number, playerPos: V3): void {
    const car = this.car;
    if (!car) return;
    if (!this.route.length || this.finished || this.holdTimer > 0) {
      this.holdTimer -= dt;
      car.input = { ...HOLD_INPUT };
      return;
    }
    const pos = car.position;
    const cp = this.route[this.index];
    const dist = Math.hypot(cp.x - pos.x, cp.z - pos.z);
    if (dist < 13) {
      this.index++;
      if (this.finished) {
        car.input = { ...HOLD_INPUT, brake: 1 };
        return;
      }
    }
    const target = this.route[this.index];
    const next = this.route[this.index + 1];
    const d = Math.hypot(target.x - pos.x, target.z - pos.z);

    // corner speed limit from the turn angle at the target checkpoint
    let limit = TOP_SPEED;
    if (next) {
      const prev = this.index > 0 ? this.route[this.index - 1] : pos;
      const ax = target.x - prev.x;
      const az = target.z - prev.z;
      const bx = next.x - target.x;
      const bz = next.z - target.z;
      const cos = (ax * bx + az * bz) / ((Math.hypot(ax, az) || 1) * (Math.hypot(bx, bz) || 1));
      const cornerV = CORNER_SPEED + (TOP_SPEED - CORNER_SPEED) * Math.max(0, cos) ** 3;
      limit = Math.sqrt(cornerV * cornerV + 2 * BRAKE_DECEL * Math.max(0, d - 10));
    }
    // aim through the corner once close
    const aim = next && d < 16 ? { x: target.x + (next.x - target.x) * 0.15, y: 0, z: target.z + (next.z - target.z) * 0.15 } : target;

    // catch-up: compare progress in checkpoints (+ fraction of the current leg)
    const pc = this.route[Math.min(playerIndex, this.route.length - 1)];
    const playerLeft = Math.hypot(pc.x - playerPos.x, pc.z - playerPos.z);
    const lead = this.index - playerIndex + (playerLeft - d) / 150;
    const band = lead > 0.6 ? 0.86 : lead < -0.6 ? 1.06 : 1;

    car.input = this.driver.drive(car.physics, aim, Math.min(TOP_SPEED, limit) * band, dt);
  }
}
