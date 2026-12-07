/**
 * Streaming music: each slot (menu / radio / pursuit) is an HTMLAudioElement routed through a
 * MediaElementAudioSourceNode, so large files stream instead of blocking boot or decoding into RAM.
 *
 *   slot gain ─┐
 *   slot gain ─┼─> tone (lowpass: muffled on foot / paused) ─> duck ─> music bus
 *   slot gain ─┘
 *
 * Slots crossfade with gain ramps; a faded-out slot is paused so the radio resumes where it left off.
 * Missing files never throw: a radio track that fails is skipped, a failed slot just stays silent.
 */
import { AUDIO_BASE, MENU_TRACK, PURSUIT_TRACK, RADIO_TRACKS, type MusicTrack } from './assets';

export type MusicMode = 'menu' | 'radio' | 'pursuit' | 'none';
export type SlotId = 'menu' | 'radio' | 'pursuit';

interface Slot {
  id: SlotId;
  el: HTMLAudioElement | null;
  gain: GainNode;
  track: MusicTrack | null;
  failed: Set<string>;
  pauseTimer: number;
  level: number;
}

export class MusicPlayer {
  private slots: Record<SlotId, Slot>;
  private tone: BiquadFilterNode;
  private duck: GainNode;
  private mode: MusicMode = 'none';
  private muffled = false;
  private ducked = 1;
  private radioOrder: MusicTrack[] = [];
  private radioIndex = 0;
  /** 'shuffle', 'off', or a RADIO_TRACKS id */
  private station = 'shuffle';
  onTrackChange: ((t: MusicTrack | null) => void) | null = null;

  constructor(private ctx: AudioContext, out: AudioNode) {
    this.duck = ctx.createGain();
    this.duck.connect(out);
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = 20000;
    this.tone.Q.value = 0.5;
    this.tone.connect(this.duck);
    const mk = (id: SlotId): Slot => {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(this.tone);
      return { id, el: null, gain, track: null, failed: new Set(), pauseTimer: 0, level: 0 };
    };
    this.slots = { menu: mk('menu'), radio: mk('radio'), pursuit: mk('pursuit') };
    this.reshuffle();
  }

  get currentMode(): MusicMode {
    return this.mode;
  }

  setStation(station: string): void {
    if (station === this.station) return;
    this.station = station;
    this.reshuffle();
    const s = this.slots.radio;
    if (s.el) {
      s.el.pause();
      s.track = null;
    }
    if (this.mode === 'radio') this.startRadio();
  }

  setMode(mode: MusicMode, fade = 1.5): void {
    if (mode === 'radio' && this.station === 'off') mode = 'none';
    if (mode === this.mode) return;
    this.mode = mode;
    const target: SlotId | null = mode === 'none' ? null : mode;
    for (const s of Object.values(this.slots)) {
      if (s.id === target) {
        if (s.id === 'radio') this.startRadio();
        else this.play(s, s.id === 'menu' ? MENU_TRACK : PURSUIT_TRACK, true);
        this.fadeTo(s, 1, s.id === 'pursuit' ? 0.6 : fade);
      } else this.fadeTo(s, 0, fade);
    }
  }

  /** Muffle (on foot, paused): low-pass and lower level, like hearing the car radio from outside. */
  setMuffled(on: boolean, cutoff = 900): void {
    if (on === this.muffled) return;
    this.muffled = on;
    const now = this.ctx.currentTime;
    this.tone.frequency.cancelScheduledValues(now);
    this.tone.frequency.setTargetAtTime(on ? cutoff : 20000, now, 0.25);
    this.applyDuck();
  }

  /** 1 = full level; lower values duck the music (dialogue, stings). */
  setDuck(level: number): void {
    if (Math.abs(level - this.ducked) < 0.01) return;
    this.ducked = level;
    this.applyDuck();
  }

  private applyDuck(): void {
    const now = this.ctx.currentTime;
    const v = this.ducked * (this.muffled ? 0.55 : 1);
    this.duck.gain.cancelScheduledValues(now);
    this.duck.gain.setTargetAtTime(v, now, 0.3);
  }

  skipRadio(): void {
    if (this.station !== 'shuffle') return;
    this.radioIndex = (this.radioIndex + 1) % this.radioOrder.length;
    this.slots.radio.track = null;
    if (this.mode === 'radio') this.startRadio();
  }

  /** true when the slot's track could not be streamed */
  slotFailed(id: SlotId): boolean {
    return this.slots[id].failed.size > 0 && (id !== 'radio' || this.slots.radio.failed.size >= this.radioOrder.length);
  }

  debug(): Record<string, unknown> {
    const out: Record<string, unknown> = { mode: this.mode, station: this.station, muffled: this.muffled, duck: this.ducked };
    for (const s of Object.values(this.slots)) {
      out[s.id] = {
        track: s.track?.id ?? null,
        src: s.el?.currentSrc || s.el?.src || null,
        paused: s.el ? s.el.paused : true,
        time: s.el ? Number(s.el.currentTime.toFixed(2)) : 0,
        level: s.level,
        gain: Number(s.gain.gain.value.toFixed(3)),
        failed: [...s.failed],
        error: s.el?.error ? s.el.error.code : null,
      };
    }
    return out;
  }

  // ------------------------------------------------------------------ internals

  private reshuffle(): void {
    const pinned = RADIO_TRACKS.find((t) => t.id === this.station);
    if (pinned) {
      this.radioOrder = [pinned];
    } else {
      this.radioOrder = [...RADIO_TRACKS];
      for (let i = this.radioOrder.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [this.radioOrder[i], this.radioOrder[j]] = [this.radioOrder[j], this.radioOrder[i]];
      }
    }
    this.radioIndex = 0;
  }

  private startRadio(): void {
    const s = this.slots.radio;
    if (s.track && s.el && !s.failed.has(s.track.id)) {
      this.play(s, s.track, false);
      return;
    }
    for (let n = 0; n < this.radioOrder.length; n++) {
      const t = this.radioOrder[(this.radioIndex + n) % this.radioOrder.length];
      if (!s.failed.has(t.id)) {
        this.radioIndex = (this.radioIndex + n) % this.radioOrder.length;
        this.play(s, t, false);
        return;
      }
    }
  }

  private element(s: Slot): HTMLAudioElement {
    if (s.el) return s.el;
    const el = new Audio();
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.addEventListener('ended', () => {
      if (s.id !== 'radio') return;
      if (this.radioOrder.length > 1) this.radioIndex = (this.radioIndex + 1) % this.radioOrder.length;
      s.track = null;
      if (this.mode === 'radio') this.startRadio();
      else el.currentTime = 0;
    });
    el.addEventListener('error', () => {
      if (!s.track) return;
      s.failed.add(s.track.id);
      console.warn(`[audio] music file unavailable: ${s.track.file}`);
      if (s.id === 'radio' && s.failed.size < this.radioOrder.length) {
        s.track = null;
        this.radioIndex = (this.radioIndex + 1) % this.radioOrder.length;
        if (this.mode === 'radio') this.startRadio();
      }
    });
    try {
      this.ctx.createMediaElementSource(el).connect(s.gain);
    } catch (e) {
      console.warn('[audio] media element source unavailable', e);
    }
    s.el = el;
    return el;
  }

  private play(s: Slot, track: MusicTrack, loop: boolean): void {
    if (s.failed.has(track.id)) return;
    const el = this.element(s);
    window.clearTimeout(s.pauseTimer);
    if (s.track?.id !== track.id) {
      s.track = track;
      el.loop = loop;
      el.src = AUDIO_BASE + track.file;
      if (s.id === 'radio') this.onTrackChange?.(track);
    }
    const p = el.play();
    if (p) p.catch(() => {
      /* autoplay refused or file missing: the error handler deals with missing files */
    });
  }

  private fadeTo(s: Slot, level: number, time: number): void {
    s.level = level;
    const now = this.ctx.currentTime;
    const g = s.gain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(level, now + Math.max(0.05, time));
    window.clearTimeout(s.pauseTimer);
    if (level === 0 && s.el) {
      const el = s.el;
      s.pauseTimer = window.setTimeout(() => {
        if (s.level === 0) {
          el.pause();
          if (s.id === 'pursuit') el.currentTime = 0;
        }
      }, time * 1000 + 200);
    }
  }
}
