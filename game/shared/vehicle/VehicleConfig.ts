/**
 * Data-driven handling profiles. Every vehicle in the game is a VehicleConfig;
 * upgrades produce a modified copy via applyUpgrades().
 */
export type DriveType = 'RWD' | 'FWD' | 'AWD';

export interface VehicleConfig {
  id: string;
  name: string;
  /** kg */
  mass: number;
  /** half extents of the chassis collider (m) */
  halfExtents: { x: number; y: number; z: number };
  /** centre of mass offset in local space (lower = more stable) */
  centerOfMassY: number;
  /** wheel mount points, local space: FL, FR, RL, RR (forward is +Z) */
  wheelbase: number;
  trackWidth: number;
  wheelMountY: number;
  wheelRadius: number;
  suspensionRest: number;
  /** N/m per wheel */
  springStiffness: number;
  /** N·s/m per wheel */
  damping: number;
  driveType: DriveType;
  /** Peak engine torque (N·m) */
  peakTorque: number;
  idleRpm: number;
  redlineRpm: number;
  gearRatios: number[];
  reverseRatio: number;
  finalDrive: number;
  /** total brake force (N) */
  brakeForce: number;
  /** tyre friction coefficients */
  gripFront: number;
  gripRear: number;
  /** rear grip multiplier while handbrake is held */
  handbrakeGrip: number;
  /** sliding (kinetic) friction ratio once a tyre exceeds its grip */
  slideRatio: number;
  /** radians */
  maxSteer: number;
  steerSpeed: number;
  /** aero */
  dragCoefficient: number;
  downforce: number;
  /** nitro: extra drive force multiplier and how long a full tank lasts (s) */
  nitroBoost: number;
  nitroDuration: number;
  /** hit points */
  maxHealth: number;
  /** impacts below this velocity change (m/s in one step) do no damage */
  damageThreshold: number;
}

export const NIGHTSHADE_R: VehicleConfig = {
  id: 'aurex_nightshade_r',
  name: 'Aurex Nightshade R',
  mass: 1450,
  halfExtents: { x: 0.98, y: 0.42, z: 2.25 },
  centerOfMassY: -0.35,
  wheelbase: 2.7,
  trackWidth: 1.72,
  wheelMountY: -0.18,
  wheelRadius: 0.36,
  suspensionRest: 0.32,
  springStiffness: 42000,
  damping: 3800,
  driveType: 'RWD',
  peakTorque: 680,
  idleRpm: 900,
  redlineRpm: 8200,
  gearRatios: [3.2, 2.2, 1.65, 1.3, 1.05, 0.86],
  reverseRatio: 3.0,
  finalDrive: 3.4,
  brakeForce: 16000,
  gripFront: 1.55,
  gripRear: 1.5,
  handbrakeGrip: 0.42,
  slideRatio: 0.78,
  maxSteer: 0.55,
  steerSpeed: 3.2,
  dragCoefficient: 0.38,
  downforce: 1.6,
  nitroBoost: 1.65,
  nitroDuration: 4,
  maxHealth: 100,
  damageThreshold: 3.5,
};

export const POLICE_INTERCEPTOR: VehicleConfig = {
  ...NIGHTSHADE_R,
  id: 'hcpd_interceptor',
  name: 'HCPD Interceptor',
  mass: 1750,
  halfExtents: { x: 1.0, y: 0.55, z: 2.35 },
  centerOfMassY: -0.4,
  driveType: 'AWD',
  peakTorque: 560,
  redlineRpm: 6800,
  gripFront: 1.45,
  gripRear: 1.45,
  maxSteer: 0.6,
  nitroBoost: 1,
  maxHealth: 140,
};

export const CIVILIAN_SEDAN: VehicleConfig = {
  ...NIGHTSHADE_R,
  id: 'civilian_sedan',
  name: 'Civilian Sedan',
  mass: 1350,
  halfExtents: { x: 0.92, y: 0.55, z: 2.2 },
  centerOfMassY: -0.3,
  driveType: 'FWD',
  peakTorque: 260,
  redlineRpm: 6200,
  gripFront: 1.2,
  gripRear: 1.2,
  maxSteer: 0.6,
  nitroBoost: 1,
  maxHealth: 80,
};

export interface VehicleUpgrades {
  engine: number; // 0..3
  nitro: number; // 0..2
  tires: number; // 0..2
}

export const NO_UPGRADES: VehicleUpgrades = { engine: 0, nitro: 0, tires: 0 };

/** Returns a new config with upgrade stages applied. Pure. */
export function applyUpgrades(base: VehicleConfig, up: VehicleUpgrades): VehicleConfig {
  const engine = clampInt(up.engine, 0, 3);
  const nitro = clampInt(up.nitro, 0, 2);
  const tires = clampInt(up.tires, 0, 2);
  return {
    ...base,
    peakTorque: base.peakTorque * (1 + 0.1 * engine),
    nitroDuration: base.nitroDuration * (1 + 0.35 * nitro),
    gripFront: base.gripFront * (1 + 0.05 * tires),
    gripRear: base.gripRear * (1 + 0.05 * tires),
  };
}

function clampInt(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(v)));
}
