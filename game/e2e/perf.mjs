import { chromium } from 'playwright';
// Frame-time profile per quality profile while driving (straight + handbrake drift).
// Needs a dev or preview server. QUALITIES=low,medium,high (default all three).
const QUALITIES = (process.env.QUALITIES ?? 'low,medium,high').split(',');
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.log('pageerror', e.message));
page.on('dialog', (d) => d.accept());
await page.goto(`${BASE}/`);
await page.waitForSelector('#boot.hidden', { timeout: 90000, state: 'attached' });
await page.click('[data-a=new]');
await page.waitForTimeout(1000);
await page.keyboard.press('Space');
await page.waitForTimeout(800);
await page.evaluate(() => { overdrive.autoQuality.done = true; overdrive.enterVehicle(); });

async function measure(label, setup) {
  await page.evaluate(setup ?? (() => {}));
  await page.evaluate(() => overdrive.car.teleport({ x: -157.9, y: 1.1, z: -200 }, 0));
  await page.waitForTimeout(500);
  await page.keyboard.down('KeyW');
  const r = await page.evaluate(() => new Promise((res) => {
    const times = [];
    let last = performance.now();
    const f = (t) => { times.push(t - last); last = t; if (times.length < 150) requestAnimationFrame(f); else res(times); };
    requestAnimationFrame(f);
  }));
  await page.keyboard.up('KeyW');
  const avg = r.reduce((a, b) => a + b, 0) / r.length;
  const sorted = [...r].sort((a, b) => a - b);
  console.log(`${label.padEnd(34)} avg ${avg.toFixed(1)} ms (${(1000 / avg).toFixed(0)} fps)  p95 ${sorted[Math.floor(r.length * 0.95)].toFixed(1)} ms`);
}

async function measureDrift(label) {
  await page.evaluate(() => overdrive.car.teleport({ x: -157.9, y: 1.1, z: -200 }, 0));
  await page.waitForTimeout(400);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(3000);
  await page.keyboard.down('KeyD');
  await page.keyboard.down('Space');
  const r = await page.evaluate(() => new Promise((res) => {
    const times = []; let last = performance.now();
    const f = (t) => { times.push(t - last); last = t; if (times.length < 90) requestAnimationFrame(f); else res(times); };
    requestAnimationFrame(f);
  }));
  for (const k of ['KeyW', 'KeyD', 'Space']) await page.keyboard.up(k);
  const avg = r.reduce((a, b) => a + b, 0) / r.length;
  console.log(`${label.padEnd(34)} avg ${avg.toFixed(1)} ms (${(1000 / avg).toFixed(0)} fps)`);
}
// one unlogged drive first: compiles the shaders for the world along the test route
await measure('(warm-up, ignore)');
for (const q of QUALITIES) {
  await page.evaluate((q) => { overdrive.settings.quality = q; overdrive.quality = q; overdrive.applyProfile(); }, q);
  await page.waitForTimeout(1500);
  await measure(`${q} straight`);
  await measureDrift(`${q} drift (smoke)`);
}
await browser.close();
