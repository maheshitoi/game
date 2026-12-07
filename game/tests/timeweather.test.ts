import { describe, it, expect } from 'vitest';
import { TimeOfDay, formatClock, sunDirection, moonDirection, nightnessAt, samplePalette, wrapHour } from '../src/world/TimeOfDay';
import { WeatherSim, WEATHER_PRESETS, WEATHER_TYPES } from '../src/world/Weather';

const seq = (vals: number[]) => {
  let i = 0;
  return () => vals[i++ % vals.length];
};

describe('TimeOfDay', () => {
  it('starts at 23:00 and runs 1 game hour per real minute by default', () => {
    const t = new TimeOfDay();
    expect(t.clock).toBe('23:00');
    t.update(30);
    expect(t.clock).toBe('23:30');
    t.update(60);
    expect(t.clock).toBe('00:30');
    expect(t.day).toBe(1);
  });

  it('setTime / pause pin the clock', () => {
    const t = new TimeOfDay();
    t.setTime(12, 15);
    t.pause();
    expect(t.update(120)).toBe(0);
    expect(t.clock).toBe('12:15');
    t.pause(false);
    t.secondsPerHour = 10;
    t.update(5);
    expect(t.clock).toBe('12:45');
  });

  it('wraps and formats hours', () => {
    expect(wrapHour(25.5)).toBeCloseTo(1.5);
    expect(wrapHour(-1)).toBeCloseTo(23);
    expect(formatClock(7.5)).toBe('07:30');
    expect(formatClock(24)).toBe('00:00');
    expect(formatClock(0)).toBe('00:00');
  });

  it('sun is up by day, down at night; moon roughly opposite', () => {
    expect(sunDirection(12).y).toBeGreaterThan(0.7);
    expect(sunDirection(0).y).toBeLessThan(-0.7);
    expect(sunDirection(6.5).x).toBeGreaterThan(0.8); // rises in +X
    expect(sunDirection(17.5).x).toBeLessThan(-0.8);
    expect(moonDirection(23).y).toBeGreaterThan(0.4);
    const s = sunDirection(9);
    expect(Math.hypot(s.x, s.y, s.z)).toBeCloseTo(1);
  });

  it('nightness: 1 at midnight, 0 at noon, partial around dusk', () => {
    expect(nightnessAt(0)).toBeCloseTo(1);
    expect(nightnessAt(23)).toBeCloseTo(1);
    expect(nightnessAt(12)).toBeCloseTo(0);
    const dusk = nightnessAt(18.1);
    expect(dusk).toBeGreaterThan(0.05);
    expect(dusk).toBeLessThan(0.95);
    // monotonic through the evening
    expect(nightnessAt(17)).toBeLessThan(nightnessAt(18.3));
    expect(nightnessAt(18.3)).toBeLessThanOrEqual(nightnessAt(19.5));
  });

  it('palette: day sky bluer and brighter than night; dusk horizon is warm', () => {
    const day = samplePalette(sunDirection(12).y);
    const night = samplePalette(sunDirection(0).y);
    const dusk = samplePalette(0.02);
    expect(day.zenith[2]).toBeGreaterThan(day.zenith[0]);
    expect(day.sunIntensity).toBeGreaterThan(2);
    expect(night.sunIntensity).toBe(0);
    expect(day.hemiIntensity).toBeGreaterThan(night.hemiIntensity);
    expect(dusk.horizon[0]).toBeGreaterThan(dusk.horizon[2] * 2);
    expect(night.envIntensity).toBeCloseTo(0.22);
  });
});

describe('WeatherSim', () => {
  it('blends toward the target preset over the transition time', () => {
    const w = new WeatherSim({ type: 'clear', random: () => 0.5, transitionSeconds: 10 });
    w.auto = false;
    w.set('rain');
    w.update(1, 0);
    expect(w.current.cloud).toBeGreaterThan(WEATHER_PRESETS.clear.cloud);
    expect(w.current.cloud).toBeLessThan(WEATHER_PRESETS.rain.cloud);
    for (let i = 0; i < 60; i++) w.update(1, 0);
    expect(w.current).toEqual(WEATHER_PRESETS.rain);
  });

  it('instant set jumps straight to the preset and soaks the road', () => {
    const w = new WeatherSim({ type: 'clear', wetness: 0 });
    w.set('storm', true);
    expect(w.current).toEqual(WEATHER_PRESETS.storm);
    expect(w.wetness).toBeGreaterThan(0.8);
  });

  it('roads get wet in rain and dry afterwards', () => {
    const w = new WeatherSim({ type: 'rain', wetness: 0 });
    w.auto = false;
    for (let i = 0; i < 30; i++) w.update(1, 0);
    expect(w.wetness).toBeGreaterThan(0.5);
    w.set('clear', true);
    const wet = w.wetness;
    for (let i = 0; i < 60; i++) w.update(1, 0);
    expect(w.wetness).toBeLessThan(wet);
    for (let i = 0; i < 400; i++) w.update(1, 0);
    expect(w.wetness).toBe(0);
  });

  it('changes weather automatically after a few game hours, following plausible transitions', () => {
    const w = new WeatherSim({ type: 'clear', random: seq([0, 0.99]), changeEveryHours: [2, 2] });
    expect(w.nextChangeIn).toBe(2);
    w.update(0.1, 1.9);
    expect(w.type).toBe('clear');
    w.update(0.1, 0.2); // random 0.99 -> last candidate of clear = fog
    expect(w.type).toBe('fog');
    // storms never follow clear directly
    const w2 = new WeatherSim({ type: 'clear' });
    for (let i = 0; i < 200; i++) expect(w2.pickNext()).not.toBe('storm');
  });

  it('storms fire lightning strikes with delayed thunder', () => {
    const strikes: number[] = [];
    const w = new WeatherSim({ type: 'storm', random: () => 0.5 });
    w.auto = false;
    w.onStrike = (delay) => strikes.push(delay);
    let maxFlash = 0;
    for (let i = 0; i < 60 * 30; i++) {
      w.update(1 / 60, 0);
      maxFlash = Math.max(maxFlash, w.flash);
    }
    expect(strikes.length).toBeGreaterThan(1);
    expect(strikes[0]).toBeGreaterThan(0);
    expect(maxFlash).toBeGreaterThan(0.5);
    // no lightning in clear weather
    const c = new WeatherSim({ type: 'clear' });
    c.auto = false;
    let n = 0;
    c.onStrike = () => n++;
    for (let i = 0; i < 600; i++) c.update(1 / 60, 0);
    expect(n).toBe(0);
  });

  it('ignores unknown weather types', () => {
    const w = new WeatherSim({ type: 'fog' });
    w.set('snow' as never);
    expect(w.type).toBe('fog');
    expect(WEATHER_TYPES).toContain('storm');
  });
});
