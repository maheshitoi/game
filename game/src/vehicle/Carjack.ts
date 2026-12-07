/**
 * "Any vehicle": rules for taking a car (which one, what it costs in heat), the door
 * geometry, the traffic reaction to the player's horn, and the animator for the NPC driver
 * who gets pulled out of a carjacked car.
 *
 * Everything except CarjackVictims is pure (no Three.js / Rapier) and unit-tested in
 * tests/carjack.test.ts. CarjackVictims only uses types plus an injected Humanoid factory,
 * so this module stays importable from Node.
 */
import type * as THREE from 'three';
import type { Humanoid, CharacterVariant, Pose } from '../player/Humanoid';
import type { V3 } from '../../shared/math';

/** own = the player's Nightshade or a car they already took; parked = empty kerbside car */
export type EnterKind = 'own' | 'parked' | 'traffic' | 'police';

export interface EnterCandidate<T> {
  item: T;
  pos: V3;
  kind: EnterKind;
  speedKmh: number;
  destroyed: boolean;
}

/** Max distance (m, centre of car to player) at which F enters a car. */
export const ENTER_RADIUS = 3.6;
/** Occupied cars must be (nearly) stopped to be carjacked. */
export const JACK_MAX_KMH = 18;
/** Seconds the player spends at the door pulling the driver out. */
export const JACK_TIME = 0.6;

/** Nearest enterable car within `maxDist`, or null. Ties prefer the player's own car. */
export function pickEnterTarget<T>(player: V3, cands: readonly EnterCandidate<T>[], maxDist = ENTER_RADIUS): EnterCandidate<T> | null {
  let best: EnterCandidate<T> | null = null;
  let bestD = Infinity;
  for (const c of cands) {
    if (c.destroyed) continue;
    if (Math.abs(c.pos.y - player.y) > 2.5) continue;
    if ((c.kind === 'traffic' || c.kind === 'police') && c.speedKmh > JACK_MAX_KMH) continue;
    const d = Math.hypot(c.pos.x - player.x, c.pos.z - player.z) - (c.kind === 'own' ? 0.05 : 0);
    if (d < maxDist && d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

export interface TheftOutcome {
  /** heat to report now (0 = nothing) */
  heat: number;
  /** a civilian saw it: phone it in after a delay (heat 1) */
  delayedWitness: boolean;
  reason: string;
}

/**
 * Heat for taking a car. Theft seen by police = heat 1 now; seen only by civilians = a
 * delayed call. Pulling an officer out of a cruiser is always heat 2 (the officer is the witness).
 */
export function theftOutcome(kind: EnterKind, policeSees: boolean, civilianSees: boolean): TheftOutcome {
  if (kind === 'own') return { heat: 0, delayedWitness: false, reason: '' };
  if (kind === 'police') return { heat: 2, delayedWitness: false, reason: 'Carjacked a police cruiser' };
  const reason = kind === 'traffic' ? 'Carjacking' : 'Vehicle theft';
  if (policeSees) return { heat: 1, delayedWitness: false, reason };
  return { heat: 0, delayedWitness: civilianSees, reason };
}

/** HUD prompt verb for the car the player would enter. */
export function enterVerb(kind: EnterKind): string {
  switch (kind) {
    case 'own': return 'Enter';
    case 'parked': return 'Steal';
    case 'traffic': return 'Carjack';
    case 'police': return 'Carjack';
  }
}

/** Yaw (atan2(fx, fz)) of a car from its forward vector. */
export function yawOf(fwd: V3): number {
  return Math.atan2(fwd.x, fwd.z);
}

/**
 * Point beside the driver's door (driver sits on local +X, i.e. the car's left in a
 * right-hand-traffic city), `out` metres from the car centre.
 */
export function doorPoint(carPos: V3, yaw: number, out = 1.9, side: 1 | -1 = 1): V3 {
  // local +X rotated by yaw about Y: (cos yaw, 0, -sin yaw)
  return { x: carPos.x + Math.cos(yaw) * out * side, y: carPos.y, z: carPos.z - Math.sin(yaw) * out * side };
}

// ------------------------------------------------------------------ traffic horn reaction

export type HornReaction = 'none' | 'yield' | 'honkBack';

/**
 * How a traffic car reacts to the player's horn. A car ahead of the player going the same
 * way pulls right and lets them through; anything else close by honks back.
 */
export function hornReaction(agentPos: V3, agentFwd: V3, hornPos: V3, hornFwd: V3, range = 28): HornReaction {
  const dx = agentPos.x - hornPos.x;
  const dz = agentPos.z - hornPos.z;
  const d = Math.hypot(dx, dz);
  if (d > range) return 'none';
  const ahead = dx * hornFwd.x + dz * hornFwd.z;
  const sameWay = agentFwd.x * hornFwd.x + agentFwd.z * hornFwd.z;
  if (ahead > 2 && sameWay > 0.5) return 'yield';
  return d < range * 0.65 ? 'honkBack' : 'none';
}

// ------------------------------------------------------------------ pulled-out driver

export type VictimPhase = 'pulled' | 'down' | 'getup' | 'flee' | 'gone';

export interface VictimFrame {
  phase: VictimPhase;
  pose: Pose;
  /** ground speed (m/s) along the victim's move direction */
  speed: number;
}

/** Timeline of a dragged-out driver: yanked out, on the ground, scrambles up, runs. */
export const VICTIM_TIMELINE = { pulled: 0.55, down: 1.5, getup: 2.0, flee: 7.0 } as const;

export function victimFrame(t: number): VictimFrame {
  const T = VICTIM_TIMELINE;
  if (t < T.pulled) return { phase: 'pulled', pose: 'ground', speed: 3.2 };
  if (t < T.down) return { phase: 'down', pose: 'down', speed: t < T.pulled + 0.25 ? 1.5 : 0 };
  if (t < T.getup) return { phase: 'getup', pose: 'ground', speed: 0 };
  if (t < T.flee) return { phase: 'flee', pose: 'ground', speed: Math.min(5.2, 2 + (t - T.getup) * 6) };
  return { phase: 'gone', pose: 'ground', speed: 0 };
}

interface Victim {
  h: Humanoid;
  t: number;
  x: number;
  z: number;
  /** pulled-out direction (away from the car door) */
  outX: number;
  outZ: number;
  /** flee direction */
  fleeX: number;
  fleeZ: number;
}

/**
 * Animates NPC drivers pulled out of carjacked cars: a skinned Humanoid at the door that
 * stumbles out, falls, gets up and runs off, then is removed. At most 3 at a time.
 */
export class CarjackVictims {
  private victims: Victim[] = [];

  constructor(
    private scene: THREE.Scene,
    private makeHumanoid: (variant: CharacterVariant) => Humanoid,
    private groundY: (x: number, z: number) => number,
  ) {}

  get count(): number {
    return this.victims.length;
  }

  /** Spawn a driver at the door of a car facing `yaw`; flees away from `threat`. */
  spawn(carPos: V3, yaw: number, variant: CharacterVariant, threat: V3): void {
    if (this.victims.length >= 3) this.remove(0);
    const door = doorPoint(carPos, yaw, 1.0);
    const outX = Math.cos(yaw);
    const outZ = -Math.sin(yaw);
    // run along the road (not into buildings), away from the player, drifting slightly outward
    const bx = -Math.sin(yaw);
    const bz = -Math.cos(yaw);
    const s = (door.x - threat.x) * bx + (door.z - threat.z) * bz >= -0.3 ? 1 : -1;
    let fx = bx * s + outX * 0.3;
    let fz = bz * s + outZ * 0.3;
    const fl = Math.hypot(fx, fz) || 1;
    fx /= fl;
    fz /= fl;
    const h = this.makeHumanoid(variant);
    h.root.position.set(door.x, this.groundY(door.x, door.z), door.z);
    h.root.rotation.y = Math.atan2(-outX, -outZ); // facing the car while being dragged
    this.scene.add(h.root);
    this.victims.push({ h, t: 0, x: door.x, z: door.z, outX, outZ, fleeX: fx, fleeZ: fz });
  }

  update(dt: number): void {
    for (let i = this.victims.length - 1; i >= 0; i--) {
      const v = this.victims[i];
      v.t += dt;
      const f = victimFrame(v.t);
      if (f.phase === 'gone') {
        this.remove(i);
        continue;
      }
      let dx = 0;
      let dz = 0;
      if (f.phase === 'pulled' || f.phase === 'down') {
        dx = v.outX;
        dz = v.outZ;
      } else if (f.phase === 'flee') {
        dx = v.fleeX;
        dz = v.fleeZ;
        v.h.root.rotation.y = Math.atan2(dx, dz);
      } else if (f.phase === 'getup') {
        // turn toward the flee direction while getting up
        v.h.root.rotation.y = Math.atan2(v.fleeX, v.fleeZ);
      }
      v.x += dx * f.speed * dt;
      v.z += dz * f.speed * dt;
      v.h.root.position.set(v.x, this.groundY(v.x, v.z), v.z);
      // dragged backwards: legs keep a walking gait
      v.h.animate(dt, f.phase === 'pulled' ? 1.6 : f.speed, f.pose);
    }
  }

  clear(): void {
    for (let i = this.victims.length - 1; i >= 0; i--) this.remove(i);
  }

  private remove(i: number): void {
    const v = this.victims[i];
    this.scene.remove(v.h.root);
    v.h.dispose();
    this.victims.splice(i, 1);
  }
}
