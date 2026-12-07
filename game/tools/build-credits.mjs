/**
 * Combines every public/assets/<area>/CREDITS.md table into public/assets/CREDITS.txt,
 * the plain-text list the in-game Credits screen loads. Run after changing any CREDITS.md:
 *   node tools/build-credits.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSETS = fileURLToPath(new URL('../public/assets/', import.meta.url));
const clean = (s) => s.replace(/\*\*/g, '').replace(/`/g, '').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)').trim();
const out = [];
for (const area of fs.readdirSync(ASSETS).sort()) {
  const file = path.join(ASSETS, area, 'CREDITS.md');
  if (!fs.existsSync(file)) continue;
  out.push(`${area.toUpperCase()}`);
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.startsWith('|') || /^\|\s*-/.test(line) || /^\|\s*(File|Asset|Texture|Model)\b/i.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map(clean).filter(Boolean);
    if (cells.length) out.push(`  ${cells.join(' · ')}`);
  }
}
fs.writeFileSync(path.join(ASSETS, 'CREDITS.txt'), out.join('\n') + '\n');
console.log(`wrote CREDITS.txt (${out.length} lines)`);
