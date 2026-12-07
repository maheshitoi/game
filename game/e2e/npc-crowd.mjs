// npc-life: living-crowd scenarios (crossing, talking group, bench sitter, panic, male civilian,
// witness call). BASE_URL default :5186. Screenshots: e2e/shots/npc-*.png
//   node e2e/npc-crowd.mjs [quality]
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:5186';
const OUT = fileURLToPath(new URL('./shots/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const quality = process.argv[2] ?? 'medium';
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => (m.type() === 'error' || m.text().startsWith('[npc]')) && console.log(m.type(), m.text()));
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => localStorage.clear());
await page.waitForSelector('#boot.hidden', { timeout: 120000, state: 'attached' });
await page.evaluate(() => overdrive.menuActions().freeRoam());
await page.waitForTimeout(1500);
await page.evaluate((q) => {
  const g = overdrive;
  g.settings.quality = q;
  g.autoQuality.done = true;
  g.quality = q;
  g.applyProfile();
  g.env.setTime?.(13);
  g.env.setWeather?.('clear');
  // free camera: the scenario code below places it
  window.__cam = null;
  const orig = g.rig.update.bind(g.rig);
  g.rig.update = (...a) => {
    if (!window.__cam) return orig(...a);
    const c = window.__cam;
    g.camera.position.set(c.from.x, c.from.y, c.from.z);
    g.camera.lookAt(c.to.x, c.to.y, c.to.z);
  };
  // hide HUD for clean shots
  document.querySelectorAll('#hud, .hud, #minimap').forEach((e) => (e.style.opacity = '0'));
}, quality);
await page.waitForTimeout(3000);

const crowd = () => page.evaluate(() => overdrive.peds.peds.map((p) => p.state).join(','));
const shot = async (name) => {
  await page.screenshot({ path: `${OUT}npc-${name}.png` });
  console.log('shot', name);
};
/** Camera at `back` metres behind/side of a point, looking at it. */
const look = (pt, off) =>
  page.evaluate(([pt, off]) => {
    window.__cam = { from: { x: pt.x + off[0], y: pt.y + off[1], z: pt.z + off[2] }, to: { x: pt.x, y: pt.y + 0.9, z: pt.z } };
  }, [pt, off]);

console.log('[npc] states', await crowd());

// ---------------------------------------------------------------- crossing
const cross = await page.evaluate(() => {
  const c = overdrive.peds;
  // a walker on a block with a neighbour, put at a corner and sent across
  for (const p of c.peds) {
    if (p.state !== 'walk') continue;
    const side = p.block.maxX - p.block.minX - 4;
    for (let corner = 0; corner < 4; corner++) {
      p.s = corner * side;
      p.lateral = 0;
      const pt = { x: 0, z: 0 };
      p.free = false;
      if (c.beginCrossing(p, corner)) {
        const r = p.route;
        p.pos.set(r.from.x, 0.12, r.from.z);
        p.__tag = 'crosser';
        return { from: r.from, to: r.to, mid: r.mid };
      }
    }
  }
  return null;
});
console.log('[npc] crossing route', JSON.stringify(cross));
if (cross) {
  const dx = cross.to.x - cross.from.x;
  const dz = cross.to.z - cross.from.z;
  const l = Math.hypot(dx, dz);
  // side view of the zebra
  await look({ x: cross.mid.x, y: 0, z: cross.mid.z }, [(-dz / l) * 9 - (dx / l) * 2, 3.2, (dx / l) * 9 - (dz / l) * 2]);
  const seq = [];
  let crossT = -1;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(500);
    const st = await page.evaluate(() => {
      const p = overdrive.peds.peds.find((q) => q.__tag === 'crosser');
      return p ? `${p.state}@${p.pos.x.toFixed(1)},${p.pos.z.toFixed(1)} v${p.moveSpeed.toFixed(1)}` : 'gone';
    });
    seq.push(st);
    if (i === 3) await shot('crossing-a');
    if (crossT < 0 && st.startsWith('cross')) crossT = i;
    if (crossT >= 0 && i === crossT + 5) {
      await shot('crossing-b');
      break;
    }
  }
  console.log('[npc] crosser', seq.join(' | '));
}

// ---------------------------------------------------------------- talking group
const grp = await page.evaluate(() => {
  const c = overdrive.peds;
  const walkers = c.peds.filter((p) => ['walk', 'idle', 'browse', 'chat'].includes(p.state) && !p.__tag);
  if (walkers.length < 3) return null;
  const a = walkers[0];
  const b = walkers[1];
  const d = walkers[2];
  for (const [i, m] of [b, d].entries()) {
    m.block = a.block;
    m.loop = a.loop;
    m.perimeter = a.perimeter;
    m.s = a.s + 0.6 * (i + 1);
    m.lateral = a.lateral;
  }
  c.formChat([a, b, d], true);
  a.chat.timer = 60;
  [a, b, d].forEach((m) => (m.__tag = 'group'));
  return { x: a.pos.x, y: a.pos.y, z: a.pos.z, h: a.heading };
});
if (grp) {
  await look(grp, [3.2, 1.6, 3.2]);
  await page.waitForTimeout(2500);
  await shot('group');
  console.log('[npc] group gestures', await page.evaluate(() => overdrive.peds.peds.filter((p) => p.__tag === 'group').map((p) => p.state + ':' + p.human.gesture).join(' ')));
}

// ---------------------------------------------------------------- bench sitter
const bench = await page.evaluate(() => {
  const c = overdrive.peds;
  const fp = overdrive.player.position;
  // nearest bench to the player with a free seat; spawn a sitter there via the walker logic
  let best = -1;
  let bd = 1e9;
  c.benches.forEach((b, i) => {
    const d = Math.hypot(b.x - fp.x, b.z - fp.z);
    if (d < bd && c.seats[i].some((o) => !o)) {
      bd = d;
      best = i;
    }
  });
  if (best < 0) return null;
  const b = c.benches[best];
  const p = c.peds.find((q) => q.state === 'walk' && !q.__tag);
  if (!p) return null;
  const blk = c.blockAt(b.x, b.z);
  p.block = blk;
  p.loop = c.layout.sidewalkLoop(blk);
  p.perimeter = (blk.maxX - blk.minX - 4) * 4;
  p.pos.set(b.x + Math.sin(b.yaw) * 3, 0.12, b.z + Math.cos(b.yaw) * 3);
  c.resumeWalk(p);
  const ok = c.trySit(p);
  p.__tag = 'sitter';
  return { ok, x: b.x, y: 0.12, z: b.z, yaw: b.yaw, n: c.benches.length };
});
console.log('[npc] bench', JSON.stringify(bench));
if (bench) {
  await look(bench, [Math.sin(bench.yaw) * 3.2 + Math.cos(bench.yaw) * 1.5, 1.3, Math.cos(bench.yaw) * 3.2 - Math.sin(bench.yaw) * 1.5]);
  await page.waitForTimeout(6000);
  console.log('[npc] sitter', await page.evaluate(() => {
    const p = overdrive.peds.peds.find((q) => q.__tag === 'sitter');
    return p ? `${p.state} ${p.human.model}` : 'gone';
  }));
  await shot('bench');
}

// ---------------------------------------------------------------- male civilian close-up
const man = await page.evaluate(() => {
  const ps = overdrive.peds.peds;
  const p = ps.find((q) => q.human.model === 'man' && q.state === 'walk' && !q.__tag) ?? ps.find((q) => q.human.model === 'man' && q.state !== 'down' && q.state !== 'sit' && !q.__tag);
  if (!p) return null;
  p.__tag = 'man';
  overdrive.peds.resumeWalk(p);
  p.state = 'idle';
  p.timer = 30;
  p.human.setGesture('call');
  return { x: p.pos.x, y: p.pos.y, z: p.pos.z, h: p.heading };
});
if (man) {
  await look(man, [Math.sin(man.h) * 2.4 + Math.cos(man.h) * 0.8, 0.9, Math.cos(man.h) * 2.4 - Math.sin(man.h) * 0.8]);
  await page.waitForTimeout(1500);
  await shot('male');
}

// ---------------------------------------------------------------- panic + witness
const panic = await page.evaluate(() => {
  const c = overdrive.peds;
  const g = c.peds.find((p) => p.__tag === 'group') ?? c.peds.find((p) => p.state === 'walk') ?? c.peds[0];
  const pos = { x: g.pos.x + 3, y: g.pos.y, z: g.pos.z + 1 };
  // gather a few more people around so the panic is visible
  let n = 0;
  for (const p of c.peds) {
    if (!['walk', 'idle', 'browse'].includes(p.state) || p.__tag || n >= 5) continue;
    p.block = g.block;
    p.loop = g.loop;
    p.perimeter = g.perimeter;
    const pr = { s: 0, lateral: 0 };
    p.pos.set(g.pos.x + (n - 2) * 1.5, g.pos.y, g.pos.z + (n % 2 ? 1 : -1));
    c.resumeWalk(p);
    n++;
  }
  c.panicAt(pos, 25);
  return pos;
});
await page.waitForTimeout(150);
const pv = await page.evaluate(() => { const p = overdrive.peds.peds.find((q) => q.__tag === 'group') ?? overdrive.peds.peds[0]; const b = p.block; const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2; const dx = p.pos.x - cx, dz = p.pos.z - cz; const l = Math.hypot(dx, dz); return { ox: (dx / l) * 12, oz: (dz / l) * 12 }; });
await look(panic, [pv.ox, 5, pv.oz]);
await page.waitForTimeout(900);
await shot('panic');
console.log('[npc] panic states', await crowd());
await page.waitForTimeout(4000);
console.log('[npc] after panic', await page.evaluate(() => overdrive.peds.peds.map((p) => p.state + (p.witness ? '(witness)' : '')).join(',')));
await shot('panic-after');
await browser.close();
