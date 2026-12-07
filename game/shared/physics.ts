/**
 * Shared physics constants and collision-group helpers.
 * Used by the browser client and the authoritative multiplayer test server.
 */
import RAPIER from '@dimforge/rapier3d-compat';

export { RAPIER };

export const FIXED_DT = 1 / 60;
export const GRAVITY = -9.81;

/** Collision membership bits (Rapier interaction groups: high 16 bits = membership, low 16 = filter). */
export const Group = {
  STATIC: 1 << 0,
  VEHICLE: 1 << 1,
  CHARACTER: 1 << 2,
  PEDESTRIAN: 1 << 3,
  WHEEL_RAY: 1 << 4,
  SIGHT_RAY: 1 << 5,
} as const;

export function groups(membership: number, filter: number): number {
  return ((membership & 0xffff) << 16) | (filter & 0xffff);
}

export const ALL = 0xffff;

let initPromise: Promise<void> | null = null;
/** Initialise the Rapier WASM module once (safe to call repeatedly). */
export function initPhysics(): Promise<void> {
  if (!initPromise) initPromise = RAPIER.init();
  return initPromise;
}

export function createWorld(): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: GRAVITY, z: 0 });
  world.timestep = FIXED_DT;
  return world;
}
