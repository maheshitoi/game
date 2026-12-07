/**
 * Vehicle visuals built from the real car models in CarAssets (loadCarAssets() must have run):
 *  - supercar: Aurex Nightshade R  -> concept-car hero LOD with interior, clearcoat paint, transparent glass
 *  - racer:    Saints rival        -> concept-car traffic LOD
 *  - police:   HCPD Interceptor    -> saloon, black/white livery, light bar, push bar
 *  - taxi:     Harrow Point cab    -> saloon, yellow with a checker band and a roof sign
 *  - sedan / hatch / suv / pickup  -> civilian traffic, random solid or metallic paint
 * Geometry is shared between instances; paint, light and damage materials are per car.
 *
 * [car-realism] realism layer:
 *  - soft-body-style dents: impacts push nearby vertices inward (per-car geometry copy only once a car is
 *    damaged, capped, smooth falloff), loose bumper sag, cracked glass + shards, smashed corner lamps.
 *    Everything persists until repairDamage() (Car calls it when the physics is repaired).
 *  - night: fake volumetric headlight cones + road light pools (shared geometry/material), turn signals
 *    (setIndicator / setHazards), brake lights.
 *  - wet / dirty paint (setWetness / setDirt; by default wetness follows the weather via Car.setWorldState).
 *  - cockpit: rotating steering wheel and a driver's-eye camera (hero model only).
 */
import * as THREE from 'three';
import type { VehicleConfig } from '../../shared/vehicle/VehicleConfig';
import type { WheelState } from '../../shared/vehicle/VehiclePhysics';
import { carTemplate, makeBodyMaterial, Livery, PAINT_MAIN, PAINT_ACCENT, type CarModelId, type BodyMaterialUniforms, type CarTemplate } from './CarAssets';
import { makeCarUniforms, patchPaint, patchLamp, patchGlass, MAX_CRACKS, type CarSurfaceUniforms } from './CarShaders';
import { applyDent, sagBumper, dentSize, physicsToVisual, cornerHit, blinkOn, steeringWheelAngle, nextCarCamera, type Vec3 } from './DamageModel';
import { HeadlightBeams, beamUniforms } from './LightBeams';
import type { Particles } from '../fx/Particles';

export type CarStyle = 'supercar' | 'racer' | 'police' | 'taxi' | 'sedan' | 'hatch' | 'suv' | 'pickup';

/** Which model each style uses unless CarVisualOptions.model overrides it. */
export const STYLE_MODEL: Record<CarStyle, CarModelId> = {
  supercar: 'hero',
  racer: 'racer',
  police: 'sedan',
  taxi: 'sedan',
  sedan: 'sedan',
  hatch: 'hatch',
  suv: 'suv',
  pickup: 'pickup',
};

export interface CarVisualOptions {
  style: CarStyle;
  color: number;
  config: VehicleConfig;
  headlightSpot?: boolean;
  /** override the style's default model */
  model?: CarModelId;
}

/** [car-realism] world state shared by every car, set once per frame (Car.setWorldState). */
export const carWorld = {
  /** 0..1 artificial light (night / heavy weather) */
  lightsOn: 1,
  /** 0..1 rain wetness of the streets (default paint wetness) */
  wetness: 0,
  quality: 'medium' as 'low' | 'medium' | 'high',
  particles: null as Particles | null,
  camPos: new THREE.Vector3(),
  time: 0,
};

const sharedGeo = new Map<string, THREE.BufferGeometry>();
function cached(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = sharedGeo.get(key);
  if (!g) sharedGeo.set(key, (g = make()));
  return g;
}

/** taxi roof sign materials, shared by every taxi */
let taxiSignMats: [THREE.Material, THREE.Material] | null = null;

/** Suspension length when the car stands still on flat ground. */
function staticSuspension(c: VehicleConfig): number {
  const perWheel = (c.mass * 9.81) / 4;
  return Math.max(0.05, c.suspensionRest - perWheel / c.springStiffness);
}

/** a body mesh and the shared template geometry it started from */
interface BodyPart {
  mesh: THREE.Mesh;
  template: THREE.BufferGeometry;
  /** per-car copy once dented */
  own: THREE.BufferGeometry | null;
  box: THREE.Box3;
  glass: boolean;
}

interface PendingImpact {
  point: Vec3;
  dir: Vec3;
  strength: number;
}

const MAX_DENT = 0.22;
const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpE = new THREE.Euler(0, 0, 0, 'YXZ');
const FLIP_Y = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);

export class CarVisual {
  readonly root = new THREE.Group();
  readonly paint: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
  private accent: THREE.MeshStandardMaterial | null = null;
  private wheelPivots: THREE.Group[] = [];
  private wheelSpins: THREE.Group[] = [];
  private tailMat: THREE.MeshStandardMaterial | null = null;
  private headMat: THREE.MeshStandardMaterial | null = null;
  private bodyUniforms: BodyMaterialUniforms | null = null;
  private lightBarRed: THREE.MeshStandardMaterial | null = null;
  private lightBarBlue: THREE.MeshStandardMaterial | null = null;
  private flame: THREE.Mesh | null = null;
  private baseColor: THREE.Color;
  private baseRough: number;
  private ownMaterials: THREE.Material[] = [];
  /** visual offset so tyres of a different size than the physics wheel still touch the ground */
  private lift = 0;
  readonly spot: THREE.SpotLight | null = null;
  sirenOn = false;
  private sirenT = 0;

  // ---- [car-realism] state
  private readonly template: CarTemplate;
  private readonly config: VehicleConfig;
  private readonly body: THREE.Group;
  private readonly surf: CarSurfaceUniforms;
  private parts: BodyPart[] = [];
  private glassMat: THREE.Material | null = null;
  private crackedGlass: THREE.MeshStandardMaterial | null = null;
  private cracks = 0;
  private pending: PendingImpact | null = null;
  private dentCooldown = 0;
  private endDamage = [0, 0]; // front, rear (accumulated m/s)
  private sagged = [false, false];
  private isDamaged = false;
  /** lamp working flags: FL, FR, RL, RR */
  readonly lampsOk = [true, true, true, true];
  private indicator: -1 | 0 | 1 = 0;
  private hazards = false;
  private readonly blinkPhase = Math.random() * 0.7;
  private wetOverride: number | null = null;
  private dirt = 0;
  private beams: HeadlightBeams | null = null;
  private beamCone = false;
  private readonly groundY: number;
  private steering: THREE.Group | null = null;
  private steerAxis = new THREE.Vector3(0, 0, -1);
  private eye: THREE.Vector3 | null = null;
  private readonly isPlayerSpot: boolean;
  /** headlights: true/false to force, null = automatic (off once a driverless car has been parked a while) */
  headlights: boolean | null = null;
  private headBase = 1;
  /** set by Car: the car has been sitting driverless with its brakes held (kerbside parked) */
  parkedIdle = false;
  /** set by CameraRig each frame in cockpit view; consumed (and cleared) in update() so the eye follows the interpolated car */
  cockpitView: { camera: THREE.PerspectiveCamera; yaw: number; pitch: number; shake: number } | null = null;

  constructor(opts: CarVisualOptions) {
    const { style, config } = opts;
    const t = carTemplate(opts.model ?? STYLE_MODEL[style]);
    this.template = t;
    this.config = config;
    const masked = t.info.lights === 'mask';
    this.baseColor = new THREE.Color(opts.color);
    this.surf = makeCarUniforms(t.bounds, t.lampX);
    this.isPlayerSpot = !!opts.headlightSpot;

    // ride height: put the model's hubs where the physics wheels sit at rest. Models whose tyres are
    // smaller/larger than the physics wheel are lowered/lifted so the tyres still touch the ground.
    const hubY = t.wheels.reduce((s, w) => s + w.hub.y, 0) / t.wheels.length;
    const restHubY = config.wheelMountY - staticSuspension(config);
    this.lift = masked ? t.wheelRadius - config.wheelRadius : 0;
    const body = new THREE.Group();
    body.position.y = restHubY - hubY + this.lift;
    this.root.add(body);
    this.body = body;
    this.groundY = hubY - t.wheelRadius;

    let paint: THREE.MeshStandardMaterial | null = null;
    const lights = t.info.lights === 'mask' ? null : t.info.lights;
    for (const part of t.body) {
      let mat = part.material;
      if (masked && part.name === 'Body') {
        const m = this.own(makeBodyMaterial(part.material as THREE.MeshStandardMaterial, t, style === 'police' ? 'police' : null, this.surf));
        this.bodyUniforms = m.userData.uniforms;
        m.color.copy(this.baseColor);
        paint = m;
        this.tailMat = m; // tail lights are the mask's G channel, driven by the material's emissive
        mat = m;
      } else if (part.name === PAINT_MAIN) {
        paint = this.own((mat as THREE.MeshStandardMaterial).clone());
        paint.color.copy(this.baseColor);
        patchPaint(paint, this.surf);
        mat = paint;
      } else if (part.name === PAINT_ACCENT) {
        this.accent = this.own((mat as THREE.MeshStandardMaterial).clone());
        if (style === 'police') this.accent.color.setHex(0x0b0c0f);
        else if (style !== 'supercar' && Math.random() < 0.6) this.accent.color.copy(this.baseColor).multiplyScalar(0.92);
        patchPaint(this.accent, this.surf);
        mat = this.accent;
      } else if (lights && part.name === lights.tail) {
        this.tailMat = this.own((mat as THREE.MeshStandardMaterial).clone());
        patchLamp(this.tailMat, this.surf, 'lamp');
        mat = this.tailMat;
      } else if (lights && part.name === lights.head) {
        this.headMat = this.own((mat as THREE.MeshStandardMaterial).clone());
        this.headBase = this.headMat.emissiveIntensity;
        patchLamp(this.headMat, this.surf, 'lamp');
        mat = this.headMat;
      } else if (part.name === 'Signallight') {
        const sig = this.own((mat as THREE.MeshStandardMaterial).clone());
        patchLamp(sig, this.surf, 'signal');
        mat = sig;
      }
      const mesh = new THREE.Mesh(part.geometry, mat);
      const glass = part.name === 'Glass';
      mesh.castShadow = !glass;
      mesh.receiveShadow = !glass;
      if (glass) {
        mesh.renderOrder = 2;
        this.glassMat = mat;
      }
      body.add(mesh);
      part.geometry.computeBoundingBox();
      this.parts.push({ mesh, template: part.geometry, own: null, box: part.geometry.boundingBox!, glass });
    }
    if (!paint) throw new Error('car model has no paint material');
    this.paint = paint;
    if (style === 'police' || style === 'taxi') {
      paint.metalness = 0.12;
      paint.roughness = 0.3;
    } else if (style !== 'supercar') {
      // everyday cars: a mix of metallic flake and solid paint (the source paint is a full-metal candy coat)
      const metallic = Math.random() < 0.55;
      paint.metalness = metallic ? 0.5 : 0.06;
      paint.roughness = metallic ? 0.28 : 0.36;
      // [car-realism] everyday cars carry some road grime
      this.dirt = Math.random() * Math.random() * 0.55;
    }
    this.surf.carDirt.value = this.dirt;
    this.baseRough = paint.roughness;
    if (style === 'police') this.setColor(0xe9ecef);
    if (this.bodyUniforms) {
      if (style === 'police') this.bodyUniforms.livery.value.x = Livery.Police;
      if (style === 'taxi') {
        this.bodyUniforms.livery.value.x = Livery.Checker;
        this.bodyUniforms.liveryColor.value.setHex(0x111111);
      }
    }

    const roofY = restHubY + t.roofAboveHub + this.lift;
    const halfLen = t.length / 2;
    if (style === 'police') this.addPoliceKit(roofY, halfLen, restHubY + this.lift, t.roofZ);
    if (style === 'taxi') this.addTaxiSign(roofY, t.roofZ);
    if (style === 'supercar') {
      const flameGeo = cached('flame', () => new THREE.ConeGeometry(0.09, 0.8, 8).rotateX(-Math.PI / 2).translate(0, 0, -0.4));
      this.flame = new THREE.Mesh(flameGeo, this.own(new THREE.MeshBasicMaterial({ color: 0x66aaff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false })));
      this.flame.position.set(0, restHubY - 0.05, -halfLen - 0.02);
      this.flame.visible = false;
      this.root.add(this.flame);
    }

    if (opts.headlightSpot) {
      const spot = new THREE.SpotLight(0xf2f5ff, 70, 75, 0.5, 0.45, 1.4);
      spot.position.set(0, restHubY + 0.35, halfLen - 0.1);
      spot.target.position.set(0, -1.2, 16);
      this.root.add(spot, spot.target);
      (this as { spot: THREE.SpotLight | null }).spot = spot;
    }

    // [car-realism] steering wheel + driver's eye (models with an interior)
    if (t.steering) {
      const sw = new THREE.Group();
      sw.position.copy(t.steering.pivot);
      for (const p of t.steering.parts) {
        const m = new THREE.Mesh(p.geometry, p.material);
        m.castShadow = false;
        sw.add(m);
      }
      body.add(sw);
      this.steering = sw;
      this.steerAxis.copy(t.steering.axis);
    }
    if (t.eye) this.eye = t.eye.clone().add(body.position);

    // wheels: x/z from the model so they sit in the arches, y from the suspension each frame
    for (const w of t.wheels) {
      const pivot = new THREE.Group();
      const spin = new THREE.Group();
      pivot.position.set(w.hub.x, restHubY + this.lift, w.hub.z);
      for (const p of w.parts) {
        const m = new THREE.Mesh(p.geometry, p.material);
        m.castShadow = true;
        spin.add(m);
      }
      pivot.add(spin);
      this.root.add(pivot);
      this.wheelPivots.push(pivot);
      this.wheelSpins.push(spin);
    }
  }

  private own<T extends THREE.Material>(m: T): T {
    this.ownMaterials.push(m);
    return m;
  }

  private addTaxiSign(roofY: number, roofZ: number): void {
    if (!taxiSignMats) {
      taxiSignMats = [
        new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.6 }),
        new THREE.MeshStandardMaterial({ color: 0xfff1c2, emissive: 0xffc93a, emissiveIntensity: 1.4, roughness: 0.4 }),
      ];
    }
    const base = new THREE.Mesh(cached('taxi-base', () => new THREE.BoxGeometry(0.6, 0.04, 0.26)), taxiSignMats[0]);
    const sign = new THREE.Mesh(cached('taxi-sign', () => new THREE.BoxGeometry(0.52, 0.15, 0.17)), taxiSignMats[1]);
    base.position.set(0, roofY + 0.005, roofZ);
    sign.position.set(0, roofY + 0.095, roofZ);
    this.root.add(base, sign);
  }

  private addPoliceKit(roofY: number, halfLen: number, hubY: number, roofZ: number): void {
    const housing = this.own(new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.5, metalness: 0.4 }));
    this.lightBarRed = this.own(new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff1010, emissiveIntensity: 0, roughness: 0.3 }));
    this.lightBarBlue = this.own(new THREE.MeshStandardMaterial({ color: 0x000822, emissive: 0x1a40ff, emissiveIntensity: 0, roughness: 0.3 }));
    const base = new THREE.Mesh(cached('lb-base', () => new THREE.BoxGeometry(1.25, 0.06, 0.3)), housing);
    base.position.set(0, roofY - 0.005, roofZ);
    const lensGeo = cached('lb-lens', () => new THREE.BoxGeometry(0.56, 0.1, 0.26));
    const red = new THREE.Mesh(lensGeo, this.lightBarRed);
    const blue = new THREE.Mesh(lensGeo, this.lightBarBlue);
    red.position.set(0.31, roofY + 0.075, roofZ);
    blue.position.set(-0.31, roofY + 0.075, roofZ);
    const bar = new THREE.Mesh(cached('pushbar', () => {
      const g = new THREE.BoxGeometry(1.1, 0.32, 0.08);
      const g2 = new THREE.BoxGeometry(0.08, 0.3, 0.3).translate(-0.4, 0, -0.15);
      const g3 = new THREE.BoxGeometry(0.08, 0.3, 0.3).translate(0.4, 0, -0.15);
      return mergeSimple([g, g2, g3]);
    }), housing);
    bar.position.set(0, hubY + 0.05, halfLen + 0.04);
    this.root.add(base, red, blue, bar);
  }

  setColor(hex: number): void {
    this.baseColor.setHex(hex);
    this.paint.color.setHex(hex);
  }

  // ------------------------------------------------------------------ [car-realism] public API

  /** Turn signal: -1 = left, 0 = off, 1 = right (traffic calls this at intersections). */
  setIndicator(dir: -1 | 0 | 1): void {
    this.indicator = dir;
  }

  /** Hazard lights (both signals). */
  setHazards(on: boolean): void {
    this.hazards = on;
  }

  /** Paint wetness 0..1; null = follow the weather (default). */
  setWetness(w: number | null): void {
    this.wetOverride = w === null ? null : Math.max(0, Math.min(1, w));
  }

  /** Road grime 0..1. */
  setDirt(d: number): void {
    this.dirt = Math.max(0, Math.min(1, d));
    this.surf.carDirt.value = this.dirt;
  }

  get dirtLevel(): number {
    return this.dirt;
  }

  /** true once the body has dents, cracks or smashed lamps */
  get damaged(): boolean {
    return this.isDamaged;
  }

  /** true when this model has an interior (cockpit camera available) */
  get hasCockpit(): boolean {
    return !!this.eye;
  }

  /** Next car camera mode for the C / R3 cycle (chase -> hood -> cockpit when available). */
  nextCamera(mode: string): 'car' | 'hood' | 'cockpit' {
    return nextCarCamera(mode, this.hasCockpit);
  }

  /** Driver's eye in world space (uses the current interpolated root transform). */
  cockpitEye(outPos: THREE.Vector3, outQuat: THREE.Quaternion): boolean {
    if (!this.eye) return false;
    outPos.copy(this.eye).applyQuaternion(this.root.quaternion).add(this.root.position);
    outQuat.copy(this.root.quaternion).multiply(FLIP_Y);
    return true;
  }

  /**
   * Record an impact (physics-local contact point + direction toward it, collider half extents).
   * Deformation runs in update() (at most one dent per ~0.1 s per car; the strongest hit wins).
   */
  addImpact(point: Vec3, dir: Vec3, strength: number): void {
    if (strength < 4.2) return;
    if (dir.y < -0.65) return; // landing on the wheels / suspension bottoming out, not a crash
    if (!this.pending || strength > this.pending.strength) this.pending = { point: { ...point }, dir: { ...dir }, strength };
  }

  /** Undo every dent, crack and smashed lamp (garage repair / respawn). */
  repairDamage(): void {
    for (const p of this.parts) {
      if (!p.own) continue;
      p.mesh.geometry = p.template;
      p.own.dispose();
      p.own = null;
    }
    if (this.glassMat) for (const p of this.parts) if (p.glass) p.mesh.material = this.glassMat;
    for (const c of this.surf.carCracks.value) c.set(0, 0, 0, 0);
    this.cracks = 0;
    this.lampsOk.fill(true);
    this.surf.carLamps.value.set(1, 1, 1, 1);
    this.endDamage = [0, 0];
    this.sagged = [false, false];
    this.pending = null;
    this.isDamaged = false;
    if (this.spot) this.spot.color.setHex(0xf2f5ff);
  }

  private processImpact(imp: PendingImpact): void {
    const t = this.template;
    const h = this.config.halfExtents;
    // physics-local point -> model frame (body group coordinates)
    const hit = physicsToVisual(imp.point, h, t.bounds);
    const push = { x: -imp.dir.x, y: -imp.dir.y * 0.4, z: -imp.dir.z };
    const pl = Math.hypot(push.x, push.y, push.z) || 1;
    push.x /= pl;
    push.y /= pl;
    push.z /= pl;
    const { radius, depth } = dentSize(imp.strength);
    // [perf] Low quality: AI cars far from the camera skip the vertex work (and the per-car geometry copy);
    // lamps and glass below still break, so a car driven up to later still shows the crash
    const cheap = carWorld.quality === 'low' && !this.isPlayerSpot && this.root.position.distanceTo(carWorld.camPos) > 45;
    for (const p of cheap ? [] : this.parts) {
      if (p.box.distanceToPoint(tmpV.set(hit.x, hit.y, hit.z)) > radius) continue;
      const g = this.ownGeometry(p);
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      const nor = g.getAttribute('normal') as THREE.BufferAttribute;
      const moved = applyDent(pos.array as Float32Array, p.template.getAttribute('position').array as Float32Array, { hit, push, radius, depth, maxDent: MAX_DENT }, nor.array as Float32Array);
      if (moved) {
        pos.needsUpdate = true;
        nor.needsUpdate = true;
      }
    }
    this.isDamaged = true;

    // loose bumper once one end has taken a beating
    const end = imp.point.z > h.z * 0.5 ? 0 : imp.point.z < -h.z * 0.5 ? 1 : -1;
    if (end >= 0) {
      this.endDamage[end] += imp.strength;
      if (!cheap && !this.sagged[end] && this.endDamage[end] > 26) {
        this.sagged[end] = true;
        const side = imp.point.x > 0.2 ? 1 : imp.point.x < -0.2 ? -1 : 0;
        for (const p of this.parts) {
          if (p.glass) continue;
          const g = this.ownGeometry(p);
          const pos = g.getAttribute('position') as THREE.BufferAttribute;
          sagBumper(pos.array as Float32Array, p.template.getAttribute('position').array as Float32Array, t.bounds, end === 0 ? 1 : -1, side, 0.11, MAX_DENT);
          pos.needsUpdate = true;
        }
      }
    }

    // smashed corner lamp
    const corner = cornerHit(imp.point, h.z, imp.strength);
    if (corner >= 0 && this.lampsOk[corner]) {
      this.lampsOk[corner] = false;
      const l = this.lampsOk;
      this.surf.carLamps.value.set(+l[0], +l[1], +l[2], +l[3]);
      const lamp = corner < 2 ? t.lamps.head : t.lamps.tail;
      this.shards(lamp.x * (corner % 2 === 0 ? 1 : -1), lamp.y, lamp.z, 10, imp.dir);
      if (this.spot) this.spot.color.setHex(0xf2f5ff).multiplyScalar((+l[0] + +l[1]) / 2);
    }

    // cracked glass near the hit
    if (imp.strength >= 6.5 && this.cracks < MAX_CRACKS) {
      const gp = this.parts.find((p) => p.glass);
      if (gp && gp.box.distanceToPoint(tmpV.set(hit.x, hit.y, hit.z)) < 0.7) {
        const src = gp.template.getAttribute('position');
        let best = Infinity;
        let bi = -1;
        for (let i = 0; i < src.count; i++) {
          const d = (src.getX(i) - hit.x) ** 2 + (src.getY(i) - hit.y) ** 2 + (src.getZ(i) - hit.z) ** 2;
          if (d < best) {
            best = d;
            bi = i;
          }
        }
        if (bi >= 0 && best < 0.8 * 0.8) {
          const c = this.surf.carCracks.value[this.cracks++];
          c.set(src.getX(bi), src.getY(bi), src.getZ(bi), Math.min(0.75, 0.3 + (imp.strength - 6) * 0.04));
          this.useCrackedGlass();
          this.shards(c.x, c.y, c.z, imp.strength > 11 ? 26 : 12, imp.dir);
        }
      }
    }
  }

  private ownGeometry(p: BodyPart): THREE.BufferGeometry {
    if (!p.own) {
      p.own = p.template.clone();
      p.mesh.geometry = p.own;
    }
    return p.own;
  }

  private useCrackedGlass(): void {
    if (!this.crackedGlass && this.glassMat) {
      this.crackedGlass = this.own((this.glassMat as THREE.MeshStandardMaterial).clone());
      patchGlass(this.crackedGlass, this.surf);
    }
    if (this.crackedGlass) for (const p of this.parts) if (p.glass) p.mesh.material = this.crackedGlass;
  }

  /** glass shards from a model-frame point, thrown away from the car */
  private shards(x: number, y: number, z: number, n: number, dir: Vec3): void {
    const fx = carWorld.particles;
    if (!fx) return;
    if (carWorld.quality === 'low') n = Math.ceil(n * 0.5);
    tmpV.set(x, y, z).add(this.body.position).applyQuaternion(this.root.quaternion).add(this.root.position);
    const d = new THREE.Vector3(dir.x, 0, dir.z).applyQuaternion(this.root.quaternion);
    fx.burstGlass(tmpV.x, tmpV.y, tmpV.z, n, d.x * 0.6, d.z * 0.6);
  }

  // ------------------------------------------------------------------ per-frame

  /** Update wheels, lights and effects. Transform of root is set by the owner. */
  update(dt: number, wheels: WheelState[], braking: boolean, healthFrac: number, nitroActive: boolean, reversing: boolean): void {
    wheels.forEach((w, i) => {
      const pivot = this.wheelPivots[i];
      if (!pivot) return;
      pivot.position.y = w.local.y - w.suspensionLength + this.lift;
      pivot.rotation.y = -w.steer; // steer right (+) turns toward -X
      this.wheelSpins[i].rotation.x = w.spin;
    });
    if (this.tailMat) {
      // running tail lights follow the street lights (env.lightsOn): faint by day, full at night / in heavy rain
      const running = 0.35 + 1.85 * carWorld.lightsOn;
      this.tailMat.emissiveIntensity = braking ? 9 : reversing ? 5 : this.parkedIdle && this.headlights === null ? 0 : running;
      this.tailMat.emissive.setHex(reversing && !braking ? 0xffffff : 0xb30000);
    }
    // damage darkens and dulls the paint (dents carry most of the look now)
    const dmg = 1 - Math.max(0, Math.min(1, healthFrac));
    this.paint.color.copy(this.baseColor).lerp(DARK, dmg * 0.4);
    this.paint.roughness = this.baseRough + dmg * 0.4;
    const lightsOn = healthFrac > 0 && (this.headlights ?? !this.parkedIdle);
    // daytime running lights by day, full dipped beams once env.lightsOn rises (dusk, night, storms)
    const headK = 0.22 + 0.78 * carWorld.lightsOn;
    if (this.headMat) this.headMat.emissiveIntensity = lightsOn ? this.headBase * headK : 0;
    if (this.bodyUniforms) this.bodyUniforms.headIntensity.value = lightsOn ? 3 * headK : 0;
    if (this.flame) {
      this.flame.visible = nitroActive;
      if (nitroActive) this.flame.scale.set(1, 1, 0.7 + Math.random() * 0.6);
    }
    if (this.lightBarRed && this.lightBarBlue) {
      this.sirenT += dt;
      const phase = Math.floor(this.sirenT * 6) % 2 === 0;
      const strobe = Math.floor(this.sirenT * 24) % 3 !== 0 ? 1 : 0.35;
      this.lightBarRed.emissiveIntensity = this.sirenOn && phase ? 6 * strobe : 0;
      this.lightBarBlue.emissiveIntensity = this.sirenOn && !phase ? 7 * strobe : 0;
    }

    // [car-realism] dents (queued from the physics step)
    this.dentCooldown -= dt;
    if (this.pending && this.dentCooldown <= 0) {
      const imp = this.pending;
      this.pending = null;
      this.dentCooldown = 0.1;
      this.processImpact(imp);
    }

    // turn signals
    const on = blinkOn(carWorld.time, this.blinkPhase);
    const sig = this.surf.carSignal.value;
    sig.set((this.hazards || this.indicator === -1) && on ? 1 : 0, (this.hazards || this.indicator === 1) && on ? 1 : 0);

    // wet / dirty paint
    this.surf.carWet.value = this.wetOverride ?? carWorld.wetness;

    // steering wheel
    if (this.steering) {
      const steer = wheels.length >= 2 ? (wheels[0].steer + wheels[1].steer) / 2 : 0;
      this.steering.quaternion.setFromAxisAngle(this.steerAxis, -steeringWheelAngle(steer, this.config.maxSteer));
    }

    this.updateBeams(lightsOn);

    // cockpit camera: placed here, after the owner has set this frame's interpolated transform
    const view = this.cockpitView;
    if (view && this.cockpitEye(view.camera.position, view.camera.quaternion)) {
      tmpE.set(view.pitch, view.yaw, 0);
      view.camera.quaternion.multiply(tmpQ.setFromEuler(tmpE));
      if (view.shake > 0) {
        view.camera.position.x += (Math.random() - 0.5) * view.shake * 0.02;
        view.camera.position.y += (Math.random() - 0.5) * view.shake * 0.02;
      }
      view.camera.updateMatrixWorld();
    }
    this.cockpitView = null;
  }

  /** night headlight cones + road pools (nearby cars only, gated by quality) */
  private updateBeams(lightsOn: boolean): void {
    const night = carWorld.lightsOn;
    const q = carWorld.quality;
    const dist = this.root.position.distanceTo(carWorld.camPos);
    const range = q === 'low' ? 55 : q === 'medium' ? 85 : 120;
    // player car: the real spotlight already lights the road, so cones only (none on Low, none from inside)
    const wantCone = this.isPlayerSpot ? q !== 'low' && dist > 3.2 : q !== 'low';
    const show = night > 0.05 && lightsOn && dist < range && (!this.isPlayerSpot || wantCone);
    if (!show) {
      if (this.beams) this.beams.set(false, false);
      return;
    }
    if (!this.beams || this.beamCone !== wantCone) {
      this.beams?.dispose();
      this.beamCone = wantCone;
      // the player's road pool comes from its real spotlight, so its beams are cones only
      this.beams = new HeadlightBeams(this.body, this.template.lamps.head, this.groundY, wantCone, !this.isPlayerSpot);
    }
    this.beams.set(this.lampsOk[0], this.lampsOk[1]);
  }

  dispose(): void {
    for (const m of this.ownMaterials) m.dispose();
    for (const p of this.parts) p.own?.dispose();
    this.beams?.dispose();
  }
}

/** [car-realism] once-per-frame shared state (called through Car.setWorldState). */
export function setCarWorld(lightsOn: number, wetness: number, quality: 'low' | 'medium' | 'high', particles: Particles | null, camPos: THREE.Vector3, dt: number): void {
  carWorld.lightsOn = lightsOn;
  carWorld.wetness = wetness;
  carWorld.quality = quality;
  carWorld.particles = particles;
  carWorld.camPos.copy(camPos);
  carWorld.time += dt;
  beamUniforms.uIntensity.value = Math.min(1, Math.max(0, (lightsOn - 0.05) / 0.6));
}

const DARK = new THREE.Color(0x1a1a1a);

function mergeSimple(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  for (const g of geos) {
    const ng = g.index ? g.toNonIndexed() : g;
    pos.push(...(ng.getAttribute('position').array as Float32Array));
    nor.push(...(ng.getAttribute('normal').array as Float32Array));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}
