import { RAPIER, createWorld, initPhysics, Group, groups, ALL } from '../shared/physics';

export async function flatWorld(size = 2000) {
  await initPhysics();
  const world = createWorld();
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(size, 0.5, size).setTranslation(0, -0.5, 0).setCollisionGroups(groups(Group.STATIC, ALL)),
    ground,
  );
  return world;
}

export function addWall(world: ReturnType<typeof createWorld>, x: number, y: number, z: number, hx: number, hy: number, hz: number) {
  const b = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setCollisionGroups(groups(Group.STATIC, ALL)),
    b,
  );
}
