/**
 * Player settings and graphics quality profiles (low / medium / high / auto).
 * Auto picks a profile from measured frame time during the first seconds of play.
 */
export type QualityLevel = 'low' | 'medium' | 'high';
export type QualitySetting = QualityLevel | 'auto';

export interface QualityProfile {
  pixelRatioCap: number;
  renderScale: number;
  antialias: boolean;
  shadows: boolean;
  shadowMapSize: number;
  dynamicLights: number;
  trafficCars: number;
  pedestrians: number;
  drawDistance: number;
  bloom: boolean;
  particles: number;
}

export const QUALITY_PROFILES: Record<QualityLevel, QualityProfile> = {
  low: { pixelRatioCap: 1, renderScale: 0.75, antialias: false, shadows: false, shadowMapSize: 512, dynamicLights: 2, trafficCars: 7, pedestrians: 10, drawDistance: 320, bloom: false, particles: 150 },
  medium: { pixelRatioCap: 1, renderScale: 0.9, antialias: true, shadows: true, shadowMapSize: 1024, dynamicLights: 3, trafficCars: 11, pedestrians: 12, drawDistance: 480, bloom: false, particles: 300 },
  high: { pixelRatioCap: 1.5, renderScale: 1, antialias: true, shadows: true, shadowMapSize: 2048, dynamicLights: 6, trafficCars: 15, pedestrians: 24, drawDistance: 700, bloom: true, particles: 600 },
};

export interface Settings {
  quality: QualitySetting;
  masterVolume: number;
  musicVolume: number;
  sfxVolume: number;
  cameraSensitivity: number;
  invertY: boolean;
  tractionControl: boolean;
  showFps: boolean;
  touchControls: 'auto' | 'on' | 'off';
  subtitles: boolean;
  /** in-car radio: 'shuffle', 'off' or a station id from src/audio/assets.ts RADIO_TRACKS */
  radioStation: string;
}

export const DEFAULT_SETTINGS: Settings = {
  quality: 'auto',
  masterVolume: 0.8,
  musicVolume: 0.5,
  sfxVolume: 0.9,
  cameraSensitivity: 1,
  invertY: false,
  tractionControl: true,
  showFps: false,
  touchControls: 'auto',
  subtitles: true,
  radioStation: 'shuffle',
};

const KEY = 'overdrive.settings.v1';

export function loadSettings(storage: Storage | null = safeStorage()): Settings {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings, storage: Storage | null = safeStorage()): void {
  try {
    storage?.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable (private mode) – settings stay in memory */
  }
}

export function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Initial guess before measuring: phones/tablets start low, desktops medium. */
export function guessQuality(isTouch: boolean, cores: number): QualityLevel {
  if (isTouch) return 'low';
  return cores >= 8 ? 'high' : 'medium';
}

/** Adaptive governor: decide a profile from average frame time (ms) at the current level. */
export function adaptQuality(current: QualityLevel, avgFrameMs: number): QualityLevel {
  if (avgFrameMs > 24) return current === 'high' ? 'medium' : 'low';
  if (avgFrameMs < 11 && current === 'low') return 'medium';
  if (avgFrameMs < 9 && current === 'medium') return 'high';
  return current;
}
