/**
 * "Any vehicle" browser test: carjack a traffic car, drive it, exit, steal a parked car,
 * jack a police cruiser, horn reaction, traffic stopping for a pedestrian player, and the
 * mission-car rule (a stolen car does not count as the Nightshade).
 *
 *   BASE_URL=http://localhost:5181 node e2e/veh.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:5181';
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
const shot = (name) => page.screenshot({ path: `${OUT}veh-${name}.png` });
const ev = (fn, arg) => page.evaluate(fn, arg);
const wait = (ms) => page.waitForTimeout(ms);

/** Place a traffic agent's car stopped on a straight lane segment near the Cellar and the player at its door. */
let stageIdx = 0;
const stageCar = (kind) => ev(([kind, idx]) => {
  const g = overdrive;
  const L = g.layout;
  // a straight segment away from the Nightshade (and from earlier staging spots)
  const home = g.car.position;
  const nodes = L.nodes.filter((n) => Math.hypot(n.x - home.x, n.z - home.z) > 60 && Math.hypot(n.x - home.x, n.z - home.z) < 200);
  const n = nodes[(idx * 3) % nodes.length];
  const nb = L.node(n.neighbors[0]);
  const p = L.lanePoint(n, nb, 0.45);
  const yaw = Math.atan2(nb.x - n.x, nb.z - n.z);
  if (kind !== 'police') g.police.clearAll(); // no witnesses: keep the test deterministic
  let car;
  if (kind === 'traffic') car = g.traffic.agents.find((a) => a.wreckTimer <= 0).car;
  else if (kind === 'parked') car = g.traffic.parked.find((c) => c !== g.vehicle && c !== g.traffic.playerCar);
  else if (kind === 'police') { const u = g.police.units[0]; u.state = 'roadblock'; car = u.car; } // parked cruiser
  car.physics.repair();
  car.teleport({ x: p.x, y: 1.0, z: p.z }, yaw);
  const door = { x: p.x + Math.cos(yaw) * 2.3, y: 1.4, z: p.z - Math.sin(yaw) * 2.3 };
  g.player.teleport(door, yaw - Math.PI / 2);
  g.rig.yaw = yaw + Math.PI * 0.75;
  return car.id;
}, [kind, stageIdx++]);

try {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.addInitScript(() => localStorage.clear());
  await page.evaluate(() => localStorage.clear());
  await page.waitForSelector('#boot.hidden', { timeout: 120000, state: 'attached' });
  await wait(800);

  // ---------------------------------------------------------------- free roam: carjack
  await ev(() => overdrive.menuActions().freeRoam());
  await wait(2500);
  const pop = await ev(() => ({ agents: overdrive.traffic.agents.length, parked: overdrive.traffic.parked.length, q: overdrive.quality }));
  console.log('traffic', pop);
  expect(pop.agents > 0, 'traffic spawned');
  expect(pop.parked > 0, `kerbside parked cars spawned (${pop.parked})`);
  await ev(() => overdrive.police.heat.clear());

  const jackId = await stageCar('traffic');
  await wait(500);
  const prompt = await ev(() => document.body.innerText.match(/Carjack[^\n]*/)?.[0] ?? '');
  expect(/Carjack/.test(prompt), `HUD prompt offers a carjack ("${prompt}")`);
  await page.keyboard.press('KeyF');
  await wait(250);
  const mid = await ev((id) => ({ jack: !!overdrive.pendingJack, victims: overdrive.carjack.count, occupied: overdrive.traffic.agents.some((a) => a.car.id === id) }), jackId);
  console.log('mid', mid);
  expect(mid.victims === 1 && !mid.occupied, 'F starts a carjack: driver pulled out, AI removed');
  await shot('01-carjack');
  await wait(700);
  await shot('02-victim-down');
  const inCar = await ev((id) => ({ driving: overdrive.driving, same: overdrive.vehicle.id === id, nightshade: overdrive.vehicle === overdrive.car, playerCar: overdrive.traffic.playerCar?.id === id, mission: overdrive.isInMissionVehicle(), nitro: overdrive.vehicle.physics.config.nitroBoost }), jackId);
  expect(inCar.driving && inCar.same && !inCar.nightshade && inCar.playerCar, 'player is driving the carjacked car');
  expect(!inCar.mission, 'a stolen car is not the mission vehicle');
  expect(inCar.nitro <= 1, 'stolen car has no nitro boost');

  // drive it
  await page.keyboard.down('KeyW');
  await wait(3000);
  await shot('03-driving-stolen');
  await page.keyboard.up('KeyW');
  const drive = await ev(() => ({ kmh: overdrive.vehicle.physics.kmh, hudSpeed: document.body.innerText.match(/\b(\d{1,3})\s*km\/h/i)?.[1] ?? null, camTarget: overdrive.camera.position.distanceTo(overdrive.vehicle.visual.root.position), fps: overdrive.fpsAcc.fps }));
  console.log('drive', drive);
  expect(drive.kmh > 25, `stolen car accelerates (${drive.kmh.toFixed(0)} km/h)`);
  expect(drive.camTarget < 15, 'camera follows the stolen car');
  await page.keyboard.down('KeyS');
  await wait(1800);
  await page.keyboard.up('KeyS');
  await wait(300);

  // horn: cars ahead pull over
  const hornInfo = await ev(() => {
    const g = overdrive;
    const a = g.traffic.agents.find((x) => x.wreckTimer <= 0) ?? g.traffic.agents[0];
    a.wreckTimer = 0;
    const v = g.vehicle;
    const f = v.physics.forward;
    const p = v.position;
    // put a traffic car 12 m ahead, same direction
    a.car.teleport({ x: p.x + f.x * 12, y: 1.0, z: p.z + f.z * 12 }, Math.atan2(f.x, f.z));
    g.traffic.playerHorn(p, f);
    return a.react;
  });
  expect(hornInfo === 'yield', `honking makes the car ahead yield (${hornInfo})`);
  await wait(300);

  // exit, the stolen car stays as a parked car with a blip
  await ev(() => { overdrive.vehicle.teleport({ ...overdrive.vehicle.position, y: 1.0 }, Math.atan2(overdrive.vehicle.physics.forward.x, overdrive.vehicle.physics.forward.z)); });
  await wait(300);
  await page.keyboard.press('KeyF');
  await wait(400);
  const out = await ev((id) => ({ driving: overdrive.driving, parked: overdrive.traffic.parked.some((c) => c.id === id), playerCar: overdrive.traffic.playerCar }), jackId);
  expect(!out.driving && out.parked && out.playerCar === null, 'exiting leaves the stolen car parked');
  await shot('04-exited');
  await page.keyboard.press('KeyF');
  await wait(300);
  expect(await ev((id) => overdrive.driving && overdrive.vehicle.id === id && !overdrive.pendingJack, jackId), 're-entering your stolen car is instant (no carjack)');
  await page.keyboard.press('KeyF');
  await wait(400);

  // ---------------------------------------------------------------- parked car
  await ev(() => overdrive.police.heat.clear());
  const parkedId = await stageCar('parked');
  await wait(300);
  const pprompt = await ev(() => document.body.innerText.match(/Steal[^\n]*/)?.[0] ?? '');
  expect(/Steal/.test(pprompt), `prompt offers to steal a parked car ("${pprompt}")`);
  await page.keyboard.press('KeyF');
  await wait(300);
  expect(await ev((id) => overdrive.driving && overdrive.vehicle.id === id && overdrive.carjack.count <= 1, parkedId), 'parked car opens straight away');
  await page.keyboard.press('KeyF');
  await wait(400);

  // ---------------------------------------------------------------- police cruiser
  await ev(() => { const p = overdrive.player.position; overdrive.police.spawnAmbush({ x: p.x + 60, y: 0, z: p.z }, 1, { x: p.x + 500, y: 0, z: p.z }); overdrive.police.heat.clear(); });
  await wait(200);
  const copId = await stageCar('police');
  await wait(300);
  await page.keyboard.press('KeyF');
  await wait(1200);
  const cop = await ev((id) => ({ units: overdrive.police.units.length, jack: !!overdrive.pendingJack, driving: overdrive.driving, same: overdrive.vehicle.id === id, heat: overdrive.police.heat.heat, inPolice: overdrive.police.cars.some((c) => c.id === id) }), copId);
  console.log('cop', cop);
  expect(cop.driving && cop.same && !cop.inPolice, 'police cruiser carjacked and removed from the police system');
  expect(cop.heat >= 2, `jacking a cruiser gives heat 2 (heat ${cop.heat})`);
  await shot('05-police-car');
  await page.keyboard.down('KeyW');
  await wait(2000);
  await page.keyboard.up('KeyW');
  await shot('06-police-driving');
  await ev(() => overdrive.police.clearAll());
  await page.keyboard.down('KeyS');
  await wait(1500);
  await page.keyboard.up('KeyS');
  await page.keyboard.press('KeyF');
  await wait(400);

  // ---------------------------------------------------------------- pedestrian player stops traffic
  const stop = await ev(async () => {
    const g = overdrive;
    g.police.heat.clear();
    const a = g.traffic.agents[0];
    const f = a.car.physics.forward;
    const p = a.car.position;
    const yaw = Math.atan2(f.x, f.z);
    a.car.teleport({ x: p.x, y: 1.0, z: p.z }, yaw);
    // give it cruising speed and stand in its lane 18 m ahead
    a.car.physics.body.setLinvel({ x: f.x * 11, y: 0, z: f.z * 11 }, true);
    g.player.teleport({ x: p.x + f.x * 20, y: 1.4, z: p.z + f.z * 20 }, yaw + Math.PI);
    const id = a.car.id;
    await new Promise((r) => setTimeout(r, 3500));
    const c = g.traffic.cars.find((x) => x.id === id);
    const pp = g.player.position;
    return c ? { kmh: c.physics.kmh, gap: Math.hypot(c.position.x - pp.x, c.position.z - pp.z), hp: g.player.health } : null;
  });
  console.log('stop', stop);
  expect(!!stop && stop.kmh < 3 && stop.gap > 2.5, `traffic stops for a person in the road (${stop && stop.kmh.toFixed(1)} km/h, ${stop && stop.gap.toFixed(1)} m)`);
  await shot('07-stopped-for-player');

  // ---------------------------------------------------------------- mission semantics
  await ev(() => overdrive.menuActions().newGame());
  await wait(2000);
  await page.keyboard.press('Space');
  await wait(1000);
  expect((await ev(() => overdrive.runner?.stage?.id)) === 'get_to_car', 'mission at "get to car"');
  await wait(1500);
  const hasAgent = await ev(() => overdrive.traffic.agents.length > 0);
  if (hasAgent) {
    await stageCar('traffic');
    await wait(300);
    await page.keyboard.press('KeyF');
    await wait(1200);
    const m = await ev(() => ({ driving: overdrive.driving, stage: overdrive.runner?.stage?.id, nightshade: overdrive.vehicle === overdrive.car }));
    expect(m.driving && !m.nightshade && m.stage === 'get_to_car', 'stealing a car does not complete "get to the Nightshade"');
    await page.keyboard.press('KeyF');
    await wait(400);
  }
  await ev(() => { const c = overdrive.car.position; overdrive.player.teleport({ x: c.x - 2.2, y: c.y + 0.5, z: c.z }, Math.PI / 2); });
  await wait(300);
  await page.keyboard.press('KeyF');
  await wait(500);
  expect(await ev(() => overdrive.driving && overdrive.vehicle === overdrive.car && overdrive.runner?.stage?.id === 'drive_to_docks'), 'entering the Nightshade still advances the mission');
  await shot('08-mission');
} catch (e) {
  failures.push(`exception: ${e.message}`);
  console.error(e);
} finally {
  if (errors.length) console.log(errors.join('\n'));
  await browser.close();
}
console.log(failures.length || errors.length ? `\n${failures.length} failure(s), ${errors.length} error(s)` : '\nALL PASS');
process.exit(failures.length || errors.length ? 1 : 0);
