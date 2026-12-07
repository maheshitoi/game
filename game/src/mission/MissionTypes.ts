/**
 * Data-driven mission definitions. A mission is an ordered list of stages; each stage has
 * one objective, optional start/complete actions, and may be a checkpoint. The runner
 * (MissionRunner) interprets this data against a MissionContext implemented by the game.
 */
import type { V3 } from '../../shared/math';
import type { Reward } from '../../shared/economy';

export type LocationId =
  | 'cellarSpawn' | 'cellarCar' | 'cellarGarage'
  | 'pier9' | 'pier9Car'
  | 'nightMarket' | 'marketCar'
  | 'craneTower' | 'towerCar'
  | 'saintsYard' | 'yardCar';

/** Story characters that can be placed in the world for meetings and cutscenes. */
export type NpcId = 'mara' | 'tamsin' | 'odessa' | 'rook' | 'hale';

export interface DialogueLine {
  speaker: string;
  text: string;
  /** seconds on screen */
  duration: number;
}

export type CutsceneShot =
  | 'district_flyover' | 'cellar_door' | 'pier_reveal' | 'ambush_reveal' | 'garage_close'
  | 'cellar_briefing' | 'market_meet' | 'market_raid' | 'tower_arrival' | 'saints_yard' | 'race_finish' | 'static_call';

export type Objective =
  | { type: 'cutscene'; shot: CutsceneShot; lines: DialogueLine[] }
  | { type: 'enterVehicle'; text: string }
  | { type: 'reach'; text: string; target: LocationId; radius: number; inVehicle: boolean; holdSeconds?: number; requireNoHeat?: boolean; blockedText?: string }
  | { type: 'loseHeat'; text: string }
  /**
   * Drive through checkpoints in order. With `opponent` the rival racer must not finish first;
   * with `timeLimitSeconds` the run fails when the stage clock runs out.
   */
  | { type: 'race'; text: string; checkpoints: V3[]; radius: number; opponent: boolean; timeLimitSeconds?: number };

export type MissionAction =
  | { type: 'dialogue'; lines: DialogueLine[] }
  | { type: 'setHeat'; level: number }
  | { type: 'spawnAmbush'; units: number; near: LocationId }
  | { type: 'roadblocks'; enabled: boolean }
  | { type: 'notify'; text: string }
  | { type: 'collectItem'; item: string }
  /** place the rival racer at a location, facing `faceToward` */
  | { type: 'spawnRival'; at: LocationId; faceToward: V3 }
  | { type: 'removeRival' }
  /** move the mission car (with the player in it) to a location, e.g. a race start grid */
  | { type: 'placeCar'; at: LocationId }
  /** put a story character in the world (standing, optional gesture) */
  | { type: 'spawnNpc'; npc: NpcId; at: LocationId; offset?: V3; gesture?: 'talk' | 'wave' | 'phone' | 'lookAround' }
  | { type: 'clearNpcs' };

export interface CheckpointSpec {
  player: LocationId;
  car: LocationId;
  inVehicle: boolean;
  heat: number;
}

export interface MissionStage {
  id: string;
  objective: Objective;
  onStart?: MissionAction[];
  onComplete?: MissionAction[];
  /** reaching this stage saves a checkpoint; retry restores this spec */
  checkpoint?: CheckpointSpec;
}

export interface MissionDef {
  id: string;
  name: string;
  tagline: string;
  timeLimitSeconds: number;
  reward: Reward;
  stages: MissionStage[];
  /** fail when the mission car is destroyed */
  failOnVehicleDestroyed: boolean;
  failOnBusted: boolean;
  /** shown on the result screen when passed */
  outroText: string;
  /** chapter label for menus, e.g. "Chapter 1 · Job 1" */
  chapter: string;
}

/** What the runner needs from the game world. */
export interface MissionContext {
  playerPosition(): V3;
  isInMissionVehicle(): boolean;
  vehicleSpeedKmh(): number;
  vehicleDestroyed(): boolean;
  heatLevel(): number;
  busted(): boolean;
  location(id: LocationId): V3;
  /** returns true when the cutscene for this stage has finished (or was skipped) */
  cutsceneDone(): boolean;
  playCutscene(shot: CutsceneShot, lines: DialogueLine[]): void;
  runAction(action: MissionAction): void;
  restoreCheckpoint(spec: CheckpointSpec): void;
  setObjective(text: string, target: V3 | null): void;
  /** the rival racer reached the final checkpoint */
  opponentFinished(): boolean;
  /** a race checkpoint was passed (index is the one just passed, 0-based) */
  raceCheckpoint(index: number, total: number): void;
}

export type MissionStatus = 'idle' | 'running' | 'failed' | 'completed';
export type FailReason = 'vehicle_destroyed' | 'busted' | 'time_up' | 'abandoned' | 'wasted' | 'race_lost';
