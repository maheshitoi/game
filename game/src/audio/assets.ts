/**
 * Audio asset table (files live in public/assets/audio, credits in public/assets/audio/CREDITS.md).
 * Loop files are written by the asset pipeline as  [tail pad | loop | head pad]  so that the
 * loop window stays seamless even if a decoder adds or trims a few priming samples:
 * play with loopStart = LOOP_PAD and loopEnd = LOOP_PAD + loopLength.
 */
export const AUDIO_BASE = `${import.meta.env.BASE_URL}assets/audio/`;
export const LOOP_PAD = 0.25;

export interface LoopInfo {
  file: string;
  /** seconds of the seamless loop window (starting at LOOP_PAD) */
  loop: number;
}

export interface EngineLayerInfo extends LoopInfo {
  /** engine speed the recording was made at (rpm); playbackRate = rpm / sampleRpm */
  sampleRpm: number;
  /** rpm (at an 8200 rpm redline) where this layer is loudest */
  centerRpm: number;
  minRate: number;
  maxRate: number;
}

export const ENGINE_LAYERS = {
  idle: { file: 'engine/idle.mp3', loop: 2.5, sampleRpm: 950, centerRpm: 900, minRate: 0.8, maxRate: 2.0 },
  mid: { file: 'engine/onload_mid.mp3', loop: 3.7, sampleRpm: 2600, centerRpm: 3000, minRate: 0.5, maxRate: 2.2 },
  high: { file: 'engine/onload_high.mp3', loop: 0.5, sampleRpm: 6000, centerRpm: 6000, minRate: 0.5, maxRate: 1.6 },
  /** off-throttle (overrun) texture, blended in when the driver lifts */
  off: { file: 'engine/offload.mp3', loop: 0.7, sampleRpm: 2600, centerRpm: 3000, minRate: 0.5, maxRate: 2.4 },
} satisfies Record<string, EngineLayerInfo>;

export const SFX_LOOPS = {
  tyre: { file: 'sfx/tyre_squeal.mp3', loop: 2.7 },
  siren: { file: 'sfx/siren_wail.mp3', loop: 5.1 },
  ambience: { file: 'sfx/city_ambience.mp3', loop: 28.0 },
} satisfies Record<string, LoopInfo>;

export const SFX_SHOTS = {
  horn: 'sfx/horn.mp3',
  impactHeavy: 'sfx/impact_heavy.mp3',
  impactMetal: 'sfx/impact_metal.mp3',
  impactLight: 'sfx/impact_light.mp3',
  glass: 'sfx/glass_break.mp3',
  explosion: 'sfx/explosion.mp3',
  doorOpen: 'sfx/door_open.mp3',
  doorClose: 'sfx/door_close.mp3',
  gearShift: 'sfx/gear_shift.mp3',
} as const;

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  file: string;
}

export const MENU_TRACK: MusicTrack = { id: 'menu', title: 'Cyberpunk Moonlight Sonata', artist: 'Joth', file: 'music/menu_cyberpunk_moonlight_sonata.mp3' };
export const PURSUIT_TRACK: MusicTrack = { id: 'pursuit', title: 'Chase', artist: 'Ted Kerr (Wolfgang_)', file: 'music/pursuit_chase.mp3' };
export const RADIO_TRACKS: MusicTrack[] = [
  { id: 'midnight_drive', title: 'Midnight Drive', artist: 'congusbongus', file: 'music/radio_midnight_drive.mp3' },
  { id: 'synth_wave', title: 'Synth Wave', artist: 'Alex McCulloch (Pro Sensory)', file: 'music/radio_synth_wave.mp3' },
  { id: 'space_city', title: 'Space City', artist: 'MintoDog', file: 'music/radio_space_city.mp3' },
  { id: 'chill_lofi', title: 'Chill Lofi Inspired', artist: 'omfgdude', file: 'music/radio_chill_lofi.mp3' },
];

/** Equal-power crossfade weights for layers placed at increasing centre positions. */
export function crossfadeWeights(x: number, centers: number[]): number[] {
  const w = centers.map(() => 0);
  if (!centers.length) return w;
  if (x <= centers[0]) {
    w[0] = 1;
    return w;
  }
  const last = centers.length - 1;
  if (x >= centers[last]) {
    w[last] = 1;
    return w;
  }
  for (let i = 0; i < last; i++) {
    if (x >= centers[i] && x <= centers[i + 1]) {
      const t = (x - centers[i]) / (centers[i + 1] - centers[i]);
      w[i] = Math.cos((t * Math.PI) / 2);
      w[i + 1] = Math.sin((t * Math.PI) / 2);
      break;
    }
  }
  return w;
}

/** Doppler factor for a source moving away at `radialSpeed` m/s (negative = approaching). */
export function dopplerFactor(radialSpeed: number, limit = 0.15): number {
  const f = 343 / (343 + radialSpeed);
  return Math.max(1 - limit, Math.min(1 + limit, f));
}
