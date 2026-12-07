/** Procedurally generated textures (original assets, no external files). */
import * as THREE from 'three';
import { rng } from './CityLayout';

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

/** Facade tile: 4 window columns x 8 floors. Returns albedo + emissive (lit windows). */
export function makeFacadeTexture(anisotropy: number): { map: THREE.Texture; emissive: THREE.Texture } {
  const W = 256;
  const H = 512;
  const [c, g] = canvas(W, H);
  const [ce, ge] = canvas(W, H);
  const r = rng(7);
  g.fillStyle = '#bfbfbf';
  g.fillRect(0, 0, W, H);
  ge.fillStyle = '#000';
  ge.fillRect(0, 0, W, H);
  const cols = 4;
  const rows = 8;
  const cw = W / cols;
  const rh = H / rows;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const wx = x * cw + cw * 0.18;
      const wy = y * rh + rh * 0.22;
      const ww = cw * 0.64;
      const wh = rh * 0.56;
      g.fillStyle = '#1a2230';
      g.fillRect(wx, wy, ww, wh);
      const lit = r() < 0.38;
      if (lit) {
        const warm = r() < 0.7;
        const a = 0.55 + r() * 0.45;
        ge.fillStyle = warm ? `rgba(255,${190 + Math.floor(r() * 40)},${110 + Math.floor(r() * 50)},${a})` : `rgba(150,${200 + Math.floor(r() * 40)},255,${a})`;
        ge.fillRect(wx, wy, ww, wh);
        // blinds / silhouettes
        ge.fillStyle = 'rgba(0,0,0,0.35)';
        if (r() < 0.4) ge.fillRect(wx, wy, ww, wh * (0.2 + r() * 0.4));
      }
      // sill
      g.fillStyle = '#9a9a9a';
      g.fillRect(wx - 2, wy + wh, ww + 4, 3);
    }
  }
  const map = new THREE.CanvasTexture(c);
  const emissive = new THREE.CanvasTexture(ce);
  for (const t of [map, emissive]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = anisotropy;
  }
  return { map, emissive };
}

export function makeAsphaltTexture(anisotropy: number): THREE.Texture {
  const [c, g] = canvas(256, 256);
  const r = rng(3);
  g.fillStyle = '#6d6d6d';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6000; i++) {
    const v = 80 + Math.floor(r() * 70);
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(r() * 256, r() * 256, 1 + r() * 2, 1 + r() * 2);
  }
  // wet patches
  for (let i = 0; i < 10; i++) {
    const grd = g.createRadialGradient(r() * 256, r() * 256, 0, r() * 256, r() * 256, 40 + r() * 40);
    grd.addColorStop(0, 'rgba(30,30,35,0.35)');
    grd.addColorStop(1, 'rgba(30,30,35,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 256, 256);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

export function makeGlowTexture(color: string): THREE.Texture {
  const [c, g] = canvas(128, 128);
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, color);
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function makeSignTexture(text: string, color: string): THREE.Texture {
  const [c, g] = canvas(512, 128);
  g.clearRect(0, 0, 512, 128);
  g.font = 'bold 72px "Segoe UI", Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = color;
  g.shadowBlur = 24;
  g.fillStyle = color;
  g.fillText(text, 256, 64);
  g.shadowBlur = 0;
  g.fillStyle = '#fff';
  g.globalAlpha = 0.6;
  g.fillText(text, 256, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Soft round particle sprite. */
export function makeParticleTexture(): THREE.Texture {
  return makeGlowTexture('rgba(255,255,255,1)');
}

/** Original, fictional shop names for storefront signs. */
export const SHOP_NAMES = [
  'NOODLE HOUSE', 'HARROW DELI', 'PHARMACY', 'LIQUORS', 'COIN LAUNDRY', 'PAWN & LOAN', 'TATTOO', 'PIZZA SLICE',
  'HOTEL VESPER', 'BARBER', 'CAFE 9', 'KARAOKE', 'DUMPLINGS', 'OPEN 24H', 'ELECTRONICS', 'FLOWERS',
  'BOOKS', 'DINER', 'PHO 88', 'MINI MART', 'CHECK CASHING', 'GYM', 'WINE BAR', 'TACOS',
  'BAKERY', 'NAIL SPA', 'RECORDS', 'COCKTAILS', 'GROCERY', 'SUSHI', 'LAUNDRY', 'BAR',
];

export interface SignAtlas {
  texture: THREE.Texture;
  /** uv rect [u0, v0, u1, v1] of each shop sign, same order as SHOP_NAMES */
  slots: [number, number, number, number][];
  /** uv rect of a solid white patch (for light strips sharing the atlas) */
  white: [number, number, number, number];
}

/**
 * Sign atlas: neon tubes, backlit light boxes and painted fascias in 4x8 slots of 256x64,
 * plus a white patch used by emissive strips (beacons, LED crowns) so they share one material.
 */
export function makeSignAtlas(): SignAtlas {
  const W = 1024;
  const H = 1024;
  const [c, g] = canvas(W, H);
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  const cols = 4;
  const sw = 256;
  const sh = 64;
  const r = rng(21);
  const neon = ['#ff3d7f', '#39d5ff', '#ffd23f', '#7dff6a', '#ff7a2f', '#c86bff', '#ff4040', '#59fff0'];
  const slots: [number, number, number, number][] = [];
  SHOP_NAMES.forEach((name, i) => {
    const x = (i % cols) * sw;
    const y = Math.floor(i / cols) * sh;
    const style = Math.floor(r() * 3);
    const col = neon[Math.floor(r() * neon.length)];
    g.save();
    g.beginPath();
    g.rect(x, y, sw, sh);
    g.clip();
    const fit = (size: number, weight: string, family: string) => {
      let s = size;
      do {
        g.font = `${weight} ${s}px ${family}`;
        s -= 2;
      } while (g.measureText(name).width > sw - 24 && s > 12);
    };
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (style === 0) {
      // neon tubes on a dark backer
      g.fillStyle = '#0b0b10';
      g.fillRect(x + 2, y + 4, sw - 4, sh - 8);
      fit(40, '600', '"Trebuchet MS", "Segoe UI", sans-serif');
      g.shadowColor = col;
      g.shadowBlur = 14;
      g.strokeStyle = col;
      g.lineWidth = 4;
      g.strokeText(name, x + sw / 2, y + sh / 2 + 1);
      g.shadowBlur = 0;
      g.strokeStyle = '#ffffff';
      g.lineWidth = 1.2;
      g.strokeText(name, x + sw / 2, y + sh / 2 + 1);
    } else if (style === 1) {
      // backlit light box: bright panel, coloured lettering
      const grd = g.createLinearGradient(0, y, 0, y + sh);
      grd.addColorStop(0, '#f4f1e6');
      grd.addColorStop(1, '#d9d4c4');
      g.fillStyle = grd;
      g.fillRect(x + 2, y + 4, sw - 4, sh - 8);
      g.fillStyle = col === '#ffd23f' ? '#c0392b' : '#1a1a1a';
      fit(38, 'bold', 'Arial, sans-serif');
      g.fillText(name, x + sw / 2, y + sh / 2 + 1);
      g.fillStyle = col;
      g.fillRect(x + 2, y + sh - 10, sw - 4, 6);
    } else {
      // channel letters: individually lit coloured letters on black
      g.fillStyle = '#060606';
      g.fillRect(x, y, sw, sh);
      fit(42, 'bold', 'Georgia, serif');
      g.shadowColor = col;
      g.shadowBlur = 8;
      g.fillStyle = col;
      g.fillText(name, x + sw / 2, y + sh / 2 + 2);
      g.shadowBlur = 0;
      g.globalAlpha = 0.55;
      g.fillStyle = '#fff';
      g.fillText(name, x + sw / 2, y + sh / 2 + 2);
      g.globalAlpha = 1;
    }
    g.restore();
    slots.push([x / W, 1 - (y + sh) / H, (x + sw) / W, 1 - y / H]);
  });
  // white patch in the last row
  g.fillStyle = '#fff';
  g.fillRect(0, H - 64, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return { texture: t, slots, white: [8 / W, 8 / H, 56 / W, 56 / H] };
}

/** Awning fabric: grayscale stripes (tinted by vertex colour) with a scalloped valance edge. */
export function makeAwningTexture(): THREE.Texture {
  const [c, g] = canvas(128, 128);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#8a8a8a';
  for (let x = 0; x < 128; x += 32) g.fillRect(x, 0, 16, 128);
  // grime toward the bottom edge
  const grd = g.createLinearGradient(0, 0, 0, 128);
  grd.addColorStop(0, 'rgba(0,0,0,0)');
  grd.addColorStop(1, 'rgba(0,0,0,0.3)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Worn road paint alpha: mostly solid with speckled wear and tyre scuffs. */
export function makePaintTexture(): THREE.Texture {
  const [c, g] = canvas(128, 128);
  const r = rng(11);
  g.fillStyle = '#e8e8e8';
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 900; i++) {
    const v = Math.floor(r() * 120);
    g.fillStyle = `rgba(${v},${v},${v},${0.35 + r() * 0.5})`;
    g.fillRect(r() * 128, r() * 128, 1 + r() * 3, 1 + r() * 3);
  }
  for (let i = 0; i < 6; i++) {
    g.fillStyle = `rgba(30,30,30,${0.25 + r() * 0.3})`;
    g.fillRect(0, r() * 128, 128, 3 + r() * 8);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Cast-iron manhole cover with a raised grid pattern (albedo; alpha outside the disc). */
export function makeManholeTexture(): THREE.Texture {
  const [c, g] = canvas(128, 128);
  g.clearRect(0, 0, 128, 128);
  g.save();
  g.beginPath();
  g.arc(64, 64, 62, 0, Math.PI * 2);
  g.clip();
  g.fillStyle = '#2b2a28';
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = '#4a4640';
  g.lineWidth = 3;
  for (let k = 8; k < 128; k += 12) {
    g.beginPath();
    g.moveTo(k, 0);
    g.lineTo(k, 128);
    g.moveTo(0, k);
    g.lineTo(128, k);
    g.stroke();
  }
  g.restore();
  g.strokeStyle = '#55514a';
  g.lineWidth = 5;
  g.beginPath();
  g.arc(64, 64, 59, 0, Math.PI * 2);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Big illuminated landmark lettering (e.g. tower crown), white core with coloured halo. */
export function makeLandmarkSignTexture(text: string, color: string): THREE.Texture {
  const [c, g] = canvas(1024, 256);
  g.clearRect(0, 0, 1024, 256);
  g.font = 'bold 190px "Segoe UI", Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = color;
  g.shadowBlur = 30;
  g.fillStyle = color;
  g.fillText(text, 512, 132);
  g.shadowBlur = 0;
  g.fillStyle = '#ffffff';
  g.globalAlpha = 0.85;
  g.fillText(text, 512, 132);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Backlit transit-shelter poster (original artwork: gradient sky, skyline, fictional slogan). */
export function makePosterTexture(): THREE.Texture {
  const [c, g] = canvas(128, 224);
  const grd = g.createLinearGradient(0, 0, 0, 224);
  grd.addColorStop(0, '#1b1446');
  grd.addColorStop(0.6, '#c2416b');
  grd.addColorStop(1, '#f6b35a');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 224);
  const r = rng(31);
  g.fillStyle = '#120c22';
  for (let x = 0; x < 128; x += 9) {
    const h = 30 + r() * 70;
    g.fillRect(x, 224 - h, 8, h);
  }
  g.fillStyle = '#ffffff';
  g.font = 'bold 20px Arial, sans-serif';
  g.textAlign = 'center';
  g.fillText('HARROW', 64, 46);
  g.fillText('AFTER DARK', 64, 70);
  g.font = '11px Arial, sans-serif';
  g.fillText('night buses every 12 min', 64, 92);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
