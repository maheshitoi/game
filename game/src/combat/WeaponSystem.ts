/**
 * On-foot combat: weapon selection (wheel / cycle / direct slots), aiming with an
 * over-the-shoulder camera, hitscan firing with Rapier raycasts (world + cars) and analytic
 * capsule tests (pedestrians and officers have no colliders), melee, effects, sound, crime
 * (crowd panic + heat), and police return fire (PoliceGunfire).
 *
 * Game calls, per rendered frame and after the camera rig has updated:
 *   weapons.update(dt, input, { onFoot, controllable, touch })
 * and PlayerCharacter calls weapons.poseAfterAnimate(dt) after its mixer update.
 * Shooting from vehicles is out of scope.
 */
import * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { RAPIER, Group, groups } from '../../shared/physics';
import type { V3 } from '../../shared/math';
import type { InputState } from '../core/Input';
import type { Particles } from '../fx/Particles';
import type { AudioSystem } from '../audio/AudioSystem';
import type { PlayerCharacter } from '../player/PlayerCharacter';
import type { CameraRig } from '../player/CameraRig';
import type { PedestrianCrowd } from '../ai/Pedestrians';
import type { PoliceSystem } from '../ai/Police';
import type { Car } from '../vehicle/Car';
import { WeaponHud } from '../ui/WeaponHud';
import { Arsenal, WEAPONS, WEAPON_ORDER, POLICE_DAMAGE, carDamageAt, shotHeat, type WeaponId } from './weapons';
import { rayCapsule, spreadDir, inMeleeReach, closestT } from './ballistics';
import { CombatFx } from './CombatFx';
import { CombatAudio } from './CombatAudio';
import { AimRig } from './AimPose';
import { PoliceGunfire, type Officer } from './PoliceGunfire';

export type Quality = 'low' | 'medium' | 'high';

export interface CombatHost {
  world: RAPIER_NS.World;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  rig: CameraRig;
  particles: Particles;
  audio: AudioSystem;
  hudRoot: HTMLElement;
  player: PlayerCharacter;
  peds: PedestrianCrowd;
  police: PoliceSystem;
  /** every live car (player's, traffic, police, rival) */
  cars(): Car[];
  reportOffence(minHeat: number, reason: string): void;
  /** fallback crowd scatter (used if the crowd has no panicAt) */
  addThreat(pos: V3, seconds: number): void;
  groundY(x: number, z: number): number;
  quality(): Quality;
}

/** Optional crowd API (owned by the pedestrians module); used when present. */
interface CrowdApi {
  knockDown?(index: number, impulse: V3): void;
  panicAt?(pos: V3, radius: number): void;
}

const RAY_GROUPS = groups(Group.CHARACTER, Group.STATIC | Group.VEHICLE);
const CAM_GROUPS = groups(Group.SIGHT_RAY, Group.STATIC);
const PED_HEIGHT = 1.75;
const PED_RADIUS = 0.32;
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _aimDir = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

type Target =
  | { kind: 'world'; t: number; point: V3; normal: V3 | null }
  | { kind: 'car'; t: number; point: V3; normal: V3 | null; car: Car }
  | { kind: 'ped'; t: number; point: V3; index: number }
  | { kind: 'officer'; t: number; point: V3; officer: Officer }
  | { kind: 'none'; t: number; point: V3 };

export class WeaponSystem {
  readonly arsenal = new Arsenal();
  readonly hud: WeaponHud;
  readonly fx: CombatFx;
  readonly sfx: CombatAudio;
  readonly gunfire: PoliceGunfire;
  private aimRig: AimRig;
  /** 0..1 aim blend (camera + pose) */
  aimK = 0;
  aiming = false;
  private hipFireT = 0;
  private punchT = 0;
  private punchResolved = true;
  private offenceCooldown = 0;
  private onFoot = false;
  private exploded = new WeakSet<Car>();
  private onTarget = false;
  /** camera pitch kicked up by recoil that will settle back (radians) */
  private recoilDebt = 0;
  private targetCheck = 0;
  /** stats for tests/debug */
  readonly stats = { shots: 0, hits: 0, pedsDown: 0, officersDown: 0, playerHits: 0, policeShots: 0 };

  constructor(private host: CombatHost) {
    const q = host.quality();
    this.hud = new WeaponHud(host.hudRoot);
    this.fx = new CombatFx(host.scene, host.particles, q === 'low' ? 16 : q === 'medium' ? 40 : 80);
    this.sfx = new CombatAudio(host.audio);
    this.gunfire = new PoliceGunfire(host.world, host.scene, q === 'low' ? 2 : 3);
    this.aimRig = new AimRig(host.player.model.root, host.scene);
  }

  /** Police treat the player as armed (on foot with a gun out). */
  get armed(): boolean {
    return this.onFoot && this.arsenal.armed;
  }

  get weapon(): WeaponId {
    return this.arsenal.current;
  }

  /** New session / respawn: refill, clear effects and officers. */
  reset(): void {
    const fresh = new Arsenal();
    for (const id of WEAPON_ORDER) this.arsenal.ammo[id] = { ...fresh.ammo[id] };
    this.arsenal.select('fists');
    this.arsenal.reloadLeft = 0;
    this.gunfire.clear();
    this.fx.clear();
    this.aimK = 0;
    this.aiming = false;
    this.recoilDebt = 0;
  }

  /** Cars currently engaging (from PoliceSystem) are passed in by the host each frame. */
  update(dt: number, input: InputState, opts: { onFoot: boolean; controllable: boolean; touch: boolean }): void {
    const h = this.host;
    const player = h.player;
    this.onFoot = opts.onFoot && player.active;
    const ctrl = this.onFoot && opts.controllable;
    this.hud.setVisible(this.onFoot && opts.controllable, opts.touch);
    this.offenceCooldown -= dt;

    // ---- weapon selection
    const tp = this.hud.takeTouchPresses();
    if (ctrl) {
      let changed = false;
      if (input.weaponSlot && input.weaponSlot >= 1 && input.weaponSlot <= WEAPON_ORDER.length) changed = this.arsenal.select(WEAPON_ORDER[input.weaponSlot - 1]);
      if (input.weaponNextPressed || tp.swap) {
        this.arsenal.cycle(1);
        changed = true;
      }
      if (input.weaponPrevPressed) {
        this.arsenal.cycle(-1);
        changed = true;
      }
      if (changed) {
        this.hud.showWheel();
        this.sfx.swap();
      }
      if ((input.reloadPressed || tp.reload) && this.arsenal.startReload()) this.sfx.reload();
    }

    // ---- aim
    const wantAim = ctrl && (!!input.aim || this.hud.touch.aim) && !(input.sprint && !input.aim && !this.hud.touch.aim);
    this.aiming = wantAim;
    this.aimK += ((wantAim ? 1 : 0) - this.aimK) * Math.min(1, dt * (wantAim ? 12 : 8));
    if (this.aimK < 0.002) this.aimK = 0;
    // recoil recovery: ease the view back down
    if (this.recoilDebt > 0) {
      const r = Math.min(this.recoilDebt, dt * (this.recoilDebt * 9 + 0.01));
      h.rig.pitch += r;
      this.recoilDebt -= r;
    }
    this.adjustCamera();

    // ---- trigger
    const trigger = ctrl && (!!input.fire || this.hud.touch.fire);
    const before = this.arsenal.reloading;
    const res = this.arsenal.tick(dt, trigger);
    if (res === 'reloaded') this.sfx.reloaded();
    else if (res === 'empty') this.sfx.dryClick();
    else if (res === 'fire') {
      if (this.arsenal.def.melee) this.startPunch();
      else this.fireGun();
    }
    if (!before && this.arsenal.reloading && res !== 'reloaded') this.sfx.reload(); // auto-reload on empty
    this.hipFireT = Math.max(0, this.hipFireT - dt);
    // face the crosshair while aiming or shortly after a hip shot
    player.aimYaw = this.onFoot && (this.aimK > 0.3 || this.hipFireT > 0) ? h.rig.viewYaw : null;

    // ---- melee resolve
    if (this.punchT > 0) {
      this.punchT -= dt;
      if (!this.punchResolved && this.punchT < 0.2) {
        this.punchResolved = true;
        this.resolvePunch();
      }
    }

    // ---- police return fire
    const engaging = typeof h.police.engagingCars === 'function' ? h.police.engagingCars() : [];
    const shots = this.gunfire.update(dt, engaging, {
      pos: player.position, speed: player.speed, alive: this.onFoot && player.health > 0, collider: player.collider,
    }, h.police.heat.heat, h.groundY);
    for (const s of shots) this.onPoliceShot(s.from, s.to, s.hit);
    this.updateWarning();

    // ---- crosshair target highlight (throttled)
    this.targetCheck -= dt;
    if (this.targetCheck <= 0 && this.onFoot && !this.arsenal.def.melee) {
      this.targetCheck = 0.1;
      const o = h.camera.position;
      h.camera.getWorldDirection(_fwd);
      const t = this.trace({ x: o.x, y: o.y, z: o.z }, { x: _fwd.x, y: _fwd.y, z: _fwd.z }, this.arsenal.def.range);
      this.onTarget = t.kind === 'ped' || t.kind === 'officer' || (t.kind === 'car' && t.car.role === 'police');
    }

    this.fx.update(dt);
    const a = this.arsenal;
    const ammo = a.ammo[a.current];
    const spread = a.spread(this.aimK > 0.5, player.speed);
    const pxPerRad = window.innerHeight / 2 / Math.tan(THREE.MathUtils.degToRad(h.camera.fov / 2) / h.camera.zoom);
    this.hud.update(dt, {
      weapon: a.current, mag: ammo.mag, reserve: ammo.reserve,
      reloadK: a.reloading ? 1 - a.reloadLeft / a.def.reloadTime : -1,
      aiming: this.aimK > 0.5, spreadPx: Math.min(60, spread * pxPerRad), onTarget: this.onTarget,
    });
  }

  /** Called by PlayerCharacter.render after the body animation (aim pose + weapon prop). */
  poseAfterAnimate(): void {
    const h = this.host;
    const k = this.punchT > 0 ? Math.sin(Math.min(1, (0.35 - this.punchT) / 0.35) * Math.PI) : 0;
    h.camera.getWorldDirection(_aimDir);
    const pitch = Math.asin(THREE.MathUtils.clamp(_aimDir.y, -1, 1));
    const aimK = Math.max(this.aimK, this.hipFireT > 0 ? 1 : 0);
    this.aimRig.apply(aimK, pitch, k, this.arsenal.current, _aimDir, this.onFoot);
  }

  /** Officers are animated per rendered frame. */
  render(dt: number): void {
    this.gunfire.render(dt);
  }

  // ------------------------------------------------------------------ camera

  private adjustCamera(): void {
    const cam = this.host.camera;
    const k = this.onFoot ? this.aimK : 0;
    const zoom = 1 + 0.35 * k;
    if (Math.abs(cam.zoom - zoom) > 1e-4) {
      cam.zoom = zoom;
      cam.updateProjectionMatrix();
    }
    if (k <= 0) return;
    // move in over the right shoulder (never past the player: keep >= 1.4 m from the pivot)
    const p = this.host.player.position;
    cam.getWorldDirection(_fwd);
    _right.crossVectors(_fwd, UP).normalize();
    const pivotDist = _tmp.set(p.x, p.y + 0.9, p.z).distanceTo(cam.position);
    const push = Math.max(0, Math.min(1.35, pivotDist - 1.6)) * k;
    cam.position.addScaledVector(_fwd, push);
    // shoulder offset, pulled in if a wall is right there
    let side = 0.5 * k;
    const wall = this.host.world.castRay(new RAPIER.Ray(cam.position, _right), side + 0.25, true, undefined, CAM_GROUPS);
    if (wall) side = Math.max(0, wall.timeOfImpact - 0.25);
    cam.position.addScaledVector(_right, side);
    cam.position.y -= 0.18 * k;
    cam.updateMatrixWorld();
  }

  // ------------------------------------------------------------------ guns

  private fireGun(): void {
    const h = this.host;
    const a = this.arsenal;
    const def = a.def;
    this.stats.shots++;
    if (this.aimK < 0.5) this.hipFireT = 0.6;
    const cam = h.camera;
    cam.getWorldDirection(_fwd);
    const dir = spreadDir({ x: _fwd.x, y: _fwd.y, z: _fwd.z }, a.spread(this.aimK > 0.5, h.player.speed), Math.random(), Math.random());
    const o = { x: cam.position.x, y: cam.position.y, z: cam.position.z };
    const pp = h.player.position;
    // start the ray level with the player so nothing behind them is hit
    const t0 = closestT(o, dir, { x: pp.x, y: pp.y + 0.4, z: pp.z });
    const start = { x: o.x + dir.x * t0, y: o.y + dir.y * t0, z: o.z + dir.z * t0 };
    let target = this.trace(start, dir, def.range);
    // muzzle -> target: a wall right next to the shooter blocks the shot
    const muzzle = this.muzzle();
    const toP = { x: target.point.x - muzzle.x, y: target.point.y - muzzle.y, z: target.point.z - muzzle.z };
    const len = Math.hypot(toP.x, toP.y, toP.z);
    if (len > 0.5) {
      const md = { x: toP.x / len, y: toP.y / len, z: toP.z / len };
      const block = h.world.castRayAndGetNormal(new RAPIER.Ray(muzzle, md), len - 0.3, true, undefined, RAY_GROUPS, h.player.collider);
      if (block) {
        const bp = { x: muzzle.x + md.x * block.timeOfImpact, y: muzzle.y + md.y * block.timeOfImpact, z: muzzle.z + md.z * block.timeOfImpact };
        target = this.classifyCollider(block.collider, bp, block.normal, block.timeOfImpact);
      }
    }
    // effects
    this.fx.muzzleFlash(muzzle, def.id === 'smg' ? 0.38 : 0.45);
    this.fx.tracer(muzzle, target.point);
    this.sfx.gunshot(def.id === 'smg' ? 'smg' : 'pistol');
    const kick = def.recoil * (0.7 + Math.random() * 0.6);
    h.rig.pitch = Math.max(-0.35, h.rig.pitch - kick);
    this.recoilDebt += kick * 0.75; // most of the kick settles back
    h.rig.yaw += (Math.random() - 0.5) * def.recoil * 0.5;
    h.rig.addShake(def.id === 'smg' ? 0.04 : 0.08);
    this.crimeForShot(target); // before applyHit: the victim still counts as a witness
    this.applyHit(target, dir, def.id);
  }

  private muzzle(): V3 {
    const m = this.aimRig.muzzle;
    const p = this.host.player.position;
    if (m.lengthSq() > 0 && Math.hypot(m.x - p.x, m.z - p.z) < 1.5) return { x: m.x, y: m.y, z: m.z };
    const yaw = this.host.player.yaw;
    return { x: p.x + Math.sin(yaw) * 0.5, y: p.y + 0.55, z: p.z + Math.cos(yaw) * 0.5 };
  }

  /** Nearest thing along a ray: world/car (Rapier) vs pedestrians/officers (capsules). */
  private trace(o: V3, d: V3, range: number): Target {
    const h = this.host;
    const ray = new RAPIER.Ray(o, d);
    const hit = h.world.castRayAndGetNormal(ray, range, true, undefined, RAY_GROUPS, h.player.collider);
    let best: Target = hit
      ? this.classifyCollider(hit.collider, ray.pointAt(hit.timeOfImpact), hit.normal, hit.timeOfImpact)
      : { kind: 'none', t: range, point: { x: o.x + d.x * range, y: o.y + d.y * range, z: o.z + d.z * range } };
    const maxT = best.t;
    const peds = h.peds.peds;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (p.state === 'down') continue;
      const t = rayCapsule(o, d, p.pos, PED_HEIGHT, PED_RADIUS, Math.min(maxT, best.t));
      if (t >= 0 && t < best.t) best = { kind: 'ped', t, index: i, point: { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t } };
    }
    for (const off of this.gunfire.officers) {
      if (off.state === 'down') continue;
      const t = rayCapsule(o, d, off.feet, 1.8, PED_RADIUS, best.t);
      if (t >= 0 && t < best.t) best = { kind: 'officer', t, officer: off, point: { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t } };
    }
    return best;
  }

  private classifyCollider(col: RAPIER_NS.Collider, point: V3, normal: V3 | null, t: number): Target {
    const body = col.parent();
    if (body) {
      for (const car of this.host.cars()) {
        if (car.physics.body.handle === body.handle) return { kind: 'car', t, point: { x: point.x, y: point.y, z: point.z }, normal, car };
      }
    }
    return { kind: 'world', t, point: { x: point.x, y: point.y, z: point.z }, normal };
  }

  private applyHit(target: Target, dir: V3, weapon: WeaponId): void {
    const h = this.host;
    const def = WEAPONS[weapon];
    switch (target.kind) {
      case 'world':
        this.fx.impact(target.point, target.normal, false, true);
        break;
      case 'car': {
        const car = target.car;
        this.fx.impact(target.point, target.normal, true, false);
        const dmg = carDamageAt(def, target.t);
        car.physics.applyDamage(dmg);
        // small push at the impact point so the body reacts
        const imp = 0.0015 * car.physics.config.mass * (def.id === 'smg' ? 0.6 : 1);
        car.physics.body.applyImpulseAtPoint({ x: dir.x * imp, y: 0, z: dir.z * imp }, target.point, true);
        this.stats.hits++;
        this.hud.hitMarker(false);
        if (car.physics.destroyed && !this.exploded.has(car) && car.role !== 'player') {
          this.exploded.add(car);
          const p = car.position;
          h.particles.explosion(p.x, p.y, p.z);
          h.audio.explosion();
          h.rig.addShake(0.6);
          h.addThreat({ ...p }, 4);
        }
        break;
      }
      case 'ped': {
        this.fx.personHit(target.point);
        this.knockDownPed(target.index, { x: dir.x * 3, y: 1.5, z: dir.z * 3 });
        this.stats.hits++;
        this.stats.pedsDown++;
        this.hud.hitMarker(true);
        break;
      }
      case 'officer':
        this.fx.personHit(target.point);
        this.gunfire.knockDown(target.officer);
        this.stats.hits++;
        this.stats.officersDown++;
        this.hud.hitMarker(true);
        break;
      default:
        break;
    }
  }

  private knockDownPed(index: number, impulse: V3): void {
    const crowd = this.host.peds as unknown as CrowdApi;
    if (typeof crowd.knockDown === 'function') {
      crowd.knockDown(index, impulse);
      return;
    }
    // fallback until the crowd exposes knockDown(): same fields the vehicle knock-down sets
    const p = this.host.peds.peds[index];
    if (!p || p.state === 'down') return;
    p.state = 'down';
    p.timer = 8;
    p.groundY = p.pos.y;
    p.downVel.set(impulse.x, impulse.y, impulse.z);
    p.heading = Math.atan2(impulse.x, impulse.z) + Math.PI;
    p.downRot = 0;
    p.human.setGesture('none');
  }

  private panic(pos: V3, radius: number): void {
    const crowd = this.host.peds as unknown as CrowdApi;
    if (typeof crowd.panicAt === 'function') crowd.panicAt(pos, radius);
    else this.host.addThreat({ ...pos }, 3);
  }

  /** Gunfire is loud: crowd panics, heat 2 if seen/heard, 3 for hitting police. */
  private crimeForShot(target: Target): void {
    const h = this.host;
    const pp = h.player.position;
    const def = this.arsenal.def;
    this.panic(pp, def.noiseRadius);
    if (target.kind !== 'none' && target.kind !== 'world') this.panic(target.point, 12);
    const people = target.kind === 'ped' || h.peds.peds.some((p) => p.state !== 'down' && Math.hypot(p.pos.x - pp.x, p.pos.z - pp.z) < def.noiseRadius);
    const policeNear = h.police.witnessed() || h.police.nearestUnitDistance(pp) < 70;
    const heat = shotHeat(target.kind === 'officer', target.kind === 'car' && target.car.role === 'police', people, policeNear);
    if (heat <= 0) return;
    if (heat >= 3 || this.offenceCooldown <= 0 || h.police.heat.heat < heat) {
      this.offenceCooldown = 1;
      h.reportOffence(heat, heat >= 3 ? 'Shots fired at police' : 'Shots fired');
    }
  }

  // ------------------------------------------------------------------ melee

  private startPunch(): void {
    this.punchT = 0.35;
    this.punchResolved = false;
    this.host.player.aimYaw = null;
  }

  private resolvePunch(): void {
    const h = this.host;
    const p = h.player.position;
    const feet = { x: p.x, y: p.y - 0.87, z: p.z };
    const yaw = h.player.yaw;
    const reach = WEAPONS.fists.range;
    let hit = false;
    const peds = h.peds.peds;
    for (let i = 0; i < peds.length && !hit; i++) {
      const q = peds[i];
      if (q.state === 'down' || !inMeleeReach(feet, yaw, q.pos, reach)) continue;
      hit = true;
      this.knockDownPed(i, { x: Math.sin(yaw) * 2.2, y: 1.2, z: Math.cos(yaw) * 2.2 });
      this.stats.pedsDown++;
      this.fx.personHit({ x: q.pos.x, y: q.pos.y + 1.3, z: q.pos.z });
      this.panic(q.pos, 14);
      const witnesses = peds.some((o) => o !== q && o.state !== 'down' && Math.hypot(o.pos.x - p.x, o.pos.z - p.z) < 20);
      if (h.police.witnessed() || witnesses) h.reportOffence(h.police.witnessed() ? 2 : 1, 'Assault');
    }
    for (const off of this.gunfire.officers) {
      if (hit || off.state === 'down' || !inMeleeReach(feet, yaw, off.feet, reach)) continue;
      hit = true;
      this.gunfire.knockDown(off);
      this.stats.officersDown++;
      h.reportOffence(3, 'Assaulting an officer');
    }
    if (!hit) {
      for (const car of h.cars()) {
        const c = car.position;
        if (Math.hypot(c.x - p.x, c.z - p.z) < 2.6 && inMeleeReach(feet, yaw, { x: c.x, y: feet.y, z: c.z }, 2.6, 1.2)) {
          hit = true;
          car.physics.applyDamage(WEAPONS.fists.carDamage);
          if (car.role === 'police') h.reportOffence(2, 'Assaulting an officer');
          break;
        }
      }
    }
    this.sfx.punch(hit);
    if (hit) {
      h.rig.addShake(0.12);
      this.hud.hitMarker(false);
    }
  }

  // ------------------------------------------------------------------ police fire

  private onPoliceShot(from: V3, to: V3, hit: boolean): void {
    const h = this.host;
    this.stats.policeShots++;
    this.fx.muzzleFlash(from, 0.4);
    this.fx.tracer(from, to, true);
    const pp = h.player.position;
    const dist = Math.hypot(from.x - pp.x, from.z - pp.z);
    const camYaw = h.rig.viewYaw;
    const pan = ((from.x - pp.x) * -Math.cos(camYaw) + (from.z - pp.z) * Math.sin(camYaw)) / Math.max(1, dist);
    this.sfx.gunshot('police', dist, pan);
    if (hit) {
      this.stats.playerHits++;
      h.player.health -= POLICE_DAMAGE + Math.random() * 3;
      this.hud.damage(10);
      h.rig.addShake(0.25);
      this.fx.personHit(to);
    } else {
      // near miss: whiz + impact where it landed
      const d = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
      const len = Math.hypot(d.x, d.y, d.z) || 1;
      const t = closestT(from, { x: d.x / len, y: d.y / len, z: d.z / len }, pp);
      if (t < len) this.sfx.whiz(pan);
      this.fx.impact(to, null, false, false);
    }
  }

  private updateWarning(): void {
    let best: Officer | null = null;
    for (const o of this.gunfire.officers) if (o.telegraph > 0 && (!best || o.telegraph > best.telegraph)) best = o;
    if (!best || !this.onFoot) {
      this.hud.warn(null);
      return;
    }
    const v = _tmp.set(best.feet.x, best.feet.y + 2.1, best.feet.z).project(this.host.camera);
    const behind = v.z > 1;
    const x = THREE.MathUtils.clamp((behind ? -v.x : v.x) * 0.5 + 0.5, 0.04, 0.96) * window.innerWidth;
    const y = THREE.MathUtils.clamp(behind ? 0.9 : -v.y * 0.5 + 0.5, 0.08, 0.92) * window.innerHeight;
    this.hud.warn({ x, y });
  }
}
