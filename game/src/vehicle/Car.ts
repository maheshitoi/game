/**
 * Game-side vehicle entity: VehiclePhysics + CarVisual + render interpolation.
 */
import * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { VehiclePhysics, type VehicleInput, NEUTRAL_INPUT } from '../../shared/vehicle/VehiclePhysics';
import type { VehicleConfig } from '../../shared/vehicle/VehicleConfig';
import type { V3 } from '../../shared/math';
import { CarVisual, setCarWorld, carWorld, type CarStyle } from './CarVisual';
import type { Particles } from '../fx/Particles';

export type CarRole = 'player' | 'traffic' | 'police' | 'roadblock';

let nextId = 1;

export class Car {
  readonly id = nextId++;
  readonly physics: VehiclePhysics;
  readonly visual: CarVisual;
  input: VehicleInput = { ...NEUTRAL_INPUT };
  private prevPos = new THREE.Vector3();
  private prevQuat = new THREE.Quaternion();
  private curPos = new THREE.Vector3();
  private curQuat = new THREE.Quaternion();

  constructor(
    world: RAPIER_NS.World,
    readonly scene: THREE.Scene,
    config: VehicleConfig,
    readonly style: CarStyle,
    color: number,
    public role: CarRole,
    position: V3,
    yaw: number,
    headlightSpot = false,
  ) {
    this.physics = new VehiclePhysics(world, config, position, yaw);
    this.visual = new CarVisual({ style, color, config, headlightSpot });
    scene.add(this.visual.root);
    // [car-realism] visual damage listens to impacts without consuming them (takeImpacts stays with the game/AI)
    this.physics.onImpact = (e) => {
      if (e.point && e.dir) this.visual.addImpact(e.point, e.dir, e.strength);
    };
    this.snapshotTransform();
    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);
  }

  get position(): V3 {
    return this.physics.position;
  }

  /** Call before each fixed physics step. */
  preStep(dt: number): void {
    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);
    this.physics.step(this.input, dt);
  }

  /** Call after each fixed physics step. */
  postStep(): void {
    this.snapshotTransform();
  }

  /** Call once per rendered frame with the interpolation alpha. */
  render(dt: number, alpha: number): void {
    this.visual.root.position.lerpVectors(this.prevPos, this.curPos, alpha);
    this.visual.root.quaternion.slerpQuaternions(this.prevQuat, this.curQuat, alpha);
    const p = this.physics;
    const braking = (p.gear > 0 && this.input.brake > 0.1 && p.forwardSpeed > 0.5) || this.input.handbrake;
    // [car-realism] driverless + brakes held + still for 10 s = parked: headlights off (auto mode)
    const i = this.input;
    const holding = i.noReverse && i.brake >= 1 && i.throttle === 0 && i.steer === 0 && p.speed < 0.3;
    this.holdTime = holding ? this.holdTime + dt : 0;
    this.visual.parkedIdle = this.role !== 'player' && this.holdTime > 10;
    // [car-realism] any physics repair (garage, respawn, mission restart) also restores the body
    if (this.visual.damaged && p.health >= p.config.maxHealth) this.visual.repairDamage();
    if (this.role === 'player') {
      // road grime builds up with distance (~25 km to filthy); rain slowly rinses it; a garage repair is a wash
      const wash = p.health >= p.config.maxHealth && this.lastHealth < p.config.maxHealth;
      this.visual.setDirt(wash ? 0 : this.visual.dirtLevel + (p.speed * dt) / 25000 - this.visual.dirtLevel * 0.0005 * dt * (1 + 4 * carWorld.wetness));
      this.lastHealth = p.health;
    }
    this.visual.update(dt, p.wheels, braking, p.health / p.config.maxHealth, p.nitroActive, p.gear === -1);
  }

  private lastHealth = Infinity;
  private holdTime = 0;

  /**
   * [car-realism] Once per frame, before cars render: night light level, street wetness, quality profile,
   * particle system (glass shards) and the camera position (beam culling) shared by every car.
   */
  static setWorldState(lightsOn: number, wetness: number, quality: 'low' | 'medium' | 'high', particles: Particles | null, camPos: THREE.Vector3, dt: number): void {
    setCarWorld(lightsOn, wetness, quality, particles, camPos, dt);
  }

  teleport(position: V3, yaw: number): void {
    this.physics.reset(position, yaw);
    this.snapshotTransform();
    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);
  }

  private snapshotTransform(): void {
    const t = this.physics.body.translation();
    const r = this.physics.body.rotation();
    this.curPos.set(t.x, t.y, t.z);
    this.curQuat.set(r.x, r.y, r.z, r.w);
  }

  dispose(): void {
    this.scene.remove(this.visual.root);
    this.visual.dispose();
    this.physics.dispose();
  }
}
