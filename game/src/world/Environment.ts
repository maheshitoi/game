/**
 * Environment: day/night cycle + dynamic weather.
 *
 *  - TimeOfDay (src/world/TimeOfDay.ts) drives a 24 h clock (default 1 real minute = 1 game
 *    hour, starting 23:00). Sun and moon move across a camera-centred sky dome; sky gradient,
 *    fog, hemisphere/ambient light, exposure and the reflection environment follow the time
 *    (dawn orange, day blue, dusk, night). By night the dome shows the original light-polluted
 *    overcast HDRI sky with moon, sparse stars and an orange city glow; by day a procedural
 *    gradient, sun disc and drifting clouds.
 *  - WeatherSim (src/world/Weather.ts) blends clear / cloudy / rain / storm / fog: cloud cover
 *    dims the sun and greys the sky, rain draws GPU streaks around the camera and wets the
 *    roads (CityAssets uWet / uRain uniforms), storms flash lightning with thunder, fog
 *    thickens the haze.
 *  - One directional "key" light is the sun by day and the moon by night (same light, so the
 *    shadow map is shared); its shadow frustum follows the player.
 *  - Street lamps (a pool of real point lights reassigned to the nearest lamp heads, plus the
 *    lamp lenses / light pools), building windows and headlights fade in at dusk and out at
 *    dawn; `nightness` / `lightsOn` (0..1) can be read by other systems.
 *
 * Debug: window.overdrive.env.setWeather('rain'), .setTime(12), .pauseTime(), .strike().
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { V3 } from '../../shared/math';
import type { QualityProfile } from '../core/Settings';
import type { CityAssets } from './CityAssets';
import { TimeOfDay, samplePalette, smoothstep, type SkyPalette } from './TimeOfDay';
import { WeatherSim, RainFX, WeatherAudio, WEATHER_ICONS, WEATHER_TYPES, type WeatherType, type AudioSink } from './Weather';

/** Rain streak budget per quality level (GPU-animated quads). */
export function rainDropsFor(profile: QualityProfile): number {
  return profile.bloom ? 7000 : profile.shadows ? 3500 : 1400;
}

const tmpC = new THREE.Color();

export class Environment {
  /** the key directional light: sun by day, moon by night (name kept for compatibility) */
  readonly moon: THREE.DirectionalLight;
  readonly time: TimeOfDay;
  readonly weather: WeatherSim;
  /** 0 = day, 1 = night (sun elevation only) */
  nightness = 1;
  /** 0..1: how much artificial light is on (night, plus some in heavy weather) */
  lightsOn = 1;

  private hemi: THREE.HemisphereLight;
  private ambient: THREE.AmbientLight;
  private lampLights: THREE.PointLight[] = [];
  private lampTimer = 0;
  private sky: THREE.Mesh;
  private skyU: Record<string, THREE.IUniform>;
  private nightEnv: THREE.Texture | null;
  private dayEnv: THREE.Texture | null = null;
  private baseWindowGain: number;
  private rain: RainFX;
  private audioFx: WeatherAudio | null = null;
  private lampLens: { mat: THREE.MeshBasicMaterial; base: THREE.Color }[] = [];
  private lampPools: { mesh: THREE.Object3D; mat: THREE.MeshBasicMaterial }[] = [];
  private skylineU: Record<string, THREE.IUniform> | null = null;
  private sunDir = new THREE.Vector3();
  private moonDir = new THREE.Vector3();
  private keyDir = new THREE.Vector3(-0.45, 0.52, -0.72).normalize();
  private fog: THREE.FogExp2;
  private skyTime = 0;
  /** current sampled sky palette (read-only for other systems) */
  palette: SkyPalette = samplePalette(-1);

  constructor(
    private scene: THREE.Scene,
    private lampHeads: V3[],
    profile: QualityProfile,
    private renderer: THREE.WebGLRenderer,
    private assets: CityAssets | null = null,
  ) {
    this.time = new TimeOfDay({ hour: 23, secondsPerHour: 60 });
    // opening night: overcast, streets still damp from earlier rain (the original look)
    this.weather = new WeatherSim({ type: 'cloudy', wetness: 0.6 });
    this.weather.onStrike = (delay, strength) => this.thunder(delay, strength);

    // Reflections: the night-city HDRI gives paint, glass and wet asphalt real light sources
    // to reflect by night; by day a prefiltered sky gradient. Fallback: a dimmed studio env.
    if (assets?.envMap) {
      this.nightEnv = assets.envMap;
    } else {
      const pmrem = new THREE.PMREMGenerator(renderer);
      this.nightEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    }
    this.dayEnv = buildDayEnv(renderer);
    scene.environment = this.nightEnv;
    scene.environmentIntensity = 0.22;
    this.baseWindowGain = assets?.uniforms.uWindowGain.value ?? 1;
    renderer.toneMappingExposure = 1.0;
    this.fog = new THREE.FogExp2(0x1d1a22, 0.0032);
    scene.fog = this.fog;
    scene.background = new THREE.Color(0x1d1a22).multiplyScalar(0.5);

    const skyTex = assets?.skyTexture ?? null;
    this.skyU = {
      uSky: { value: skyTex },
      uHasSky: { value: skyTex ? 1 : 0 },
      uHaze: { value: new THREE.Color(0x1d1a22) },
      uMoon: { value: new THREE.Vector3(-0.45, 0.52, -0.72).normalize() },
      uSun: { value: new THREE.Vector3(0, -1, 0) },
      uSunCol: { value: new THREE.Color(1, 0.9, 0.8) },
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uDay: { value: 0 },
      uCloud: { value: 0.7 },
      uFog: { value: 0 },
      uFlash: { value: 0 },
      uStorm: { value: 0 },
      uTime: { value: 0 },
    };
    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(50, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: true,
        fog: false,
        uniforms: this.skyU,
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            gl_Position = p.xyww; // always at the far plane, never clipped by draw distance
            gl_Position.z = gl_Position.w * 0.99999;
          }`,
        fragmentShader: SKY_FRAG,
      }),
    );
    // drawn after the opaque scene: it sits at the far plane, so depth testing skips every pixel a building
    // or road already covers (drawn first it cost ~3 ms of full-screen shading on the reference iGPU)
    this.sky.renderOrder = 1000;
    this.sky.frustumCulled = false;
    this.sky.onBeforeRender = (_r, _s, camera) => {
      this.sky.position.copy(camera.position);
      this.sky.updateMatrixWorld();
    };
    scene.add(this.sky);

    this.hemi = new THREE.HemisphereLight(0x5a6890, 0x2a2018, 0.3);
    scene.add(this.hemi);
    this.ambient = new THREE.AmbientLight(0x2a2433, 0.18);
    scene.add(this.ambient);

    this.moon = new THREE.DirectionalLight(0xa8b8ff, 0.5);
    this.moon.position.set(-60, 120, -80);
    scene.add(this.moon, this.moon.target);

    this.rain = new RainFX(scene, rainDropsFor(profile));
    // the rain box follows the render camera (not the player) – set just before drawing
    this.rain.mesh.onBeforeRender = (_r, _s, camera) => this.rain.setCamera(camera.position);

    // street lamp lenses + light pools built by CityBuilder (named 'lamps'): fade them by night
    scene.traverse((o) => {
      if (o.name !== 'lamps' || !(o as THREE.Mesh).isMesh) return;
      const mat = (o as THREE.Mesh).material as THREE.Material;
      if (!(mat instanceof THREE.MeshBasicMaterial)) return;
      if (mat.transparent) this.lampPools.push({ mesh: o, mat });
      else this.lampLens.push({ mat, base: mat.color.clone() });
    });
    // distant skyline towers (CityBuilder 'skyline', own unlit shader): by day they become hazy
    // silhouettes with unlit windows. Patched at runtime so CityBuilder stays untouched; if the
    // shader text changes the patch is skipped and only the haze colour follows the weather.
    scene.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
      if (o.name !== 'skyline' || !mat || !(mat as THREE.ShaderMaterial).isShaderMaterial || !mat.uniforms?.uHaze) return;
      this.skylineU = mat.uniforms;
      mat.uniforms.uDay = { value: 0 };
      mat.uniforms.uLights = { value: 1 };
      mat.uniforms.uFogAmt = { value: 0 };
      const fs = mat.fragmentShader;
      const a = 'vec3 c = uHaze * 0.55;';
      const b = 'c += win * mix(lit, 0.3, aa) * wc * 0.55;';
      const e = 'gl_FragColor = vec4(c, 1.0);';
      if (fs.includes(a) && fs.includes(b) && fs.includes(e)) {
        mat.fragmentShader = fs
          .replace('uniform vec3 uHaze;', 'uniform vec3 uHaze;\nuniform float uDay;\nuniform float uLights;\nuniform float uFogAmt;')
          .replace(a, 'vec3 c = uHaze * mix(0.55, 0.66, uDay);')
          .replace(b, 'c += win * mix(lit, 0.3, aa) * wc * 0.55 * uLights;\n            c *= 1.0 - win * 0.08 * uDay;')
          .replace(e, 'c = mix(c, uHaze, uFogAmt);\n          gl_FragColor = vec4(c, 1.0);');
        mat.needsUpdate = true;
      }
    });

    this.applyProfile(profile);
    this.apply(0);
  }

  applyProfile(profile: QualityProfile): void {
    this.assets?.setQuality(profile);
    this.moon.castShadow = profile.shadows;
    if (profile.shadows) {
      this.moon.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
      const cam = this.moon.shadow.camera;
      cam.left = cam.bottom = -70;
      cam.right = cam.top = 70;
      cam.near = 10;
      cam.far = 320;
      this.moon.shadow.bias = -0.0005;
      this.moon.shadow.normalBias = 0.04;
      this.moon.shadow.map?.dispose();
      this.moon.shadow.map = null as unknown as THREE.WebGLRenderTarget;
    }
    for (const l of this.lampLights) this.scene.remove(l);
    this.lampLights = [];
    for (let i = 0; i < profile.dynamicLights; i++) {
      const l = new THREE.PointLight(0xffd2a0, 34, 28, 1.6);
      this.lampLights.push(l);
      this.scene.add(l);
    }
    this.lampTimer = 0;
    this.rain?.setCount(rainDropsFor(profile));
  }

  // ------------------------------------------------------------------ public API

  /** Jump the clock (missions pin the time with setTime + pauseTime). */
  setTime(hour: number, minute = 0): void {
    this.time.setTime(hour, minute);
    this.apply(0);
  }

  pauseTime(on = true): void {
    this.time.pause(on);
  }

  /** Real seconds per game hour (60 = 1 minute per hour). */
  setTimeScale(secondsPerHour: number): void {
    this.time.secondsPerHour = secondsPerHour;
  }

  /** Change weather ('clear' | 'cloudy' | 'rain' | 'storm' | 'fog'); instant skips the blend. */
  setWeather(type: WeatherType, instant = false): void {
    if (!WEATHER_TYPES.includes(type)) {
      console.warn(`[env] unknown weather "${type}", use one of ${WEATHER_TYPES.join(', ')}`);
      return;
    }
    this.weather.set(type, instant);
    if (instant) this.apply(0);
  }

  /**
   * Bloom (High only) was tuned for night: raise its threshold and lower its strength by day so
   * sunlit paint, sky and concrete do not glow. Duck-typed over the composer's passes.
   */
  tuneBloom(passes: readonly unknown[]): void {
    const day = 1 - this.nightness;
    for (const p of passes) {
      const b = p as { threshold?: number; strength?: number; radius?: number };
      if (typeof b.threshold === 'number' && typeof b.strength === 'number' && typeof b.radius === 'number') {
        b.threshold = 0.82 + 2.6 * day;
        b.strength = 0.7 - 0.45 * day + 0.4 * this.weather.flash;
      }
    }
  }

  /** Enable/disable random weather changes. */
  setAutoWeather(on: boolean): void {
    this.weather.auto = on;
  }

  /** Force a lightning strike (debug / scripted moments). */
  strike(): void {
    this.weather.strike();
  }

  get clockText(): string {
    return this.time.clock;
  }

  /** small HUD glyph for the current weather (moon instead of sun on clear nights) */
  get weatherIcon(): string {
    if (this.weather.type === 'clear' && this.nightness > 0.5) return '☾';
    return WEATHER_ICONS[this.weather.type];
  }

  /** multiplier for headlight beams: dim by day, full at night / in bad weather */
  get headlightFactor(): number {
    return 0.12 + 0.88 * this.lightsOn;
  }

  /**
   * Weather sounds. Uses dedicated AudioSystem hooks when they exist (`thunder(delay, strength)`,
   * `setRain(amount)`), otherwise synthesises them on the AudioSystem's context + world bus.
   */
  attachAudio(audio: unknown): void {
    const a = audio as { thunder?: (d: number, s: number) => void; setRain?: (r: number) => void; ctx?: AudioContext | null; world?: AudioNode };
    this.audioHooks = a;
    this.audioFx = new WeatherAudio((): AudioSink | null => (a.ctx && a.world ? { ctx: a.ctx, dest: a.world } : null));
  }
  private audioHooks: { thunder?: (d: number, s: number) => void; setRain?: (r: number) => void } | null = null;

  debugState(): Record<string, unknown> {
    const w = this.weather;
    return {
      clock: this.time.clock,
      hours: Number(this.time.hours.toFixed(3)),
      paused: this.time.paused,
      secondsPerHour: this.time.secondsPerHour,
      nightness: Number(this.nightness.toFixed(3)),
      lightsOn: Number(this.lightsOn.toFixed(3)),
      weather: w.type,
      amounts: { ...w.current },
      wetness: Number(w.wetness.toFixed(3)),
      nextChangeInHours: Number(w.nextChangeIn.toFixed(2)),
      sunIntensity: Number(this.moon.intensity.toFixed(3)),
      fogDensity: Number(this.fog.density.toFixed(5)),
      exposure: this.renderer.toneMappingExposure,
      rainVisible: this.rain.mesh.visible,
    };
  }

  // ------------------------------------------------------------------ per frame

  /**
   * advanceClock = false keeps time and weather still (menus); visuals still update.
   */
  update(dt: number, focus: THREE.Vector3, advanceClock = true): void {
    if (this.assets) this.assets.uniforms.uTime.value += dt;
    const dh = advanceClock ? this.time.update(dt) : 0;
    if (advanceClock) this.weather.update(dt, dh);
    this.apply(dt);

    // Shadow frustum follows the player; light direction matches the sun/moon in the sky.
    const k = this.keyDir;
    this.moon.position.set(focus.x + k.x * 150, focus.y + k.y * 150, focus.z + k.z * 150);
    this.moon.target.position.copy(focus);

    this.lampTimer -= dt;
    if (this.lampTimer <= 0 && this.lampLights.length) {
      this.lampTimer = 0.4;
      const sorted = this.lampHeads
        .map((p) => ({ p, d: (p.x - focus.x) ** 2 + (p.z - focus.z) ** 2 }))
        .sort((a, b) => a.d - b.d);
      this.lampLights.forEach((l, i) => {
        const s = sorted[i];
        if (s) l.position.set(s.p.x, s.p.y, s.p.z);
      });
    }

    // weather audio
    const rain = this.weather.current.rain;
    if (this.audioHooks?.setRain) this.audioHooks.setRain(rain);
    else this.audioFx?.update(rain);
  }

  private thunder(delay: number, strength: number): void {
    if (this.audioHooks?.thunder) this.audioHooks.thunder(delay, strength);
    else this.audioFx?.thunder(delay, strength);
  }

  /** Push the clock + weather state into lights, sky, fog and materials. */
  private apply(dt: number): void {
    const w = this.weather.current;
    const flash = this.weather.flash;
    this.time.sunDir(this.sunDir);
    this.time.moonDir(this.moonDir);
    const sunY = this.sunDir.y;
    const night = smoothstep(0, 1, this.time.nightness);
    this.nightness = night;
    const P = (this.palette = samplePalette(sunY));
    const cloud = w.cloud;
    const overcast = cloud * cloud;
    this.lightsOn = Math.min(1, night + (1 - night) * (0.45 * w.rain * cloud + 0.25 * w.fog));

    // ---- key light: sun above the horizon, moon below; both are dim near the swap
    const sunUp = smoothstep(-0.04, 0.12, sunY);
    const moonUp = smoothstep(0.0, 0.2, this.moonDir.y) * (1 - sunUp);
    if (sunUp > 0.001) {
      this.keyDir.copy(this.sunDir);
      this.keyDir.y = Math.max(this.keyDir.y, 0.08); // keep the shadow frustum sane at sunrise
      this.keyDir.normalize();
      this.moon.color.setRGB(P.sunColor[0], P.sunColor[1], P.sunColor[2]);
      this.moon.intensity = P.sunIntensity * sunUp * (1 - 0.82 * overcast) * (1 - 0.3 * w.fog);
    } else {
      this.keyDir.copy(this.moonDir);
      this.keyDir.y = Math.max(this.keyDir.y, 0.25);
      this.keyDir.normalize();
      this.moon.color.setHex(0xa8b8ff);
      this.moon.intensity = 0.5 * Math.max(moonUp, 0.6) * (1 - 0.35 * overcast);
    }

    // ---- hemisphere / ambient (overcast greys the sky light, keeps most of its strength by day)
    const grey = (c: [number, number, number], amt: number, out: THREE.Color) => {
      const l = c[0] * 0.3 + c[1] * 0.55 + c[2] * 0.15;
      return out.setRGB(c[0] + (l - c[0]) * amt, c[1] + (l - c[1]) * amt, c[2] + (l - c[2]) * amt);
    };
    grey(P.hemiSky, overcast * 0.8, this.hemi.color);
    this.hemi.groundColor.setRGB(P.hemiGround[0], P.hemiGround[1], P.hemiGround[2]);
    this.hemi.intensity = P.hemiIntensity * (1 - 0.3 * overcast * (1 - night)) * (1 - 0.35 * w.storm) + flash * 2.2;
    this.ambient.color.setRGB(P.ambient[0], P.ambient[1], P.ambient[2]);
    this.ambient.intensity = P.ambientIntensity + flash * 0.6;

    // ---- fog: palette density, thicker in rain and much thicker in fog
    const fogCol = grey(P.fog, overcast * 0.7, this.fog.color);
    // daytime fog / rain haze is lighter and greyer; at night it stays the dark city haze
    if (w.fog > 0) fogCol.lerp(tmpC.setRGB(0.55, 0.57, 0.6).multiplyScalar(0.25 + 0.75 * (1 - night)), w.fog * 0.6);
    fogCol.multiplyScalar(1 - 0.35 * w.rain * (1 - night));
    this.fog.density = P.fogDensity * (1 + 0.9 * w.rain) + 0.016 * w.fog * w.fog + 0.004 * w.fog;
    (this.scene.background as THREE.Color).copy(fogCol).multiplyScalar(0.5);

    // ---- exposure + reflections
    this.renderer.toneMappingExposure = P.exposure * (1 + 0.12 * overcast * (1 - night));
    const useDay = night < 0.5 && this.dayEnv;
    this.scene.environment = useDay ? this.dayEnv : this.nightEnv;
    this.scene.environmentIntensity = useDay ? P.envIntensity * (1 - 0.35 * overcast) : P.envIntensity;

    // ---- sky dome
    const u = this.skyU;
    this.skyTime += dt;
    u.uTime.value = this.skyTime;
    (u.uSun.value as THREE.Vector3).copy(this.sunDir);
    (u.uMoon.value as THREE.Vector3).copy(this.moonDir);
    (u.uSunCol.value as THREE.Color).setRGB(P.sunColor[0], P.sunColor[1], P.sunColor[2]);
    (u.uZenith.value as THREE.Color).setRGB(P.zenith[0], P.zenith[1], P.zenith[2]);
    (u.uHorizon.value as THREE.Color).setRGB(P.horizon[0], P.horizon[1], P.horizon[2]);
    (u.uHaze.value as THREE.Color).copy(fogCol);
    u.uDay.value = 1 - night;
    u.uCloud.value = cloud;
    u.uFog.value = w.fog;
    u.uFlash.value = flash;
    u.uStorm.value = w.storm;
    if (this.skylineU) {
      (this.skylineU.uHaze.value as THREE.Color).copy(fogCol);
      if (this.skylineU.uDay) {
        this.skylineU.uDay.value = 1 - night;
        this.skylineU.uLights.value = 0.08 + 0.92 * this.lightsOn;
        this.skylineU.uFogAmt.value = Math.min(1, w.fog * 0.85 + w.rain * 0.25);
      }
    }

    // ---- city materials: window emission, lamp bounce, wet roads
    if (this.assets) {
      const cu = this.assets.uniforms;
      cu.uWindowGain.value = this.baseWindowGain * (0.05 + 0.95 * this.lightsOn);
      cu.uNight.value = this.lightsOn;
      cu.uWet.value = this.weather.wetness;
      cu.uRain.value = w.rain;
    }
    // street lamps: real point lights, lenses and light pools
    for (const l of this.lampLights) l.intensity = 34 * this.lightsOn;
    const on = smoothstep(0.05, 0.6, this.lightsOn);
    for (const { mat, base } of this.lampLens) mat.color.setRGB(0.32, 0.32, 0.34).lerp(tmpC.copy(base), on);
    for (const p of this.lampPools) {
      p.mat.opacity = on;
      p.mesh.visible = on > 0.01;
    }

    // ---- rain streaks
    this.rain.update(dt, w.rain, flash, 1 - night);
  }
}

/** Prefiltered daylight environment: sky gradient over a warm grey ground, for reflections. */
function buildDayEnv(renderer: THREE.WebGLRenderer): THREE.Texture | null {
  try {
    const s = new THREE.Scene();
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(10, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        vertexShader: `varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `varying vec3 vD; void main(){
          float h = normalize(vD).y;
          vec3 sky = mix(vec3(0.75, 0.82, 0.9), vec3(0.3, 0.5, 0.9), smoothstep(0.0, 0.6, h));
          vec3 ground = mix(vec3(0.32, 0.3, 0.28), vec3(0.18, 0.17, 0.16), smoothstep(0.0, -0.5, h));
          gl_FragColor = vec4(h > 0.0 ? sky : ground, 1.0);
        }`,
      }),
    );
    s.add(mesh);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const tex = pmrem.fromScene(s, 0).texture;
    pmrem.dispose();
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
    return tex;
  } catch {
    return null;
  }
}

const SKY_FRAG = /* glsl */ `
  uniform sampler2D uSky;
  uniform float uHasSky;
  uniform vec3 uHaze;
  uniform vec3 uMoon;
  uniform vec3 uSun;
  uniform vec3 uSunCol;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform float uDay;
  uniform float uCloud;
  uniform float uFog;
  uniform float uFlash;
  uniform float uStorm;
  uniform float uTime;
  varying vec3 vDir;
  float h21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float vn(vec2 p){
    vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p){ return vn(p) * 0.55 + vn(p * 2.03 + 7.1) * 0.3 + vn(p * 4.1 + 2.3) * 0.15; }
  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;
    float hh = max(h, 0.0);
    vec3 c = vec3(0.0);
    // ---------------- night layer (original look) ----------------
    if (uDay < 0.999) {
      vec3 n;
      if (uHasSky > 0.5) {
        vec2 uv = vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(hh, -1.0, 1.0)) * 0.31830989 + 0.5);
        vec3 s = texture2D(uSky, uv).rgb;
        float l = dot(s, vec3(0.299, 0.587, 0.114));
        n = mix(vec3(0.02, 0.022, 0.035), vec3(0.11, 0.085, 0.08), smoothstep(0.05, 1.2, l)) * (0.35 + 0.65 * l);
        vec2 sc = floor(vec2(atan(d.z, d.x), asin(h)) * 260.0);
        float st = step(0.9988, h21(sc)) * smoothstep(0.08, 0.4, h) * (1.0 - smoothstep(0.12, 0.35, l));
        n += vec3(0.75, 0.8, 1.0) * st * 0.55 * clamp(1.15 - uCloud * 1.2, 0.0, 1.0);
      } else {
        n = mix(vec3(0.08, 0.07, 0.1), vec3(0.01, 0.015, 0.035), smoothstep(0.0, 0.5, h));
      }
      // light pollution: warm glow hugging the horizon
      n += vec3(0.24, 0.12, 0.07) * exp(-hh * 9.0) * 0.55;
      // moon behind thin cloud: disc + wide halo
      float md = dot(d, uMoon);
      float mv = smoothstep(-0.05, 0.05, uMoon.y) * (1.0 - 0.6 * uCloud * uCloud);
      n += (vec3(0.9, 0.92, 1.0) * smoothstep(0.99955, 0.9997, md) * 1.6
          + vec3(0.25, 0.28, 0.4) * pow(max(md, 0.0), 180.0) * 0.35 + vec3(0.06, 0.07, 0.1) * pow(max(md, 0.0), 12.0)) * mv;
      // dusk tint near the horizon on the sun side while it is still light
      c = n;
    }
    // ---------------- day / twilight layer ----------------
    if (uDay > 0.001) {
      vec3 dc = mix(uHorizon, uZenith, pow(hh, 0.45));
      float sd = max(dot(d, uSun), 0.0);
      float clear = 1.0 - 0.85 * uCloud * uCloud;
      dc += uSunCol * (pow(sd, 6.0) * 0.35 + pow(sd, 48.0) * 0.6) * clear * smoothstep(-0.15, 0.05, uSun.y);
      // drifting cloud deck (projected onto a plane), coverage follows uCloud
      vec2 cp = d.xz / (hh + 0.1) * 0.55 + vec2(uTime * 0.006, uTime * 0.0025);
      float cn = fbm(cp * 2.0);
      float cov = mix(0.72, 0.12, uCloud);
      float cm = smoothstep(cov, cov + 0.22, cn) * smoothstep(0.0, 0.1, h);
      vec3 cloudBase = (uZenith * 0.35 + uHorizon * 0.65) * 1.25 + uSunCol * 0.35 * smoothstep(-0.05, 0.3, uSun.y);
      float cl = dot(cloudBase, vec3(0.3, 0.55, 0.15));
      vec3 cloudCol = mix(cloudBase, vec3(cl) * 0.72, uCloud);
      cloudCol *= 0.8 + 0.35 * smoothstep(0.3, 0.9, cn); // thicker parts lit brighter on top
      cloudCol += uSunCol * pow(sd, 10.0) * 0.6 * clear; // silver lining toward the sun
      dc = mix(dc, cloudCol, cm);
      // full overcast: a flat grey deck
      dc = mix(dc, vec3(cl) * 0.6, smoothstep(0.75, 1.0, uCloud) * 0.6);
      // sun disc
      dc += uSunCol * smoothstep(0.9993, 0.99965, sd) * 9.0 * (1.0 - cm) * clear;
      c = mix(c, dc, uDay);
    }
    // haze: the horizon melts into the fog colour; fog weather lifts the haze up the sky
    c = mix(c, uHaze, smoothstep(0.12 + uFog * 0.35, 0.0, h));
    c = mix(c, uHaze, uFog * 0.55);
    c *= 1.0 - 0.5 * uStorm * uDay; // storm deck: dark slate sky by day
    if (h < 0.0) c = uHaze;
    // lightning lights the clouds from inside
    c += vec3(0.55, 0.6, 0.8) * uFlash * (0.6 + 0.4 * h21(floor(d.xz * 6.0)));
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;
