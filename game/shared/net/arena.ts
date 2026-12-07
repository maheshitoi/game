/**
 * Multiplayer test arena: a walled lot with ramps and obstacles. Layout data is shared so
 * the authoritative server and the client build identical colliders.
 */
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { RAPIER, Group, groups, ALL } from '../physics';

export interface ArenaBox {
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
  /** rotation about X (ramps) */
  pitch?: number;
  rotY?: number;
  kind: 'wall' | 'ramp' | 'block';
}

export const ARENA_HALF = 110;

export const ARENA_BOXES: ArenaBox[] = [
  { x: 0, y: 2, z: -ARENA_HALF, hx: ARENA_HALF, hy: 2, hz: 1, kind: 'wall' },
  { x: 0, y: 2, z: ARENA_HALF, hx: ARENA_HALF, hy: 2, hz: 1, kind: 'wall' },
  { x: -ARENA_HALF, y: 2, z: 0, hx: 1, hy: 2, hz: ARENA_HALF, kind: 'wall' },
  { x: ARENA_HALF, y: 2, z: 0, hx: 1, hy: 2, hz: ARENA_HALF, kind: 'wall' },
  { x: 0, y: 0.6, z: 40, hx: 5, hy: 0.25, hz: 7, pitch: -0.2, kind: 'ramp' },
  { x: -50, y: 0.6, z: -30, hx: 5, hy: 0.25, hz: 7, pitch: 0.2, kind: 'ramp' },
  { x: 0, y: 1.5, z: 0, hx: 12, hy: 1.5, hz: 12, kind: 'block' },
  { x: 55, y: 1.5, z: -45, hx: 6, hy: 1.5, hz: 6, rotY: 0.6, kind: 'block' },
  { x: -60, y: 1.5, z: 55, hx: 8, hy: 1.5, hz: 4, rotY: -0.4, kind: 'block' },
  { x: 70, y: 1.5, z: 60, hx: 3, hy: 1.5, hz: 14, kind: 'block' },
];

export const ARENA_SPAWNS = [
  { x: -20, y: 1.2, z: -60, yaw: 0 },
  { x: 20, y: 1.2, z: -60, yaw: 0 },
];

export function buildArenaColliders(world: RAPIER_NS.World): void {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const g = groups(Group.STATIC, ALL);
  world.createCollider(RAPIER.ColliderDesc.cuboid(ARENA_HALF + 20, 0.5, ARENA_HALF + 20).setTranslation(0, -0.5, 0).setCollisionGroups(g), body);
  for (const b of ARENA_BOXES) {
    const d = RAPIER.ColliderDesc.cuboid(b.hx, b.hy, b.hz).setTranslation(b.x, b.y, b.z).setCollisionGroups(g);
    if (b.pitch) d.setRotation({ x: Math.sin(b.pitch / 2), y: 0, z: 0, w: Math.cos(b.pitch / 2) });
    else if (b.rotY) d.setRotation({ x: 0, y: Math.sin(b.rotY / 2), z: 0, w: Math.cos(b.rotY / 2) });
    world.createCollider(d, body);
  }
}
