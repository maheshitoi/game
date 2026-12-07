// Rebuilds public/assets/audio from OpenGameArt sources (see public/assets/audio/CREDITS.md). Needs ffmpeg: FF=path/to/ffmpeg node tools/audio/build-audio.cjs <sfxSrcDir> <musicSrcDir> <outDir>
const { execFileSync } = require('child_process');
const fs = require('fs'); const path = require('path');
const FF = process.env.FF;
const [SRC, MUS, OUT] = process.argv.slice(2);
const SR = 44100, PAD = 0.25;
const sub = (d) => { const p = path.join(OUT, d); fs.mkdirSync(p, { recursive: true }); return p; };
function decode(file, start, dur, filters) {
  const args = ['-v', 'error'];
  if (start != null) args.push('-ss', String(start));
  if (dur != null) args.push('-t', String(dur));
  args.push('-i', file, '-ac', '1', '-ar', String(SR));
  if (filters) args.push('-af', filters);
  args.push('-f', 'f32le', '-');
  const raw = execFileSync(FF, args, { maxBuffer: 1 << 30 });
  return Float32Array.from(new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4));
}
function encode(samples, out, kbps = 96) {
  const tmp = out + '.raw';
  fs.writeFileSync(tmp, Buffer.from(samples.buffer));
  execFileSync(FF, ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(SR), '-ac', '1', '-i', tmp, '-c:a', 'libmp3lame', '-b:a', kbps + 'k', out]);
  fs.unlinkSync(tmp);
}
function normalize(x, peakDb = -1, rmsTarget) {
  let pk = 0, s = 0; for (const v of x) { pk = Math.max(pk, Math.abs(v)); s += v * v; }
  let g = Math.pow(10, peakDb / 20) / (pk || 1);
  if (rmsTarget) g = Math.min(g, rmsTarget / Math.sqrt(s / x.length));
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return x;
}
const manifest = {};
// seamless loop: seg has L + X samples; output = tail pad + loop + head pad
function makeLoop(name, file, start, loopLen, xfade, filters, kbps = 96, rmsTarget = 0.2) {
  const seg = decode(file, start, loopLen + xfade, filters);
  const L = Math.round(loopLen * SR), X = Math.min(Math.round(xfade * SR), seg.length - L);
  const loop = new Float32Array(L);
  for (let i = 0; i < L; i++) loop[i] = seg[i];
  for (let i = 0; i < X; i++) { const t = i / X; loop[i] = seg[i] * Math.sqrt(t) + seg[L + i] * Math.sqrt(1 - t); }
  normalize(loop, -1, rmsTarget);
  const P = Math.round(PAD * SR);
  const out = new Float32Array(L + 2 * P);
  for (let i = 0; i < out.length; i++) out[i] = loop[(((i - P) % L) + L) % L];
  encode(out, path.join(sub(path.dirname(name)), path.basename(name)), kbps);
  manifest[name] = { loopStart: PAD, loopLength: L / SR };
}
function oneShot(name, file, start, dur, filters, kbps = 96, peakDb = -1) {
  const x = decode(file, start, dur, filters);
  // short fades
  const f = Math.min(x.length / 4, Math.round(0.004 * SR)); for (let i = 0; i < f; i++) x[i] *= i / f;
  const fo = Math.min(x.length / 3, Math.round(0.03 * SR)); for (let i = 0; i < fo; i++) x[x.length - 1 - i] *= i / fo;
  normalize(x, peakDb);
  encode(x, path.join(sub(path.dirname(name)), path.basename(name)), kbps);
  manifest[name] = { duration: x.length / SR };
}
const S = (p) => path.join(SRC, p);
const g = (pat) => { const d = path.dirname(S(pat)); const re = new RegExp('^' + path.basename(pat).replace(/[.]/g, '\.').replace(/\*/g, '.*') + '$'); return path.join(d, fs.readdirSync(d).find((f) => re.test(f))); };

// ---- engine
makeLoop('engine/idle.mp3', S('x_car_sound_effects_pack/Car_Engine_Loop.ogg'), 0.1, 2.5, 0.3, 'highpass=f=25', 112, 0.22);
makeLoop('engine/onload_mid.mp3', S('x_engine-loop/engine-loop/engine-loop-1.wav'), 0.0, 3.7, 0.3, 'highpass=f=25', 112, 0.22);
makeLoop('engine/onload_high.mp3', S('loop_3_0.wav'), 0.0, 0.5, 0.1, 'highpass=f=30', 112, 0.22);
makeLoop('engine/offload.mp3', S('loop_0.wav'), 0.0, 0.70, 0.15, 'highpass=f=25', 112, 0.22);
// ---- loops
makeLoop('sfx/tyre_squeal.mp3', S('tires_squal_loop.wav'), 0.0, 2.7, 0.3, 'highpass=f=300', 80, 0.2);
makeLoop('sfx/siren_wail.mp3', S('siren_0.mp3'), 4.0, 5.1, 0.15, 'highpass=f=450,lowpass=f=4500', 80, 0.25);
makeLoop('sfx/city_ambience.mp3', S('gatve_Varniu_2.ogg'), 4.0, 28.0, 2.0, 'highpass=f=40', 64, 0.15);
// ---- one-shots
oneShot('sfx/horn.mp3', S('x_car_sound_effects_pack/Car_Horn.ogg'), 0.0, 0.45, null, 96);
oneShot('sfx/impact_heavy.mp3', S('qubodup-crash.ogg'), 0, null, null, 96);
oneShot('sfx/impact_metal.mp3', S('x_sfx_breaking_and_falling/bfh1_metal_hit_02.ogg'), 0, null, null, 96);
oneShot('sfx/impact_light.mp3', S('x_sfx_breaking_and_falling/bfh1_hit_02.ogg'), 0, null, null, 96);
oneShot('sfx/glass_break.mp3', S('glass_breaking.wav'), 0, 1.25, null, 96);
oneShot('sfx/explosion.mp3', S('x_explosions/explosions/explode.wav'), 0, 1.7, null, 112);
oneShot('sfx/door_open.mp3', S('x_car_sound_effects_pack/Car_Door_Open.ogg'), 0.05, 0.31, 'highpass=f=60', 80);
oneShot('sfx/door_close.mp3', S('x_car_sound_effects_pack/Car_Door_Close.ogg'), 0.02, 0.62, 'highpass=f=60', 80);
oneShot('sfx/gear_shift.mp3', S('x_all-in-one_0/gear01.wav'), 0.08, 0.5, 'highpass=f=80', 80);

// ---- music (stereo, loudness normalised)
const music = {
  'music/menu_cyberpunk_moonlight_sonata.mp3': 'Cyberpunk_Moonlight_Sonata_0.mp3',
  'music/radio_midnight_drive.mp3': 'midnight_drive.ogg',
  'music/radio_synth_wave.mp3': 'Synth_Wave_0.mp3',
  'music/radio_space_city.mp3': 'space_city_bpm115.mp3',
  'music/radio_chill_lofi.mp3': 'ChillLofiR_0.mp3',
  'music/pursuit_chase.mp3': 'Chase.mp3',
};
if (!process.env.SKIP_MUSIC) for (const [name, src] of Object.entries(music)) {
  sub('music');
  execFileSync(FF, ['-v', 'error', '-y', '-i', path.join(MUS, src), '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '112k', path.join(OUT, name)]);
}
fs.writeFileSync(path.join(OUT, '..', '..', '..', 'audio-manifest.json'), JSON.stringify(manifest, null, 1));
console.log(JSON.stringify(manifest, null, 1));
