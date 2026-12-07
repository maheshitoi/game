/**
 * Time-of-day + weather visual check: free roam in the car, then day / dusk / night / rain /
 * storm / fog shots and fps at each. Screenshots: e2e/shots/tod-*.png
 *
 *   BASE_URL=http://localhost:5182 QUALITY=low node e2e/tod.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:5182';
const QUALITY = process.env.QUALITY ?? 'low';
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const OUT = fileURLToPath(new URL('./shots/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const errors = [];
const failures = [];
const expect = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!ok) failures.push(msg);
};

const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('dialog', (d) => d.accept());
const shot = (name) => page.screenshot({ path: `${OUT}tod-${QUALITY === 'low' ? '' : QUALITY + '-'}${name}.png` });
const ev = (fn, arg) => page.evaluate(fn, arg);
const wait = (ms) => page.waitForTimeout(ms);

try {
  await page.addInitScript((q) => {
    localStorage.clear();
    localStorage.setItem('overdrive.settings.v1', JSON.stringify({ quality: q, showFps: true }));
  }, QUALITY);
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#boot.hidden', { timeout: 120000, state: 'attached' });
  await wait(800);
  expect((await ev(() => overdrive.env.clockText)) === '23:00', 'clock starts at 23:00');
  await shot('00-menu');

  await page.click('[data-a=new]');
  await wait(2500);
  await page.keyboard.press('Space');
  await wait(1000);
  await ev(() => { const c = overdrive.car.position; overdrive.player.teleport({ x: c.x - 2.2, y: c.y + 0.5, z: c.z }, Math.PI / 2); });
  await wait(300);
  await page.keyboard.press('KeyF');
  await wait(500);
  expect(await ev(() => overdrive.driving), 'in the car');
  const clock = await ev(() => document.querySelector('.hud .clock')?.textContent ?? '');
  expect(/\d\d:\d\d/.test(clock), `HUD clock shows "${clock}"`);

  // a long open street, heading north
  await ev(() => { overdrive.car.teleport({ x: -157.9, y: 1.1, z: -120 }, Math.PI); });
  await wait(600);

  const scenes = [
    ['day', 12.5, 'clear', 0],
    ['morning', 8, 'cloudy', 0],
    ['dusk', 17.95, 'clear', 0],
    ['late-dusk', 18.4, 'cloudy', 0.3],
    ['night', 23, 'cloudy', 0.6],
    ['night-clear', 1, 'clear', 0],
    ['rain-day', 14, 'rain', 1],
    ['rain-night', 22, 'rain', 1],
    ['storm', 16, 'storm', 1],
    ['fog-day', 10, 'fog', 0.3],
    ['fog-night', 3, 'fog', 0.3],
  ];
  const fpsLog = {};
  for (const [name, hour, weather, wet] of scenes) {
    if (ONLY && !ONLY.includes(name)) continue;
    await ev(([h, w, wt]) => {
      overdrive.env.setWeather(w, true);
      overdrive.env.weather.wetness = wt;
      overdrive.env.setTime(h);
      overdrive.env.pauseTime(true);
    }, [hour, weather, wet]);
    await wait(2500);
    if (weather === 'storm') {
      // hold a lightning flash long enough for the screenshot
      await ev(() => { overdrive.env.strike(); overdrive.env.weather.flicker = Array(90).fill(0.8); });
      await wait(200);
    }
    const st = await ev(() => ({ ...overdrive.env.debugState(), fps: overdrive.fpsAcc.fps }));
    fpsLog[name] = Math.round(st.fps);
    console.log(name, JSON.stringify({ clock: st.clock, night: st.nightness, lights: st.lightsOn, sun: st.sunIntensity, fog: st.fogDensity, rain: st.rainVisible, fps: Math.round(st.fps) }));
    await shot(name);
  }
  // clock runs and weather debug api works
  await ev(() => { overdrive.env.pauseTime(false); overdrive.env.setTimeScale(1); overdrive.env.setTime(17, 0); });
  await wait(3000);
  const h = await ev(() => overdrive.env.time.hours);
  expect(h > 17.5 && h < 21, `clock advances (17:00 -> ${h.toFixed(2)} after 3 s at 1 s/h)`);
  expect(await ev(() => overdrive.env.nightness > 0.2), 'dusk raises nightness');
  console.log('fps:', JSON.stringify(fpsLog), QUALITY);
} catch (e) {
  failures.push(`exception: ${e.message}`);
  console.error(e);
} finally {
  await browser.close();
}
for (const e of errors) console.log('ERR', e);
if (errors.length) failures.push(`${errors.length} browser errors`);
console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASSED');
process.exit(failures.length ? 1 : 0);
