/**
 * Procedural combat sounds (WebAudio synthesis, no samples): gunshots, dry click, reload,
 * punch thuds, bullet whiz/ricochet. Routed into the game's SFX bus so the volume settings apply.
 *
 * AudioSystem keeps its context private; we read it through a narrow structural cast and stay
 * silent if the shape ever changes (audio is owned by another module).
 */
import type { AudioSystem } from '../audio/AudioSystem';

interface AudioInternals {
  ctx: AudioContext | null;
  sfx?: GainNode;
}

export class CombatAudio {
  private noise: AudioBuffer | null = null;
  private lastShot = 0;

  constructor(private audio: AudioSystem) {}

  private io(): { ctx: AudioContext; out: AudioNode } | null {
    const a = this.audio as unknown as AudioInternals;
    const ctx = a.ctx;
    if (!ctx || ctx.state !== 'running') return null;
    const out = a.sfx && typeof a.sfx.connect === 'function' ? a.sfx : ctx.destination;
    if (!this.noise) {
      const len = Math.floor(ctx.sampleRate * 0.6);
      this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    return { ctx, out };
  }

  /**
   * @param kind 'pistol' | 'smg' | 'police'
   * @param distance metres from the listener (attenuates and darkens the shot)
   * @param pan -1..1
   */
  gunshot(kind: 'pistol' | 'smg' | 'police', distance = 0, pan = 0): void {
    const io = this.io();
    if (!io) return;
    const { ctx, out } = io;
    const now = ctx.currentTime;
    // limit voice count for automatic fire
    if (now - this.lastShot < 0.03) return;
    this.lastShot = now;
    const vol = Math.max(0.05, 1 / (1 + distance * 0.06)) * (kind === 'smg' ? 0.5 : 0.62);
    const bright = Math.max(900, 7000 - distance * 120);
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(out);

    // crack: band-passed noise with a very fast decay
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = kind === 'smg' ? 1.25 : 1;
    const bp = ctx.createBiquadFilter();
    bp.type = 'lowpass';
    bp.frequency.setValueAtTime(bright, now);
    bp.frequency.exponentialRampToValueAtTime(400, now + 0.18);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(vol, now + 0.003);
    g.gain.exponentialRampToValueAtTime(vol * 0.25, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, now + (kind === 'smg' ? 0.16 : 0.32));
    src.connect(bp).connect(g).connect(p);
    src.start(now, Math.random() * 0.3, 0.4);

    // body: short pitched-down thump
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(kind === 'smg' ? 170 : 140, now);
    o.frequency.exponentialRampToValueAtTime(45, now + 0.12);
    const og = ctx.createGain();
    og.gain.setValueAtTime(vol * 0.9, now);
    og.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    o.connect(og).connect(p);
    o.start(now);
    o.stop(now + 0.16);

    // tail: city slap-back echo for nearby shots
    if (distance < 40) {
      const e = ctx.createBufferSource();
      e.buffer = this.noise;
      const ef = ctx.createBiquadFilter();
      ef.type = 'bandpass';
      ef.frequency.value = 900;
      ef.Q.value = 0.7;
      const eg = ctx.createGain();
      eg.gain.setValueAtTime(0.0001, now + 0.09);
      eg.gain.exponentialRampToValueAtTime(vol * 0.12, now + 0.11);
      eg.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);
      e.connect(ef).connect(eg).connect(p);
      e.start(now + 0.09, Math.random() * 0.1, 0.45);
    }
  }

  dryClick(): void {
    this.tick(2400, 0.08, 0.02);
  }

  reload(): void {
    this.tick(1500, 0.07, 0.03);
    const io = this.io();
    if (!io) return;
    setTimeout(() => this.tick(1100, 0.09, 0.04), 380);
  }

  reloaded(): void {
    this.tick(1900, 0.1, 0.03);
  }

  swap(): void {
    this.tick(900, 0.05, 0.05);
  }

  punch(hit: boolean): void {
    const io = this.io();
    if (!io) return;
    const { ctx, out } = io;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = hit ? 700 : 2500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(hit ? 0.5 : 0.08, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + (hit ? 0.12 : 0.09));
    src.connect(f).connect(g).connect(out);
    src.start(now, Math.random() * 0.3, 0.15);
  }

  /** a round passing close to the player */
  whiz(pan = 0): void {
    const io = this.io();
    if (!io) return;
    const { ctx, out } = io;
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(2600, now);
    o.frequency.exponentialRampToValueAtTime(900, now + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.07, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    o.connect(g).connect(p).connect(out);
    o.start(now);
    o.stop(now + 0.15);
  }

  private tick(freq: number, vol: number, dur: number): void {
    const io = this.io();
    if (!io) return;
    const { ctx, out } = io;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = 4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(f).connect(g).connect(out);
    src.start(now, Math.random() * 0.3, dur + 0.02);
  }
}
