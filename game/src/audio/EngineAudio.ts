/**
 * Sample-based engine: recorded loops at known engine speeds, all running continuously.
 *
 *  - layer weights: equal-power crossfade by rpm between the layers' centre rpms
 *    (idle -> on-load mid -> on-load high), scaled to the car's redline
 *  - pitch: playbackRate = rpm / sampleRpm, clamped to the layer's sane range
 *  - load: throttle (smoothed) blends the on-load layers against the off-load (overrun) loop and
 *    opens a low-pass "exhaust" filter; lifting off sounds duller and quieter
 *  - shifts: a short level dip (upshift) or flare (downshift blip)
 */
import { crossfadeWeights, type EngineLayerInfo } from './assets';

interface Layer {
  id: string;
  info: EngineLayerInfo;
  src: AudioBufferSourceNode;
  gain: GainNode;
  weight: number;
  rate: number;
}

const REF_REDLINE = 8200;

export class EngineAudio {
  private layers: Layer[];
  private onLoad: Layer[];
  private off: Layer | null;
  private filter: BiquadFilterNode;
  private out: GainNode;
  private shiftGain: GainNode;
  private load = 0;
  private level = 0;

  constructor(ctx: AudioContext, dest: AudioNode, layers: { id: string; info: EngineLayerInfo; buffer: AudioBuffer }[]) {
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.shiftGain = ctx.createGain();
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 4000;
    this.filter.Q.value = 0.8;
    this.filter.connect(this.shiftGain).connect(this.out).connect(dest);
    this.layers = layers.map(({ id, info, buffer }) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.loopStart = 0.25;
      src.loopEnd = Math.min(buffer.duration, 0.25 + info.loop);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(this.filter);
      src.start(0, 0.25 + Math.random() * info.loop * 0.9);
      return { id, info, src, gain, weight: 0, rate: 1 };
    });
    // on-load layers ordered by centre rpm; idle counts as the bottom of that ladder
    this.onLoad = this.layers.filter((l) => l.id !== 'off').sort((a, b) => a.info.centerRpm - b.info.centerRpm);
    this.off = this.layers.find((l) => l.id === 'off') ?? null;
  }

  update(now: number, live: boolean, rpm: number, redline: number, throttle: number): void {
    // smooth the load so quick taps don't flutter the mix
    this.load += (throttle - this.load) * 0.25;
    const scale = redline / REF_REDLINE;
    const rpmN = Math.max(0, Math.min(1.05, rpm / redline));
    const centers = this.onLoad.map((l) => l.info.centerRpm * scale);
    const w = crossfadeWeights(rpm, centers);
    const load = Math.max(0, Math.min(1, this.load));
    const idleW = this.onLoad[0]?.id === 'idle' ? w[0] : 0;
    // how much the overrun loop replaces the on-load layers when off throttle (not at idle)
    const overrun = this.off ? (1 - load) * (1 - idleW) * 0.75 : 0;
    this.onLoad.forEach((l, i) => {
      const loadGain = l.id === 'idle' ? 1 : 0.45 + 0.55 * load;
      l.weight = w[i] * loadGain * (1 - overrun * 0.6);
      l.rate = Math.max(l.info.minRate, Math.min(l.info.maxRate, rpm / (l.info.sampleRpm * scale)));
    });
    if (this.off) {
      this.off.weight = overrun;
      this.off.rate = Math.max(this.off.info.minRate, Math.min(this.off.info.maxRate, rpm / (this.off.info.sampleRpm * scale)));
    }
    for (const l of this.layers) {
      l.gain.gain.setTargetAtTime(l.weight, now, 0.04);
      l.src.playbackRate.setTargetAtTime(l.rate, now, 0.03);
    }
    // brighter and louder with load and rpm
    this.filter.frequency.setTargetAtTime(900 + load * 5200 + rpmN * 2400, now, 0.06);
    this.level = live ? 0.32 + load * 0.2 + rpmN * 0.18 : 0;
    this.out.gain.setTargetAtTime(this.level, now, live ? 0.08 : 0.15);
  }

  shift(now: number, up: boolean): void {
    const g = this.shiftGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(1, now);
    if (up) {
      g.linearRampToValueAtTime(0.45, now + 0.04);
      g.linearRampToValueAtTime(1, now + 0.22);
    } else {
      g.linearRampToValueAtTime(1.35, now + 0.05);
      g.linearRampToValueAtTime(1, now + 0.25);
    }
  }

  debug(): Record<string, unknown> {
    const layers: Record<string, { gain: number; rate: number; targetGain: number; targetRate: number }> = {};
    for (const l of this.layers) {
      layers[l.id] = {
        gain: Number(l.gain.gain.value.toFixed(3)),
        rate: Number(l.src.playbackRate.value.toFixed(3)),
        targetGain: Number(l.weight.toFixed(3)),
        targetRate: Number(l.rate.toFixed(3)),
      };
    }
    return { level: Number(this.level.toFixed(3)), out: Number(this.out.gain.value.toFixed(3)), load: Number(this.load.toFixed(3)), filter: Math.round(this.filter.frequency.value), layers };
  }
}
