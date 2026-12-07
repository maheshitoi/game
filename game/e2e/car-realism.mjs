/**
 * Vehicle realism browser test: dents + cracked glass + smashed lamps from a real crash, repair,
 * night headlight beams, turn signals, wet paint, cockpit camera with steering wheel, frame times.
 *
 *   BASE_URL=http://localhost:5185 node e2e/car-realism.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:5185';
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
const shot = (name) => page.screenshot({ path: `${OUT}car-${name}.png` });
const ev = (fn, arg) => page.evaluate(fn, arg);
const wait = (ms) => page.waitForTimeout(ms);
const ONLY = process.env.ONLY ?? '';

/** fixed camera looking at a point relative to the car (car-local offsets, +X left, +Z forward) */
const look = (car, from, at = [0, 0.6, 0]) => ev(([which, from, at]) => {
  const g = overdrive;
  const all = [...g.traffic.cars, ...g.police.units.map((u) => u.car)];
  const c = which === 'player' ? g.car : typeof which === 'string' ? all.find((x) => `id:${x.id}` === which) : g.traffic.cars[which];
  const r = c.visual.root;
  const T = r.position.constructor;
  const p = new T(...from).applyQuaternion(r.quaternion).add(r.position);
  const l = new T(...at).applyQuaternion(r.quaternion).add(r.position);
  g.rig.playShots([{ from: p, to: p.clone(), lookFrom: l, lookTo: l.clone(), duration: 1000, fov: 50 }]);
}, [car, from, at]);

async function frameTimes(n = 150) {
  return ev((n) => new Promise((res) => {
    const t = [];
    let last = performance.now();
    const f = (now) => { t.push(now - last); last = now; if (t.length < n) requestAnimationFrame(f); else res(t); };
    requestAnimationFrame(f);
  }), n);
}
/** blinking lights: a few shots across one blink period (screenshots are slow, so one may land in the off phase) */
async function blinkShots(name, aim = null, n = 3) {
  for (let k = 0; k < n; k++) {
    if (aim) await aim();
    await shot(`${name}-${'abc'[k]}`);
    await wait(170);
  }
}
const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;

try {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.clear());
  await page.waitForSelector('#boot.hidden', { timeout: 120000, state: 'attached' });
  await wait(800);
  await ev(() => overdrive.menuActions().freeRoam());
  await wait(2000);
  await ev(() => { overdrive.autoQuality.done = true; overdrive.police.heat.clear(); overdrive.enterVehicle(); });
  await wait(500);
  expect(await ev(() => overdrive.driving), 'in the Nightshade');
  expect(await ev(() => overdrive.car.visual.hasCockpit), 'hero model has a cockpit (steering wheel + eye found)');
  const lamps = await ev(() => ['hero', 'sedan', 'hatch', 'suv', 'pickup'].map((id) => {
    const v = [...overdrive.traffic.cars, overdrive.car].find((c) => c.visual.template?.info.id === id)?.visual.template;
    return v ? `${id}: head ${v.lamps.head.toArray().map((x) => x.toFixed(2))} tail ${v.lamps.tail.toArray().map((x) => x.toFixed(2))} lampX ${v.lampX.toFixed(2)}` : `${id}: -`;
  }));
  console.log(lamps.join('\n'));

  // ---------------------------------------------------------------- day: clean car
  await ev(() => { overdrive.env.setTime(13); overdrive.env.pauseTime(); overdrive.env.setWeather('clear', true); overdrive.traffic.clear(); });
  await ev(() => overdrive.car.teleport({ x: -157.9, y: 1.1, z: -200 }, 0));
  await wait(1200);
  await look('player', [3.2, 1.2, 4.2]);
  await wait(400);
  await shot('01-clean');

  // ---------------------------------------------------------------- crash: front-left corner into a parked car
  const crash = await ev(async () => {
    const g = overdrive;
    g.traffic.parkedTarget = Math.max(2, g.traffic.parkedTarget);
    g.traffic.maintain(g.car.position, []);
    const victim = g.traffic.parked.find((c) => c !== g.car) ?? g.traffic.cars[0];
    victim.physics.repair();
    victim.teleport({ x: -157.9 + 1.0, y: 1.0, z: -180 }, Math.PI / 2); // broadside across the lane, offset to the car's left
    g.car.teleport({ x: -157.9, y: 1.1, z: -200 }, 0);
    await new Promise((r) => setTimeout(r, 300));
    g.car.physics.body.setLinvel({ x: 0, y: 0, z: 22 }, true);
    g.car.physics.prevVel = { x: 0, y: 0, z: 22 }; // the scripted launch is not a crash (no rear dent)
    await new Promise((r) => setTimeout(r, 1800));
    const v = g.car.visual;
    return { damaged: v.damaged, lamps: [...v.lampsOk], cracks: v.cracks, health: g.car.physics.health, victimDamaged: victim.visual.damaged, victimIdx: g.traffic.cars.indexOf(victim) };
  });
  console.log('crash', crash);
  expect(crash.damaged, 'real crash dented the player car');
  expect(crash.victimDamaged, 'the car that was hit is dented too');
  await ev(() => overdrive.car.teleport({ x: -157.9, y: 1.1, z: -200 }, 0));
  await wait(600);
  await look('player', [3.0, 1.1, 4.4]);
  await wait(400);
  await shot('02-crash-front');
  if (crash.victimIdx >= 0) {
    await look(crash.victimIdx, [4.6, 1.5, 1.2], [0, 0.6, -0.2]);
    await wait(400);
    await shot('02b-crash-victim');
  }

  // heavy scripted hits on all corners to see the full range (same code path as physics impacts)
  await ev(() => {
    const v = overdrive.car.visual;
    v.addImpact({ x: 0.9, y: 0, z: 2.25 }, { x: 0.5, y: 0, z: 0.86 }, 16); v.dentCooldown = 0; v.update(0, overdrive.car.physics.wheels, false, 0.5, false, false);
    v.addImpact({ x: 0.98, y: 0.1, z: 0.4 }, { x: 1, y: 0, z: 0 }, 14); v.dentCooldown = 0; v.update(0, overdrive.car.physics.wheels, false, 0.5, false, false);
    v.addImpact({ x: -0.6, y: 0, z: -2.25 }, { x: -0.3, y: 0, z: -0.95 }, 18); v.dentCooldown = 0; v.update(0, overdrive.car.physics.wheels, false, 0.5, false, false);
    v.addImpact({ x: 0.7, y: 0, z: 2.25 }, { x: 0.2, y: 0, z: 0.98 }, 15); v.dentCooldown = 0; v.update(0, overdrive.car.physics.wheels, false, 0.5, false, false);
    overdrive.car.physics.applyDamage(30);
  });
  await wait(300);
  await look('player', [3.4, 1.3, 4.0]);
  await wait(300);
  await shot('03-heavy-front');
  await look('player', [3.6, 1.0, -0.5], [0, 0.6, 0.3]);
  await wait(300);
  await shot('04-heavy-side');
  await look('player', [-2.5, 1.2, -4.6]);
  await wait(300);
  await shot('05-heavy-rear');
  const st = await ev(() => ({ lamps: [...overdrive.car.visual.lampsOk], cracks: overdrive.car.visual.cracks }));
  console.log('after heavy hits', st);
  expect(st.lamps.includes(false), 'a corner lamp was smashed');
  expect(st.cracks > 0, 'glass cracked');

  // ---------------------------------------------------------------- night: beams, broken lamp, traffic, indicators
  await ev(() => { overdrive.env.setTime(23); overdrive.env.setWeather('clear', true); });
  await wait(800);
  await look('player', [-1.5, 1.6, 9], [0, 0.4, 0]);
  await wait(500);
  await shot('06-night-broken-lamp');
  // repair restores everything
  await ev(() => overdrive.car.physics.repair());
  await wait(200);
  const rep = await ev(() => ({ damaged: overdrive.car.visual.damaged, lamps: [...overdrive.car.visual.lampsOk], geo: overdrive.car.visual.parts.every((p) => !p.own && p.mesh.geometry === p.template) }));
  expect(!rep.damaged && rep.lamps.every(Boolean) && rep.geo, 'repair restores original geometry, glass and lamps');

  // traffic at night: put a few cars ahead driving toward the camera
  await ev(() => { overdrive.traffic.targetCount = 10; overdrive.traffic.maintain(overdrive.car.position, [overdrive.car.position]); });
  await wait(300);
  const tIdx = await ev(() => {
    const g = overdrive;
    const cars = g.traffic.cars.filter((c) => c !== g.car && !g.traffic.parked.includes(c)).slice(0, 3);
    cars.forEach((c, i) => c.teleport({ x: -157.9 + (i % 2 ? 3.8 : -3.8) * 0 - 3.8, y: 1.0, z: -170 + i * 14 }, Math.PI));
    if (cars[0]) cars[0].visual.setIndicator(-1);
    if (cars[1]) cars[1].visual.setIndicator(1);
    return g.traffic.cars.indexOf(cars[0]);
  });
  await ev(() => overdrive.car.teleport({ x: -157.9, y: 1.1, z: -200 }, 0));
  await wait(700);
  await ev(() => overdrive.rig.skipCinematic());
  await ev(() => { overdrive.rig.mode = 'car'; });
  await wait(1000);
  await shot('07-night-chase');
  if (tIdx >= 0) {
    await look(tIdx, [-3.5, 1.4, 6], [0, 0.5, 0]);
    // catch the blink "on" phase
    for (let k = 0; k < 6; k++) {
      await wait(130);
      if (await ev((i) => overdrive.traffic.cars[i].visual.surf.carSignal.value.x > 0, tIdx)) break;
    }
    await shot('08-indicator');
  }

  // natural AI indicators: let traffic drive and catch a car signalling before / in a turn at a junction
  await ev(() => { overdrive.rig.skipCinematic(); overdrive.env.setTime(19.6); });
  await ev(() => { const g = overdrive; for (const c of g.traffic.cars) c.visual.setIndicator(0); g.traffic.clear(); g.traffic.targetCount = 14; });
  let sig = null;
  for (let k = 0; k < 40 && !sig; k++) {
    await ev(() => overdrive.traffic.maintain(overdrive.car.position, [overdrive.car.position]));
    await wait(500);
    sig = await ev(() => {
      const g = overdrive;
      for (const a of g.traffic.agents) {
        const v = a.car.visual;
        if (v.indicator === 0 || a.wreckTimer > 0) continue;
        return { idx: `id:${a.car.id}`, dir: v.indicator, turnsNext: a.lane.nextNode.id };
      }
      return null;
    });
  }
  console.log('natural indicator', sig);
  expect(!!sig, 'traffic signals its turns on its own');
  if (sig) {
    // rear three-quarter view from the side of the signal, following the car for a moment
    for (let k = 0; k < 8; k++) {
      await look(sig.idx, [sig.dir * -2.2, 1.6, -6.5], [0, 0.6, 1]);
      await wait(120);
      if (await ev(([i, d]) => { const s = overdrive.traffic.cars.find((c) => `id:${c.id}` === i)?.visual.surf.carSignal.value; return !s || (d < 0 ? s.x : s.y) > 0; }, [sig.idx, sig.dir])) break;
    }
    await blinkShots('08b-indicator-junction', () => look(sig.idx, [sig.dir * -2.2, 1.6, -6.5], [0, 0.6, 1]));
    await wait(900);
    await look(sig.idx, [sig.dir * -2.2, 1.6, -6.5], [0, 0.6, 1]);
    await wait(150);
    await blinkShots('08c-indicator-turning', () => look(sig.idx, [sig.dir * -2.2, 1.6, -6.5], [0, 0.6, 1]));
  }
  // hazards on a wreck
  const wreck = await ev(() => {
    const a = overdrive.traffic.agents[0];
    if (!a) return -1;
    a.wreckTimer = 8;
    return overdrive.traffic.cars.indexOf(a.car);
  });
  if (wreck >= 0) {
    await wait(300);
    for (let k = 0; k < 8; k++) {
      await look(wreck, [0, 1.6, -6.5], [0, 0.6, 0]);
      await wait(110);
      if (await ev((i) => overdrive.traffic.cars[i].visual.surf.carSignal.value.x > 0, wreck)) break;
    }
    expect(await ev((i) => overdrive.traffic.cars[i].visual.hazards, wreck), 'wrecked traffic car runs its hazards');
    await blinkShots('08d-hazards');
  }

  // ---------------------------------------------------------------- cockpit + steering
  await ev(() => { overdrive.rig.skipCinematic(); overdrive.rig.mode = 'car'; overdrive.env.setTime(17); });
  await page.keyboard.press('KeyC');
  await wait(100);
  await page.keyboard.press('KeyC');
  await wait(100);
  expect(await ev(() => overdrive.rig.mode === 'cockpit'), 'C cycles chase -> hood -> cockpit');
  await page.keyboard.down('KeyW');
  await wait(1500);
  await page.keyboard.down('KeyA');
  await wait(400);
  await shot('09-cockpit-steer-left');
  const sw = await ev(() => { const q = overdrive.car.visual.steering.quaternion; return 2 * Math.acos(Math.min(1, Math.abs(q.w))); });
  expect(sw > 0.5, `steering wheel turns with steer input (${sw.toFixed(2)} rad)`);
  await page.keyboard.up('KeyA');
  await page.keyboard.up('KeyW');
  await page.keyboard.press('KeyC');
  expect(await ev(() => overdrive.rig.mode === 'car'), 'C goes back to the chase camera');

  // ---------------------------------------------------------------- rain: wet paint
  await ev(() => { overdrive.env.setTime(15); overdrive.env.setWeather('rain', true); overdrive.car.visual.setDirt(0.6); });
  await ev(() => overdrive.car.teleport({ x: -157.9, y: 1.1, z: -200 }, 0));
  await wait(1500);
  await look('player', [3.2, 1.4, 3.8]);
  await wait(400);
  expect(await ev(() => overdrive.car.visual.surf.carWet.value > 0.5), 'paint wetness follows the weather');
  await shot('10-wet-dirty');
  await ev(() => { overdrive.rig.skipCinematic(); overdrive.rig.mode = 'car'; overdrive.env.setWeather('clear', true); overdrive.car.visual.setDirt(0); });

  // ---------------------------------------------------------------- perf at night with traffic (low + medium)
  for (const q of ['low', 'medium']) {
    await ev((q) => { overdrive.quality = q; overdrive.applyProfile(); overdrive.env.setTime(23); }, q);
    await ev(() => overdrive.car.teleport({ x: -157.9, y: 1.1, z: -200 }, 0));
    await wait(1500);
    await page.keyboard.down('KeyW');
    await wait(800);
    const t = await frameTimes(150);
    await page.keyboard.up('KeyW');
    const beams = await ev(() => overdrive.traffic.cars.filter((c) => c.visual.beams?.left.visible).length);
    console.log(`${q} night drive: ${avg(t).toFixed(1)} ms (${(1000 / avg(t)).toFixed(0)} fps), cars with beams ${beams}`);
  }
  await shot('11-night-low-or-medium');
} catch (e) {
  failures.push(`exception: ${e.message}`);
  console.log(e);
} finally {
  if (errors.length) console.log('errors:\n' + errors.slice(0, 10).join('\n'));
  console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS');
  await browser.close();
  process.exit(failures.length ? 1 : 0);
}
