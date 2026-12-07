/**
 * Dynamic weather: clear / cloudy / rain / storm / fog.
 *
 *  - WeatherSim: pure state machine (unit tested). Smoothly blends cloud, rain, fog and storm
 *    amounts toward the active preset, tracks road wetness (wets fast in rain, dries slowly),
 *    picks a new random weather every few game hours and fires lightning strikes in storms.
 *  - RainFX: GPU rain streaks in a box that wraps around the camera. All motion happens in
 *    the vertex shader (no per-frame CPU work); the streak count is quality-gated.
 *  - WeatherAudio: procedural rain hiss + thunder (Web Audio), used when the AudioSystem
 *    has no dedicated weather hook.
 */
import * as THREE from 'three';

export type WeatherType = 'clear' | 'cloudy' | 'rain' | 'storm' | 'fog';
export const WEATHER_TYPES: WeatherType[] = ['clear', 'cloudy', 'rain', 'storm', 'fog'];

export interface WeatherAmounts {
  /** cloud cover 0..1 */
  cloud: number;
  /** precipitation 0..1 */
  rain: number;
  /** extra ground fog 0..1 */
  fog: number;
  /** thunderstorm intensity 0..1 (lightning) */
  storm: number;
}

export const WEATHER_PRESETS: Record<WeatherType, WeatherAmounts> = {
  clear: { cloud: 0.12, rain: 0, fog: 0, storm: 0 },
  cloudy: { cloud: 0.7, rain: 0, fog: 0.08, storm: 0 },
  rain: { cloud: 0.88, rain: 0.65, fog: 0.22, storm: 0 },
  storm: { cloud: 1, rain: 1, fog: 0.3, storm: 1 },
  fog: { cloud: 0.55, rain: 0, fog: 1, storm: 0 },
};

/** Markov weights: from -> candidates. Keeps changes plausible (no clear -> storm jumps). */
const NEXT: Record<WeatherType, [WeatherType, number][]> = {
  clear: [['clear', 3], ['cloudy', 3], ['fog', 1]],
  cloudy: [['clear', 2], ['cloudy', 1], ['rain', 3], ['fog', 1]],
  rain: [['cloudy', 3], ['rain', 1], ['storm', 2]],
  storm: [['rain', 3], ['cloudy', 1]],
  fog: [['clear', 2], ['cloudy', 2]],
};

export const WEATHER_ICONS: Record<WeatherType, string> = {
  clear: '☀', // sun (swapped to a moon at night by the caller)
  cloudy: '☁',
  rain: '☂',
  storm: '⚡',
  fog: '▒',
};

export interface WeatherSimOptions {
  type?: WeatherType;
  /** starting wetness (0..1) */
  wetness?: number;
  /** random source 0..1 (inject for tests) */
  random?: () => number;
  /** real seconds for a full weather transition (default 25) */
  transitionSeconds?: number;
  /** game-hour range between automatic changes (default 3..7) */
  changeEveryHours?: [number, number];
}

export class WeatherSim {
  type: WeatherType;
  readonly current: WeatherAmounts;
  /** road wetness 0..1 */
  wetness: number;
  /** lightning flash brightness 0..1 (decays quickly) */
  flash = 0;
  /** automatic random weather changes */
  auto = true;
  transitionSeconds: number;
  /** game hours until the next automatic change */
  nextChangeIn: number;
  /** called on a lightning strike: delay (s) until thunder, strength 0..1 */
  onStrike: ((thunderDelay: number, strength: number) => void) | null = null;

  private random: () => number;
  private range: [number, number];
  private strikeTimer = 3;
  private flicker: number[] = [];

  constructor(opts: WeatherSimOptions = {}) {
    this.type = opts.type ?? 'clear';
    this.current = { ...WEATHER_PRESETS[this.type] };
    this.wetness = opts.wetness ?? (this.current.rain > 0 ? 1 : 0);
    this.random = opts.random ?? Math.random;
    this.transitionSeconds = opts.transitionSeconds ?? 25;
    this.range = opts.changeEveryHours ?? [3, 7];
    this.nextChangeIn = this.rollInterval();
  }

  get target(): WeatherAmounts {
    return WEATHER_PRESETS[this.type];
  }

  /** Change weather. instant = jump straight to the preset (missions, debug). */
  set(type: WeatherType, instant = false): void {
    if (!WEATHER_PRESETS[type]) return;
    this.type = type;
    this.nextChangeIn = this.rollInterval();
    if (instant) {
      Object.assign(this.current, WEATHER_PRESETS[type]);
      if (this.current.rain > 0) this.wetness = Math.max(this.wetness, 0.85);
    }
  }

  /** dt real seconds, gameHours elapsed on the clock during dt. */
  update(dt: number, gameHours: number): void {
    // blend toward the preset at a constant rate (full swing in transitionSeconds)
    const step = dt / Math.max(0.001, this.transitionSeconds);
    const tgt = this.target;
    for (const k of ['cloud', 'rain', 'fog', 'storm'] as const) {
      const d = tgt[k] - this.current[k];
      // rain/storm lag the clouds when building up and lead them when clearing
      const s = d > 0 && (k === 'rain' || k === 'storm') ? step * (this.current.cloud > 0.6 ? 1 : 0.3) : step;
      this.current[k] += Math.sign(d) * Math.min(Math.abs(d), s);
    }
    // wetness: soaks in ~20 s of full rain, dries over ~3 minutes
    if (this.current.rain > 0.05) this.wetness = Math.min(1, this.wetness + dt * this.current.rain / 20);
    else this.wetness = Math.max(0, this.wetness - dt / 180);

    if (this.auto && gameHours > 0) {
      this.nextChangeIn -= gameHours;
      if (this.nextChangeIn <= 0) this.set(this.pickNext());
    }

    // lightning
    if (this.flicker.length) {
      this.flash = this.flicker.shift()!;
    } else {
      this.flash = Math.max(0, this.flash - dt * 6);
    }
    if (this.current.storm > 0.4) {
      this.strikeTimer -= dt;
      if (this.strikeTimer <= 0) {
        this.strike();
        this.strikeTimer = 4 + this.random() * 10 / this.current.storm;
      }
    }
  }

  /** Trigger a lightning strike now (also used by the debug API). */
  strike(): void {
    const strength = 0.55 + this.random() * 0.45;
    // a few frames of stuttering flicker: bright, dim, bright, then decay
    this.flicker = [strength, strength * 0.3, strength * 0.9, strength * 0.5, strength];
    const distanceKm = 0.3 + this.random() * 2.5;
    this.onStrike?.(distanceKm * 2.9, strength * (1.2 - distanceKm / 3));
  }

  pickNext(): WeatherType {
    const opts = NEXT[this.type];
    const total = opts.reduce((s, [, w]) => s + w, 0);
    let r = this.random() * total;
    for (const [t, w] of opts) {
      r -= w;
      if (r < 0) return t;
    }
    return opts[opts.length - 1][0];
  }

  private rollInterval(): number {
    return this.range[0] + this.random() * (this.range[1] - this.range[0]);
  }
}

// ---------------------------------------------------------------------------------------
// Rain streaks
// ---------------------------------------------------------------------------------------

const RAIN_BOX = new THREE.Vector3(36, 22, 36);

export class RainFX {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private count = 0;

  constructor(private scene: THREE.Scene, count: number) {
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uCam: { value: new THREE.Vector3() },
        uBox: { value: RAIN_BOX.clone() },
        uAmount: { value: 0 },
        uColor: { value: new THREE.Color(0.7, 0.75, 0.85) },
        uWind: { value: new THREE.Vector2(1.5, 0.6) },
        uFlash: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed; // xyz = position in box (0..1), w = speed/size variation
        uniform float uTime;
        uniform vec3 uCam;
        uniform vec3 uBox;
        uniform float uAmount;
        uniform vec2 uWind;
        varying float vA;
        varying float vV;
        void main() {
          // drops beyond the current amount are collapsed (density scales with rain)
          float on = step(aSeed.w, uAmount);
          float speed = 16.0 + aSeed.w * 9.0;
          vec3 vel = vec3(uWind.x, -speed, uWind.y);
          vec3 p = aSeed.xyz * uBox + vel * uTime;
          // wrap into a box centred on the camera
          p = mod(p - (uCam - uBox * 0.5), uBox) + (uCam - uBox * 0.5);
          // streak: two verts per end, stretched along the velocity, widened across the view
          float len = 0.7 + aSeed.w * 0.4;
          vec3 dir = normalize(vel);
          vec3 wp = p + dir * (position.y * len);
          vec3 toCam = normalize(cameraPosition - wp);
          vec3 side = normalize(cross(dir, toCam));
          wp += side * position.x * (0.008 + 0.0022 * length(cameraPosition - p)); // ~constant on-screen width
          vec4 mv = viewMatrix * vec4(wp, 1.0);
          gl_Position = projectionMatrix * mv;
          float dist = length(mv.xyz);
          vA = on * smoothstep(1.2, 3.5, dist) * (1.0 - smoothstep(10.0, 18.0, dist));
          vV = position.y + 0.5;
          if (on < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uFlash;
        varying float vA;
        varying float vV;
        void main() {
          float a = vA * vV * 0.38;
          gl_FragColor = vec4(uColor * (1.0 + uFlash * 1.2), a * (1.0 - 0.3 * uFlash));
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1001; // after the sky
    this.mesh.visible = false;
    this.setCount(count);
    scene.add(this.mesh);
  }

  setCount(count: number): void {
    if (count === this.count) return;
    this.count = count;
    const quad = [-1, -0.5, 1, -0.5, 1, 0.5, -1, 0.5];
    const pos = new Float32Array(count * 4 * 3);
    const seed = new Float32Array(count * 4 * 4);
    const idx = new Uint32Array(count * 6);
    let s = 12345;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < count; i++) {
      const sx = rnd(), sy = rnd(), sz = rnd(), sw = rnd();
      for (let v = 0; v < 4; v++) {
        const o = (i * 4 + v) * 3;
        pos[o] = quad[v * 2];
        pos[o + 1] = quad[v * 2 + 1];
        const so = (i * 4 + v) * 4;
        seed[so] = sx;
        seed[so + 1] = sy;
        seed[so + 2] = sz;
        seed[so + 3] = sw;
      }
      const b = i * 4;
      idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }

  /** called from the mesh's onBeforeRender with the active camera position */
  setCamera(camPos: THREE.Vector3): void {
    this.mat.uniforms.uCam.value.copy(camPos);
  }

  update(dt: number, amount: number, flash: number, lightLevel: number): void {
    const u = this.mat.uniforms;
    this.mesh.visible = amount > 0.01 && this.count > 0;
    if (!this.mesh.visible) return;
    u.uTime.value = (u.uTime.value + dt) % 1000;
    u.uAmount.value = amount;
    u.uFlash.value = flash;
    // streaks catch light: dim grey at night, brighter by day
    const l = 0.35 + 0.65 * lightLevel;
    u.uColor.value.setRGB(0.55 * l + 0.12, 0.6 * l + 0.12, 0.7 * l + 0.14);
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

// ---------------------------------------------------------------------------------------
// Procedural weather audio (rain hiss + thunder)
// ---------------------------------------------------------------------------------------

/** What WeatherAudio needs from the game's audio system (duck-typed; see Environment). */
export interface AudioSink {
  ctx: AudioContext;
  /** in-world bus (muted in menus) */
  dest: AudioNode;
}

export class WeatherAudio {
  private rain: { gain: GainNode; filter: BiquadFilterNode } | null = null;
  private noise: AudioBuffer | null = null;
  private ctx: AudioContext | null = null;

  constructor(private sink: () => AudioSink | null) {}

  private ensure(): AudioSink | null {
    const s = this.sink();
    if (!s) return null;
    if (this.ctx !== s.ctx) {
      this.ctx = s.ctx;
      const len = s.ctx.sampleRate * 2;
      this.noise = s.ctx.createBuffer(1, len, s.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      // brown-ish noise: smoother rumble for thunder, still fine for rain after filtering
      let last = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        last = (last + 0.04 * w) / 1.04;
        d[i] = w * 0.6 + last * 3.0;
      }
      const src = s.ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      const filter = s.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 2600;
      filter.Q.value = 0.4;
      const gain = s.ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(s.dest);
      src.start();
      this.rain = { gain, filter };
    }
    return s;
  }

  update(rain: number, indoorsMuffle = 0): void {
    const s = this.ensure();
    if (!s || !this.rain) return;
    const now = s.ctx.currentTime;
    this.rain.gain.gain.setTargetAtTime(0.11 * rain * (1 - indoorsMuffle * 0.6), now, 0.4);
    this.rain.filter.frequency.setTargetAtTime(1800 + 1600 * rain, now, 0.5);
  }

  thunder(delay: number, strength: number): void {
    const s = this.ensure();
    if (!s || !this.noise) return;
    const ctx = s.ctx;
    const t0 = ctx.currentTime + Math.max(0, delay);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.playbackRate.value = 0.5 + Math.random() * 0.2;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    // close strikes crack (bright), distant ones only rumble
    const close = Math.max(0, Math.min(1, strength));
    lp.frequency.setValueAtTime(300 + 1400 * close, t0);
    lp.frequency.exponentialRampToValueAtTime(90, t0 + 3.5);
    const g = ctx.createGain();
    const v = 0.5 * (0.35 + 0.65 * close);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t0 + 0.06 + (1 - close) * 0.4);
    g.gain.setTargetAtTime(v * 0.45, t0 + 0.5, 0.4);
    g.gain.setTargetAtTime(0.0001, t0 + 1.6, 1.0);
    src.connect(lp).connect(g).connect(s.dest);
    src.start(t0);
    src.stop(t0 + 6.5);
  }
}
