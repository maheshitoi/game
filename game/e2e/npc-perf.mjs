// npc-life: on-foot frame time with the living crowd, Low and Medium. BASE_URL default :5186
import { chromium } from 'playwright';
const BASE = process.env.BASE_URL ?? 'http://localhost:5186';
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => localStorage.clear());
await page.waitForSelector('#boot.hidden', { timeout: 120000, state: 'attached' });
await page.evaluate(() => overdrive.menuActions().freeRoam());
await page.waitForTimeout(1500);
for (const q of ['low', 'medium']) {
  await page.evaluate((q) => { const g = overdrive; g.settings.quality = q; g.autoQuality.done = true; g.quality = q; g.applyProfile(); }, q);
  await page.waitForTimeout(6000); // crowd fills in (maintain runs once a second)
  const r = await page.evaluate(() => new Promise((res) => {
    const t = []; let last = performance.now();
    const f = (n) => { t.push(n - last); last = n; if (t.length < 240) requestAnimationFrame(f); else res(t); };
    requestAnimationFrame(f);
  }));
  const avg = r.reduce((a, b) => a + b, 0) / r.length;
  const s = [...r].sort((a, b) => a - b);
  const info = await page.evaluate(() => { const c = overdrive.peds.peds; const m = {}; for (const p of c) m[p.state] = (m[p.state] ?? 0) + 1; return `${c.length} peds ${JSON.stringify(m)}`; });
  console.log(`${q.padEnd(8)} on foot: avg ${avg.toFixed(1)} ms (${(1000 / avg).toFixed(0)} fps) p95 ${s[Math.floor(r.length * 0.95)].toFixed(1)} ms  — ${info}`);
}
await browser.close();
