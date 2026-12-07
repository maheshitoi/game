// npc-life: lineup of character bodies for visual inspection. BASE_URL default :5186
//   node e2e/npc-inspect.mjs <mode>   (mode: a | b | story | walk)
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:5186';
const OUT = fileURLToPath(new URL('./shots/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const mode = process.argv[2] ?? 'a';
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => (m.type() === 'error' || m.text().startsWith('[npc]')) && console.log(m.type(), m.text()));
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => localStorage.clear());
await page.waitForSelector('#boot.hidden', { timeout: 120000, state: 'attached' });
await page.evaluate(() => overdrive.menuActions().freeRoam());
await page.waitForTimeout(2500);
const info = await page.evaluate(async (m) => (await import('/e2e/npc-lineup.ts')).lineup(m), mode);
console.log(info);
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}npc-lineup-${mode}.png` });
await browser.close();
