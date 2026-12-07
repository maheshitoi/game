/**
 * Combat visual effects, all pooled and drawn with a fixed number of draw calls:
 *  - tracers: one InstancedMesh of thin additive cylinders (fade via instance colour)
 *  - muzzle flashes: a few additive sprites
 *  - bullet holes: one InstancedMesh ring buffer on static geometry (size per quality)
 *  - impact sparks / dust: reuses fx/Particles
 * No point lights are added (a new light would recompile every material and cost fill rate on the iGPU).
 */
import * as THREE from 'three';
import type { Particles } from '../fx/Particles';
import type { V3 } from '../../shared/math';

const MAX_TRACERS = 24;
const FLASHES = 4;

interface Tracer {
  life: number;
  max: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _c = new THREE.Color();
const _st = new THREE.Vector3();
const _mid = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);

export class CombatFx {
  private tracerMesh: THREE.InstancedMesh;
  private tracers: Tracer[] = [];
  private flashes: { sprite: THREE.Sprite; life: number }[] = [];
  private holes: THREE.InstancedMesh;
  private holeNext = 0;
  private holeCount = 0;
  private flashMat: THREE.SpriteMaterial;

  constructor(private scene: THREE.Scene, private particles: Particles, decalCapacity: number) {
    // tracers
    const tg = new THREE.CylinderGeometry(0.009, 0.009, 1, 4, 1, true);
    tg.rotateX(Math.PI / 2); // along +Z, length 1 centred on origin
    const tm = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    this.tracerMesh = new THREE.InstancedMesh(tg, tm, MAX_TRACERS);
    this.tracerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tracerMesh.frustumCulled = false;
    this.tracerMesh.count = 0;
    this.tracerMesh.setColorAt(0, new THREE.Color(0, 0, 0));
    for (let i = 0; i < MAX_TRACERS; i++) this.tracers.push({ life: 0, max: 1, from: new THREE.Vector3(), to: new THREE.Vector3() });
    scene.add(this.tracerMesh);

    // muzzle flashes
    this.flashMat = new THREE.SpriteMaterial({ map: makeFlashTexture(), color: 0xffd8a0, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
    for (let i = 0; i < FLASHES; i++) {
      const sprite = new THREE.Sprite(this.flashMat);
      sprite.visible = false;
      sprite.scale.setScalar(0.45);
      scene.add(sprite);
      this.flashes.push({ sprite, life: 0 });
    }

    // bullet holes
    const hg = new THREE.PlaneGeometry(0.13, 0.13);
    const hm = new THREE.MeshBasicMaterial({
      map: makeHoleTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    this.holes = new THREE.InstancedMesh(hg, hm, Math.max(1, decalCapacity));
    this.holes.count = 0;
    this.holes.frustumCulled = false;
    scene.add(this.holes);
  }

  /** A tracer from `a` to `b`. Fast rounds: short life. */
  tracer(a: V3, b: V3, police = false): void {
    let t = this.tracers.find((x) => x.life <= 0);
    if (!t) t = this.tracers.reduce((m, x) => (x.life < m.life ? x : m));
    t.from.set(a.x, a.y, a.z);
    t.to.set(b.x, b.y, b.z);
    t.max = t.life = police ? 0.09 : 0.06;
    (t as Tracer & { police?: boolean }).police = police;
  }

  muzzleFlash(p: V3, size = 0.45): void {
    let f = this.flashes.find((x) => x.life <= 0);
    if (!f) f = this.flashes[0];
    f.life = 0.05;
    f.sprite.visible = true;
    f.sprite.position.set(p.x, p.y, p.z);
    f.sprite.scale.setScalar(size * (0.8 + Math.random() * 0.4));
    f.sprite.material.rotation = Math.random() * Math.PI;
  }

  /** Sparks + dust at a world hit; `decal` places a bullet hole facing `normal`. */
  impact(p: V3, normal: V3 | null, metal: boolean, decal: boolean): void {
    const n = normal ?? { x: 0, y: 1, z: 0 };
    const sparks = metal ? 6 : 3;
    for (let i = 0; i < sparks; i++) {
      this.particles.sparks.emit(p.x + n.x * 0.05, p.y + n.y * 0.05, p.z + n.z * 0.05,
        n.x * 3 + (Math.random() - 0.5) * 5, n.y * 3 + Math.random() * 3, n.z * 3 + (Math.random() - 0.5) * 5, 0.18 + Math.random() * 0.2, 0.16);
    }
    if (!metal) this.particles.smoke.emit(p.x + n.x * 0.1, p.y + n.y * 0.1, p.z + n.z * 0.1, n.x * 0.8, 0.4 + n.y * 0.5, n.z * 0.8, 0.5, 0.35, 0.9);
    if (decal && normal && this.holes.instanceMatrix.count > 0) {
      _d.set(normal.x, normal.y, normal.z).normalize();
      _q.setFromUnitVectors(Z, _d);
      // random spin so holes don't all look identical
      _q.multiply(new THREE.Quaternion().setFromAxisAngle(Z, Math.random() * Math.PI * 2));
      _p.set(p.x + _d.x * 0.01, p.y + _d.y * 0.01, p.z + _d.z * 0.01);
      _s.setScalar(0.8 + Math.random() * 0.5);
      _m.compose(_p, _q, _s);
      const cap = this.holes.instanceMatrix.count;
      this.holes.setMatrixAt(this.holeNext, _m);
      this.holeNext = (this.holeNext + 1) % cap;
      this.holeCount = Math.min(cap, this.holeCount + 1);
      this.holes.count = this.holeCount;
      this.holes.instanceMatrix.needsUpdate = true;
    }
  }

  /** Soft non-gore hit puff on a person (fabric dust) */
  personHit(p: V3): void {
    for (let i = 0; i < 3; i++) this.particles.smoke.emit(p.x, p.y, p.z, (Math.random() - 0.5) * 1.2, 0.5 + Math.random() * 0.6, (Math.random() - 0.5) * 1.2, 0.45, 0.25, 0.8);
  }

  update(dt: number): void {
    let n = 0;
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.life -= dt;
      if (t.life <= 0) continue;
      const k = t.life / t.max;
      _d.subVectors(t.to, t.from);
      const len = _d.length();
      if (len < 0.01) continue;
      // tracer streak travels toward the target over its life
      const head = 1 - k * 0.6;
      const seg = Math.min(len, 6 + len * 0.25);
      const end = _p.copy(t.from).addScaledVector(_d, head);
      const start = _st.copy(end).addScaledVector(_d, -seg / len);
      if (start.distanceTo(t.from) > end.distanceTo(t.from)) start.copy(t.from);
      const mid = _mid.addVectors(start, end).multiplyScalar(0.5);
      _q.setFromUnitVectors(Z, _d.normalize());
      _s.set(1, 1, start.distanceTo(end));
      _m.compose(mid, _q, _s);
      this.tracerMesh.setMatrixAt(n, _m);
      const police = (t as Tracer & { police?: boolean }).police;
      _c.setRGB(police ? 0.9 * k : 1.0 * k, police ? 0.45 * k : 0.72 * k, police ? 0.3 * k : 0.35 * k);
      this.tracerMesh.setColorAt(n, _c);
      n++;
    }
    this.tracerMesh.count = n;
    if (n) {
      this.tracerMesh.instanceMatrix.needsUpdate = true;
      if (this.tracerMesh.instanceColor) this.tracerMesh.instanceColor.needsUpdate = true;
    }
    for (const f of this.flashes) {
      if (f.life <= 0) continue;
      f.life -= dt;
      if (f.life <= 0) f.sprite.visible = false;
    }
  }

  /** Remove bullet holes (new session). */
  clear(): void {
    this.holes.count = this.holeCount = this.holeNext = 0;
    for (const t of this.tracers) t.life = 0;
  }

  dispose(): void {
    this.scene.remove(this.tracerMesh, this.holes, ...this.flashes.map((f) => f.sprite));
  }
}


function makeFlashTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,240,1)');
  grad.addColorStop(0.25, 'rgba(255,210,120,0.9)');
  grad.addColorStop(1, 'rgba(255,120,20,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  // star spikes
  g.globalCompositeOperation = 'lighter';
  g.strokeStyle = 'rgba(255,230,170,0.8)';
  g.lineWidth = 3;
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    g.beginPath();
    g.moveTo(32, 32);
    g.lineTo(32 + Math.cos(a) * 30, 32 + Math.sin(a) * 30);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeHoleTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(8,8,8,1)');
  grad.addColorStop(0.3, 'rgba(20,20,20,0.95)');
  grad.addColorStop(0.55, 'rgba(60,58,55,0.55)');
  grad.addColorStop(1, 'rgba(60,58,55,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
