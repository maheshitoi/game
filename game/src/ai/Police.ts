/**
 * Police AI (GDD §6). Units are real physics cars driven by AiDriver.
 *
 * Unit states: patrol -> pursue (direct chase when close + visible, otherwise routed via
 * the road graph) -> search (drive to last known position, then sweep) -> return/despawn.
 * Roadblocks (heat >= 3) are parked units across an intersection ahead of the player,
 * with a gap a skilled driver can thread.
 *
 * Detection uses line-of-sight rays against static geometry. Witnessed offences raise heat.
 */
import type * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { RAPIER, Group, groups } from '../../shared/physics';
import { POLICE_INTERCEPTOR } from '../../shared/vehicle/VehicleConfig';
import { type V3, rotate, v3, sub, dot } from '../../shared/math';
import { HeatSystem, type HeatEvent } from '../../shared/ai/HeatSystem';
import { Car } from '../vehicle/Car';
import { HOLD_INPUT } from '../../shared/vehicle/VehiclePhysics';
import { AiDriver, LaneFollower } from './AiDriver';
import { TurnSignal } from '../vehicle/TurnSignal'; // [car-realism hook]
import type { CityLayout, RoadNode } from '../world/CityLayout';

type UnitState = 'patrol' | 'pursue' | 'search' | 'roadblock';

interface Unit {
  car: Car;
  driver: AiDriver;
  lane: LaneFollower;
  state: UnitState;
  sees: boolean;
  losTimer: number;
  searchTarget: V3 | null;
  life: number;
  /** [combat hook] stopped to return fire at an armed player on foot; seconds since last seen while engaging */
  engaging?: boolean;
  engageLost?: number;
  /** [car-realism hook] patrol turn signals */
  signal?: TurnSignal;
}

export interface PlayerTarget {
  pos: V3;
  vel: V3;
  speedKmh: number;
  inVehicle: boolean;
  hidden: boolean;
  /** [combat hook] on foot with a gun out: close units stop and return fire */
  armed?: boolean;
}

/** [combat hook] units within this range of an armed player on foot stop and engage */
export const ENGAGE_RANGE = 25;

const SIGHT_RANGE = 110;
const SIGHT_GROUPS = groups(Group.SIGHT_RAY, Group.STATIC);

export class PoliceSystem {
  readonly heat = new HeatSystem();
  readonly units: Unit[] = [];
  patrolCount = 2;
  private spawnTimer = 0;
  private roadblockTimer = 8;
  private routeTimer = 0;
  onEvent: ((e: HeatEvent) => void) | null = null;

  constructor(private world: RAPIER_NS.World, private scene: THREE.Scene, private layout: CityLayout) {}

  get cars(): Car[] {
    return this.units.map((u) => u.car);
  }

  get anySees(): boolean {
    return this.units.some((u) => u.sees);
  }

  /** Positions of units running sirens (traffic yields to them). */
  sirenPositions(): V3[] {
    return this.units.filter((u) => u.car.visual.sirenOn).map((u) => u.car.position);
  }

  nearestUnitDistance(p: V3): number {
    let best = Infinity;
    for (const u of this.units) {
      const q = u.car.position;
      best = Math.min(best, Math.hypot(q.x - p.x, q.z - p.z));
    }
    return best;
  }

  /** Spawn `count` pursuing units around a location (mission ambush). */
  spawnAmbush(near: V3, count: number, player: V3): void {
    const nodes = [...this.layout.nodes].sort((a, b) => dist(a, near) - dist(b, near));
    let spawned = 0;
    for (const n of nodes) {
      if (spawned >= count) break;
      if (dist(n, player) < 30) continue;
      const nb = this.layout.node(n.neighbors[0]);
      const p = this.layout.lanePoint(n, nb, 0.15);
      this.spawnUnit({ x: p.x, y: 1.1, z: p.z }, Math.atan2(player.x - p.x, player.z - p.z), n, nb, 'pursue');
      spawned++;
    }
  }

  clearAll(): void {
    for (const u of this.units) u.car.dispose();
    this.units.length = 0;
    this.heat.clear();
  }

  /** Decide unit inputs and update heat. Call once per fixed step before physics. */
  think(dt: number, player: PlayerTarget, cameraPos: V3): HeatEvent[] {
    const heat = this.heat;
    const pursuing = heat.heat > 0;
    this.routeTimer -= dt;
    const reroute = this.routeTimer <= 0;
    if (reroute) this.routeTimer = 1.0;

    // --- Line of sight (staggered) ---
    for (const u of this.units) {
      u.losTimer -= dt;
      if (u.losTimer <= 0) {
        u.losTimer = 0.2 + Math.random() * 0.1;
        u.sees = this.lineOfSight(u.car, player.pos);
      }
    }

    // --- Heat update ---
    const nearest = this.nearestUnitDistance(player.pos);
    // [combat hook] an armed suspect on foot is not cuffed (bust timer) - officers return fire instead
    const bustSpeed = player.armed && !player.inVehicle ? 99 : player.speedKmh;
    const events = heat.update(dt, { seen: this.anySees, nearestUnitDistance: nearest, playerSpeedKmh: bustSpeed, playerPos: player.pos, hidden: player.hidden });
    for (const e of events) this.onEvent?.(e);

    // --- Population: patrols when calm, pursuit units by heat level ---
    this.spawnTimer -= dt;
    const active = this.units.filter((u) => u.state !== 'roadblock').length;
    const want = pursuing ? heat.desiredUnits : this.patrolCount;
    if (this.spawnTimer <= 0 && active < want) {
      this.spawnTimer = pursuing ? 2.5 : 6;
      this.spawnNear(player.pos, cameraPos, pursuing ? 'pursue' : 'patrol');
    }
    if (heat.roadblocksEnabled && heat.heat >= 3) {
      this.roadblockTimer -= dt;
      if (this.roadblockTimer <= 0) {
        this.roadblockTimer = 16;
        this.placeRoadblock(player);
      }
    }

    // --- Per-unit behaviour ---
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i];
      const phys = u.car.physics;
      const pos = phys.position;
      const dPlayer = Math.hypot(pos.x - player.pos.x, pos.z - player.pos.z);
      u.car.visual.sirenOn = pursuing && u.state !== 'patrol';
      phys.takeImpacts();

      // despawn rules
      u.life += dt;
      const tooFar = dPlayer > (pursuing ? 320 : 260);
      const done = !pursuing && u.state !== 'patrol' && dPlayer > 120;
      const dead = phys.destroyed && dPlayer > 60;
      const rbExpired = u.state === 'roadblock' && (u.life > 45 || (dPlayer > 160 && u.life > 10));
      if (tooFar || done || dead || rbExpired || pos.y < -5 || (phys.flippedTime > 5 && dPlayer > 40)) {
        u.car.dispose();
        this.units.splice(i, 1);
        continue;
      }
      if (phys.destroyed) {
        u.car.input = { ...HOLD_INPUT };
        u.car.visual.setHazards(true); // [car-realism hook] wrecked cruiser: hazards on
        u.car.visual.setIndicator(0);
        continue;
      }
      u.car.visual.setIndicator(0); // [car-realism hook] only patrolling units signal (set again below)

      if (u.state === 'roadblock') {
        u.car.input = { ...HOLD_INPUT };
        continue;
      }

      // state transitions
      if (pursuing) {
        if (heat.phase === 'pursuit') u.state = 'pursue';
        else if (heat.phase === 'search' && u.state === 'pursue') {
          u.state = 'search';
          u.searchTarget = heat.lastKnown ? { ...heat.lastKnown } : null;
        }
      } else if (u.state !== 'patrol') {
        u.state = 'patrol';
        u.lane.clearDestination();
      }

      const speed = Math.max(0, phys.forwardSpeed);
      // [combat hook] armed player on foot nearby: stop the car and engage (shots fired by combat/PoliceGunfire)
      if (u.state === 'pursue' && player.armed && !player.inVehicle) {
        if (!u.engaging && dPlayer < ENGAGE_RANGE && u.sees) u.engaging = true;
        u.engageLost = u.sees ? 0 : (u.engageLost ?? 0) + dt;
        if (u.engaging && (dPlayer > ENGAGE_RANGE + 8 || u.engageLost > 2)) u.engaging = false;
      } else u.engaging = false;
      if (u.engaging) {
        u.car.input = { ...HOLD_INPUT };
        continue;
      }
      if (u.state === 'pursue') {
        const close = dPlayer < 55 && u.sees;
        if (close) {
          // direct chase with velocity prediction; ram when alongside
          const lead = Math.min(1.2, dPlayer / 30);
          const target = { x: player.pos.x + player.vel.x * lead, y: 0, z: player.pos.z + player.vel.z * lead };
          const desired = dPlayer < 12 ? player.speedKmh / 3.6 + 4 : Math.min(48, 18 + dPlayer);
          u.car.input = u.driver.drive(phys, target, desired, dt, 0);
          if (dPlayer > 25 && speed > 15) u.car.input.nitro = false;
        } else {
          if (reroute) {
            const near = this.layout.nearestNode(player.pos.x, player.pos.z);
            u.lane.setDestination(near.id);
          }
          const { point } = u.lane.target(pos, 9 + speed * 0.5);
          u.car.input = u.driver.drive(phys, point, 34, dt, this.unitObstacle(u));
        }
      } else if (u.state === 'search') {
        const st = u.searchTarget;
        if (st && Math.hypot(st.x - pos.x, st.z - pos.z) < 18) u.searchTarget = null;
        if (st && reroute) u.lane.setDestination(this.layout.nearestNode(st.x, st.z).id);
        if (!st && reroute && Math.random() < 0.2) u.lane.clearDestination();
        const { point } = u.lane.target(pos, 8 + speed * 0.5);
        u.car.input = u.driver.drive(phys, point, st ? 24 : 15, dt, this.unitObstacle(u));
      } else {
        const { point, turning, distToNode } = u.lane.target(pos, 7 + speed * 0.45);
        const desired = turning && distToNode < 25 ? 6 : 11;
        u.car.input = u.driver.drive(phys, point, desired, dt, this.unitObstacle(u));
        u.signal ??= new TurnSignal(); // [car-realism hook] patrol cars signal their turns
        u.car.visual.setIndicator(u.signal.update(u.lane, pos.x, pos.z, speed, dt));
      }
    }
    return events;
  }

  /** [combat hook] cars whose officers are stopped and returning fire (stationary only) */
  engagingCars(): Car[] {
    return this.units.filter((u) => u.engaging && u.car.physics.speed < 2.5).map((u) => u.car);
  }

  /** Witnessed offence check helper: is the player visible to any unit right now? */
  witnessed(): boolean {
    return this.anySees;
  }

  private unitObstacle(u: Unit): number {
    const phys = u.car.physics;
    const pos = phys.position;
    const f = rotate(phys.rotation, v3(0, 0, 1));
    let brake = 0;
    for (const o of this.units) {
      if (o === u) continue;
      const d = sub(o.car.position, pos);
      const ahead = dot(d, f);
      if (ahead > 1 && ahead < 10 && Math.abs(dot(d, rotate(phys.rotation, v3(-1, 0, 0)))) < 2.2) brake = Math.max(brake, 0.6);
    }
    return brake;
  }

  private lineOfSight(car: Car, target: V3): boolean {
    const from = car.position;
    const d = { x: target.x - from.x, y: target.y + 0.6 - (from.y + 1.0), z: target.z - from.z };
    const len = Math.hypot(d.x, d.y, d.z);
    if (len > SIGHT_RANGE) return false;
    if (len < 6) return true;
    const dir = { x: d.x / len, y: d.y / len, z: d.z / len };
    const ray = new RAPIER.Ray({ x: from.x, y: from.y + 1.0, z: from.z }, dir);
    const hit = this.world.castRay(ray, len, true, undefined, SIGHT_GROUPS);
    return !hit;
  }

  private spawnNear(player: V3, cameraPos: V3, state: UnitState): void {
    const camDir = { x: player.x - cameraPos.x, z: player.z - cameraPos.z };
    const cl = Math.hypot(camDir.x, camDir.z) || 1;
    const candidates = this.layout.nodes.filter((n) => {
      const d = dist(n, player);
      if (d < 80 || d > 170) return false;
      // prefer nodes not straight ahead of the camera
      const dx = (n.x - player.x) / d;
      const dz = (n.z - player.z) / d;
      return (dx * camDir.x + dz * camDir.z) / cl < 0.6;
    });
    if (!candidates.length) return;
    const n = candidates[Math.floor(Math.random() * candidates.length)];
    const nb = this.layout.node(n.neighbors[Math.floor(Math.random() * n.neighbors.length)]);
    const p = this.layout.lanePoint(n, nb, 0.2);
    if (this.units.some((u) => Math.hypot(u.car.position.x - p.x, u.car.position.z - p.z) < 10)) return;
    this.spawnUnit({ x: p.x, y: 1.1, z: p.z }, Math.atan2(nb.x - n.x, nb.z - n.z), n, nb, state);
  }

  private spawnUnit(pos: V3, yaw: number, from: RoadNode, to: RoadNode, state: UnitState): Unit {
    const car = new Car(this.world, this.scene, POLICE_INTERCEPTOR, 'police', 0x14161c, 'police', pos, yaw);
    car.physics.tractionControl = true;
    const unit: Unit = { car, driver: new AiDriver(), lane: new LaneFollower(this.layout, from, to), state, sees: false, losTimer: Math.random() * 0.2, searchTarget: null, life: 0 };
    this.units.push(unit);
    return unit;
  }

  private placeRoadblock(player: PlayerTarget): void {
    const sp = Math.hypot(player.vel.x, player.vel.z);
    if (!player.inVehicle || sp < 8) return;
    const dir = { x: player.vel.x / sp, z: player.vel.z / sp };
    let best: RoadNode | null = null;
    let bestD = Infinity;
    for (const n of this.layout.nodes) {
      const dx = n.x - player.pos.x;
      const dz = n.z - player.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < 100 || d > 175) continue;
      if ((dx * dir.x + dz * dir.z) / d < 0.85) continue;
      if (d < bestD) {
        best = n;
        bestD = d;
      }
    }
    if (!best) return;
    if (this.units.some((u) => u.state === 'roadblock' && dist(best!, u.car.position) < 20)) return;
    // Cars perpendicular to the approach, leaving a ~4 m gap in the middle.
    const alongX = Math.abs(dir.x) > Math.abs(dir.z);
    const yaw = alongX ? 0 : Math.PI / 2;
    for (const off of [-4.6, 4.6]) {
      const p = alongX ? { x: best.x, y: 1.1, z: best.z + off } : { x: best.x + off, y: 1.1, z: best.z };
      const u = this.spawnUnit(p, yaw + (off > 0 ? Math.PI : 0), best, this.layout.node(best.neighbors[0]), 'roadblock');
      u.car.visual.sirenOn = true;
    }
  }
}

function dist(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}
