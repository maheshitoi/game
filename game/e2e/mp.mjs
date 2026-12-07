import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// Needs `npm run dev` and `npm run netserver` running.
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const OUT = fileURLToPath(new URL('./shots/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const errors = [];
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const mk = async (name) => {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  await p.goto(`${BASE}/mp.html?name=${name}`);
  return p;
};
const a = await mk('Alpha');
const b = await mk('Bravo');
await a.waitForTimeout(3000);
const status = async (p) => p.evaluate(() => ({ status: document.querySelector('[data-k=status]')?.textContent, players: document.querySelector('[data-k=players]')?.textContent, net: document.querySelector('[data-k=net]')?.textContent }));
console.log('A:', JSON.stringify(await status(a)));
console.log('B:', JSON.stringify(await status(b)));
// Alpha drives; Bravo should see Alpha's car label move on screen
const labelPos = (p, who) => p.evaluate((w) => { const l = [...document.querySelectorAll('.prompt')].find((e) => e.textContent?.startsWith(w)); return l ? { left: l.style.left, top: l.style.top } : null; }, who);
const before = await labelPos(b, 'Alpha');
await a.bringToFront();
await a.keyboard.down('KeyW');
await a.waitForTimeout(2500);
await a.keyboard.up('KeyW');
await a.waitForTimeout(500);
const speedA = await a.evaluate(() => document.querySelector('[data-k=kmh]')?.textContent);
const after = await labelPos(b, 'Alpha');
console.log('Alpha label on Bravo screen before/after:', JSON.stringify(before), JSON.stringify(after));
console.log('Alpha speedo after driving:', speedA);
await a.screenshot({ path: `${OUT}mp-alpha.png` });
await b.screenshot({ path: `${OUT}mp-bravo.png` });
// third client gets "full"
const c = await mk('Charlie');
await c.waitForTimeout(2000);
const cs = await status(c);
console.log('C:', JSON.stringify(cs));
const ok = !errors.length && /Joined/.test((await status(a)).status ?? '') && /Joined/.test((await status(b)).status ?? '')
  && Number(speedA) > 20 && JSON.stringify(before) !== JSON.stringify(after) && /full/i.test(cs.status ?? '');
console.log('ERRORS:', errors.length ? errors.join('\n') : 'none');
console.log(ok ? 'MP TEST PASSED' : 'MP TEST FAILED');
await browser.close();
process.exit(ok ? 0 : 1);
