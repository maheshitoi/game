/**
 * Raycast vehicle model on a Rapier rigid body.
 *
 * Per wheel: spring-damper suspension along a downward ray, longitudinal drive/brake forces,
 * lateral grip, all limited by a friction circle (mu * load). Exceeding the circle makes the
 * tyre slide at a reduced kinetic ratio, which is what produces drifts (especially with the
 * handbrake lowering rear grip).
 *
 * Shared by the browser client and the authoritative multiplayer server.
 * Local axes: +Z forward, +Y up, -X right.
 */
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { RAPIER, Group, groups, ALL } from '../physics';
import { type V3, type Q4, v3, add, sub, scale, dot, cross, normalize, rotate, clamp, yawQuat, length } from '../math';
import type { VehicleConfig } from './VehicleConfig';

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number; // 0..1 (reverses when stopped)
  steer: number; // -1 (left) .. 1 (right)
  handbrake: boolean;
  nitro: boolean;
  /** brake holds the car instead of engaging reverse at standstill (AI, parked units) */
  noReverse?: boolean;
}

export const NEUTRAL_INPUT: VehicleInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
/** Parked / holding still: full brake that never turns into reverse. */
export const HOLD_INPUT: VehicleInput = { throttle: 0, brake: 1, steer: 0, handbrake: false, nitro: false, noReverse: true };

export interface WheelState {
  local: V3;
  grounded: boolean;
  compression: number;
  /** suspension length used for visuals (distance mount -> wheel centre) */
  suspensionLength: number;
  spin: number;
  steer: number;
  slip: number; // 0 = full grip, >0 sliding amount
  contact: V3 | null;
  isFront: boolean;
  isDriven: boolean;
}

export interface ImpactEvent {
  strength: number; // velocity change in m/s
  damage: number;
  /** [car-realism] estimated contact point in the car's local frame (+X left, +Y up, +Z forward), on the collider box */
  point?: V3;
  /** [car-realism] unit direction in the car's local frame from the centre of mass toward the contact */
  dir?: V3;
}

export interface VehicleSnapshot {
  p: [number, number, number];
  q: [number, number, number, number];
  v: [number, number, number];
  w: [number, number, number];
  steer: number;
  rpm: number;
  gear: number;
  nitro: number;
  health: number;
}

const WORLD_UP: V3 = { x: 0, y: 1, z: 0 };
const RAY_GROUPS = groups(Group.WHEEL_RAY, Group.STATIC);

export class VehiclePhysics {
  readonly body: RAPIER_NS.RigidBody;
  readonly collider: RAPIER_NS.Collider;
  readonly wheels: WheelState[];
  config: VehicleConfig;

  steer = 0;
  gear = 1; // -1 = reverse, 1..n forward
  rpm: number;
  nitro = 1; // 0..1
  nitroActive = false;
  health: number;
  destroyed = false;
  shiftTimer = 0;
  /** true while sliding the rear tyres at speed */
  drifting = false;
  /** accumulated drift time in the current drift (s) */
  driftTime = 0;
  forwardSpeed = 0;
  speed = 0;
  groundedWheels = 0;
  tractionControl = true;
  /** seconds spent upside-down / stuck, for auto-recovery */
  flippedTime = 0;

  private prevVel: V3 = v3();
  private prevAngVel: V3 = v3(); // [car-realism] for the impact contact point estimate
  private yawInertia = 1;
  private impacts: ImpactEvent[] = [];
  /** [car-realism] optional listener told about every impact as it is recorded (visual damage); does not consume them */
  onImpact: ((e: ImpactEvent) => void) | null = null;

  constructor(private world: RAPIER_NS.World, config: VehicleConfig, position: V3, yaw: number) {
    this.config = config;
    this.rpm = config.idleRpm;
    this.health = config.maxHealth;
    const h = config.halfExtents;
    const q = yawQuat(yaw);
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setRotation(q)
      .setLinearDamping(0.02)
      .setAngularDamping(0.6)
      .setCcdEnabled(true)
      .setCanSleep(false);
    this.body = world.createRigidBody(bodyDesc);
    // Inertia of a box, scaled up a little in yaw for calmer rotation.
    const m = config.mass;
    const ix = (m / 12) * ((2 * h.y) ** 2 + (2 * h.z) ** 2);
    const iy = (m / 12) * ((2 * h.x) ** 2 + (2 * h.z) ** 2) * 1.15;
    const iz = (m / 12) * ((2 * h.x) ** 2 + (2 * h.y) ** 2);
    this.yawInertia = iy;
    const colDesc = RAPIER.ColliderDesc.cuboid(h.x, h.y, h.z)
      .setMassProperties(m, { x: 0, y: config.centerOfMassY, z: 0.05 }, { x: ix, y: iy, z: iz }, { x: 0, y: 0, z: 0, w: 1 })
      .setFriction(0.3)
      .setRestitution(0.1)
      .setCollisionGroups(groups(Group.VEHICLE, ALL & ~Group.WHEEL_RAY & ~Group.SIGHT_RAY));
    this.collider = world.createCollider(colDesc, this.body);

    const t = config.trackWidth / 2;
    const b = config.wheelbase / 2;
    const y = config.wheelMountY;
    const front = config.driveType !== 'RWD';
    const rear = config.driveType !== 'FWD';
    const mk = (x: number, z: number, isFront: boolean): WheelState => ({
      local: v3(x, y, z),
      grounded: false,
      compression: 0,
      suspensionLength: config.suspensionRest,
      spin: 0,
      steer: 0,
      slip: 0,
      contact: null,
      isFront,
      isDriven: isFront ? front : rear,
    });
    // FL, FR, RL, RR  (left is +X because right is -X)
    this.wheels = [mk(t, b, true), mk(-t, b, true), mk(t, -b, false), mk(-t, -b, false)];
  }

  get position(): V3 {
    return this.body.translation();
  }
  get rotation(): Q4 {
    return this.body.rotation();
  }
  get forward(): V3 {
    return rotate(this.rotation, v3(0, 0, 1));
  }
  get kmh(): number {
    return Math.abs(this.forwardSpeed) * 3.6;
  }

  /** Impacts recorded since the last call (consumed). */
  takeImpacts(): ImpactEvent[] {
    const out = this.impacts;
    this.impacts = [];
    return out;
  }

  applyDamage(amount: number): void {
    if (this.destroyed) return;
    this.health = Math.max(0, this.health - amount);
    if (this.health <= 0) this.destroyed = true;
  }

  repair(): void {
    this.health = this.config.maxHealth;
    this.destroyed = false;
  }

  /** Place the car upright at a position/heading with zero velocity. */
  reset(position: V3, yaw: number): void {
    this.body.setTranslation(position, true);
    this.body.setRotation(yawQuat(yaw), true);
    this.body.setLinvel(v3(), true);
    this.body.setAngvel(v3(), true);
    this.prevVel = v3();
    this.prevAngVel = v3();
    this.flippedTime = 0;
    this.gear = 1;
    this.steer = 0;
  }

  /** Advance the vehicle by dt. Must be called before world.step(). */
  step(input: VehicleInput, dt: number): void {
    const cfg = this.config;
    const body = this.body;
    const pos = body.translation();
    const rot = body.rotation();
    const up = rotate(rot, WORLD_UP);
    const fwd = rotate(rot, v3(0, 0, 1));
    const right = rotate(rot, v3(-1, 0, 0));
    const vel = body.linvel();
    const angVel = body.angvel();
    const com = body.worldCom();

    // --- Impact detection (velocity change that tyres/gravity cannot explain) ---
    const dv = length(sub(vel, this.prevVel));
    if (dv > cfg.damageThreshold) {
      const damage = (dv - cfg.damageThreshold) * 2.0;
      this.applyDamage(damage);
      const e: ImpactEvent = { strength: dv, damage, ...this.estimateContact(rot, sub(vel, this.prevVel), sub(angVel, this.prevAngVel)) };
      this.impacts.push(e);
      this.onImpact?.(e);
    }

    this.forwardSpeed = dot(vel, fwd);
    this.speed = length(vel);
    const absSpeed = Math.abs(this.forwardSpeed);

    // --- Input interpretation: throttle/brake/reverse ---
    let drive = 0;
    let brake = 0;
    const thr = this.destroyed ? 0 : clamp(input.throttle, 0, 1);
    const brk = clamp(input.brake, 0, 1);
    if (this.gear === -1) {
      if (thr > 0.05 && this.forwardSpeed > -1.0) this.gear = 1;
      else {
        drive = brk;
        brake = thr;
      }
    } else if (brk > 0.05 && thr < 0.05 && this.forwardSpeed < 1.0 && !input.noReverse) {
      this.gear = -1;
      drive = this.destroyed ? 0 : brk;
    } else {
      drive = thr;
      brake = brk;
    }

    // --- Gearbox (automatic) ---
    const driveRatio = this.gear === -1 ? cfg.reverseRatio : cfg.gearRatios[this.gear - 1];
    const wheelRpm = (absSpeed / cfg.wheelRadius) * (60 / (2 * Math.PI));
    const targetRpm = Math.max(cfg.idleRpm, wheelRpm * driveRatio * cfg.finalDrive);
    // Let rpm flare when wheels are spinning on throttle at low speed.
    const flare = drive > 0 && absSpeed < 8 ? (cfg.idleRpm + drive * cfg.redlineRpm * 0.35) * (1 - absSpeed / 8) : 0;
    this.rpm = Math.min(cfg.redlineRpm * 1.02, Math.max(targetRpm, flare));
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    if (this.gear > 0 && this.shiftTimer === 0) {
      if (this.rpm > cfg.redlineRpm * 0.93 && this.gear < cfg.gearRatios.length) {
        this.gear++;
        this.shiftTimer = 0.25;
      } else if (this.rpm < cfg.redlineRpm * 0.42 && this.gear > 1) {
        this.gear--;
        this.shiftTimer = 0.2;
      }
    }

    // --- Engine torque & nitro ---
    const x = this.rpm / cfg.redlineRpm;
    const curve = clamp(1 - (x - 0.68) * (x - 0.68) * 1.6, 0.45, 1);
    let torque = cfg.peakTorque * curve * drive;
    if (this.rpm >= cfg.redlineRpm) torque *= 0.2; // limiter
    if (this.shiftTimer > 0.1) torque *= 0.3;
    if (this.health < cfg.maxHealth * 0.3) torque *= 0.7;
    this.nitroActive = false;
    if (input.nitro && this.nitro > 0 && drive > 0.1 && this.gear > 0 && cfg.nitroBoost > 1) {
      torque *= cfg.nitroBoost;
      this.nitro = Math.max(0, this.nitro - dt / cfg.nitroDuration);
      this.nitroActive = true;
    }
    const totalDriveForce = (torque * driveRatio * cfg.finalDrive * 0.85) / cfg.wheelRadius;
    const drivenCount = this.wheels.filter((w) => w.isDriven).length;
    const driveDir = this.gear === -1 ? -1 : 1;

    // --- Steering (speed sensitive) ---
    const steerLimit = cfg.maxSteer * (0.3 + 0.7 / (1 + (absSpeed / 22) ** 2));
    const target = clamp(input.steer, -1, 1) * steerLimit;
    const maxDelta = cfg.steerSpeed * dt;
    this.steer += clamp(target - this.steer, -maxDelta, maxDelta);

    // --- Wheels ---
    const rayLen = cfg.suspensionRest + cfg.wheelRadius;
    const down = scale(up, -1);
    const massShare = cfg.mass / 4;
    let grounded = 0;
    let rearSlip = 0;
    for (const w of this.wheels) {
      const mount = add(pos, rotate(rot, w.local));
      w.steer = w.isFront ? this.steer : 0;
      const ray = new RAPIER.Ray(mount, down);
      const hit = this.world.castRayAndGetNormal(ray, rayLen, true, undefined, RAY_GROUPS, undefined, body);
      const prevCompression = w.compression;
      if (!hit) {
        w.grounded = false;
        w.compression = 0;
        w.suspensionLength = cfg.suspensionRest;
        w.contact = null;
        w.slip = 0;
        if (w.isDriven) w.spin += drive * driveDir * dt * 40;
        continue;
      }
      grounded++;
      w.grounded = true;
      const distance = hit.timeOfImpact;
      w.compression = rayLen - distance;
      w.suspensionLength = Math.max(0.02, distance - cfg.wheelRadius);
      const contact = add(mount, scale(down, distance));
      w.contact = contact;
      const n: V3 = hit.normal;

      // Suspension
      const compVel = (w.compression - prevCompression) / dt;
      const fz = Math.max(0, cfg.springStiffness * w.compression + cfg.damping * compVel);

      // Wheel frame on the contact plane
      const cs = Math.cos(w.steer);
      const sn = Math.sin(w.steer);
      let wf = add(scale(fwd, cs), scale(right, sn));
      wf = normalize(sub(wf, scale(n, dot(wf, n))));
      const ws = normalize(cross(n, wf));

      const r = sub(contact, com);
      const vp = add(vel, cross(angVel, r));
      const vLong = dot(vp, wf);
      const vLat = dot(vp, ws);
      w.spin += (vLong / cfg.wheelRadius) * dt;

      const isRear = !w.isFront;
      let mu = (w.isFront ? cfg.gripFront : cfg.gripRear);
      if (isRear && input.handbrake) mu *= cfg.handbrakeGrip;
      const maxF = mu * fz;

      // Longitudinal
      let fx = 0;
      if (w.isDriven && drivenCount > 0) {
        let f = (totalDriveForce / drivenCount) * driveDir;
        if (this.tractionControl && !input.handbrake) f = clamp(f, -0.95 * maxF, 0.95 * maxF);
        fx += f;
      }
      const brakeShare = w.isFront ? 0.3 : 0.2;
      let brakeMag = cfg.brakeForce * brakeShare * brake;
      if (isRear && input.handbrake) brakeMag += cfg.brakeForce * 0.35;
      if (brakeMag > 0) {
        const stopCap = (Math.abs(vLong) * massShare) / dt;
        fx -= Math.sign(vLong) * Math.min(brakeMag, stopCap);
      }
      // rolling resistance + engine braking when coasting
      fx -= vLong * (drive < 0.05 && w.isDriven ? 55 : 18);
      // auto-hold: a car with no input and almost no speed stays parked
      if (drive < 0.05 && brake < 0.05 && absSpeed < 0.6) fx -= ((vLong * massShare) / dt) * 0.5;

      // Lateral: aim to cancel sideways velocity, limited by grip
      let fy = -(vLat * massShare) / dt * 0.55;

      // Friction circle
      const mag = Math.hypot(fx, fy);
      let slip = 0;
      if (mag > maxF && mag > 1e-6) {
        const s = (maxF * cfg.slideRatio) / mag;
        slip = Math.min(1, (mag - maxF) / Math.max(maxF, 1));
        fx *= s;
        fy *= s;
      }
      w.slip = Math.max(slip, Math.min(1, Math.abs(vLat) / 8));
      if (isRear) rearSlip = Math.max(rearSlip, Math.abs(vLat));

      // Apply: suspension at the contact, tyre forces raised toward the COM to reduce body roll.
      const tyrePoint = add(contact, scale(up, 0.55 * dot(sub(com, contact), up)));
      const suspensionImpulse = scale(up, fz * dt);
      body.applyImpulseAtPoint(suspensionImpulse, contact, true);
      const tyreImpulse = add(scale(wf, fx * dt), scale(ws, fy * dt));
      body.applyImpulseAtPoint(tyreImpulse, tyrePoint, true);
    }
    this.groundedWheels = grounded;

    // --- Drift tracking & nitro regen ---
    this.drifting = grounded >= 3 && absSpeed > 9 && rearSlip > 2.2;
    this.driftTime = this.drifting ? this.driftTime + dt : 0;
    if (!this.nitroActive) {
      const regen = 0.015 + (this.drifting ? 0.14 : 0);
      this.nitro = Math.min(1, this.nitro + regen * dt);
    }

    // --- Nitro thrust: arcade boost applied at the COM so it is felt even when grip-limited ---
    if (this.nitroActive && grounded > 0) {
      body.applyImpulse(scale(fwd, cfg.mass * (cfg.nitroBoost - 1) * 8 * dt), true);
    }

    // --- Aerodynamics ---
    const sp = this.speed;
    if (sp > 0.1) {
      const drag = scale(vel, -cfg.dragCoefficient * sp * dt);
      body.applyImpulse(drag, true);
      if (grounded > 0) body.applyImpulse(scale(up, -cfg.downforce * sp * sp * dt), true);
    }

    // --- Air control: gently keep the car upright when airborne ---
    if (grounded === 0) {
      const axis = cross(up, WORLD_UP);
      body.applyTorqueImpulse(scale(axis, cfg.mass * 1.2 * dt), true);
    }

    // --- Flip / stuck detection for auto recovery ---
    if (up.y < 0.3 && sp < 2) this.flippedTime += dt;
    else this.flippedTime = 0;

    // Baseline = velocity after our own impulses, before the solver. Next step's delta is
    // therefore gravity + contact response, which is what impact detection wants.
    this.prevVel = body.linvel();
    this.prevAngVel = body.angvel();
  }

  /**
   * [car-realism] Where on the body an impact happened, from the velocity change it caused (the obstacle
   * pushed the car away from the contact) and the yaw change (r x J = I dw picks the spot along the face).
   */
  private estimateContact(rot: Q4, dvWorld: V3, dwWorld: V3): { point: V3; dir: V3 } {
    const inv: Q4 = { x: -rot.x, y: -rot.y, z: -rot.z, w: rot.w };
    const dv = rotate(inv, dvWorld);
    const dw = rotate(inv, dwWorld);
    const h = this.config.halfExtents;
    const len = Math.max(1e-6, length(dv));
    const dir = v3(-dv.x / len, -dv.y / len, -dv.z / len);
    const jx = this.config.mass * dv.x;
    const jz = this.config.mass * dv.z;
    const tau = this.yawInertia * dw.y; // tau_y = r_z*J_x - r_x*J_z
    // where the ray from the centre along dir leaves the box (face selection in box-normalised space)
    const ax = Math.abs(dir.x) / h.x;
    const ay = Math.abs(dir.y) / h.y;
    const az = Math.abs(dir.z) / h.z;
    const k = 1 / Math.max(ax, ay, az, 1e-6);
    const point = v3(dir.x * k, dir.y * k, dir.z * k);
    if (ax >= az && ax >= ay && Math.abs(jx) > 1e-3) {
      // side face: x fixed, solve the position along the side from the yaw kick
      point.x = Math.sign(dir.x) * h.x;
      point.z = clamp((tau + point.x * jz) / jx, -h.z, h.z);
    } else if (az >= ax && az >= ay && Math.abs(jz) > 1e-3) {
      // front / rear face: z fixed, solve the lateral offset
      point.z = Math.sign(dir.z) * h.z;
      point.x = clamp((point.z * jx - tau) / jz, -h.x, h.x);
    }
    return { point, dir };
  }

  snapshot(): VehicleSnapshot {
    const p = this.body.translation();
    const q = this.body.rotation();
    const v = this.body.linvel();
    const w = this.body.angvel();
    return {
      p: [p.x, p.y, p.z],
      q: [q.x, q.y, q.z, q.w],
      v: [v.x, v.y, v.z],
      w: [w.x, w.y, w.z],
      steer: this.steer,
      rpm: this.rpm,
      gear: this.gear,
      nitro: this.nitro,
      health: this.health,
    };
  }

  dispose(): void {
    this.world.removeRigidBody(this.body);
  }
}
