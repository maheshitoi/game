/**
 * Pooled particle systems on THREE.Points: tyre smoke, damage smoke, sparks, fire.
 * One draw call per system; the pool size comes from the graphics profile.
 */
import * as THREE from 'three';
import { makeParticleTexture } from '../world/Textures';

interface Particle {
  life: number;
  maxLife: number;
  vx: number;
  vy: number;
  vz: number;
  grow: number;
}

class ParticleSystem {
  readonly points: THREE.Points;
  private positions: Float32Array;
  private colors: Float32Array;
  private sizes: Float32Array;
  private alphas: Float32Array;
  private parts: Particle[] = [];
  private next = 0;

  constructor(scene: THREE.Scene, private capacity: number, private baseColor: THREE.Color, additive: boolean, private gravity: number) {
    const geo = new THREE.BufferGeometry();
    this.positions = new Float32Array(capacity * 3).fill(-9999);
    this.colors = new Float32Array(capacity * 3);
    this.sizes = new Float32Array(capacity);
    this.alphas = new Float32Array(capacity);
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('size', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: makeParticleTexture() } },
      vertexShader: `attribute float size; attribute float alpha; varying vec3 vColor; varying float vAlpha;
        void main(){ vColor = color; vAlpha = alpha; vec4 mv = modelViewMatrix * vec4(position,1.0);
        gl_PointSize = size * (600.0 / -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; varying vec3 vColor; varying float vAlpha;
        void main(){ vec4 t = texture2D(map, gl_PointCoord); float a = t.a * vAlpha; if (a < 0.01) discard; gl_FragColor = vec4(vColor * t.rgb, a); }`,
      transparent: true,
      depthWrite: false,
      vertexColors: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    for (let i = 0; i < capacity; i++) this.parts.push({ life: 0, maxLife: 1, vx: 0, vy: 0, vz: 0, grow: 0 });
    scene.add(this.points);
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, grow = 0): void {
    const i = this.next;
    this.next = (this.next + 1) % this.capacity;
    const p = this.parts[i];
    p.life = p.maxLife = life;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.grow = grow;
    this.positions[i * 3] = x;
    this.positions[i * 3 + 1] = y;
    this.positions[i * 3 + 2] = z;
    this.sizes[i] = size;
  }

  update(dt: number): void {
    for (let i = 0; i < this.capacity; i++) {
      const p = this.parts[i];
      if (p.life <= 0) {
        this.sizes[i] = 0;
        this.alphas[i] = 0;
        continue;
      }
      p.life -= dt;
      p.vy += this.gravity * dt;
      this.positions[i * 3] += p.vx * dt;
      this.positions[i * 3 + 1] += p.vy * dt;
      this.positions[i * 3 + 2] += p.vz * dt;
      this.sizes[i] += p.grow * dt;
      const k = Math.max(0, p.life / p.maxLife);
      this.alphas[i] = k * 0.8;
      this.colors[i * 3] = this.baseColor.r;
      this.colors[i * 3 + 1] = this.baseColor.g;
      this.colors[i * 3 + 2] = this.baseColor.b;
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
    g.attributes.size.needsUpdate = true;
    g.attributes.alpha.needsUpdate = true;
  }
}

export class Particles {
  readonly smoke: ParticleSystem;
  readonly darkSmoke: ParticleSystem;
  readonly sparks: ParticleSystem;
  readonly fire: ParticleSystem;
  /** [car-realism] shattered glass: small bright shards that fall fast */
  readonly glass: ParticleSystem;

  constructor(scene: THREE.Scene, budget: number) {
    this.smoke = new ParticleSystem(scene, Math.floor(budget * 0.5), new THREE.Color(0.75, 0.75, 0.8), false, 0.6);
    this.darkSmoke = new ParticleSystem(scene, Math.floor(budget * 0.25), new THREE.Color(0.2, 0.2, 0.22), false, 1.2);
    this.sparks = new ParticleSystem(scene, Math.floor(budget * 0.15) + 20, new THREE.Color(1, 0.75, 0.3), true, -14);
    this.fire = new ParticleSystem(scene, Math.floor(budget * 0.1) + 20, new THREE.Color(1, 0.45, 0.1), true, 2);
    this.glass = new ParticleSystem(scene, Math.floor(budget * 0.12) + 24, new THREE.Color(0.8, 0.9, 1), true, -11);
  }

  update(dt: number): void {
    this.smoke.update(dt);
    this.darkSmoke.update(dt);
    this.sparks.update(dt);
    this.fire.update(dt);
    this.glass.update(dt);
  }

  /** [car-realism] glass shards bursting out of a broken window/lamp, thrown along (dx, dz). */
  burstGlass(x: number, y: number, z: number, n: number, dx = 0, dz = 0): void {
    for (let i = 0; i < n; i++) {
      const s = 1.5 + Math.random() * 3;
      this.glass.emit(x + (Math.random() - 0.5) * 0.3, y + (Math.random() - 0.5) * 0.2, z + (Math.random() - 0.5) * 0.3,
        dx * s + (Math.random() - 0.5) * 3, 0.5 + Math.random() * 2.5, dz * s + (Math.random() - 0.5) * 3, 0.5 + Math.random() * 0.5, 0.06 + Math.random() * 0.06);
    }
  }

  burstSparks(x: number, y: number, z: number, n: number): void {
    for (let i = 0; i < n; i++) {
      this.sparks.emit(x, y, z, (Math.random() - 0.5) * 8, Math.random() * 5, (Math.random() - 0.5) * 8, 0.4 + Math.random() * 0.3, 0.25);
    }
  }

  explosion(x: number, y: number, z: number): void {
    for (let i = 0; i < 30; i++) this.fire.emit(x, y, z, (Math.random() - 0.5) * 10, Math.random() * 8, (Math.random() - 0.5) * 10, 0.8 + Math.random() * 0.6, 2.5, 2);
    for (let i = 0; i < 25; i++) this.darkSmoke.emit(x, y + 1, z, (Math.random() - 0.5) * 4, 2 + Math.random() * 3, (Math.random() - 0.5) * 4, 2.5 + Math.random(), 3, 3);
  }
}
