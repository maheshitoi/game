/**
 * Browser smoke test: plays the core loop of MIDNIGHT ESCAPE on the real GPU and fails on
 * any console/page error or broken expectation. Screenshots go to e2e/shots/.
 *
 *   npm run dev          (in another terminal)
 *   npm run e2e          (BASE_URL=http://localhost:5173 by default)
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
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
const shot = (name) => page.screenshot({ path: `${OUT}${name}.png` });
const ev = (fn, arg) => page.evaluate(fn, arg);
const wait = (ms) => page.waitForTimeout(ms);

try {
  const t0 = Date.now();
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.addInitScript(() => localStorage.clear());
  await page.evaluate(() => localStorage.clear());
  await page.waitForSelector('#boot.hidden', { timeout: 90000, state: 'attached' });
  console.log(`booted in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log('GPU:', await ev(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  }));
  await wait(1000);
  await shot('01-menu');

  await page.click('[data-a=new]');
  await wait(2500);
  expect((await ev(() => overdrive.runner?.stage?.id)) === 'intro', 'new game starts the intro cutscene');
  await shot('02-intro');
  await page.keyboard.press('Space');
  await wait(1000);
  expect((await ev(() => overdrive.runner?.stage?.id)) === 'get_to_car', 'skip moves to "get to car"');

  const p0 = await ev(() => ({ ...overdrive.player.position }));
  await page.keyboard.down('KeyW');
  await wait(1500);
  await page.keyboard.up('KeyW');
  const p1 = await ev(() => ({ ...overdrive.player.position }));
  expect(Math.hypot(p1.x - p0.x, p1.z - p0.z) > 4, 'on-foot movement works');
  await shot('03-on-foot');

  await ev(() => { const c = overdrive.car.position; overdrive.player.teleport({ x: c.x - 2.2, y: c.y + 0.5, z: c.z }, Math.PI / 2); });
  await wait(300);
  await page.keyboard.press('KeyF');
  await wait(400);
  expect(await ev(() => overdrive.driving && overdrive.runner?.stage?.id === 'drive_to_docks'), 'F enters the car and advances the mission');

  // clear traffic first: a random car parked in the test lane made this check flaky
  await ev(() => { overdrive.traffic.clear(); overdrive.car.teleport({ x: -157.9, y: 1.1, z: -190 }, 0); }); // southbound lane
  await wait(400);
  await page.keyboard.down('KeyW');
  await wait(4000);
  const d1 = await ev(() => ({ kmh: overdrive.car.physics.kmh, hp: overdrive.car.physics.health }));
  expect(d1.kmh > 60, `car accelerates (${d1.kmh.toFixed(0)} km/h after 4 s)`);
  await shot('04-driving');
  await page.keyboard.down('KeyD');
  await page.keyboard.down('Space');
  let drifted = false;
  for (let i = 0; i < 12; i++) {
    await wait(100);
    if (await ev(() => overdrive.car.physics.drifting)) drifted = true;
  }
  for (const k of ['Space', 'KeyD', 'KeyW']) await page.keyboard.up(k);
  expect(drifted, 'handbrake turn drifts');
  await shot('05-drift');
  await wait(1200);
  const pop = await ev(() => ({ traffic: overdrive.traffic.cars.length, peds: overdrive.peds.peds.length }));
  expect(pop.traffic > 3 && pop.peds > 5, `world is populated (${pop.traffic} cars, ${pop.peds} pedestrians)`);
  const fps = await ev(() => overdrive.fpsAcc.fps);
  console.log(`fps while driving: ${fps.toFixed(0)} (${await ev(() => overdrive.quality)})`);

  await ev(() => { const L = overdrive.layout.locations; overdrive.car.teleport({ x: L.pier9.x, y: 1.2, z: L.pier9.z }, Math.PI); });
  await wait(3500);
  expect((await ev(() => overdrive.runner?.stage?.id)) === 'setup_reveal', 'stopping at Pier 9 collects the case');
  await shot('06-ambush');
  await page.keyboard.press('Space');
  await wait(1500);
  const esc = await ev(() => ({ stage: overdrive.runner?.stage?.id, heat: overdrive.police.heat.heat, police: overdrive.police.cars.length }));
  expect(esc.stage === 'escape' && esc.heat === 3 && esc.police >= 3, `ambush: heat ${esc.heat}, ${esc.police} units`);
  await page.keyboard.down('KeyW');
  await wait(4000);
  await page.keyboard.up('KeyW');
  const chase = await ev(() => overdrive.police.units.filter((u) => u.state === 'pursue' && u.car.physics.kmh > 20).length);
  expect(chase > 0, `police actively pursue (${chase} moving units)`);
  await shot('07-pursuit');

  // clear the heat via the mission API and finish at The Cellar
  await ev(() => overdrive.police.clearAll());
  await wait(300);
  expect((await ev(() => overdrive.runner?.stage?.id)) === 'home_clean', 'losing the police advances to "return home"');
  await ev(() => { const L = overdrive.layout.locations; overdrive.car.teleport({ x: L.cellarGarage.x, y: 1.1, z: L.cellarGarage.z }, 0); });
  await wait(2500);
  await page.keyboard.press('Space');
  await wait(1200);
  const done = await ev(() => ({ status: overdrive.runner?.status, cash: overdrive.saves.data.cash, completed: overdrive.saves.data.missions.midnight_escape?.completed }));
  expect(done.status === 'completed' && done.completed && done.cash >= 4000, `mission completes and pays out (cash $${done.cash})`);
  await shot('08-mission-passed');

  await ev(() => overdrive.menuActions().freeRoam());
  await wait(1200);
  await ev(() => { const L = overdrive.layout.locations; overdrive.player.teleport({ x: L.cellarGarage.x - 3, y: 1.2, z: L.cellarGarage.z }, 0); });
  await wait(400);
  await page.keyboard.press('KeyE');
  await wait(500);
  expect((await ev(() => overdrive.state)) === 'garage', 'garage opens in free roam');
  await page.click('[data-up=engine]');
  await wait(300);
  expect((await ev(() => overdrive.saves.data.car.upgrades.engine)) === 1, 'engine upgrade can be bought');
  await shot('09-garage');
  await ev(() => overdrive.menuActions().closeGarage());
  await page.keyboard.press('Escape');
  await wait(400);
  expect((await ev(() => overdrive.state)) === 'paused', 'Esc pauses');
  await shot('10-pause');
} catch (e) {
  failures.push(`exception: ${e.message}`);
  console.error(e);
} finally {
  await browser.close();
}

if (errors.length) console.log('\nBrowser errors:\n' + errors.join('\n'));
const ok = !failures.length && !errors.length;
console.log(`\n${ok ? 'SMOKE TEST PASSED' : `SMOKE TEST FAILED (${failures.length} failures, ${errors.length} browser errors)`}`);
process.exit(ok ? 0 : 1);
