/**
 * Civilian traffic: physically simulated cars that follow lanes, keep distance from
 * whatever is ahead (cars, the player, pedestrians), yield to police sirens and become
 * wrecks after heavy impacts. Cars are recycled around the player to keep density constant.
 *
 * "Any vehicle" support:
 * - `parked` holds driverless cars: kerbside parked cars spawned around the player, cars the
 *   player took (from traffic or police) and later abandoned. They hold their brakes and are
 *   despawned by the same distance rules as moving traffic. The car the player is driving
 *   (`playerCar`) also lives here but gets its input from the Game and is never despawned.
 * - Reactions: the player's horn makes cars ahead pull over (others honk back); a light hit
 *   from the player startles a car (brake + honk); a player on foot in the road stops traffic.
 */
import type * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { CIVILIAN_SEDAN } from '../../shared/vehicle/VehicleConfig';
import { type V3, rotate, v3, sub, dot } from '../../shared/math';
import { Car } from '../vehicle/Car';
import type { CarStyle } from '../vehicle/CarVisual';
import { HOLD_INPUT } from '../../shared/vehicle/VehiclePhysics';
import { AiDriver, LaneFollower } from './AiDriver';
import { type CityLayout, ROAD_WIDTH } from '../world/CityLayout';
import { hornReaction } from '../vehicle/Carjack';
import { TurnSignal } from '../vehicle/TurnSignal'; // [car-realism hook]

// real-world paint mix: white, silver, black and grey dominate
const COLORS = [0xe6e7e4, 0xe6e7e4, 0xa8acb1, 0xa8acb1, 0x111215, 0x111215, 0x54585d, 0x1c2942, 0x7a1414, 0xb3a588, 0x22352a];
/** taxi liveries: classic yellow, plus the odd cream/green fleet */
const TAXI_COLORS = [0xf2b705, 0xf2b705, 0xf2b705, 0xe9e2c8, 0x1f5a3a];

/** body-type mix of everyday city traffic (weights) */
const BODY_MIX: [CarStyle, number][] = [
  ['sedan', 34],
  ['hatch', 28],
  ['suv', 16],
  ['pickup', 12],
  ['taxi', 10],
];
const BODY_TOTAL = BODY_MIX.reduce((s, [, w]) => s + w, 0);

/** kerbside parking: lateral offset of a parked car's centre from the road centreline */
const PARK_OFFSET = ROAD_WIDTH / 2 - 1.45;
/** despawn distance shared by moving and parked cars */
const DESPAWN_DIST = 260;

function pickBody(): { style: CarStyle; color: number } {
  let r = Math.random() * BODY_TOTAL;
  let style: CarStyle = 'sedan';
  for (const [s, w] of BODY_MIX) {
    if ((r -= w) < 0) {
      style = s;
      break;
    }
  }
  const pool = style === 'taxi' ? TAXI_COLORS : COLORS;
  return { style, color: pool[Math.floor(Math.random() * pool.length)] };
}

type ReactKind = 'none' | 'yield' | 'startle';

interface TrafficAgent {
  car: Car;
  driver: AiDriver;
  lane: LaneFollower;
  cruise: number;
  wreckTimer: number;
  hornTimer: number;
  /** horn / ram reaction */
  react: ReactKind;
  reactTimer: number;
  /** seconds until a delayed honk (reply to the player's horn / after being hit) */
  honkDelay: number;
  /** [car-realism hook] turn signal state */
  signal: TurnSignal;
}

export interface Obstacle {
  pos: V3;
  radius: number;
}

/** What traffic needs to know about the player each step. */
export interface TrafficPlayer {
  pos: V3;
  /** the car the player drives (null on foot) */
  car: Car | null;
}

export class TrafficSystem {
  readonly agents: TrafficAgent[] = [];
  /** driverless cars: kerbside parked, abandoned by the player, and the one the player drives */
  readonly parked: Car[] = [];
  /** the traffic-owned car the player is currently driving (input comes from the Game) */
  playerCar: Car | null = null;
  /** how many kerbside parked cars to keep around the player */
  parkedTarget = 0;
  /** callback for a car honking (audio) */
  onHorn: ((pos: V3) => void) | null = null;
  /** positions parked cars must not spawn near (mission locations etc.) */
  noParkZones: V3[] = [];

  constructor(private world: RAPIER_NS.World, private scene: THREE.Scene, private layout: CityLayout, public targetCount: number) {}

  /** Every traffic-owned car: moving, parked and the one the player drives. */
  get cars(): Car[] {
    const out = this.agents.map((a) => a.car);
    for (const c of this.parked) out.push(c);
    return out;
  }

  /** Whether `car` has an AI driver in it. */
  isOccupied(car: Car): boolean {
    return this.agents.some((a) => a.car === car);
  }

  /** Whether `car` belongs to traffic (moving or parked). */
  owns(car: Car): boolean {
    return this.parked.includes(car) || this.isOccupied(car);
  }

  /**
   * The player takes `car`: its driver (if any) is removed and the car becomes driverless.
   * Returns true when there was a driver to pull out.
   */
  takeOver(car: Car): boolean {
    const i = this.agents.findIndex((a) => a.car === car);
    if (i >= 0) {
      this.agents.splice(i, 1);
      car.visual.setIndicator(0); // [car-realism hook] the driver who signalled is gone
      car.visual.setHazards(false);
      this.parked.push(car);
      return true;
    }
    if (!this.parked.includes(car)) this.parked.push(car); // e.g. a police cruiser
    return false;
  }

  /** Spawn/despawn so `targetCount` cars exist within range of the focus. */
  maintain(focus: V3, avoid: V3[]): void {
    for (let i = this.agents.length - 1; i >= 0; i--) {
      const a = this.agents[i];
      const p = a.car.position;
      const far = Math.hypot(p.x - focus.x, p.z - focus.z) > DESPAWN_DIST;
      const fell = p.y < -5;
      const flipped = a.car.physics.flippedTime > 6;
      if (far || fell || flipped || i >= this.targetCount) {
        a.car.dispose();
        this.agents.splice(i, 1);
      }
    }
    // parked / abandoned cars: same distance rule, never the one being driven
    let spare = this.parked.length - (this.playerCar ? 1 : 0) - this.parkedTarget - 3;
    for (let i = 0; i < this.parked.length; i++) {
      const c = this.parked[i];
      if (c === this.playerCar) continue;
      const p = c.position;
      const far = Math.hypot(p.x - focus.x, p.z - focus.z) > DESPAWN_DIST;
      // over budget (e.g. many abandoned cars): drop the oldest that is out of sight range
      const excess = spare > 0 && Math.hypot(p.x - focus.x, p.z - focus.z) > 60;
      if (far || p.y < -5 || excess) {
        if (excess && !far) spare--;
        c.dispose();
        this.parked.splice(i--, 1);
      }
    }
    let guard = 0;
    while (this.agents.length < this.targetCount && guard++ < 20) {
      const n = this.layout.nodes[Math.floor(Math.random() * this.layout.nodes.length)];
      const d = Math.hypot(n.x - focus.x, n.z - focus.z);
      if (d < 70 || d > 230) continue;
      const next = this.layout.node(n.neighbors[Math.floor(Math.random() * n.neighbors.length)]);
      const pos = this.layout.lanePoint(n, next, 0.35);
      if (avoid.some((o) => Math.hypot(o.x - pos.x, o.z - pos.z) < 12)) continue;
      if (this.cars.some((c) => Math.hypot(c.position.x - pos.x, c.position.z - pos.z) < 12)) continue;
      const yaw = Math.atan2(next.x - n.x, next.z - n.z);
      const body = pickBody();
      const car = new Car(this.world, this.scene, CIVILIAN_SEDAN, body.style, body.color, 'traffic', { x: pos.x, y: 1.0, z: pos.z }, yaw);
      this.agents.push({ car, driver: new AiDriver(), lane: new LaneFollower(this.layout, n, next), cruise: 10 + Math.random() * 4, wreckTimer: 0, hornTimer: 0, react: 'none', reactTimer: 0, honkDelay: -1, signal: new TurnSignal() });
    }
    this.spawnParked(focus, avoid);
  }

  /** Kerbside parked cars (empty, can be stolen) mid-block along the roads near the focus. */
  private spawnParked(focus: V3, avoid: V3[]): void {
    const kerbside = () => this.parked.filter((c) => c !== this.playerCar).length;
    let guard = 0;
    while (kerbside() < this.parkedTarget && guard++ < 12) {
      const n = this.layout.nodes[Math.floor(Math.random() * this.layout.nodes.length)];
      const next = this.layout.node(n.neighbors[Math.floor(Math.random() * n.neighbors.length)]);
      const t = 0.3 + Math.random() * 0.4; // mid-block, clear of intersections
      const dx = next.x - n.x;
      const dz = next.z - n.z;
      const len = Math.hypot(dx, dz) || 1;
      const pos = { x: n.x + dx * t - (dz / len) * PARK_OFFSET, y: 1.0, z: n.z + dz * t + (dx / len) * PARK_OFFSET };
      const d = Math.hypot(pos.x - focus.x, pos.z - focus.z);
      if (d < 55 || d > 200) continue;
      if (!this.layout.isOnRoad(pos.x, pos.z)) continue;
      if (avoid.some((o) => Math.hypot(o.x - pos.x, o.z - pos.z) < 12)) continue;
      if (this.noParkZones.some((o) => Math.hypot(o.x - pos.x, o.z - pos.z) < 18)) continue;
      if (this.cars.some((c) => Math.hypot(c.position.x - pos.x, c.position.z - pos.z) < 9)) continue;
      const body = pickBody();
      const car = new Car(this.world, this.scene, CIVILIAN_SEDAN, body.style, body.color, 'traffic', pos, Math.atan2(dx, dz));
      this.parked.push(car);
    }
  }

  /** The player honked at `pos` facing `fwd`: cars ahead pull over, others honk back. */
  playerHorn(pos: V3, fwd: V3): void {
    for (const a of this.agents) {
      if (a.wreckTimer > 0) continue;
      const r = hornReaction(a.car.position, a.car.physics.forward, pos, fwd);
      if (r === 'yield') {
        a.react = 'yield';
        a.reactTimer = 3;
      } else if (r === 'honkBack' && a.honkDelay < 0 && Math.random() < 0.6) {
        a.honkDelay = 0.4 + Math.random() * 0.5;
      }
    }
  }

  /** Decide inputs for every traffic car. Call before the physics step. */
  think(dt: number, obstacles: Obstacle[], sirens: V3[], player?: TrafficPlayer): void {
    // driverless cars hold their brakes; the driven one is controlled by the Game
    for (const c of this.parked) {
      if (c === this.playerCar) continue;
      c.input = { ...HOLD_INPUT };
      c.physics.takeImpacts();
    }
    const onFoot = player && !player.car ? player.pos : null;
    const playerCar = player?.car ?? null;
    for (const a of this.agents) {
      const phys = a.car.physics;
      for (const hit of phys.takeImpacts()) {
        if (hit.strength > 5) a.wreckTimer = 6 + Math.random() * 4;
        else if (hit.strength > 1.2 && playerCar && near(playerCar.position, phys.position, 7)) {
          // light bump from the player: brake hard, then lean on the horn
          a.react = 'startle';
          a.reactTimer = 1.4;
          if (a.honkDelay < 0) a.honkDelay = 0.3;
        }
      }
      if (a.honkDelay >= 0) {
        a.honkDelay -= dt;
        if (a.honkDelay < 0) this.onHorn?.(phys.position);
      }
      if (a.wreckTimer > 0 || phys.destroyed) {
        a.wreckTimer -= dt;
        a.car.input = { ...HOLD_INPUT, brake: 0.4 };
        a.car.visual.setHazards(true); // [car-realism hook] wrecked: hazards on
        a.car.visual.setIndicator(0);
        continue;
      }
      if (a.reactTimer > 0) a.reactTimer -= dt;
      else a.react = 'none';
      if (a.react === 'startle') {
        a.car.input = { ...HOLD_INPUT };
        continue;
      }
      const pos = phys.position;
      const speed = Math.max(0, phys.forwardSpeed);
      const { point, turning, distToNode } = a.lane.target(pos, 7 + speed * 0.45);
      let desired = a.cruise;
      if (turning && distToNode < 25) desired = Math.min(desired, 6.5);

      // yield to sirens behind: pull right and slow
      const f = rotate(phys.rotation, v3(0, 0, 1));
      const r = rotate(phys.rotation, v3(-1, 0, 0));
      for (const s of sirens) {
        const d = sub(s, pos);
        if (Math.hypot(d.x, d.z) < 35 && dot(d, f) < 0) {
          desired = Math.min(desired, 3);
          point.x += r.x * 2.2;
          point.z += r.z * 2.2;
        }
      }
      // honked at from behind: pull right and ease off so the player can pass
      if (a.react === 'yield') {
        desired = Math.min(desired, 4);
        point.x += r.x * 2.4;
        point.z += r.z * 2.4;
      }

      // obstacle look-ahead: anything in a corridor ahead slows/stops the car
      let brake = 0;
      const range = 9 + speed * 1.6;
      const check = (o: V3, radius: number) => {
        const d = sub(o, pos);
        const ahead = dot(d, f);
        const lat = Math.abs(dot(d, r));
        if (ahead > 1 && ahead < range && lat < 1.6 + radius) brake = Math.max(brake, 1 - (ahead - 4) / range);
      };
      for (const other of this.agents) if (other !== a) check(other.car.position, 1.0);
      for (const c of this.parked) check(c.position, 1.0);
      for (const o of obstacles) check(o.pos, o.radius);
      // a person standing in the road: come to a full stop well short of them
      let blockedByPlayer = false;
      if (onFoot) {
        const d = sub(onFoot, pos);
        const ahead = dot(d, f);
        if (ahead > 0.5 && ahead < 6 + speed * 1.4 && Math.abs(dot(d, r)) < 2.4) {
          brake = 1;
          blockedByPlayer = true;
        }
      }
      if (brake > 0.9 && speed < 1) {
        a.hornTimer -= dt;
        if (a.hornTimer <= 0) {
          a.hornTimer = 4 + Math.random() * 4;
          if (blockedByPlayer || Math.random() < 0.5) this.onHorn?.(pos);
        }
      }
      a.car.input = a.driver.drive(phys, point, desired, dt, brake);
      // [car-realism hook] indicators before/through turns; a recovered wreck switches its hazards off
      a.car.visual.setHazards(false);
      a.car.visual.setIndicator(a.signal.update(a.lane, pos.x, pos.z, speed, dt));
    }
  }

  clear(): void {
    for (const a of this.agents) a.car.dispose();
    this.agents.length = 0;
    for (const c of this.parked) c.dispose();
    this.parked.length = 0;
    this.playerCar = null;
  }
}

function near(a: V3, b: V3, r: number): boolean {
  return Math.hypot(a.x - b.x, a.z - b.z) < r;
}
