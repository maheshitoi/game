/**
 * 24-hour game clock + sun/moon positions and the time-of-day colour palette.
 *
 * Pure logic (no Three.js scene access) so it can be unit tested: Environment reads the
 * sampled values every frame and pushes them into lights, fog, sky and materials.
 *
 * Default speed: 1 real minute = 1 game hour. The clock starts at 23:00 so the night story
 * opens at night; missions can pin the time with setTime() + pause().
 */

export type RGB = [number, number, number];

/** Sun path tilt (radians) – the sun rises in +X, culminates toward -Z, sets in -X. */
const TILT = 0.55;

export interface TimeOfDayOptions {
  /** starting hour 0..24 (default 23) */
  hour?: number;
  /** real seconds per game hour (default 60) */
  secondsPerHour?: number;
}

export class TimeOfDay {
  /** current game hour, 0 <= hours < 24 */
  hours: number;
  /** real seconds per game hour; 60 = 1 real minute per game hour */
  secondsPerHour: number;
  paused = false;
  /** whole game days elapsed since start (for weather scheduling / stats) */
  day = 0;

  constructor(opts: TimeOfDayOptions = {}) {
    this.hours = wrapHour(opts.hour ?? 23);
    this.secondsPerHour = opts.secondsPerHour ?? 60;
  }

  /** Advance by real seconds. Returns game hours advanced. */
  update(dt: number): number {
    if (this.paused || this.secondsPerHour <= 0) return 0;
    const dh = dt / this.secondsPerHour;
    const h = this.hours + dh;
    if (h >= 24) this.day += Math.floor(h / 24);
    this.hours = wrapHour(h);
    return dh;
  }

  setTime(hour: number, minute = 0): void {
    this.hours = wrapHour(hour + minute / 60);
  }

  pause(on = true): void {
    this.paused = on;
  }

  get hh(): number {
    return Math.floor(this.hours);
  }

  get mm(): number {
    return Math.floor((this.hours - Math.floor(this.hours)) * 60);
  }

  /** "hh:mm" (24 h) */
  get clock(): string {
    return formatClock(this.hours);
  }

  /** unit vector toward the sun */
  sunDir(out: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 }) {
    return sunDirection(this.hours, out);
  }

  /** unit vector toward the moon (roughly opposite the sun, offset so it is not a mirror) */
  moonDir(out: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 }) {
    return moonDirection(this.hours, out);
  }

  /** 0 = full day, 1 = full night (from the sun elevation) */
  get nightness(): number {
    return nightnessAt(this.hours);
  }
}

export function wrapHour(h: number): number {
  return ((h % 24) + 24) % 24;
}

export function formatClock(hours: number): string {
  const h = wrapHour(hours);
  let hh = Math.floor(h);
  let mm = Math.floor((h - hh) * 60 + 1e-6);
  if (mm >= 60) {
    mm = 0;
    hh = (hh + 1) % 24;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** Sun direction for an hour: rises 06:00 (east, +X), noon high toward -Z, sets 18:00. */
export function sunDirection(hours: number, out = { x: 0, y: 0, z: 0 }) {
  const a = ((wrapHour(hours) - 6) / 24) * Math.PI * 2;
  const s = Math.sin(a);
  out.x = Math.cos(a);
  out.y = s * Math.cos(TILT);
  out.z = -s * Math.sin(TILT) - 0.18;
  const l = Math.hypot(out.x, out.y, out.z);
  out.x /= l;
  out.y /= l;
  out.z /= l;
  return out;
}

export function moonDirection(hours: number, out = { x: 0, y: 0, z: 0 }) {
  sunDirection(hours + 12.6, out);
  // moon path a bit lower and further south than the sun's
  out.y *= 0.8;
  out.z -= 0.25;
  const l = Math.hypot(out.x, out.y, out.z);
  out.x /= l;
  out.y /= l;
  out.z /= l;
  return out;
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 0 by day, 1 at night; the transition spans civil twilight (sun elevation -0.14..0.08). */
export function nightnessAt(hours: number): number {
  return 1 - smoothstep(-0.14, 0.08, sunDirection(hours).y);
}

// ---------------------------------------------------------------------------------------
// Palette keyed by sun elevation (y of the sun direction). Dawn and dusk share colours.
// All colours are linear RGB.
// ---------------------------------------------------------------------------------------

export interface SkyPalette {
  zenith: RGB;
  horizon: RGB;
  /** fog / haze colour (also the sky colour right at the horizon line) */
  fog: RGB;
  sunColor: RGB;
  sunIntensity: number;
  hemiSky: RGB;
  hemiGround: RGB;
  hemiIntensity: number;
  ambient: RGB;
  ambientIntensity: number;
  envIntensity: number;
  exposure: number;
  fogDensity: number;
}

interface Key extends SkyPalette {
  e: number;
}

const NIGHT_HAZE: RGB = [0x1d / 255, 0x1a / 255, 0x22 / 255];

/** Elevation keys, ascending. The deep-night key reproduces the original night look. */
const KEYS: Key[] = [
  {
    e: -0.3, zenith: [0.01, 0.015, 0.035], horizon: [0.08, 0.07, 0.1], fog: NIGHT_HAZE, sunColor: [1, 0.5, 0.25], sunIntensity: 0,
    hemiSky: [0.35, 0.41, 0.56], hemiGround: [0.16, 0.125, 0.094], hemiIntensity: 0.3, ambient: [0.165, 0.14, 0.2], ambientIntensity: 0.18,
    envIntensity: 0.22, exposure: 1.0, fogDensity: 0.0032,
  },
  {
    e: -0.1, zenith: [0.03, 0.045, 0.11], horizon: [0.3, 0.16, 0.12], fog: [0.16, 0.12, 0.13], sunColor: [1, 0.4, 0.18], sunIntensity: 0,
    hemiSky: [0.38, 0.42, 0.6], hemiGround: [0.2, 0.14, 0.1], hemiIntensity: 0.4, ambient: [0.2, 0.17, 0.22], ambientIntensity: 0.2,
    envIntensity: 0.3, exposure: 1.0, fogDensity: 0.003,
  },
  {
    e: 0.02, zenith: [0.1, 0.17, 0.36], horizon: [1.0, 0.45, 0.2], fog: [0.55, 0.38, 0.3], sunColor: [1, 0.5, 0.25], sunIntensity: 1.2,
    hemiSky: [0.55, 0.55, 0.7], hemiGround: [0.3, 0.2, 0.14], hemiIntensity: 0.7, ambient: [0.3, 0.25, 0.25], ambientIntensity: 0.22,
    envIntensity: 0.55, exposure: 0.95, fogDensity: 0.0026,
  },
  {
    e: 0.18, zenith: [0.16, 0.32, 0.66], horizon: [0.8, 0.68, 0.55], fog: [0.62, 0.6, 0.6], sunColor: [1, 0.82, 0.62], sunIntensity: 2.4,
    hemiSky: [0.6, 0.72, 0.95], hemiGround: [0.36, 0.3, 0.24], hemiIntensity: 0.95, ambient: [0.35, 0.36, 0.4], ambientIntensity: 0.22,
    envIntensity: 0.75, exposure: 0.9, fogDensity: 0.0019,
  },
  {
    e: 0.6, zenith: [0.13, 0.3, 0.68], horizon: [0.62, 0.72, 0.85], fog: [0.62, 0.69, 0.78], sunColor: [1, 0.96, 0.9], sunIntensity: 2.8,
    hemiSky: [0.62, 0.76, 1.0], hemiGround: [0.38, 0.33, 0.27], hemiIntensity: 1.05, ambient: [0.36, 0.38, 0.42], ambientIntensity: 0.2,
    envIntensity: 0.85, exposure: 0.85, fogDensity: 0.0016,
  },
];

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerp3 = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/** Interpolated palette for a sun elevation. */
export function samplePalette(elevation: number): SkyPalette {
  let i = 0;
  while (i < KEYS.length - 1 && elevation > KEYS[i + 1].e) i++;
  const a = KEYS[i];
  const b = KEYS[Math.min(i + 1, KEYS.length - 1)];
  const t = a === b ? 0 : smoothstep(0, 1, (elevation - a.e) / (b.e - a.e));
  return {
    zenith: lerp3(a.zenith, b.zenith, t),
    horizon: lerp3(a.horizon, b.horizon, t),
    fog: lerp3(a.fog, b.fog, t),
    sunColor: lerp3(a.sunColor, b.sunColor, t),
    sunIntensity: lerp(a.sunIntensity, b.sunIntensity, t),
    hemiSky: lerp3(a.hemiSky, b.hemiSky, t),
    hemiGround: lerp3(a.hemiGround, b.hemiGround, t),
    hemiIntensity: lerp(a.hemiIntensity, b.hemiIntensity, t),
    ambient: lerp3(a.ambient, b.ambient, t),
    ambientIntensity: lerp(a.ambientIntensity, b.ambientIntensity, t),
    envIntensity: lerp(a.envIntensity, b.envIntensity, t),
    exposure: lerp(a.exposure, b.exposure, t),
    fogDensity: lerp(a.fogDensity, b.fogDensity, t),
  };
}
