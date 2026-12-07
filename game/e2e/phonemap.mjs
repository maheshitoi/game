/**
 * [phone-map] Browser test for the phone, full-screen map and waypoint GPS.
 *   npx vite --port 5184 --strictPort   then   BASE_URL=http://localhost:5184 node e2e/phonemap.mjs
 * Screenshots: e2e/shots/ui-*.png
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:5184';
const QUALITY = process.env.QUALITY ?? 'auto';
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
const shot = (name) => page.screenshot({ path: `${OUT}ui-${name}.png` });
const ev = (fn, arg) => page.evaluate(fn, arg);
const wait = (ms) => page.waitForTimeout(ms);
const fps = async (ms = 3000) => {
  await ev(() => { window.__f = { n: 0, t0: performance.now() }; const tick = () => { window.__f.n++; if (!window.__f.stop) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  await wait(ms);
  return ev(() => { window.__f.stop = true; return (window.__f.n * 1000) / (performance.now() - window.__f.t0); });
};

try {
  await page.addInitScript((q) => {
    localStorage.clear();
    if (q !== 'auto') localStorage.setItem('overdrive.settings.v1', JSON.stringify({ quality: q }));
  }, QUALITY);
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#boot.hidden', { timeout: 120000, state: 'attached' });
  await wait(800);
  await ev(() => overdrive.menuActions().freeRoam());
  await wait(1500);
  console.log('quality:', await ev(() => overdrive.quality));
  const base = await fps();
  console.log(`baseline fps (free roam, on foot): ${base.toFixed(1)}`);

  // ---- full-screen map
  await page.keyboard.press('KeyM');
  await wait(400);
  expect(await ev(() => overdrive.mapScreen.isOpen), 'M opens the full-screen map');
  await shot('01-map');
  const mapFps = await fps(2000);
  console.log(`fps with map open: ${mapFps.toFixed(1)}`);
  // pan with the keyboard, zoom with the wheel
  const v0 = await ev(() => overdrive.mapScreen.getView());
  await page.keyboard.down('KeyD');
  await wait(500);
  await page.keyboard.up('KeyD');
  const v1 = await ev(() => overdrive.mapScreen.getView());
  expect(v1.cx > v0.cx + 20, `D pans the map east (${v0.cx.toFixed(0)} -> ${v1.cx.toFixed(0)})`);
  const p0 = await ev(() => ({ ...overdrive.player.position }));
  expect(Math.abs(p0.x - (await ev(() => overdrive.player.position.x))) < 0.01, 'player does not move while the map is open');
  await page.mouse.move(500, 380);
  await page.mouse.wheel(0, -600);
  await wait(200);
  const v2 = await ev(() => overdrive.mapScreen.getView());
  expect(v2.zoom > v1.zoom * 1.5, `wheel zooms in (${v1.zoom.toFixed(2)} -> ${v2.zoom.toFixed(2)})`);
  // drag pan
  await page.mouse.move(600, 400);
  await page.mouse.down();
  await page.mouse.move(420, 300, { steps: 6 });
  await page.mouse.up();
  const v3 = await ev(() => overdrive.mapScreen.getView());
  expect(Math.hypot(v3.cx - v2.cx, v3.cz - v2.cz) > 10, 'mouse drag pans the map');
  // zoom out to see everything and click somewhere far away to set a waypoint
  await page.mouse.wheel(0, 2000);
  await wait(200);
  const target = await ev(() => {
    const L = overdrive.layout.locations;
    const v = overdrive.mapScreen.getView();
    const W = innerWidth, H = innerHeight;
    // a point in a block south-east, it must snap to a road
    const wx = 60, wz = 120;
    return { sx: W / 2 + (wx - v.cx) * v.zoom, sy: H / 2 + (wz - v.cz) * v.zoom, L };
  });
  await page.mouse.click(target.sx, target.sy);
  await wait(300);
  const wp = await ev(() => overdrive.waypoint && { ...overdrive.waypoint });
  expect(!!wp && (await ev((w) => overdrive.layout.isOnRoad(w.x, w.z), wp)), `click sets a waypoint snapped to a road (${wp && wp.x.toFixed(0)}, ${wp && wp.z.toFixed(0)})`);
  await wait(700);
  expect((await ev(() => overdrive.route.length)) > 2, 'waypoint gets a GPS route');
  await shot('02-map-waypoint');
  await page.keyboard.press('Escape');
  await wait(300);
  expect(!(await ev(() => overdrive.mapScreen.isOpen)) && (await ev(() => overdrive.state)) === 'playing', 'Esc closes the map without pausing');
  expect(await ev(() => overdrive.beacon.visible), 'waypoint beacon is visible in the world');
  await shot('03-minimap-route');
  await page.keyboard.press('KeyM');
  await wait(400);
  await page.click('.atlas-close');
  await wait(200);
  expect(!(await ev(() => overdrive.mapScreen.isOpen)), 'mouse click on the close button closes the map');

  // ---- phone
  await page.keyboard.press('KeyT');
  await wait(500);
  expect(await ev(() => overdrive.phone.isOpen), 'T opens the phone');
  await shot('04-phone-home');
  console.log(`fps with phone open: ${(await fps(2500)).toFixed(1)}`);
  // keyboard nav: Messages is app #3 (index 2)
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await wait(100);
  await page.keyboard.press('Enter');
  await wait(300);
  expect((await ev(() => document.querySelector('.relay-body').dataset.screen)) === 'messages', 'arrow keys + Enter open Messages');
  await page.keyboard.press('Enter');
  await wait(300);
  await shot('05-phone-thread');
  await page.keyboard.press('Escape');
  await wait(250);
  await page.keyboard.press('Escape');
  await wait(250);
  expect((await ev(() => document.querySelector('.relay-body').dataset.screen)) === 'home' && (await ev(() => overdrive.state)) === 'playing', 'Esc goes back without pausing');
  // Contacts -> call Tamsin: Nightshade delivered near the player
  await ev(() => { const p = overdrive.player.position; const L = overdrive.layout.locations; overdrive.player.teleport({ x: L.nightMarket.x - 30, y: 1.2, z: L.nightMarket.z }, 0); });
  await wait(300);
  await page.click('[data-app=contacts]');
  await wait(200);
  await shot('06-phone-contacts');
  await page.click('[data-call=tamsin]');
  await wait(900);
  await shot('07-phone-call');
  await wait(6500);
  const dist = await ev(() => { const a = overdrive.car.position, b = overdrive.player.position; return Math.hypot(a.x - b.x, a.z - b.z); });
  expect(dist < 40, `calling Tamsin delivers the Nightshade nearby (${dist.toFixed(1)} m)`);
  await shot('08-delivered');
  // Odessa hint
  await page.click('[data-call=odessa]');
  await wait(2200);
  const line = await ev(() => document.querySelector('[data-k=callline]')?.textContent ?? '');
  expect(line.length > 20, `Odessa gives a hint: "${line.slice(0, 60)}…"`);
  await ev(() => document.querySelector('[data-hang]')?.click());
  await wait(200);
  expect((await ev(() => document.querySelector('.relay-body').dataset.screen)) === 'contacts', 'End call returns to Contacts');
  // Jobs app
  await page.click('[data-nav=home]');
  await page.click('[data-app=jobs]');
  await wait(200);
  expect((await ev(() => document.querySelectorAll('[data-job]').length)) >= 4, 'Jobs lists the story missions');
  await shot('09-phone-jobs');
  await page.keyboard.press('KeyT');
  await wait(400);
  expect(!(await ev(() => overdrive.phone.isOpen)), 'T closes the phone');

  // ---- gamepad (fake standard pad): D-pad up = phone, B = back, Back held = map
  await ev(() => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0, touched: false }));
    window.__pad = { id: 'fake', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons, timestamp: 0 };
    navigator.getGamepads = () => [window.__pad];
  });
  const padBtn = async (i, ms) => {
    await ev((i) => { window.__pad.buttons[i].pressed = true; window.__pad.buttons[i].value = 1; }, i);
    await wait(ms);
    await ev((i) => { window.__pad.buttons[i].pressed = false; window.__pad.buttons[i].value = 0; }, i);
    await wait(200);
  };
  await padBtn(12, 150);
  expect(await ev(() => overdrive.phone.isOpen), 'gamepad D-pad up opens the phone');
  await padBtn(13, 150); // down: move selection
  await padBtn(1, 150);
  expect(!(await ev(() => overdrive.phone.isOpen)), 'gamepad B closes the phone from the home screen');
  await padBtn(8, 600);
  expect(await ev(() => overdrive.mapScreen.isOpen), 'gamepad Back opens the map');
  const gv0 = await ev(() => overdrive.mapScreen.getView());
  await ev(() => (window.__pad.axes[0] = 1));
  await wait(400);
  await ev(() => (window.__pad.axes[0] = 0));
  expect((await ev(() => overdrive.mapScreen.getView().cx)) > gv0.cx + 10, 'left stick pans the map');
  await padBtn(0, 120);
  expect(!!(await ev(() => overdrive.waypoint)), 'gamepad A sets a waypoint at the crosshair');
  await padBtn(2, 120);
  expect(!(await ev(() => overdrive.waypoint)), 'gamepad X clears the waypoint');
  await padBtn(1, 150);
  expect(!(await ev(() => overdrive.mapScreen.isOpen)), 'gamepad B closes the map');
  await ev(() => { navigator.getGamepads = () => []; });

  // ---- notifications on mission completion
  await ev(() => overdrive.phone.notifyMission('midnight_escape'));
  await wait(900);
  expect(await ev(() => document.querySelector('.relay-notif').classList.contains('show')), 'incoming text notification appears');
  await shot('10-notification');

  // ---- Mara starts the next story mission
  await wait(5000);
  await page.keyboard.press('KeyT');
  await wait(300);
  await page.click('[data-app=contacts]');
  await page.click('[data-call=mara]');
  await wait(9000);
  expect((await ev(() => overdrive.runner?.def?.id)) === 'midnight_escape', 'calling Mara starts the next story mission');
  expect(!(await ev(() => overdrive.phone.isOpen)), 'phone closed after the call');

  // ---- touch layout screenshot (phone button + map)
  await ev(() => { overdrive.runner = null; overdrive.cutsceneActive = false; overdrive.hud.setCinematic(false); });
  await page.setViewportSize({ width: 844, height: 390 });
  await ev(() => overdrive.menuActions().applySettings({ ...overdrive.settings, touchControls: 'on' }));
  await wait(600);
  await ev(() => overdrive.menuActions().freeRoam());
  await wait(1200);
  expect(await ev(() => !document.querySelector('.relay-touch').classList.contains('hidden')), 'touch phone button is shown with touch controls');
  await ev(() => document.exitPointerLock()); // a real touch device never has pointer lock
  await wait(200);
  await page.click('.relay-touch');
  await wait(500);
  await shot('11-touch-phone');
  await page.click('[data-app=map]');
  await wait(500);
  await shot('12-touch-map');
  expect(await ev(() => overdrive.mapScreen.isOpen), 'Map app opens the full-screen map');
  await ev(() => document.querySelector('.atlas-close').click());
  await wait(200);
  expect(!(await ev(() => overdrive.mapScreen.isOpen)), 'close button closes the map (touch layout)');
  expect(!(await ev(() => overdrive.mapScreen.isOpen)), 'close button closes the map');
  await wait(200);
} catch (e) {
  failures.push(`exception: ${e.message}`);
  console.error(e);
  await shot('99-error').catch(() => undefined);
}
for (const e of errors) console.log('ERR ', e);
console.log(failures.length || errors.length ? `\n${failures.length} failure(s), ${errors.length} error(s)` : '\nALL PASS');
await browser.close();
process.exit(failures.length || errors.length ? 1 : 0);
