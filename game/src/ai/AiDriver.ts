/**
 * Shared AI driving: pure-pursuit steering toward a target point, speed control,
 * obstacle braking and stuck recovery. Produces VehicleInput for VehiclePhysics,
 * so AI cars obey exactly the same physics as the player.
 */
import { type V3, dot, sub, rotate, v3, clamp } from '../../shared/math';
import type { VehicleInput } from '../../shared/vehicle/VehiclePhysics';
import type { VehiclePhysics } from '../../shared/vehicle/VehiclePhysics';
import type { CityLayout, RoadNode } from '../world/CityLayout';

export class AiDriver {
  private stuckTimer = 0;
  private reverseTimer = 0;
  private reverseSteer = 0;

  /** Steering/throttle toward `target` at `desiredSpeed` (m/s). */
  drive(car: VehiclePhysics, target: V3, desiredSpeed: number, dt: number, obstacleBrake = 0): VehicleInput {
    const rot = car.rotation;
    const pos = car.position;
    const f = rotate(rot, v3(0, 0, 1));
    const r = rotate(rot, v3(-1, 0, 0));
    const d = sub(target, pos);
    d.y = 0;
    const along = dot(d, f);
    const side = dot(d, r);
    const angle = Math.atan2(side, along); // + = target to the right
    const speed = car.forwardSpeed;

    // stuck recovery: pressing on but not moving -> back up with opposite lock
    if (this.reverseTimer > 0) {
      this.reverseTimer -= dt;
      return { throttle: 0, brake: 1, steer: this.reverseSteer, handbrake: false, nitro: false };
    }
    if (desiredSpeed > 2 && Math.abs(speed) < 0.8 && obstacleBrake < 0.5) this.stuckTimer += dt;
    else this.stuckTimer = Math.max(0, this.stuckTimer - dt);
    if (this.stuckTimer > 1.6) {
      this.stuckTimer = 0;
      this.reverseTimer = 1.3;
      this.reverseSteer = -Math.sign(angle || 1);
      return { throttle: 0, brake: 1, steer: this.reverseSteer, handbrake: false, nitro: false };
    }

    const steer = clamp(angle / (car.config.maxSteer * 0.75), -1, 1);
    let want = desiredSpeed * clamp(1 - Math.abs(angle) * 0.75, 0.3, 1);
    want *= 1 - clamp(obstacleBrake, 0, 1);
    const err = want - speed;
    const throttle = err > 0 ? clamp(err * 0.35, 0, 1) : 0;
    let brake = err < -1 ? clamp(-err * 0.18, 0, 1) : 0;
    if (obstacleBrake > 0.85) brake = 1;
    // target far behind: turn hard
    const sharp = along < 0 && Math.abs(side) < 25;
    return { throttle: sharp ? 0.6 : throttle, brake: sharp ? 0 : brake, steer: sharp ? Math.sign(side || 1) : steer, handbrake: false, nitro: false, noReverse: true };
  }
}

/**
 * Follows the right-hand lane along a route of road nodes, choosing a new random
 * direction at each intersection unless a destination route is supplied.
 */
export class LaneFollower {
  from: RoadNode;
  to: RoadNode;
  route: number[] = [];
  private rand: () => number;

  constructor(private layout: CityLayout, start: RoadNode, next: RoadNode, seed = Math.random()) {
    this.from = start;
    this.to = next;
    let s = Math.floor(seed * 1e9) >>> 0;
    this.rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /** Plan a route to a destination node (police pursuit / search). */
  setDestination(nodeId: number): void {
    const path = this.layout.route(this.to.id, nodeId);
    this.route = path.slice(1);
    this.nextCandidate = null;
  }

  clearDestination(): void {
    this.route = [];
    this.nextCandidate = null;
  }

  /** Progress along the current segment (0..1+) for a position. */
  progress(pos: V3): number {
    const ax = this.from.x;
    const az = this.from.z;
    const dx = this.to.x - ax;
    const dz = this.to.z - az;
    const len2 = dx * dx + dz * dz || 1;
    return ((pos.x - ax) * dx + (pos.z - az) * dz) / len2;
  }

  /** Advance segments as needed and return a lookahead target on the lane. */
  target(pos: V3, lookahead: number): { point: V3; turning: boolean; distToNode: number } {
    let t = this.progress(pos);
    if (t > 0.88) {
      this.advance();
      t = this.progress(pos);
    }
    const len = Math.hypot(this.to.x - this.from.x, this.to.z - this.from.z) || 1;
    const tt = t + lookahead / len;
    let point: V3;
    let turning = false;
    if (tt <= 1) {
      point = this.layout.lanePoint(this.from, this.to, Math.max(0, tt));
    } else {
      const next = this.peekNext();
      point = this.layout.lanePoint(this.to, next, Math.min(1, (tt - 1) * (len / Math.max(1, Math.hypot(next.x - this.to.x, next.z - this.to.z)))));
      const d1x = this.to.x - this.from.x;
      const d1z = this.to.z - this.from.z;
      const d2x = next.x - this.to.x;
      const d2z = next.z - this.to.z;
      turning = Math.abs(d1x * d2z - d1z * d2x) > 1;
    }
    return { point, turning, distToNode: (1 - t) * len };
  }

  private nextCandidate: RoadNode | null = null;

  /** [car-realism hook] the node after `to` (route or random choice), used for turn signals */
  get nextNode(): RoadNode {
    return this.peekNext();
  }

  private peekNext(): RoadNode {
    if (this.nextCandidate) return this.nextCandidate;
    let id: number;
    if (this.route.length) id = this.route[0];
    else {
      const options = this.to.neighbors.filter((n) => n !== this.from.id);
      const list = options.length ? options : this.to.neighbors;
      // prefer going straight 50% of the time
      const straight = list.find((n) => {
        const c = this.layout.node(n);
        return Math.abs((this.to.x - this.from.x) * (c.z - this.to.z) - (this.to.z - this.from.z) * (c.x - this.to.x)) < 1;
      });
      id = straight !== undefined && this.rand() < 0.5 ? straight : list[Math.floor(this.rand() * list.length)];
    }
    this.nextCandidate = this.layout.node(id);
    return this.nextCandidate;
  }

  private advance(): void {
    const next = this.peekNext();
    if (this.route.length && this.route[0] === next.id) this.route.shift();
    this.from = this.to;
    this.to = next;
    this.nextCandidate = null;
  }
}
