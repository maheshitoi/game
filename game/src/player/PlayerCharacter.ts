/**
 * Third-person on-foot controller using Rapier's kinematic character controller:
 * camera-relative walk/run, sprint with stamina, jump with coyote time, slopes/steps,
 * and health. Vehicle entry/exit is orchestrated by Game.
 */
import * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { RAPIER, Group, groups, ALL } from '../../shared/physics';
import type { V3 } from '../../shared/math';
import type { InputState } from '../core/Input';
import { Humanoid } from './Humanoid';

const WALK = 2.2;
const RUN = 5.2;
const SPRINT = 7.6;
const JUMP_V = 5.4;
const GRAVITY = -18;
const RADIUS = 0.32;
const HALF_HEIGHT = 0.55;

export class PlayerCharacter {
  /** Rio Vance (skinned, animated). Requires loadCharacterAssets() to have resolved. */
  readonly model = new Humanoid('rio', 7);
  readonly body: RAPIER_NS.RigidBody;
  readonly collider: RAPIER_NS.Collider;
  private controller: RAPIER_NS.KinematicCharacterController;
  private vy = 0;
  private grounded = true;
  private coyote = 0;
  private heading = 0;
  private hSpeed = 0;
  private airTime = 0;
  stamina = 1;
  health = 100;
  active = true;
  /** [combat hook] while aiming: face this yaw and strafe (null = normal movement) */
  aimYaw: number | null = null;
  /** [combat hook] called after the body animation each frame (aim pose / weapon prop) */
  afterAnimate: ((dt: number) => void) | null = null;
  private strafeX = 0; // [combat hook]
  private strafeZ = 1; // [combat hook]
  private prevPos = new THREE.Vector3();
  private curPos = new THREE.Vector3();

  constructor(private world: RAPIER_NS.World, scene: THREE.Scene, position: V3, yaw: number) {
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(position.x, position.y, position.z));
    this.collider = world.createCollider(
      RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS).setCollisionGroups(groups(Group.CHARACTER, ALL & ~Group.WHEEL_RAY & ~Group.SIGHT_RAY & ~Group.PEDESTRIAN)),
      this.body,
    );
    this.controller = world.createCharacterController(0.02);
    this.controller.enableAutostep(0.35, 0.2, false);
    this.controller.enableSnapToGround(0.3);
    this.controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.controller.setApplyImpulsesToDynamicBodies(true);
    this.heading = yaw;
    scene.add(this.model.root);
    this.curPos.set(position.x, position.y, position.z);
    this.prevPos.copy(this.curPos);
  }

  get position(): V3 {
    return this.body.translation();
  }
  get yaw(): number {
    return this.heading;
  }
  get speed(): number {
    return this.hSpeed;
  }

  /** Fixed-step update. cameraYaw: heading the camera looks along (radians about +Y). */
  step(dt: number, input: InputState, cameraYaw: number): void {
    this.prevPos.copy(this.curPos);
    if (!this.active) return;
    // Camera-relative movement: forward = camera look direction projected on XZ.
    const fx = Math.sin(cameraYaw);
    const fz = Math.cos(cameraYaw);
    // right of a +Z-facing view is -X => right = (-fz, 0, fx)
    const rx = -fz;
    const rz = fx;
    let mx = fx * input.moveY + rx * input.moveX;
    let mz = fz * input.moveY + rz * input.moveX;
    const len = Math.hypot(mx, mz);
    const mag = Math.min(1, len);
    if (len > 0.01) {
      mx /= len;
      mz /= len;
    }
    const aiming = this.aimYaw !== null; // [combat hook]
    const wantsSprint = input.sprint && mag > 0.5 && this.stamina > 0.05 && !aiming;
    let target = mag < 0.05 ? 0 : wantsSprint ? SPRINT : mag > 0.6 ? RUN : WALK + (RUN - WALK) * mag;
    if (aiming) target = Math.min(target, 3.0); // [combat hook] aimed walk
    this.stamina = Math.max(0, Math.min(1, this.stamina + (wantsSprint ? -0.18 : 0.12) * dt));
    this.hSpeed += Math.max(-30 * dt, Math.min(20 * dt, target - this.hSpeed));
    if (aiming) {
      // [combat hook] face the aim direction, move (strafe) along the input direction
      let d = this.aimYaw! - this.heading;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.heading += d * Math.min(1, dt * 20);
      if (mag > 0.05) {
        this.strafeX = mx;
        this.strafeZ = mz;
      }
    } else if (mag > 0.05) {
      const want = Math.atan2(mx, mz);
      let d = want - this.heading;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.heading += d * Math.min(1, dt * 12);
    }
    const dirX = aiming ? this.strafeX : Math.sin(this.heading); // [combat hook]
    const dirZ = aiming ? this.strafeZ : Math.cos(this.heading);
    if (!aiming) {
      this.strafeX = dirX; // [combat hook] carry momentum direction into aim
      this.strafeZ = dirZ;
    }

    // vertical
    this.coyote = this.grounded ? 0.12 : Math.max(0, this.coyote - dt);
    if (input.jump && this.coyote > 0) {
      this.vy = JUMP_V;
      this.coyote = 0;
      this.grounded = false;
    }
    this.vy += GRAVITY * dt;
    if (this.grounded && this.vy < 0) this.vy = -2;

    const desired = { x: dirX * this.hSpeed * dt, y: this.vy * dt, z: dirZ * this.hSpeed * dt };
    this.controller.computeColliderMovement(this.collider, desired, undefined, groups(Group.CHARACTER, Group.STATIC | Group.VEHICLE));
    const mv = this.controller.computedMovement();
    const p = this.body.translation();
    const next = { x: p.x + mv.x, y: p.y + mv.y, z: p.z + mv.z };
    if (next.y < -20) Object.assign(next, { y: 2 }); // safety net
    this.body.setNextKinematicTranslation(next);
    this.grounded = this.controller.computedGrounded();
    if (this.grounded && this.vy < 0) this.vy = 0;
    // horizontal speed actually achieved (walls stop you)
    if (dt > 0) this.hSpeed = Math.min(this.hSpeed, Math.hypot(mv.x, mv.z) / dt + 0.5);
    this.curPos.set(next.x, next.y, next.z);
  }

  render(dt: number, alpha: number): void {
    const r = this.model.root;
    r.position.lerpVectors(this.prevPos, this.curPos, alpha);
    r.position.y -= HALF_HEIGHT + RADIUS; // model origin at feet
    r.rotation.y = this.heading;
    // brief ungrounded moments (steps, kerbs) keep the gait; only real falls/jumps switch pose
    this.airTime = this.grounded ? 0 : this.airTime + dt;
    this.model.animate(dt, this.hSpeed, this.airTime > 0.12 || this.vy > 1 ? 'air' : 'ground');
    this.afterAnimate?.(dt); // [combat hook] aim pose
  }

  /** Place the character (e.g. after exiting a vehicle). */
  teleport(p: V3, yaw: number): void {
    this.body.setTranslation(p, true);
    this.body.setNextKinematicTranslation(p);
    this.heading = yaw;
    this.vy = 0;
    this.hSpeed = 0;
    this.curPos.set(p.x, p.y, p.z);
    this.prevPos.copy(this.curPos);
  }

  /** Hide and disable collision while driving. */
  setActive(active: boolean): void {
    this.active = active;
    this.model.root.visible = active;
    this.collider.setEnabled(active);
  }

  /** Free space check used before exiting a vehicle. */
  isSpaceFree(p: V3): boolean {
    const shape = new RAPIER.Capsule(HALF_HEIGHT, RADIUS);
    const hit = this.world.intersectionWithShape(p, { x: 0, y: 0, z: 0, w: 1 }, shape, undefined, groups(Group.CHARACTER, Group.STATIC | Group.VEHICLE), this.collider);
    return !hit;
  }
}
