/**
 * Feature e2e (integration pass): exercises every headline feature once in one session and fails
 * on any console / page error or broken expectation. Screenshots: e2e/shots/feat-*.png
 *
 *   npx vite --port 5173 --strictPort    (or: npm run build && npx vite preview --port 4173)
 *   BASE_URL=http://localhost:4173 npm run e2e:features      (QUALITY=low|medium|high, default low)
 *
 * Steps: living crowd (crossing / group / bench) · time 12:00 + rain and back · map waypoint ·
 * phone call to Tamsin · steal a traffic car · crash + deformation · cockpit camera ·
 * pistol at a wall (ammo drops) · crowd panics on the gunshot.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const QUALITY = process.env.QUALITY ?? 'low';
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
const shot = (name) => page.screenshot({ path: `${OUT}feat-${name}.png` });
const ev = (fn, arg) => page.evaluate(fn, arg);
const wait = (ms) => page.waitForTimeout(ms);
const step = (name) => console.log(`\n-- ${name}`);

try {
  await page.addInitScript((q) => {
    localStorage.clear();
    localStorage.setItem('overdrive.settings.v1', JSON.stringify({ quality: q, showFps: true }));
  }, QUALITY);
  const t0 = Date.now();
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#boot.hidden', { timeout: 120000, state: 'attached' });
  console.log(`booted in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await wait(800);
  await ev(() => overdrive.menuActions().freeRoam());
  await wait(2000);
  await ev(() => {
    const g = overdrive;
    g.autoQuality.done = true;
    g.police.heat.clear();
    // aim the camera (crosshair) at a world point by correcting yaw / pitch from the current view
    window.__aimAt = (x, y, z) => {
      for (let i = 0; i < 3; i++) {
        const c = g.camera.position;
        const d = g.camera.getWorldDirection(c.clone());
        const hd = Math.hypot(x - c.x, z - c.z);
        g.rig.pitch += Math.asin(d.y) - Math.atan2(y - c.y, hd);
        let dy = Math.atan2(x - c.x, z - c.z) - Math.atan2(d.x, d.z);
        while (dy > Math.PI) dy -= 2 * Math.PI;
        while (dy < -Math.PI) dy += 2 * Math.PI;
        g.rig.yaw += dy;
      }
    };
  });
  console.log('quality:', await ev(() => overdrive.quality));
  expect((await ev(() => overdrive.state)) === 'playing' && !(await ev(() => overdrive.driving)), 'free roam starts on foot');

  // ------------------------------------------------------------------ living crowd
  step('pedestrians: crossing / group / bench');
  let seen = {};
  for (let k = 0; k < 30; k++) {
    const st = await ev(() => overdrive.peds.peds.map((p) => p.state));
    for (const s of st) seen[s] = (seen[s] ?? 0) + 1;
    if ((seen.cross || seen.wait) && seen.chat && seen.sit) break;
    await wait(1000);
  }
  console.log('ped states seen (summed over samples):', JSON.stringify(seen));
  const benches = await ev(() => overdrive.peds.benches.length);
  expect(benches > 0, `city has benches for the crowd (${benches})`);
  expect(!!(seen.cross || seen.wait || seen.chat || seen.sit), `a crossing / talking-group / bench pedestrian exists (cross ${seen.cross ?? 0}, wait ${seen.wait ?? 0}, chat ${seen.chat ?? 0}, sit ${seen.sit ?? 0})`);
  await shot('01-crowd');

  // ------------------------------------------------------------------ time + weather
  step('time of day + weather');
  const env0 = await ev(() => overdrive.env.debugState());
  await ev(() => { overdrive.env.setTime(12); overdrive.env.pauseTime(true); });
  await wait(800);
  const noon = await ev(() => overdrive.env.debugState());
  expect(noon.clock === '12:00' && noon.nightness < 0.2, `setTime(12) gives daylight (${noon.clock}, nightness ${noon.nightness})`);
  await shot('02-noon');
  await ev(() => overdrive.env.setWeather('rain', true));
  await wait(1500);
  const rain = await ev(() => overdrive.env.debugState());
  expect(rain.weather === 'rain', `weather switches to rain (${rain.weather}, rain amount ${JSON.stringify(rain.amounts)})`);
  await shot('03-rain');
  await ev(([h, w]) => { overdrive.env.setTime(Math.floor(h), Math.round((h % 1) * 60)); overdrive.env.setWeather(w, true); overdrive.env.pauseTime(false); }, [env0.hours, env0.weather]);
  await wait(600);
  const back = await ev(() => overdrive.env.debugState());
  expect(back.weather === env0.weather && Math.abs(back.hours - env0.hours) < 0.2, `time and weather restored (${back.clock} ${back.weather})`);

  // ------------------------------------------------------------------ map + waypoint
  step('map + waypoint');
  await page.keyboard.press('KeyM');
  await wait(400);
  expect(await ev(() => overdrive.mapScreen.isOpen), 'M opens the map');
  await page.mouse.move(640, 380);
  await page.mouse.wheel(0, 2000);
  await wait(250);
  const tgt = await ev(() => {
    const v = overdrive.mapScreen.getView();
    const wx = 60, wz = 120;
    return { sx: innerWidth / 2 + (wx - v.cx) * v.zoom, sy: innerHeight / 2 + (wz - v.cz) * v.zoom };
  });
  await page.mouse.click(tgt.sx, tgt.sy);
  await wait(800);
  const wp = await ev(() => overdrive.waypoint && { ...overdrive.waypoint });
  expect(!!wp, `click sets a waypoint (${wp ? `${wp.x.toFixed(0)}, ${wp.z.toFixed(0)}` : 'none'})`);
  await shot('04-map-waypoint');
  await page.keyboard.press('KeyM');
  await wait(400);
  expect(!(await ev(() => overdrive.mapScreen.isOpen)) && (await ev(() => overdrive.state)) === 'playing', 'M closes the map');
  expect((await ev(() => overdrive.route.length)) > 2, 'the waypoint has a GPS route');

  // ------------------------------------------------------------------ phone: call Tamsin
  step('phone: call Tamsin');
  await ev(() => { const L = overdrive.layout.locations; overdrive.player.teleport({ x: L.nightMarket.x - 30, y: 1.2, z: L.nightMarket.z }, 0); });
  await wait(400);
  await page.keyboard.press('KeyT');
  await wait(500);
  expect(await ev(() => overdrive.phone.isOpen), 'T opens the phone');
  await page.click('[data-app=contacts]');
  await wait(250);
  await page.click('[data-call=tamsin]');
  await wait(1000);
  await shot('05-phone-call');
  await wait(6500);
  const dist = await ev(() => { const a = overdrive.car.position, b = overdrive.player.position; return Math.hypot(a.x - b.x, a.z - b.z); });
  expect(dist < 40, `Tamsin delivers the Nightshade nearby (${dist.toFixed(1)} m)`);
  if (await ev(() => overdrive.phone.isOpen)) await page.keyboard.press('KeyT');
  await wait(400);
  expect(!(await ev(() => overdrive.phone.isOpen)), 'phone closed');

  // ------------------------------------------------------------------ steal a traffic car
  step('steal a traffic car');
  const jack = await ev(() => {
    const g = overdrive;
    const L = g.layout;
    const home = g.car.position;
    const nodes = L.nodes.filter((n) => Math.hypot(n.x - home.x, n.z - home.z) > 60 && Math.hypot(n.x - home.x, n.z - home.z) < 220);
    const n = nodes[Math.floor(nodes.length / 2)];
    const nb = L.node(n.neighbors[0]);
    const p = L.lanePoint(n, nb, 0.3);
    const yaw = Math.atan2(nb.x - n.x, nb.z - n.z);
    g.police.clearAll();
    const a = g.traffic.agents.find((x) => x.wreckTimer <= 0);
    if (!a) return null;
    a.car.physics.repair();
    a.car.teleport({ x: p.x, y: 1.0, z: p.z }, yaw);
    g.player.teleport({ x: p.x + Math.cos(yaw) * 2.3, y: 1.4, z: p.z - Math.sin(yaw) * 2.3 }, yaw - Math.PI / 2);
    g.rig.yaw = yaw + Math.PI * 0.75;
    return { id: a.car.id, x: p.x, z: p.z, yaw, len: Math.hypot(nb.x - n.x, nb.z - n.z) };
  });
  expect(!!jack, 'a traffic car to steal');
  await wait(500);
  await page.keyboard.press('KeyF');
  await wait(1600);
  const stolen = await ev((id) => ({ driving: overdrive.driving, same: overdrive.vehicle.id === id, nightshade: overdrive.vehicle === overdrive.car }), jack?.id);
  expect(stolen.driving && stolen.same && !stolen.nightshade, 'F carjacks the traffic car and the player drives it');
  await shot('06-stolen');

  // ------------------------------------------------------------------ crash + deformation
  step('crash the stolen car');
  const crash = await ev(async (j) => {
    const g = overdrive;
    g.traffic.parkedTarget = Math.max(2, g.traffic.parkedTarget);
    g.traffic.maintain(g.vehicle.position, []);
    const victim = g.traffic.parked.find((c) => c !== g.vehicle && c !== g.car) ?? g.traffic.cars.find((c) => c !== g.vehicle);
    const fx = Math.sin(j.yaw), fz = Math.cos(j.yaw);
    victim.physics.repair();
    victim.teleport({ x: j.x + fx * 20, y: 1.0, z: j.z + fz * 20 }, j.yaw + Math.PI / 2); // broadside across the lane
    g.vehicle.teleport({ x: j.x, y: 1.1, z: j.z }, j.yaw);
    await new Promise((r) => setTimeout(r, 300));
    const v0 = { x: fx * 22, y: 0, z: fz * 22 };
    g.vehicle.physics.body.setLinvel(v0, true);
    g.vehicle.physics.prevVel = { ...v0 }; // the scripted launch itself is not a crash
    const hp0 = g.vehicle.physics.health;
    await new Promise((r) => setTimeout(r, 1800));
    return { damaged: g.vehicle.visual.damaged, victimDamaged: victim.visual.damaged, cracks: g.vehicle.visual.cracks, lamps: [...g.vehicle.visual.lampsOk], hp0, hp1: g.vehicle.physics.health };
  }, jack);
  console.log('crash', JSON.stringify(crash));
  expect(crash.damaged, 'the crash deforms the stolen car body');
  expect(crash.hp1 < crash.hp0, `the crash costs health (${crash.hp0.toFixed(0)} -> ${crash.hp1.toFixed(0)})`);
  await shot('07-crash');

  // ------------------------------------------------------------------ cockpit camera (Nightshade has the interior)
  step('cockpit camera');
  await ev(() => { const v = overdrive.vehicle.physics.body; v.setLinvel({ x: 0, y: 0, z: 0 }, true); });
  await wait(400);
  await page.keyboard.press('KeyF');
  await wait(800);
  expect(!(await ev(() => overdrive.driving)), 'F gets out of the stolen car');
  await ev(() => { const c = overdrive.car.position; overdrive.player.teleport({ x: c.x - 2.2, y: c.y + 0.5, z: c.z }, Math.PI / 2); });
  await wait(300);
  await page.keyboard.press('KeyF');
  await wait(900);
  expect(await ev(() => overdrive.driving && overdrive.vehicle === overdrive.car), 'F gets into the Nightshade');
  await ev(() => { overdrive.rig.skipCinematic(); overdrive.rig.mode = 'car'; });
  await page.keyboard.press('KeyC');
  await wait(100);
  await page.keyboard.press('KeyC');
  await wait(600);
  expect(await ev(() => overdrive.car.visual.hasCockpit && overdrive.rig.mode === 'cockpit'), 'C cycles to the cockpit camera');
  await page.keyboard.down('KeyA');
  await wait(500);
  await shot('08-cockpit');
  const sw = await ev(() => { const q = overdrive.car.visual.steering.quaternion; return 2 * Math.acos(Math.min(1, Math.abs(q.w))); });
  await page.keyboard.up('KeyA');
  expect(sw > 0.3, `the steering wheel turns in the cockpit (${sw.toFixed(2)} rad)`);
  await page.keyboard.press('KeyC');
  await wait(200);
  expect(await ev(() => overdrive.rig.mode === 'car'), 'C returns to the chase camera');
  await ev(() => { overdrive.car.physics.body.setLinvel({ x: 0, y: 0, z: 0 }, true); });
  await wait(500);
  await page.keyboard.press('KeyF');
  await wait(900);
  expect(!(await ev(() => overdrive.driving)), 'F gets out of the Nightshade');

  // ------------------------------------------------------------------ pistol at a wall + crowd panic
  step('pistol at a wall, crowd panics');
  const stage = await ev(() => {
    const g = overdrive;
    g.police.clearAll();
    g.police.heat.clear();
    g.traffic.clear();
    const c = g.peds;
    c.maintain(g.player.position, 12);
    const p = c.peds.find((q) => q.state === 'walk' && q.block.kind === 'buildings') ?? c.peds.find((q) => q.block.kind === 'buildings');
    if (!p) return null;
    const b = p.block;
    const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
    // stand 3 m behind the pedestrian along their sidewalk, facing the block (a building wall)
    const pos = { x: p.pos.x - Math.sin(p.heading) * 3, y: p.pos.y + 1.2, z: p.pos.z - Math.cos(p.heading) * 3 };
    g.player.teleport(pos, Math.atan2(cx - pos.x, cz - pos.z));
    // a few more people on the same sidewalk so the panic is visible
    let n = 0;
    for (const q of c.peds) {
      if (q === p || n >= 3 || !['walk', 'idle', 'browse', 'chat', 'sit'].includes(q.state)) continue;
      q.pos.set(p.pos.x + (n - 1) * 1.4, p.pos.y, p.pos.z + (n % 2 ? 0.8 : -0.8));
      n++;
    }
    window.__impacts = [];
    const fx = g.weapons.fx;
    const orig = fx.impact.bind(fx);
    fx.impact = (pt, nrm, metal, decal) => { window.__impacts.push({ metal, decal }); return orig(pt, nrm, metal, decal); };
    return { cx, cz, ped: { x: p.pos.x, z: p.pos.z } };
  });
  expect(!!stage, 'a pedestrian on a city block to stand next to');
  await wait(700);
  await page.keyboard.press('Digit2');
  await wait(300);
  expect(await ev(() => overdrive.weapons.weapon === 'pistol'), '2 selects the pistol');
  await page.mouse.move(640, 360);
  await page.mouse.down({ button: 'right' });
  await wait(400);
  if (stage) await ev((s) => window.__aimAt(s.cx, 2.5, s.cz), stage);
  await wait(300);
  const before = await ev(() => ({ mag: overdrive.weapons.arsenal.ammo.pistol.mag, calm: overdrive.peds.peds.filter((p) => p.state !== 'flee' && p.state !== 'cower' && p.state !== 'down').length }));
  for (let i = 0; i < 3; i++) {
    await page.mouse.down({ button: 'left' });
    await wait(40);
    await page.mouse.up({ button: 'left' });
    await wait(220);
  }
  await shot('09-pistol-wall');
  await page.mouse.up({ button: 'right' });
  const after = await ev(() => ({
    mag: overdrive.weapons.arsenal.ammo.pistol.mag,
    impacts: window.__impacts,
    states: overdrive.peds.peds.map((p) => p.state),
  }));
  expect(before.mag - after.mag === 3, `3 shots fired, ammo drops (${before.mag} -> ${after.mag})`);
  expect(after.impacts.some((x) => !x.metal && x.decal), `a bullet hit the wall (impacts ${JSON.stringify(after.impacts)})`);
  const panicked = after.states.filter((s) => s === 'flee' || s === 'cower').length;
  expect(panicked > 0, `the crowd panics on the gunshot (${panicked} fleeing / cowering: ${after.states.join(',')})`);
  await wait(600);
  await shot('10-panic');

  // ------------------------------------------------------------------ final gamepad bindings (fake standard pad)
  step('gamepad bindings');
  await ev(() => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0, touched: false }));
    window.__pad = { id: 'fake', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons, timestamp: 0 };
    navigator.getGamepads = () => [window.__pad];
  });
  const padBtn = async (i, ms = 120) => {
    await ev((i) => { window.__pad.buttons[i].pressed = true; window.__pad.buttons[i].value = 1; }, i);
    await wait(ms);
    await ev((i) => { window.__pad.buttons[i].pressed = false; window.__pad.buttons[i].value = 0; }, i);
    await wait(200);
  };
  const w0 = await ev(() => overdrive.weapons.weapon);
  await padBtn(15); // D-pad right
  const w1 = await ev(() => overdrive.weapons.weapon);
  expect(w1 !== w0, `gamepad D-pad right cycles the weapon (${w0} -> ${w1})`);
  await padBtn(14); // D-pad left
  expect((await ev(() => overdrive.weapons.weapon)) === w0, 'gamepad D-pad left cycles back');
  await padBtn(2); // X
  await wait(100);
  expect(await ev(() => overdrive.weapons.arsenal.reloading || overdrive.weapons.arsenal.ammo.pistol.mag === 12), 'gamepad X reloads');
  await padBtn(8); // Back
  expect(await ev(() => overdrive.mapScreen.isOpen), 'gamepad Back opens the map');
  await padBtn(8);
  expect(!(await ev(() => overdrive.mapScreen.isOpen)), 'gamepad Back closes the map');
  await padBtn(12); // D-pad up
  expect(await ev(() => overdrive.phone.isOpen), 'gamepad D-pad up opens the phone');
  await padBtn(1); // B
  expect(!(await ev(() => overdrive.phone.isOpen)), 'gamepad B closes the phone');
  await ev(() => { navigator.getGamepads = () => []; });
  console.log('fps (HUD meter):', (await ev(() => overdrive.fpsAcc.fps)).toFixed(1));
} catch (e) {
  failures.push(`exception: ${e.message}`);
  console.log(e);
} finally {
  await browser.close();
}

for (const e of errors) console.log(`ERROR ${e}`);
if (errors.length) failures.push(`${errors.length} console/page errors`);
console.log(failures.length ? `\n${failures.length} FAILURE(S)` : '\nALL FEATURE CHECKS PASSED');
process.exit(failures.length ? 1 : 0);
