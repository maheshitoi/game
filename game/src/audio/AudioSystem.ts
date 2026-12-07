/**
 * Game audio (WebAudio). Recorded samples where available, procedural sound as a per-sound fallback.
 *
 *  - player engine: four recorded loops (idle / on-load mid / on-load high / off-load) crossfaded by
 *    rpm with equal-power gains, each pitched by playbackRate = rpm / sampleRpm (see EngineAudio)
 *  - exhaust crackle on lift-off, gear-change clunk, nitro whoosh (procedural noise)
 *  - tyre squeal loop driven by slip; wind by speed (procedural)
 *  - police siren loop: distance-attenuated, panned, Doppler-ish pitch from distance rate
 *  - horn, impacts (light / metal / heavy + glass), explosion, doors, city ambience bed
 *  - music: streamed menu / in-car radio / pursuit tracks with crossfades and ducking (MusicPlayer)
 *
 * The context is created on the first user gesture (browser autoplay policy). Samples load in the
 * background after that and never block boot; anything that fails to load keeps its procedural sound.
 */
import { AUDIO_BASE, ENGINE_LAYERS, LOOP_PAD, SFX_LOOPS, SFX_SHOTS, dopplerFactor, type LoopInfo } from './assets';
import { EngineAudio } from './EngineAudio';
import { MusicPlayer, type MusicMode } from './MusicPlayer';

export interface AudioUpdateState {
  driving: boolean; rpm: number; redline: number; throttle: number; slip: number; speed: number; nitro: boolean;
  sirenDistance: number; sirenPan: number; heat: number; paused: boolean;
  /** current gear (-1 reverse); used for shift sounds */
  gear?: number;
  /** a dialogue line / subtitle is showing: duck the music */
  dialogue?: boolean;
}

export type AudioScene = 'menu' | 'playing' | 'paused' | 'garage' | 'result';

type ShotId = keyof typeof SFX_SHOTS;
type LoopId = keyof typeof SFX_LOOPS;

export class AudioSystem {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private music!: GainNode;
  /** continuous in-world sounds (engine, tyres, wind, siren, ambience); muted outside gameplay */
  private world!: GainNode;
  private engine: { o1: OscillatorNode; o2: OscillatorNode; gain: GainNode; filter: BiquadFilterNode; noiseGain: GainNode } | null = null;
  private squeal: { gain: GainNode; filter: BiquadFilterNode } | null = null;
  private wind: { gain: GainNode; filter: BiquadFilterNode } | null = null;
  private siren: { osc: OscillatorNode; gain: GainNode; pan: StereoPannerNode } | null = null;
  private ambience: GainNode | null = null;
  private pulse: { gain: GainNode; osc: OscillatorNode; lfo: OscillatorNode } | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private sirenT = 0;

  // sample-based parts (null until decoded)
  private buffers = new Map<string, AudioBuffer>();
  private failed = new Set<string>();
  private sampleEngine: EngineAudio | null = null;
  private tyreLoop: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private sirenLoop: { src: AudioBufferSourceNode; gain: GainNode; pan: StereoPannerNode } | null = null;
  private ambienceLoop: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private nitroHiss: { gain: GainNode; filter: BiquadFilterNode } | null = null;
  private musicPlayer: MusicPlayer | null = null;
  private loading: Promise<void> | null = null;

  // state tracking
  private lastT = 0;
  private prevSirenDist = Infinity;
  private sirenRate = 1;
  private prevGear = 1;
  private prevThrottle = 0;
  private prevNitro = false;
  private crackleUntil = 0;
  private nextPop = 0;
  private scene: AudioScene = 'menu';
  private driving = false;
  private pursuit = false;
  private pursuitSince = 0;
  private stingUntil = 0;
  private dialogue = false;
  private station = 'shuffle';
  private lastState: AudioUpdateState | null = null;

  volumes = { master: 0.8, music: 0.5, sfx: 0.9 };

  get ready(): boolean {
    return !!this.ctx;
  }

  /** Must be called from a user gesture handler. */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.sfx = ctx.createGain();
    this.sfx.connect(this.master);
    this.music = ctx.createGain();
    this.music.connect(this.master);
    this.world = ctx.createGain();
    this.world.gain.value = this.scene === 'playing' ? 1 : 0;
    this.world.connect(this.sfx);
    this.applyVolumes();

    const len = ctx.sampleRate * 2;
    this.noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    // procedural engine (fallback until / unless the recorded loops decode)
    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    o1.type = 'sawtooth';
    o2.type = 'square';
    o2.detune.value = 7;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 3;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const g2 = ctx.createGain();
    g2.gain.value = 0.35;
    o1.connect(filter);
    o2.connect(g2).connect(filter);
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0;
    this.noiseSource().connect(noiseGain).connect(filter);
    filter.connect(gain).connect(this.world);
    o1.start();
    o2.start();
    this.engine = { o1, o2, gain, filter, noiseGain };

    // nitro hiss (procedural, always)
    const nf = ctx.createBiquadFilter();
    nf.type = 'bandpass';
    nf.frequency.value = 2500;
    nf.Q.value = 0.7;
    const ng = ctx.createGain();
    ng.gain.value = 0;
    this.noiseSource().connect(nf).connect(ng).connect(this.world);
    this.nitroHiss = { gain: ng, filter: nf };

    // procedural tyre squeal (fallback)
    const sf = ctx.createBiquadFilter();
    sf.type = 'bandpass';
    sf.frequency.value = 1400;
    sf.Q.value = 6;
    const sg = ctx.createGain();
    sg.gain.value = 0;
    this.noiseSource().connect(sf).connect(sg).connect(this.world);
    this.squeal = { gain: sg, filter: sf };

    // wind (procedural)
    const wf = ctx.createBiquadFilter();
    wf.type = 'lowpass';
    wf.frequency.value = 400;
    const wg = ctx.createGain();
    wg.gain.value = 0;
    this.noiseSource().connect(wf).connect(wg).connect(this.world);
    this.wind = { gain: wg, filter: wf };

    // procedural siren (fallback)
    const so = ctx.createOscillator();
    so.type = 'triangle';
    const sgain = ctx.createGain();
    sgain.gain.value = 0;
    const pan = ctx.createStereoPanner();
    so.connect(sgain).connect(pan).connect(this.world);
    so.start();
    this.siren = { osc: so, gain: sgain, pan };

    // procedural ambience rumble (fallback)
    const af = ctx.createBiquadFilter();
    af.type = 'lowpass';
    af.frequency.value = 220;
    this.ambience = ctx.createGain();
    this.ambience.gain.value = 0.05;
    this.noiseSource().connect(af).connect(this.ambience).connect(this.world);

    // procedural pursuit pulse: only used when the pursuit track can't be streamed
    const po = ctx.createOscillator();
    po.type = 'sawtooth';
    po.frequency.value = 55;
    const pf = ctx.createBiquadFilter();
    pf.type = 'lowpass';
    pf.frequency.value = 300;
    const pg = ctx.createGain();
    pg.gain.value = 0;
    const lfo = ctx.createOscillator();
    lfo.type = 'square';
    lfo.frequency.value = 4;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.5;
    const gate = ctx.createGain();
    gate.gain.value = 0.5;
    lfo.connect(lfoGain).connect(gate.gain);
    po.connect(pf).connect(gate).connect(pg).connect(this.music);
    po.start();
    lfo.start();
    this.pulse = { gain: pg, osc: po, lfo };

    // streamed music
    try {
      this.musicPlayer = new MusicPlayer(ctx, this.music);
      this.musicPlayer.setStation(this.station);
    } catch (e) {
      console.warn('[audio] music unavailable', e);
    }
    this.applyMusicMode();

    // recorded samples load in the background
    this.loading = this.loadSamples();
  }

  applyVolumes(): void {
    if (!this.ctx) return;
    this.master.gain.value = this.volumes.master;
    this.music.gain.value = this.volumes.music;
    this.sfx.gain.value = this.volumes.sfx;
  }

  suspend(): void {
    void this.ctx?.suspend();
  }
  resume(): void {
    void this.ctx?.resume();
  }

  /** In-car radio: 'shuffle', 'off' or a station (track) id from RADIO_TRACKS. */
  setRadioStation(station: string): void {
    this.station = station;
    this.musicPlayer?.setStation(station);
    this.applyMusicMode();
  }

  /** Called every frame with the game's top-level state; drives music and mutes world sounds outside play. */
  setScene(scene: AudioScene, driving: boolean): void {
    if (scene === this.scene && driving === this.driving) return;
    this.scene = scene;
    this.driving = driving;
    if (scene !== 'playing') this.pursuit = false;
    if (this.ctx) {
      const now = this.ctx.currentTime;
      this.world.gain.cancelScheduledValues(now);
      this.world.gain.setTargetAtTime(scene === 'playing' ? 1 : 0, now, 0.08);
    }
    this.applyMusicMode();
  }

  /** Mission passed: short sting over ducked music. */
  missionPassed(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.stingUntil = performance.now() + 3200;
    this.musicPlayer?.setDuck(0.25);
    const now = ctx.currentTime;
    const notes = [261.63, 329.63, 392.0, 523.25, 659.25];
    notes.forEach((f, i) => {
      const t = now + i * 0.09;
      for (const det of [-6, 6]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.detune.value = det;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(600, t);
        lp.frequency.exponentialRampToValueAtTime(3200, t + 0.25);
        lp.frequency.exponentialRampToValueAtTime(900, t + 2.2);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.05, t + 0.04);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 2.4);
        o.connect(lp).connect(g).connect(this.music);
        o.start(t);
        o.stop(t + 2.5);
      }
    });
    window.setTimeout(() => {
      if (performance.now() >= this.stingUntil - 50) this.musicPlayer?.setDuck(this.dialogue ? 0.45 : 1);
    }, 3250);
  }

  /** Car door open + close (entering or leaving the car). */
  door(): void {
    if (!this.shot('doorOpen', 0.5)) this.blip(300, 0.15, 0.06);
    window.setTimeout(() => this.shot('doorClose', 0.7, 0.95 + Math.random() * 0.1), 420);
  }

  private noiseSource(): AudioBufferSourceNode {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.start(0, Math.random() * 1.5);
    return src;
  }

  /** Per-frame update of continuous sounds. */
  update(dt: number, s: AudioUpdateState): void {
    const ctx = this.ctx;
    if (!ctx || !this.engine) return;
    this.lastState = s;
    const nowMs = performance.now();
    // Game passes dt = 0; measure real time ourselves.
    const realDt = this.lastT ? Math.min(0.1, (nowMs - this.lastT) / 1000) : 0;
    this.lastT = nowMs;
    dt = dt > 0 ? dt : realDt;
    const now = ctx.currentTime;
    const tc = 0.05;
    const live = s.driving && !s.paused;
    const rpmN = s.rpm / s.redline;

    // ---- engine
    const e = this.engine;
    if (this.sampleEngine) {
      e.gain.gain.setTargetAtTime(0, now, 0.1);
      this.sampleEngine.update(now, live, s.rpm, s.redline, s.throttle);
    } else {
      const base = 28 + rpmN * 150;
      e.o1.frequency.setTargetAtTime(base, now, tc);
      e.o2.frequency.setTargetAtTime(base * 0.5, now, tc);
      e.filter.frequency.setTargetAtTime(300 + rpmN * 2200 + s.throttle * 900, now, tc);
      e.gain.gain.setTargetAtTime(live ? 0.06 + s.throttle * 0.1 + rpmN * 0.05 : 0, now, 0.1);
      e.noiseGain.gain.setTargetAtTime(0.08 * s.throttle, now, tc);
    }
    // gear changes
    const gear = s.gear ?? this.prevGear;
    if (live && gear !== this.prevGear && gear > 0 && this.prevGear > 0) {
      const up = gear > this.prevGear;
      this.shot('gearShift', up ? 0.35 : 0.3, up ? 1 : 1.08);
      this.sampleEngine?.shift(now, up);
      if (up && rpmN > 0.75) this.pops(now, 1 + Math.floor(Math.random() * 2));
    }
    this.prevGear = gear;
    // lift-off crackle: throttle released at high rpm, then sporadic overrun pops
    if (live && this.prevThrottle > 0.6 && s.throttle < 0.2 && rpmN > 0.5) {
      this.crackleUntil = now + 0.5 + rpmN * 0.6;
      this.pops(now, 2 + Math.floor(Math.random() * 3));
    }
    if (live && s.throttle < 0.15 && rpmN > 0.45 && now < this.crackleUntil && now >= this.nextPop) {
      this.pops(now, 1);
      this.nextPop = now + 0.06 + Math.random() * 0.18;
    }
    this.prevThrottle = s.throttle;
    // nitro whoosh + hiss
    if (live && s.nitro && !this.prevNitro) this.whoosh();
    this.prevNitro = s.nitro;
    this.nitroHiss!.gain.gain.setTargetAtTime(live && s.nitro ? 0.07 : 0, now, s.nitro ? 0.05 : 0.25);
    this.nitroHiss!.filter.frequency.setTargetAtTime(1800 + rpmN * 2500, now, 0.1);

    // ---- tyres
    const squeal = live ? Math.min(1, Math.max(0, s.slip - 0.25) * 1.6) : 0;
    if (this.tyreLoop) {
      this.squeal!.gain.gain.setTargetAtTime(0, now, 0.05);
      this.tyreLoop.gain.gain.setTargetAtTime(squeal * 0.55, now, 0.06);
      this.tyreLoop.src.playbackRate.setTargetAtTime(0.85 + Math.min(1, s.slip) * 0.25 + Math.min(1, s.speed / 60) * 0.1, now, 0.1);
    } else {
      this.squeal!.gain.gain.setTargetAtTime(live ? Math.min(0.12, Math.max(0, s.slip - 0.25) * 0.18) : 0, now, 0.05);
      this.squeal!.filter.frequency.setTargetAtTime(1200 + s.slip * 500, now, 0.1);
    }
    this.wind!.gain.gain.setTargetAtTime(s.paused ? 0 : Math.min(0.12, s.speed * 0.0022), now, 0.2);
    this.wind!.filter.frequency.setTargetAtTime(200 + s.speed * 12, now, 0.2);

    // ---- siren: nearest unit, distance attenuation, pan, Doppler-ish pitch
    const dist = s.sirenDistance;
    const sirenOn = !s.paused && Number.isFinite(dist);
    const near = sirenOn ? Math.max(0, 1 - dist / 160) : 0;
    if (sirenOn && Number.isFinite(this.prevSirenDist) && dt > 0 && Math.abs(dist - this.prevSirenDist) < 15) {
      const radial = Math.max(-60, Math.min(60, (dist - this.prevSirenDist) / dt));
      this.sirenRate += (dopplerFactor(radial) - this.sirenRate) * Math.min(1, dt * 4);
    } else if (!sirenOn) this.sirenRate = 1;
    this.prevSirenDist = sirenOn ? dist : Infinity;
    const pan = Math.max(-1, Math.min(1, s.sirenPan));
    if (this.sirenLoop) {
      this.siren!.gain.gain.setTargetAtTime(0, now, 0.1);
      this.sirenLoop.gain.gain.setTargetAtTime(near * near * 0.5 + near * 0.12, now, 0.1);
      this.sirenLoop.pan.pan.setTargetAtTime(pan * 0.85, now, 0.1);
      this.sirenLoop.src.playbackRate.setTargetAtTime(this.sirenRate, now, 0.08);
    } else {
      this.sirenT += dt;
      const sr = this.siren!;
      const wail = (700 + (Math.sin(this.sirenT * 2.4) * 0.5 + 0.5) * 650) * this.sirenRate;
      sr.osc.frequency.setTargetAtTime(wail, now, 0.02);
      sr.gain.gain.setTargetAtTime(near * 0.09, now, 0.1);
      sr.pan.pan.setTargetAtTime(pan, now, 0.1);
    }

    // ---- ambience: louder on foot, muffled by the cabin while driving
    if (this.ambienceLoop) {
      this.ambience!.gain.setTargetAtTime(0, now, 0.3);
      this.ambienceLoop.gain.gain.setTargetAtTime(s.paused ? 0 : s.driving ? 0.12 : 0.26, now, 0.6);
    }

    // ---- music: pursuit when heat >= 2, back to radio once heat has cleared
    const t = nowMs / 1000;
    if (!this.pursuit && s.heat >= 2 && !s.paused) {
      this.pursuit = true;
      this.pursuitSince = t;
    } else if (this.pursuit && s.heat === 0 && t - this.pursuitSince > 4) this.pursuit = false;
    this.driving = s.driving;
    this.dialogue = !!s.dialogue;
    this.applyMusicMode();
    const pursuitTrackOk = !!this.musicPlayer && !this.musicPlayer.slotFailed('pursuit');
    const p = this.pulse!;
    const pulseOn = !s.paused && s.heat > 0 && !pursuitTrackOk;
    p.gain.gain.setTargetAtTime(pulseOn ? 0.05 + s.heat * 0.015 : 0, now, 0.6);
    p.lfo.frequency.setTargetAtTime(3 + s.heat, now, 0.5);
  }

  private applyMusicMode(): void {
    const m = this.musicPlayer;
    if (!m) return;
    let mode: MusicMode;
    if (this.scene === 'menu') mode = 'menu';
    else if (this.pursuit) mode = 'pursuit';
    else mode = 'radio';
    m.setMode(mode);
    // on foot the radio sounds like it is coming from the parked car; menus/pause muffle too
    const muffled = this.scene === 'paused' || this.scene === 'garage' || (this.scene === 'playing' && !this.driving && mode === 'radio');
    m.setMuffled(muffled, this.scene === 'playing' ? 700 : 1100);
    if (performance.now() >= this.stingUntil) m.setDuck(this.dialogue ? 0.45 : 1);
  }

  impact(strength: number): void {
    const vol = Math.min(1, 0.2 + strength * 0.06);
    let played = false;
    if (strength < 5) played = this.shot(Math.random() < 0.5 ? 'impactLight' : 'impactMetal', vol * 0.8, 0.9 + Math.random() * 0.25);
    else {
      played = this.shot('impactHeavy', vol, 0.85 + Math.random() * 0.2);
      this.shot('impactMetal', vol * 0.7, 0.75 + Math.random() * 0.2);
      if (strength > 10) this.shot('glass', vol * 0.6, 0.95 + Math.random() * 0.1);
    }
    // low-end thump from the procedural layer always adds weight
    this.burst(Math.min(0.6, 0.08 + strength * 0.03) * (played ? 0.5 : 1), 0.25 + Math.min(0.4, strength * 0.02), played ? 220 : 900, 'lowpass');
  }

  horn(volume = 0.12): void {
    // player horn = 0.1; distant traffic horns are quieter and vary in pitch
    const player = volume >= 0.1;
    if (this.shot('horn', Math.min(1, volume * 6), player ? 1 : 0.85 + Math.random() * 0.3)) return;
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(volume, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    g.connect(this.sfx);
    for (const f of [392, 494]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(g);
      o.start(now);
      o.stop(now + 0.45);
    }
  }

  blip(freq = 880, dur = 0.08, vol = 0.08): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    o.connect(g).connect(this.sfx);
    o.start(now);
    o.stop(now + dur);
  }

  chime(): void {
    [660, 880, 1320].forEach((f, i) => setTimeout(() => this.blip(f, 0.25, 0.09), i * 110));
  }

  explosion(): void {
    const played = this.shot('explosion', 1);
    this.burst(played ? 0.5 : 0.8, 1.6, played ? 160 : 400, 'lowpass');
  }

  /** Snapshot for tests / debugging (window.overdrive.audio.debugState()). */
  debugState(): Record<string, unknown> {
    const buffers: Record<string, number> = {};
    for (const [k, b] of this.buffers) buffers[k] = Number(b.duration.toFixed(3));
    return {
      context: this.ctx?.state ?? 'none',
      scene: this.scene,
      buffers,
      failed: [...this.failed],
      engine: this.sampleEngine ? this.sampleEngine.debug() : 'procedural',
      tyre: this.tyreLoop ? Number(this.tyreLoop.gain.gain.value.toFixed(3)) : 'procedural',
      siren: this.sirenLoop ? { gain: Number(this.sirenLoop.gain.gain.value.toFixed(3)), rate: Number(this.sirenLoop.src.playbackRate.value.toFixed(3)) } : 'procedural',
      ambience: this.ambienceLoop ? Number(this.ambienceLoop.gain.gain.value.toFixed(3)) : 'procedural',
      music: this.musicPlayer?.debug() ?? null,
      last: this.lastState,
    };
  }

  /** Resolves once every sample has loaded or failed (for tests). */
  whenLoaded(): Promise<void> {
    return this.loading ?? Promise.resolve();
  }

  // ------------------------------------------------------------------ samples

  private async load(file: string): Promise<AudioBuffer | null> {
    const ctx = this.ctx!;
    try {
      const res = await fetch(AUDIO_BASE + file);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.arrayBuffer();
      const buf = await new Promise<AudioBuffer>((resolve, reject) => {
        // callback form for older Safari
        const p = ctx.decodeAudioData(data, resolve, reject);
        if (p && typeof p.catch === 'function') p.catch(reject);
      });
      this.buffers.set(file, buf);
      return buf;
    } catch (e) {
      this.failed.add(file);
      console.warn(`[audio] sample unavailable, using procedural sound: ${file}`, e);
      return null;
    }
  }

  private async loadSamples(): Promise<void> {
    const loops = Object.entries(SFX_LOOPS) as [LoopId, LoopInfo][];
    const engineEntries = Object.entries(ENGINE_LAYERS);
    const jobs: Promise<unknown>[] = [];
    // engine first: it is what the player hears most
    jobs.push(
      Promise.all(engineEntries.map(([, l]) => this.load(l.file))).then((bufs) => {
        const layers = engineEntries.map(([id, info], i) => ({ id, info, buffer: bufs[i] })).filter((l) => l.buffer) as ConstructorParameters<typeof EngineAudio>[2];
        // need at least one on-load layer to be convincing
        if (layers.some((l) => l.id === 'mid' || l.id === 'high')) this.sampleEngine = new EngineAudio(this.ctx!, this.world, layers);
      }),
    );
    for (const [id, info] of loops) jobs.push(this.load(info.file).then((b) => b && this.startLoop(id, b, info)));
    for (const file of Object.values(SFX_SHOTS)) jobs.push(this.load(file));
    await Promise.all(jobs);
  }

  private startLoop(id: LoopId, buffer: AudioBuffer, info: LoopInfo): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.loopStart = LOOP_PAD;
    src.loopEnd = Math.min(buffer.duration, LOOP_PAD + info.loop);
    const gain = ctx.createGain();
    gain.gain.value = 0;
    if (id === 'siren') {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 350;
      const pan = ctx.createStereoPanner();
      src.connect(hp).connect(gain).connect(pan).connect(this.world);
      this.sirenLoop = { src, gain, pan };
    } else {
      src.connect(gain).connect(this.world);
      if (id === 'tyre') this.tyreLoop = { src, gain };
      else this.ambienceLoop = { src, gain };
    }
    src.start(0, LOOP_PAD + Math.random() * info.loop * 0.9);
  }

  /** Play a one-shot sample; returns false when it isn't loaded (caller falls back). */
  private shot(id: ShotId, volume: number, rate = 1): boolean {
    const ctx = this.ctx;
    const buf = this.buffers.get(SFX_SHOTS[id]);
    if (!ctx || !buf) return false;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = volume;
    src.connect(g).connect(this.sfx);
    src.start();
    return true;
  }

  /** Exhaust pops: short band-passed noise cracks. */
  private pops(at: number, count: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuffer) return;
    let t = at;
    for (let i = 0; i < count; i++) {
      t += 0.03 + Math.random() * 0.09;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 180 + Math.random() * 500;
      bp.Q.value = 1.2;
      const g = ctx.createGain();
      const dur = 0.025 + Math.random() * 0.05;
      const v = 0.25 + Math.random() * 0.35;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(v, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(bp).connect(g).connect(this.world);
      src.start(t, Math.random() * 1.5);
      src.stop(t + dur + 0.02);
    }
  }

  private whoosh(): void {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.5;
    bp.frequency.setValueAtTime(400, now);
    bp.frequency.exponentialRampToValueAtTime(4000, now + 0.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.35, now + 0.12);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.8);
    src.connect(bp).connect(g).connect(this.world);
    src.start(now, Math.random());
    src.stop(now + 0.85);
  }

  private burst(vol: number, dur: number, freq: number, type: BiquadFilterType): void {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(f).connect(g).connect(this.sfx);
    src.start(now, Math.random());
    src.stop(now + dur);
  }
}
