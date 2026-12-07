/**
 * Camera modes:
 *  - foot:   orbit camera with shoulder offset and collision pull-in
 *  - car:    chase camera with speed-based FOV, look-ahead and auto-recentre
 *  - hood:   bonnet camera (toggle with C)
 *  - cockpit: first-person driver's eye (C cycles chase -> hood -> cockpit on cars with an interior)
 *  - cinematic: scripted shots for cutscenes (positions + look targets, eased)
 */
import * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { RAPIER, Group, groups } from '../../shared/physics';

export type CameraMode = 'foot' | 'car' | 'hood' | 'cockpit' | 'cinematic';

/** [car-realism] a car visual that can place the camera at its driver's eye (CarVisual) */
export interface CockpitSource {
  readonly hasCockpit: boolean;
  cockpitView: { camera: THREE.PerspectiveCamera; yaw: number; pitch: number; shake: number } | null;
}

export interface Shot {
  from: THREE.Vector3;
  to: THREE.Vector3;
  lookFrom: THREE.Vector3;
  lookTo: THREE.Vector3;
  duration: number;
  fov?: number;
}

const RAY_GROUPS = groups(Group.SIGHT_RAY, Group.STATIC);

export class CameraRig {
  mode: CameraMode = 'foot';
  yaw = 0;
  pitch = 0.25;
  sensitivity = 1;
  invertY = false;
  private dist = 4.6;
  private idleLook = 0;
  private shots: Shot[] = [];
  private shotT = 0;
  private shake = 0;
  private carYawSmoothed = 0;
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private initialised = false;
  /** [car-realism] the driven car's visual (set by Game each frame); used by the 'cockpit' mode */
  cockpit: CockpitSource | null = null;

  constructor(readonly camera: THREE.PerspectiveCamera, private world: RAPIER_NS.World) {}

  addShake(amount: number): void {
    this.shake = Math.min(1, this.shake + amount);
  }

  playShots(shots: Shot[]): void {
    this.shots = shots;
    this.shotT = 0;
    this.mode = 'cinematic';
  }

  get cinematicDone(): boolean {
    return this.shots.length === 0;
  }

  skipCinematic(): void {
    this.shots = [];
  }

  /** Apply mouse/stick look deltas. */
  look_(dx: number, dy: number): void {
    const s = 0.0022 * this.sensitivity;
    this.yaw -= dx * s;
    this.pitch += dy * s * (this.invertY ? -1 : 1);
    this.pitch = Math.max(-0.35, Math.min(1.1, this.pitch));
    if (Math.abs(dx) + Math.abs(dy) > 0.5) this.idleLook = 0;
  }

  update(dt: number, target: THREE.Vector3, targetYaw: number, speed: number, nitro: boolean): void {
    this.idleLook += dt;
    const cam = this.camera;
    if (this.mode === 'cinematic') {
      const shot = this.shots[0];
      if (shot) {
        this.shotT += dt;
        const k = Math.min(1, this.shotT / shot.duration);
        const e = k * k * (3 - 2 * k);
        cam.position.lerpVectors(shot.from, shot.to, e);
        this.look.lerpVectors(shot.lookFrom, shot.lookTo, e);
        cam.lookAt(this.look);
        cam.fov = THREE.MathUtils.lerp(cam.fov, shot.fov ?? 50, Math.min(1, dt * 3));
        cam.updateProjectionMatrix();
        if (k >= 1) {
          this.shots.shift();
          this.shotT = 0;
        }
      }
      this.initialised = false;
      return;
    }

    let desired: THREE.Vector3;
    let lookAt: THREE.Vector3;
    let fov = 60;
    if (this.mode === 'foot') {
      const pivot = target.clone().add(new THREE.Vector3(0, 1.55, 0));
      const cp = Math.cos(this.pitch);
      const back = new THREE.Vector3(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
      // shoulder offset to the right of the view
      const right = new THREE.Vector3(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
      pivot.addScaledVector(right, 0.45);
      const d = this.collide(pivot, back, this.dist);
      desired = pivot.clone().addScaledVector(back, d);
      lookAt = pivot.clone().addScaledVector(back, -6);
      this.carYawSmoothed = this.yaw;
    } else if (this.mode === 'hood') {
      const f = new THREE.Vector3(Math.sin(targetYaw), 0, Math.cos(targetYaw));
      desired = target.clone().add(new THREE.Vector3(0, 0.9, 0)).addScaledVector(f, 0.4);
      lookAt = desired.clone().addScaledVector(f, 20).add(new THREE.Vector3(0, -0.6, 0));
      fov = 70 + Math.min(18, speed * 0.25) + (nitro ? 8 : 0);
      cam.position.copy(desired);
      cam.lookAt(lookAt);
      cam.fov = THREE.MathUtils.lerp(cam.fov, fov, Math.min(1, dt * 4));
      cam.updateProjectionMatrix();
      this.yaw = targetYaw;
      this.initialised = true;
      return;
    } else if (this.mode === 'cockpit' && this.cockpit?.hasCockpit) {
      // [car-realism] driver's-eye view: free head look that recentres; the car visual places the
      // camera after its own interpolation this frame (CarVisual.update), so the cabin never lags
      let d = this.yaw - targetYaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      if (this.idleLook > 1.2) {
        d *= 1 - Math.min(1, dt * 3);
        this.pitch += (0.18 - this.pitch) * Math.min(1, dt * 3);
      }
      d = Math.max(-1.6, Math.min(1.6, d));
      this.yaw = targetYaw + d;
      this.cockpit.cockpitView = { camera: cam, yaw: d, pitch: Math.max(-0.6, Math.min(0.5, -(this.pitch - 0.18) * 0.8)), shake: this.shake + Math.min(1, speed / 60) * 0.15 };
      this.shake = Math.max(0, this.shake - dt * 2.5);
      cam.fov = THREE.MathUtils.lerp(cam.fov, 66 + Math.min(10, speed * 0.15) + (nitro ? 5 : 0), Math.min(1, dt * 4));
      cam.updateProjectionMatrix();
      this.initialised = false;
      return;
    } else {
      // chase camera: recentre behind the car unless the player is actively looking around
      if (this.idleLook > 1.2) {
        let d = targetYaw - this.yaw;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        this.yaw += d * Math.min(1, dt * (2.2 + speed * 0.04));
        this.pitch += (0.18 - this.pitch) * Math.min(1, dt * 2);
      }
      this.carYawSmoothed = this.yaw;
      const dist = 6.2 + Math.min(2.5, speed * 0.05);
      const pivot = target.clone().add(new THREE.Vector3(0, 1.3, 0));
      const cp = Math.cos(this.pitch);
      const back = new THREE.Vector3(-Math.sin(this.carYawSmoothed) * cp, Math.sin(this.pitch) + 0.08, -Math.cos(this.carYawSmoothed) * cp).normalize();
      const d = this.collide(pivot, back, dist);
      desired = pivot.clone().addScaledVector(back, d);
      lookAt = pivot.clone().add(new THREE.Vector3(Math.sin(targetYaw), 0, Math.cos(targetYaw)).multiplyScalar(3 + Math.min(6, speed * 0.1)));
      fov = 62 + Math.min(20, speed * 0.32) + (nitro ? 10 : 0);
    }

    if (!this.initialised) {
      this.pos.copy(desired);
      this.look.copy(lookAt);
      this.initialised = true;
    }
    const posLerp = this.mode === 'car' ? 1 - Math.exp(-dt * 9) : 1 - Math.exp(-dt * 18);
    this.pos.lerp(desired, posLerp);
    this.look.lerp(lookAt, 1 - Math.exp(-dt * 14));
    cam.position.copy(this.pos);
    if (this.shake > 0) {
      cam.position.x += (Math.random() - 0.5) * this.shake * 0.4;
      cam.position.y += (Math.random() - 0.5) * this.shake * 0.4;
      this.shake = Math.max(0, this.shake - dt * 2.5);
    }
    cam.lookAt(this.look);
    cam.fov = THREE.MathUtils.lerp(cam.fov, fov, Math.min(1, dt * 3));
    cam.updateProjectionMatrix();
  }

  /** Pull the camera in front of static geometry between the pivot and desired position. */
  private collide(pivot: THREE.Vector3, dir: THREE.Vector3, dist: number): number {
    const ray = new RAPIER.Ray(pivot, dir);
    const hit = this.world.castRay(ray, dist, true, undefined, RAY_GROUPS);
    return hit ? Math.max(0.8, hit.timeOfImpact - 0.3) : dist;
  }

  /** Heading of the camera's view on XZ (for camera-relative movement). */
  get viewYaw(): number {
    return this.yaw;
  }
}
