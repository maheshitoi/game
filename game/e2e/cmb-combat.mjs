/**
 * Combat e2e: weapons, aiming, hitscan vs world / pedestrians / cars, heat, police return fire,
 * player death -> respawn, and frame rate while firing. Screenshots: e2e/shots/cmb-*.png
 *
 *   npx vite --port 5183 --strictPort   (another terminal)
 *   BASE_URL=http://localhost:5183 node e2e/cmb-combat.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:5183';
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
const shot = (name) => page.screenshot({ path: `${OUT}cmb-${name}.png` });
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
  await ev(() => {
    // aim the camera (crosshair) at a world point by correcting yaw/pitch from the current view
    window.__aimAt = (x, y, z) => {
      const g = overdrive;
      for (let i = 0; i < 2; i++) {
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
  await ev(() => overdrive.menuActions().freeRoam());
  await wait(1500);
  console.log('quality:', await ev(() => overdrive.quality));
  // stand in an open street, camera looking down the road
  const spot = await ev(() => {
    const g = overdrive;
    g.traffic.clear();
    const n = g.layout.nodes[Math.floor(g.layout.nodes.length / 2) + 3];
    const p = { x: n.x + 3, y: 1.2, z: n.z + 12 };
    g.player.teleport(p, 0);
    g.rig.yaw = 0;
    g.rig.pitch = 0.12;
    return p;
  });
  await wait(800);
  await shot('01-fists');
  expect(await ev(() => overdrive.weapons.weapon === 'fists'), 'starts with fists');
  // melee: a pedestrian right in front gets knocked down by a punch
  const punched = await ev(() => {
    const g = overdrive;
    g.peds.maintain(g.player.position, 10);
    const ped = g.peds.peds[g.peds.peds.length - 1];
    if (!ped) return null;
    const p = g.player.position;
    const yaw = g.player.yaw;
    ped.pos.set(p.x + Math.sin(yaw) * 1.0, p.y - 0.87, p.z + Math.cos(yaw) * 1.0);
    ped.loop = [ped.pos.clone(), ped.pos.clone(), ped.pos.clone(), ped.pos.clone()];
    ped.perimeter = 4; ped.speed = 0; ped.state = 'idle'; ped.timer = 30;
    return g.weapons.stats.pedsDown;
  });
  await page.mouse.move(640, 360);
  await page.mouse.down({ button: 'left' });
  await wait(60);
  await page.mouse.up({ button: 'left' });
  await wait(150);
  await shot('01b-punch');
  await wait(400);
  expect(punched !== null && (await ev(() => overdrive.weapons.stats.pedsDown)) > punched, 'a punch knocks down a pedestrian in reach');

  // select pistol with 2, aim with right mouse
  await page.keyboard.press('Digit2');
  await wait(300);
  expect(await ev(() => overdrive.weapons.weapon === 'pistol'), '2 selects the pistol');
  await page.mouse.move(640, 360);
  await page.mouse.down({ button: 'right' });
  await wait(500);
  expect(await ev(() => overdrive.weapons.aiming && overdrive.weapons.aimK > 0.8), 'right mouse aims');
  const zoom = await ev(() => overdrive.camera.zoom);
  expect(zoom > 1.3, `aim zooms the camera (zoom ${zoom.toFixed(2)})`);
  await shot('02-aim-pistol');

  // fire at the world: semi-auto shots, ammo drops, decal placed
  const mag0 = await ev(() => overdrive.weapons.arsenal.ammo.pistol.mag);
  for (let i = 0; i < 4; i++) {
    await page.mouse.down({ button: 'left' });
    await wait(40);
    if (i === 3) await shot('03-fire-pistol');
    await page.mouse.up({ button: 'left' });
    await wait(200);
    console.log('  mag after click', i + 1, await ev(() => overdrive.weapons.arsenal.ammo.pistol.mag));
  }
  const mag1 = await ev(() => overdrive.weapons.arsenal.ammo.pistol.mag);
  expect(mag0 - mag1 === 4, `4 clicks fire 4 pistol rounds (${mag0} -> ${mag1})`);

  // reload
  await page.keyboard.press('KeyR');
  await wait(100);
  expect(await ev(() => overdrive.weapons.arsenal.reloading), 'R reloads');
  await wait(1400);
  expect(await ev(() => overdrive.weapons.arsenal.ammo.pistol.mag === 12), 'reload refills the magazine');

  // a pedestrian in the crosshair: knocked down, heat raised
  await ev(() => overdrive.police.clearAll());
  const placed = await ev(() => {
    const g = overdrive;
    g.peds.maintain(g.player.position, 10);
    const ped = g.peds.peds[0];
    if (!ped) return false;
    const c = g.camera.position;
    const d = new (g.camera.position.constructor)();
    g.camera.getWorldDirection(d);
    const pp = g.player.position;
    const t = ((pp.x - c.x) * d.x + (pp.z - c.z) * d.z) + 9;
    ped.pos.set(c.x + d.x * t, 0.15, c.z + d.z * t);
    ped.state = 'idle';
    ped.timer = 30;
    ped.loop = [ped.pos.clone(), ped.pos.clone(), ped.pos.clone(), ped.pos.clone()];
    ped.perimeter = 4;
    ped.speed = 0;
    // aim at its chest
    const dy = ped.pos.y + 1.2 - c.y;
    const dh = Math.hypot(ped.pos.x - c.x, ped.pos.z - c.z);
    g.rig.pitch = Math.atan2(-dy, dh) * 1;
    return true;
  });
  expect(placed, 'placed a pedestrian in front');
  await wait(300);
  const before = await ev(() => ({ down: overdrive.weapons.stats.pedsDown, heat: overdrive.police.heat.heat }));
  for (let i = 0; i < 4; i++) {
    await ev(() => { const p = overdrive.peds.peds[0]; window.__aimAt(p.pos.x, p.pos.y + 1.15, p.pos.z); });
    await wait(150);
    await ev(() => { const p = overdrive.peds.peds[0]; window.__aimAt(p.pos.x, p.pos.y + 1.15, p.pos.z); });
    await wait(60);
    await page.mouse.down({ button: 'left' });
    await wait(40);
    await page.mouse.up({ button: 'left' });
    await wait(250);
    if (await ev(() => overdrive.weapons.stats.pedsDown > 0)) break;
  }
  await wait(300);
  await shot('04-ped-hit');
  const after = await ev(() => ({ down: overdrive.weapons.stats.pedsDown, heat: overdrive.police.heat.heat, shots: overdrive.weapons.stats.shots, state: overdrive.peds.peds[0]?.state }));
  expect(after.down > before.down, `shooting a pedestrian knocks them down (${JSON.stringify(after)})`);
  expect(after.heat >= 2, `gunfire near people raises heat to 2+ (heat ${after.heat})`);
  await page.mouse.up({ button: 'right' });

  // SMG: automatic fire at a car
  await page.keyboard.press('Digit3');
  await wait(400);
  expect(await ev(() => overdrive.weapons.weapon === 'smg'), '3 selects the SMG');
  await ev(() => overdrive.police.clearAll());
  const carHp0 = await ev(() => {
    const g = overdrive;
    const c = g.camera.position;
    const d = new (g.camera.position.constructor)();
    g.camera.getWorldDirection(d);
    d.y = 0; d.normalize();
    const pp = g.player.position;
    const car = g.car;
    car.teleport({ x: pp.x + d.x * 8, y: 1.0, z: pp.z + d.z * 8 }, Math.atan2(d.z, -d.x));
    g.rig.pitch = 0.22;
    void c;
    return car.physics.health;
  });
  await wait(400);
  await page.mouse.down({ button: 'right' });
  await wait(300);
  await ev(() => { const c = overdrive.car.position; window.__aimAt(c.x, c.y + 0.3, c.z); });
  await wait(200);
  await ev(() => { const c = overdrive.car.position; window.__aimAt(c.x, c.y + 0.3, c.z); });
  const shots0 = await ev(() => overdrive.weapons.stats.shots);
  await page.mouse.down({ button: 'left' });
  await wait(250);
  await shot('05-smg-car');
  await wait(1200);
  await page.mouse.up({ button: 'left' });
  const carHp1 = await ev(() => overdrive.car.physics.health);
  const smgFired = await ev((s0) => overdrive.weapons.stats.shots - s0, shots0);
  expect(smgFired >= 8, `holding fire empties SMG rounds automatically (${smgFired})`);
  expect(carHp1 < carHp0, `bullets damage cars (${carHp0.toFixed(0)} -> ${carHp1.toFixed(1)})`);
  await page.mouse.up({ button: 'right' });

  // weapon wheel via Q
  await page.keyboard.press('KeyQ');
  await wait(150);
  await shot('06-wheel');
  expect(await ev(() => overdrive.weapons.weapon === 'fists'), 'Q cycles to the next weapon (wraps to fists)');
  await page.keyboard.press('Digit2');
  await wait(300);

  // police return fire: armed player on foot, unit nearby
  await ev(() => { overdrive.car.physics.repair(); overdrive.car.teleport(overdrive.layout.locations.cellarCar, 0); overdrive.player.health = 100; });
  await ev(() => {
    const g = overdrive;
    g.police.clearAll();
    g.police.heat.setHeat(2, g.player.position);
    const pp = g.player.position;
    const n = g.layout.nearestNode(pp.x, pp.z);
    const nb = g.layout.node(n.neighbors[0]);
    const p = g.layout.lanePoint(n, nb, 0.1);
    g.police.spawnUnit({ x: pp.x + 14, y: 1.1, z: pp.z + 4 }, -Math.PI / 2, n, nb, 'pursue');
    void p;
  });
  let engaged = false;
  for (let i = 0; i < 40 && !engaged; i++) {
    await wait(250);
    engaged = await ev(() => overdrive.weapons.gunfire.officers.length > 0);
  }
  expect(engaged, 'a nearby unit stops and an officer steps out to engage');
  // face the officer
  await ev(() => {
    const g = overdrive;
    const o = g.weapons.gunfire.officers[0];
    if (!o) return;
    const pp = g.player.position;
    g.rig.yaw = Math.atan2(o.feet.x - pp.x, o.feet.z - pp.z);
    g.rig.pitch = 0.1;
  });
  await wait(1800);
  await shot('07-police-engage');
  let hurt = false;
  for (let i = 0; i < 20 && !hurt; i++) {
    await wait(250);
    hurt = await ev(() => overdrive.weapons.stats.policeShots > 0);
  }
  const ps = await ev(() => ({ shots: overdrive.weapons.stats.policeShots, hits: overdrive.weapons.stats.playerHits, hp: overdrive.player.health }));
  expect(ps.shots > 0, `officers fire back (${JSON.stringify(ps)})`);
  await shot('08-under-fire');

  // shoot the officer -> heat 3, officer down
  const off = await ev(() => {
    const g = overdrive;
    const o = g.weapons.gunfire.officers.find((x) => x.state !== 'down');
    if (!o) return null;
    const c = g.camera.position;
    const pp = g.player.position;
    g.rig.yaw = Math.atan2(o.feet.x - pp.x, o.feet.z - pp.z);
    return { d: Math.hypot(o.feet.x - c.x, o.feet.z - c.z), dy: o.feet.y + 1.2 - c.y };
  });
  if (off) {
    await ev(() => { overdrive.player.health = 100; });
    await page.mouse.down({ button: 'right' });
    await wait(400);
    await ev(({ d, dy }) => {
      const g = overdrive;
      const o = g.weapons.gunfire.officers.find((x) => x.state !== 'down');
      const c = g.camera.position;
      g.rig.pitch = Math.atan2(-(o.feet.y + 1.1 - c.y), Math.hypot(o.feet.x - c.x, o.feet.z - c.z));
      const pp = g.player.position;
      g.rig.yaw = Math.atan2(o.feet.x - pp.x, o.feet.z - pp.z);
      void d; void dy;
    }, off);
    await wait(150);
    for (let i = 0; i < 6; i++) {
      await ev(() => {
        const g = overdrive;
        const o = g.weapons.gunfire.officers.find((x) => x.state !== 'down');
        if (!o) return;
        const c = g.camera.position;
        const d = g.camera.getWorldDirection(c.clone());
        const hd = Math.hypot(o.feet.x - c.x, o.feet.z - c.z);
        g.rig.pitch += Math.asin(d.y) - Math.atan2(o.feet.y + 1.1 - c.y, hd);
        let dy = Math.atan2(o.feet.x - c.x, o.feet.z - c.z) - Math.atan2(d.x, d.z);
        while (dy > Math.PI) dy -= 2 * Math.PI;
        while (dy < -Math.PI) dy += 2 * Math.PI;
        g.rig.yaw += dy;
      });
      await wait(120);
      await page.mouse.down({ button: 'left' });
      await wait(40);
      await page.mouse.up({ button: 'left' });
      await wait(240);
      if (await ev(() => overdrive.weapons.stats.officersDown > 0)) break;
    }
    await wait(300);
    await shot('09-officer-down');
    await page.mouse.up({ button: 'right' });
    const r = await ev(() => ({ down: overdrive.weapons.stats.officersDown, heat: overdrive.police.heat.heat, phase: overdrive.police.heat.phase, rt: overdrive.respawnTimer, hp: overdrive.player.health }));
    console.log('  after officer hit', JSON.stringify(r));
    expect(r.down > 0, 'shooting an officer knocks them down');
    expect(r.heat >= 3, `hitting an officer = heat 3 (heat ${r.heat})`);
  }

  // death -> respawn at the safehouse (free roam)
  await ev(() => { overdrive.player.health = 0; });
  await wait(600);
  const dead = await ev(() => ({ hp: overdrive.player.health, heat: overdrive.police.heat.heat }));
  expect(dead.hp === 100 && dead.heat === 0, `player death uses the respawn logic (${JSON.stringify(dead)})`);

  // perf: fps standing vs. firing the SMG continuously
  await ev(() => { overdrive.police.clearAll(); const n = overdrive.layout.nodes[Math.floor(overdrive.layout.nodes.length / 2) + 3]; overdrive.player.teleport({ x: n.x + 3, y: 1.2, z: n.z + 12 }, 0); overdrive.rig.yaw = 0; overdrive.rig.pitch = 0.1; });
  await page.keyboard.press('Digit3');
  await wait(2500);
  const idleFps = await ev(() => overdrive.fpsAcc.fps);
  await ev(() => { overdrive.weapons.arsenal.ammo.smg.reserve = 240; });
  await page.mouse.down({ button: 'right' });
  await page.mouse.down({ button: 'left' });
  let sum = 0;
  for (let i = 0; i < 6; i++) {
    await wait(500);
    sum += await ev(() => overdrive.fpsAcc.fps);
    await ev(() => { overdrive.weapons.arsenal.ammo.smg.mag = 30; });
  }
  await page.mouse.up({ button: 'left' });
  await page.mouse.up({ button: 'right' });
  console.log(`fps (${await ev(() => overdrive.quality)}): standing ${idleFps.toFixed(0)}, firing SMG ${(sum / 6).toFixed(0)}`);
  await shot('10-perf');
} catch (e) {
  failures.push(`exception: ${e.message}`);
  console.error(e);
  await shot('99-error').catch(() => undefined);
} finally {
  for (const e of errors) console.log('ERROR', e);
  console.log(failures.length || errors.length ? `\n${failures.length} failure(s), ${errors.length} error(s)` : '\nALL PASS');
  await browser.close();
  process.exit(failures.length || errors.length ? 1 : 0);
}
