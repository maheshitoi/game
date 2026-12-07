/**
 * Police return fire. When a pursuing unit is close to an armed player on foot (Police.ts stops
 * the car and flags it `engaging`), an officer steps out at the driver's door, aims (telegraph:
 * aim pose + red warning marker on the HUD + a glint), and fires a hitscan round with a miss
 * chance (weapons.policeHitChance). Officers can be knocked down by the player (no gore: they
 * fall and lie still for a while, then are gone with their car).
 *
 * Pooled: at most MAX officers (by quality) exist at once.
 */
import * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { RAPIER, Group, groups } from '../../shared/physics';
import type { V3 } from '../../shared/math';
import { Humanoid } from '../player/Humanoid';
import type { Car } from '../vehicle/Car';
import { AimRig } from './AimPose';
import { POLICE_TELEGRAPH, POLICE_SHOT_GAP, policeHitChance } from './weapons';
import { spreadDir } from './ballistics';

export interface Officer {
  car: Car;
  human: Humanoid;
  rig: AimRig;
  feet: THREE.Vector3;
  yaw: number;
  /** 'out' (stepping out) -> 'aim' -> fire -> 'aim' ... ; 'down' after being hit */
  state: 'out' | 'aim' | 'down';
  timer: number;
  downT: number;
  telegraph: number;
  /** stays alive briefly after the car stops engaging */
  linger: number;
}

export interface ShotResult {
  from: V3;
  to: V3;
  hit: boolean;
  officer: Officer;
}

const RAY_GROUPS = groups(Group.CHARACTER, Group.STATIC | Group.VEHICLE);
const _dir = new THREE.Vector3();

export class PoliceGunfire {
  readonly officers: Officer[] = [];
  private pool: { human: Humanoid; rig: AimRig }[] = [];

  constructor(private world: RAPIER_NS.World, private scene: THREE.Scene, private max: number) {}

  setMax(n: number): void {
    this.max = n;
  }

  /**
   * @param engaging cars currently engaging the player (from PoliceSystem)
   * @returns shots fired this frame
   */
  update(dt: number, engaging: Car[], player: { pos: V3; speed: number; alive: boolean; collider: RAPIER_NS.Collider | null }, heat: number, groundY: (x: number, z: number) => number): ShotResult[] {
    const shots: ShotResult[] = [];
    // spawn officers for new engaging cars
    for (const car of engaging) {
      if (this.officers.some((o) => o.car === car)) continue;
      if (this.officers.filter((o) => o.state !== 'down').length >= this.max) break;
      this.spawn(car, player.pos, groundY);
    }
    for (let i = this.officers.length - 1; i >= 0; i--) {
      const o = this.officers[i];
      const still = engaging.includes(o.car) && !o.car.physics.destroyed;
      o.linger = still ? 2.5 : o.linger - dt;
      const carGone = !o.car.visual.root.parent; // car disposed by Police
      if ((o.state !== 'down' && o.linger <= 0) || carGone || (o.state === 'down' && o.downT > 14)) {
        this.release(i);
        continue;
      }
      const dx = player.pos.x - o.feet.x;
      const dz = player.pos.z - o.feet.z;
      const dist = Math.hypot(dx, dz);
      if (o.state === 'down') {
        o.downT += dt;
        o.telegraph = 0;
        continue;
      }
      // face the player
      const want = Math.atan2(dx, dz);
      let dy = want - o.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      o.yaw += dy * Math.min(1, dt * 6);
      o.timer -= dt;
      if (o.state === 'out') {
        if (o.timer <= 0) {
          o.state = 'aim';
          o.timer = POLICE_TELEGRAPH + Math.random() * 0.5;
        }
        continue;
      }
      // aim: the last POLICE_TELEGRAPH seconds before a shot are the telegraph window
      o.telegraph = o.timer < POLICE_TELEGRAPH && still && player.alive ? 1 - o.timer / POLICE_TELEGRAPH : 0;
      if (o.timer <= 0) {
        o.timer = POLICE_SHOT_GAP + Math.random() * 0.6;
        if (!still || !player.alive || dist > 36) continue;
        const shot = this.fire(o, player, dist, heat);
        if (shot) shots.push(shot);
      }
    }
    return shots;
  }

  /** Pose + animate officers (per rendered frame). */
  render(dt: number): void {
    for (const o of this.officers) {
      const h = o.human;
      h.root.position.copy(o.feet);
      h.root.rotation.y = o.yaw;
      h.animate(dt, 0, o.state === 'down' ? 'down' : 'ground');
      const aimK = o.state === 'aim' ? 1 : o.state === 'out' ? Math.max(0, 1 - o.timer / 0.6) : 0;
      const dir = _dir.set(Math.sin(o.yaw), 0, Math.cos(o.yaw));
      o.rig.apply(aimK, 0, 0, 'pistol', dir, o.state !== 'down');
    }
  }

  /** Knock an officer down (player hit). */
  knockDown(o: Officer): void {
    if (o.state === 'down') return;
    o.state = 'down';
    o.downT = 0;
    o.telegraph = 0;
  }

  clear(): void {
    for (let i = this.officers.length - 1; i >= 0; i--) this.release(i);
  }

  private fire(o: Officer, player: { pos: V3; speed: number; collider: RAPIER_NS.Collider | null }, dist: number, heat: number): ShotResult | null {
    const from = o.rig.muzzle.lengthSq() > 0 ? { x: o.rig.muzzle.x, y: o.rig.muzzle.y, z: o.rig.muzzle.z } : { x: o.feet.x, y: o.feet.y + 1.45, z: o.feet.z };
    const chest = { x: player.pos.x, y: player.pos.y + 0.25, z: player.pos.z };
    let dx = chest.x - from.x;
    let dy = chest.y - from.y;
    let dz = chest.z - from.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    const hit = Math.random() < policeHitChance(dist, player.speed, heat);
    // misses go wide (0.06..0.12 rad) so they visibly whiz past
    const dir = hit ? { x: dx, y: dy, z: dz } : spreadDir({ x: dx, y: dy, z: dz }, 0.12, 0.3 + Math.random() * 0.7, Math.random());
    const ray = new RAPIER.Ray(from, dir);
    const own = o.car.physics.collider;
    const wall = this.world.castRay(ray, 80, true, undefined, RAY_GROUPS, own);
    let to: V3;
    if (hit) {
      // blocked by cover?
      if (wall && wall.timeOfImpact < len - 0.6) {
        to = ray.pointAt(wall.timeOfImpact);
        return { from, to, hit: false, officer: o };
      }
      to = chest;
    } else {
      to = wall ? ray.pointAt(wall.timeOfImpact) : { x: from.x + dir.x * 60, y: from.y + dir.y * 60, z: from.z + dir.z * 60 };
    }
    void player.collider;
    return { from, to: { x: to.x, y: to.y, z: to.z }, hit, officer: o };
  }

  private spawn(car: Car, playerPos: V3, groundY: (x: number, z: number) => number): void {
    const item = this.pool.pop() ?? (() => {
      const human = new Humanoid('officer');
      return { human, rig: new AimRig(human.root, this.scene) };
    })();
    // driver's door (left side of the car), nudged toward the player so they stand in the open
    const p = car.position;
    const f = car.physics.forward;
    const left = { x: f.z, z: -f.x };
    const side = (playerPos.x - p.x) * left.x + (playerPos.z - p.z) * left.z >= 0 ? 1 : -1;
    const x = p.x + left.x * 1.6 * side - f.x * 0.4;
    const z = p.z + left.z * 1.6 * side - f.z * 0.4;
    const feet = new THREE.Vector3(x, Math.min(1.5, groundY(x, z)), z);
    item.human.root.position.copy(feet);
    item.human.setGesture('none');
    this.scene.add(item.human.root);
    this.officers.push({
      car, human: item.human, rig: item.rig, feet, yaw: Math.atan2(playerPos.x - x, playerPos.z - z),
      state: 'out', timer: 0.6, downT: 0, telegraph: 0, linger: 2.5,
    });
  }

  private release(i: number): void {
    const o = this.officers[i];
    this.officers.splice(i, 1);
    o.human.root.removeFromParent();
    o.rig.gun.visible = false;
    if (this.pool.length < 3) this.pool.push({ human: o.human, rig: o.rig });
    else {
      o.human.dispose();
      o.rig.dispose();
    }
  }
}
