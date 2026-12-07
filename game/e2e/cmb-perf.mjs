// combat agent: A/B frame time, standing vs. continuous SMG fire (police/heat cleared each sample)
import { chromium } from 'playwright';
const Q = process.env.QUALITY ?? 'low';
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const ev = (fn, arg) => page.evaluate(fn, arg);
const wait = (ms) => page.waitForTimeout(ms);
await page.addInitScript((q) => { localStorage.clear(); localStorage.setItem('overdrive.settings.v1', JSON.stringify({ quality: q })); }, Q);
await page.goto('http://localhost:' + (process.env.PORT ?? '5183') + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#boot.hidden', { timeout: 120000, state: 'attached' });
await wait(800);
await ev(() => overdrive.menuActions().freeRoam());
await wait(1500);
await ev(() => { const g = overdrive; const n = g.layout.nodes[Math.floor(g.layout.nodes.length / 2) + 3]; g.player.teleport({ x: n.x + 3, y: 1.2, z: n.z + 12 }, 0); g.rig.yaw = 0; g.rig.pitch = 0.1; g.weapons.arsenal.select('smg'); });
await wait(3000);
// in-page frame timer
await ev(() => { window.__ft = []; const loop = (t) => { window.__ft.push(t); requestAnimationFrame(loop); }; requestAnimationFrame(loop); });
const sample = async (firing) => {
  await ev((f) => { const W = overdrive.weapons; W.__force = f; if (!W.__wrapped) { const o = W.update.bind(W); W.update = (dt, i, op) => { if (W.__force) { i.aim = true; if (W.__force === 'fire') i.fire = true; W.arsenal.ammo.smg.mag = 30; } o(dt, i, op); }; W.__wrapped = true; W.host.reportOffence = () => {}; } overdrive.police.clearAll(); window.__ft = []; }, firing);
  await wait(3000);
  return ev(() => { const f = window.__ft; overdrive.police.clearAll(); return (f[f.length - 1] - f[0]) / (f.length - 1); });
};
const r = [];
for (const f of [false, 'aim', 'fire', false, 'aim', 'fire']) r.push([f || 'idle', (await sample(f)).toFixed(1)]);
console.log(Q, JSON.stringify(r), 'shots', await ev(() => overdrive.weapons.stats.shots));
await browser.close();
