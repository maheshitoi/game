/**
 * Police heat state machine (GDD §6). Pure logic: the game feeds it observations
 * (can any unit see the player, distance to the nearest unit, player speed) and it
 * decides pursuit / search / escape / busted.
 *
 * Slice tuning note: escape radii are scaled down from the GDD's open-world values
 * because the Harrow Point district is only ~360 m across.
 */
import type { V3 } from '../math';

export type HeatPhase = 'clear' | 'pursuit' | 'search' | 'busted';
export type HeatEvent = 'pursuit_started' | 'lost_sight' | 'reacquired' | 'escalated' | 'escaped' | 'busted';

export interface HeatTuning {
  /** index = heat level */
  escapeRadius: number[];
  cooldown: number[];
  bustSpeedKmh: number;
  bustRadius: number;
  bustTime: number;
  /** seconds of continuous pursuit per automatic escalation step */
  escalateAfter: number;
  /** highest heat reachable by escalation alone (story can set higher) */
  maxAutoHeat: number;
  /** desired number of pursuing units per heat level */
  unitsPerHeat: number[];
}

export const SLICE_HEAT_TUNING: HeatTuning = {
  escapeRadius: [0, 90, 120, 150, 180, 220],
  cooldown: [0, 10, 10, 15, 15, 20],
  bustSpeedKmh: 5,
  bustRadius: 8,
  bustTime: 4,
  escalateAfter: 60,
  maxAutoHeat: 3,
  unitsPerHeat: [0, 1, 2, 4, 5, 6],
};

export interface HeatObservation {
  /** true if any police unit currently has line of sight to the player */
  seen: boolean;
  nearestUnitDistance: number;
  playerSpeedKmh: number;
  playerPos: V3;
  /** player is hidden (e.g. stopped inside a garage/alley) – doubles cooldown speed */
  hidden?: boolean;
}

export class HeatSystem {
  heat = 0;
  phase: HeatPhase = 'clear';
  /** seconds of escape cooldown accumulated */
  cooldown = 0;
  bustTimer = 0;
  pursuitTime = 0;
  lastKnown: V3 | null = null;
  roadblocksEnabled = false;

  constructor(readonly tuning: HeatTuning = SLICE_HEAT_TUNING) {}

  get escapeProgress(): number {
    const need = this.tuning.cooldown[this.heat] ?? 1;
    return this.phase === 'search' && need > 0 ? Math.min(1, this.cooldown / need) : 0;
  }
  get bustProgress(): number {
    return Math.min(1, this.bustTimer / this.tuning.bustTime);
  }
  get desiredUnits(): number {
    return this.tuning.unitsPerHeat[this.heat] ?? 0;
  }
  get escapeRadius(): number {
    return this.tuning.escapeRadius[this.heat] ?? 0;
  }

  /** Set heat directly (mission scripting). Starts a pursuit at the given position. */
  setHeat(level: number, playerPos: V3 | null = null): void {
    this.heat = Math.max(0, Math.min(5, Math.round(level)));
    if (this.heat === 0) {
      this.clear();
      return;
    }
    this.phase = 'pursuit';
    this.cooldown = 0;
    this.pursuitTime = 0;
    if (playerPos) this.lastKnown = { ...playerPos };
  }

  /** An offence witnessed by police (or reported). Raises heat to at least `minHeat`. */
  reportOffence(minHeat: number, playerPos: V3): HeatEvent[] {
    const events: HeatEvent[] = [];
    const wasClear = this.heat === 0;
    const target = Math.max(this.heat, Math.min(5, minHeat));
    if (target > this.heat) {
      this.heat = target;
      if (!wasClear) events.push('escalated');
    }
    if (wasClear && this.heat > 0) events.push('pursuit_started');
    this.phase = 'pursuit';
    this.cooldown = 0;
    this.lastKnown = { ...playerPos };
    return events;
  }

  clear(): void {
    this.heat = 0;
    this.phase = 'clear';
    this.cooldown = 0;
    this.bustTimer = 0;
    this.pursuitTime = 0;
    this.lastKnown = null;
  }

  update(dt: number, obs: HeatObservation): HeatEvent[] {
    const events: HeatEvent[] = [];
    if (this.heat === 0 || this.phase === 'busted') return events;
    const t = this.tuning;

    if (obs.seen) {
      if (this.phase === 'search') events.push('reacquired');
      this.phase = 'pursuit';
      this.cooldown = 0;
      this.lastKnown = { ...obs.playerPos };
      this.pursuitTime += dt;
      if (this.pursuitTime >= t.escalateAfter && this.heat < t.maxAutoHeat) {
        this.heat++;
        this.pursuitTime = 0;
        events.push('escalated');
      }
    } else if (this.phase === 'pursuit') {
      this.phase = 'search';
      events.push('lost_sight');
    }

    if (this.phase === 'search') {
      if (obs.nearestUnitDistance > this.escapeRadius) {
        this.cooldown += dt * (obs.hidden ? 2 : 1);
      }
      if (this.cooldown >= (t.cooldown[this.heat] ?? 0)) {
        this.clear();
        events.push('escaped');
        return events;
      }
    }

    // Busted: nearly stopped with a unit right next to the player.
    if (obs.playerSpeedKmh < t.bustSpeedKmh && obs.nearestUnitDistance < t.bustRadius) {
      this.bustTimer += dt;
    } else {
      this.bustTimer = Math.max(0, this.bustTimer - dt * 2);
    }
    if (this.bustTimer >= t.bustTime) {
      this.phase = 'busted';
      events.push('busted');
    }
    return events;
  }
}
