/**
 * Builds the everyday traffic / police cars in public/assets/cars/traffic_*.glb from CC0 vehicle
 * models published by Open Robotics on Gazebo Fuel (https://app.gazebosim.org/OpenRobotics).
 *
 *   1. npm i --no-save @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions meshoptimizer sharp
 *      (or run a copy of this script from a folder that has them installed)
 *   2. node tools/build-traffic-cars.mjs [downloadDir] [outDir]
 *      Missing source models are downloaded from Fuel into downloadDir (default ./fuel-src) and unzipped with `tar`.
 *
 * Per model the script:
 *  - parses the OBJ / COLLADA source, converts Gazebo's Z-up frame to the game's (+Y up, +Z forward, +X = left)
 *  - scales to a city-car footprint (length/width targets below; wheels stay round)
 *  - splits the wheels into four nodes WheelFrontL/FrontR/RearL/RearR around their hubs (merged wheel meshes
 *    are split by connected components)
 *  - drops interiors, keeps one body mesh (+ glass) so a traffic car is ~6 draw calls
 *  - paints out manufacturer badges in the textures
 *  - writes a 3-channel mask texture into the material's emissive slot: R = paint (from the source alpha,
 *    which Gazebo uses for colour variants, or derived from brightness), G = tail lights, B = headlights.
 *    The game's shader (src/vehicle/CarAssets.ts) uses it for per-car paint and switchable lights.
 */
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { weld, meshopt, prune, dedup } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.resolve(process.argv[2] ?? 'fuel-src');
const OUT_DIR = path.resolve(process.argv[3] ?? fileURLToPath(new URL('../public/assets/cars', import.meta.url)));
const DEBUG_DIR = process.env.CAR_DEBUG_DIR; // optional: write texture/mask previews here

/**
 * forward: source axis the car's nose points along (Gazebo models are Z-up).
 * length/width: target size in metres (width measured on the lower body, mirrors excluded).
 * badges: [x, y, w, h] rectangles in source texture pixels to paint out (manufacturer marks).
 * head: optional [x, y, w, h] texture rectangles holding the headlight lenses (otherwise found automatically).
 */
export const MODELS = [
  {
    id: 'hatch', fuel: 'Hatchback', mesh: 'meshes/hatchback.obj', unit: 0.0254, forward: '-y', length: 4.36, width: 1.86,
    wheels: /^Wheel/, drop: null, glass: null, badges: [], head: [[268, 846, 140, 146]],
  },
  {
    id: 'sedan', fuel: 'Prius Hybrid', mesh: 'meshes/Hybrid.obj', unit: 0.01, forward: '-y', length: 4.62, width: 1.86,
    wheels: /^Wheel/, drop: /Interior|Steering/, glass: /Windows/, badges: [],
  },
  {
    id: 'suv', fuel: 'SUV', mesh: 'meshes/suv.obj', unit: 0.06, forward: '+y', length: 4.8, width: 1.95,
    wheels: /^Wheel/, drop: null, glass: null, badges: [[570, 815, 50, 32], [812, 850, 50, 22]], head: [[770, 650, 66, 56], [868, 486, 84, 76]],
  },
  {
    id: 'pickup', fuel: 'Pickup', mesh: 'meshes/pickup.dae', unit: 0.0254, forward: '+y', length: 5.0, width: 1.95,
    wheelMaterial: 'Pickup_Wheels', drop: null, glass: null, badges: [[255, 875, 50, 35]], head: [[922, 728, 88, 100]],
  },
];

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

await MeshoptEncoder.ready;
fs.mkdirSync(OUT_DIR, { recursive: true });
if (DEBUG_DIR) fs.mkdirSync(DEBUG_DIR, { recursive: true });
const only = process.env.CAR_ONLY?.split(',');
for (const m of MODELS) if (!only || only.includes(m.id)) await build(m);

// ---------------------------------------------------------------------------------------------

async function fetchModel(name) {
  const dir = path.join(SRC_DIR, name.replace(/ /g, '_'));
  if (fs.existsSync(path.join(dir, 'model.config'))) return dir;
  fs.mkdirSync(dir, { recursive: true });
  const url = `https://fuel.gazebosim.org/1.0/OpenRobotics/models/${encodeURIComponent(name)}.zip`;
  console.log('downloading', url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const zip = path.join(dir, 'model.zip');
  fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  execFileSync('tar', ['-xf', zip, '-C', dir]);
  return dir;
}

async function build(cfg) {
  const dir = await fetchModel(cfg.fuel);
  const file = path.join(dir, cfg.mesh);
  const src = file.endsWith('.obj') ? parseObj(file) : parseDae(file);

  // ---- frame conversion: game X = left, Y = up, Z = forward ---------------------------------
  const toGame = {
    '-y': ([x, y, z]) => [x, z, -y],
    '+y': ([x, y, z]) => [-x, z, y],
    '+x': ([x, y, z]) => [-y, z, x],
    '-x': ([x, y, z]) => [y, z, -x],
  }[cfg.forward];
  for (const p of src.parts) for (const t of p.tris) {
    for (let k = 0; k < 3; k++) {
      t.p[k] = toGame(t.p[k].map((v) => v * cfg.unit));
      if (t.n) t.n[k] = toGame(t.n[k]);
    }
  }

  const isWheel = (p) => (cfg.wheels ? cfg.wheels.test(p.group) : p.material === cfg.wheelMaterial);
  const isDrop = (p) => cfg.drop?.test(p.group);
  const isGlass = (p) => cfg.glass?.test(p.group);
  const bodyParts = src.parts.filter((p) => !isWheel(p) && !isDrop(p) && !isGlass(p));
  const glassParts = src.parts.filter((p) => isGlass(p));
  const wheelTris = src.parts.filter(isWheel).flatMap((p) => p.tris.map((t) => ({ ...t, material: p.material })));

  // ---- measure + scale ------------------------------------------------------------------------
  const all = [...bodyParts, ...glassParts].flatMap((p) => p.tris);
  const bb = bbox(all.concat(wheelTris));
  const height = bb.max[1] - bb.min[1];
  let wMin = Infinity, wMax = -Infinity;
  for (const t of all) for (const v of t.p) {
    const h = (v[1] - bb.min[1]) / height;
    if (h > 0.18 && h < 0.5) { wMin = Math.min(wMin, v[0]); wMax = Math.max(wMax, v[0]); }
  }
  const srcLen = bb.max[2] - bb.min[2];
  const sz = cfg.length / srcLen;
  const sx = cfg.width / (wMax - wMin);
  const sy = (sz + sx) / 2;
  const cx = (wMax + wMin) / 2, cz = (bb.max[2] + bb.min[2]) / 2, gy = bb.min[1];
  const S = (v) => [(v[0] - cx) * sx, (v[1] - gy) * sy, (v[2] - cz) * sz];
  const SN = (n) => norm([n[0] / sx, n[1] / sy, n[2] / sz]);
  for (const t of all) { t.p = t.p.map(S); if (t.n) t.n = t.n.map(SN); }

  // wheels: cluster into four, keep them round (scale y/z by the same factor) around the scaled hub
  const wheels = splitWheels(wheelTris);
  const wheelOut = wheels.map((w) => {
    const b = bbox(w.tris);
    const hubSrc = b.min.map((v, k) => (v + b.max[k]) / 2);
    const hub = S(hubSrc);
    const ws = sy; // uniform within the wheel so it stays round when it spins
    const tris = w.tris.map((t) => ({
      ...t,
      p: t.p.map((v) => [(v[0] - hubSrc[0]) * Math.min(sx, ws), (v[1] - hubSrc[1]) * ws, (v[2] - hubSrc[2]) * ws]),
    }));
    return { hub, tris };
  });
  const lowest = Math.min(...wheelOut.map((w) => w.hub[1] - (bbox(w.tris).max[1] - bbox(w.tris).min[1]) / 2));
  // wheels touch y=0
  for (const t of all) for (const v of t.p) v[1] -= lowest;
  for (const w of wheelOut) w.hub[1] -= lowest;
  const names = ['WheelFrontL', 'WheelFrontR', 'WheelRearL', 'WheelRearR'];
  const named = names.map((n) => {
    const front = n.includes('Front'), left = n.endsWith('L');
    const w = wheelOut.find((w) => (w.hub[2] > 0) === front && (w.hub[0] > 0) === left);
    if (!w) throw new Error(`${cfg.id}: no wheel for ${n}`);
    return { name: n, ...w };
  });

  // ---- textures -------------------------------------------------------------------------------
  const bodyMat = bodyParts[0].material;
  const bodyTex = src.textures[bodyMat];
  if (!bodyTex) throw new Error(`${cfg.id}: no body texture`);
  const body = await loadRGBA(bodyTex);
  for (const r of cfg.badges) paintOut(body, r);
  const final = bbox(all);
  const mask = buildMask(body, bodyParts.flatMap((p) => p.tris), final, !src.alphaPaint?.[bodyMat] ? 'derive' : 'alpha', cfg.head);

  // ---- glTF -----------------------------------------------------------------------------------
  const doc = new Document();
  doc.createBuffer();
  doc.createExtension(EXTTextureWebP).setRequired(true);
  const scene = doc.createScene('Scene');
  const root = doc.createNode(cfg.id);
  scene.addChild(root);

  const albedo = doc.createTexture('albedo').setMimeType('image/webp').setImage(await toWebp(body, 512, 84, 3));
  const maskTex = doc.createTexture('mask').setMimeType('image/webp').setImage(await toWebp(mask, 512, 100, 3, true));
  const mBody = doc.createMaterial('Body').setBaseColorTexture(albedo).setEmissiveTexture(maskTex).setEmissiveFactor([1, 1, 1])
    .setRoughnessFactor(0.5).setMetallicFactor(0);
  root.addChild(doc.createNode('Body').setMesh(meshOf(doc, 'Body', bodyParts.flatMap((p) => p.tris), mBody)));
  if (glassParts.length) {
    const mGlass = doc.createMaterial('Glass').setBaseColorFactor([0.05, 0.06, 0.07, 1]).setRoughnessFactor(0.05).setMetallicFactor(0);
    root.addChild(doc.createNode('Glass').setMesh(meshOf(doc, 'Glass', glassParts.flatMap((p) => p.tris), mGlass)));
  }
  const wheelMats = new Map();
  for (const w of named) {
    const node = doc.createNode(w.name).setTranslation(w.hub);
    const byMat = new Map();
    for (const t of w.tris) { if (!byMat.has(t.material)) byMat.set(t.material, []); byMat.get(t.material).push(t); }
    for (const [mat, tris] of byMat) {
      if (!wheelMats.has(mat)) {
        const m = doc.createMaterial('Wheel').setRoughnessFactor(0.75).setMetallicFactor(0);
        const tex = src.textures[mat];
        if (tex) m.setBaseColorTexture(doc.createTexture('wheel').setMimeType('image/webp').setImage(await toWebp(await loadRGBA(tex), 256, 82, 3)));
        wheelMats.set(mat, m);
      }
      const child = doc.createNode(`${w.name}_${mat}`).setMesh(meshOf(doc, 'Wheel', tris, wheelMats.get(mat)));
      node.addChild(child);
    }
    root.addChild(node);
  }

  await doc.transform(weld(), dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const out = path.join(OUT_DIR, `traffic_${cfg.id}.glb`);
  await io.write(out, doc);
  let tris = 0;
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) tris += (p.getIndices()?.getCount() ?? 0) / 3;
  const fb = bbox(all);
  console.log(`${path.basename(out)}  ${(fs.statSync(out).size / 1024).toFixed(0)} KB  tris ${tris}  size L ${(fb.max[2] - fb.min[2]).toFixed(2)} W ${(fb.max[0] - fb.min[0]).toFixed(2)} H ${(fb.max[1] - fb.min[1]).toFixed(2)}  scale z ${sz.toFixed(4)} x ${sx.toFixed(4)}  wheel r ${(named[0].tris.length && (bbox(named[0].tris).max[1] - bbox(named[0].tris).min[1]) / 2).toFixed(3)}  hubs ${named.map((w) => w.hub.map((v) => v.toFixed(2)).join('/')).join(' ')}`);
  if (DEBUG_DIR) {
    await sharp(body.data, { raw: { width: body.w, height: body.h, channels: 4 } }).removeAlpha().resize(512).png().toFile(path.join(DEBUG_DIR, `${cfg.id}_albedo.png`));
    await sharp(mask.data, { raw: { width: mask.w, height: mask.h, channels: 4 } }).removeAlpha().resize(512).png().toFile(path.join(DEBUG_DIR, `${cfg.id}_mask.png`));
  }
}

// ---- geometry helpers -------------------------------------------------------------------------

function bbox(tris) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) for (const v of t.p) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], v[k]); max[k] = Math.max(max[k], v[k]); }
  return { min, max };
}
function norm(v) {
  const l = Math.hypot(...v) || 1;
  return v.map((x) => x / l);
}

/** Group wheel triangles into connected components, then into the four wheel positions. */
function splitWheels(tris) {
  const key = (v) => v.map((x) => Math.round(x * 2000)).join(',');
  const parent = tris.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map();
  tris.forEach((t, i) => t.p.forEach((v) => {
    const k = key(v);
    if (owner.has(k)) parent[find(i)] = find(owner.get(k));
    else owner.set(k, i);
  }));
  const comps = new Map();
  tris.forEach((t, i) => { const r = find(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(t); });
  const all = bbox(tris);
  const mid = all.min.map((v, k) => (v + all.max[k]) / 2);
  const quads = new Map();
  for (const c of comps.values()) {
    const b = bbox(c);
    const q = `${(b.min[0] + b.max[0]) / 2 > mid[0] ? 1 : 0}${(b.min[2] + b.max[2]) / 2 > mid[2] ? 1 : 0}`;
    if (!quads.has(q)) quads.set(q, []);
    quads.get(q).push(...c);
  }
  if (quads.size !== 4) throw new Error(`expected 4 wheel clusters, got ${quads.size}`);
  return [...quads.values()].map((t) => ({ tris: t }));
}

function meshOf(doc, name, tris, material) {
  const n = tris.length * 3;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  tris.forEach((t, i) => {
    let fn = null;
    if (!t.n) {
      const [a, b, c] = t.p;
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      fn = norm([e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]);
    }
    for (let k = 0; k < 3; k++) {
      pos.set(t.p[k], (i * 3 + k) * 3);
      nor.set(t.n ? t.n[k] : fn, (i * 3 + k) * 3);
      if (t.uv) uv.set([t.uv[k][0], 1 - t.uv[k][1]], (i * 3 + k) * 2); // glTF UV origin is top-left
    }
  });
  const buf = doc.getRoot().listBuffers()[0];
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buf))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(nor).setBuffer(buf))
    .setMaterial(material);
  if (tris[0].uv) prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uv).setBuffer(buf));
  return doc.createMesh(name).addPrimitive(prim);
}

// ---- source parsers ---------------------------------------------------------------------------

function parseObj(file) {
  const dir = path.dirname(file);
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const v = [], vn = [], vt = [];
  const parts = new Map();
  let group = 'default', material = 'default';
  const textures = {}, alphaPaint = {};
  for (const l of lines) {
    const p = l.trim().split(/\s+/);
    if (p[0] === 'v') v.push(p.slice(1, 4).map(Number));
    else if (p[0] === 'vn') vn.push(p.slice(1, 4).map(Number));
    else if (p[0] === 'vt') vt.push(p.slice(1, 3).map(Number));
    else if (p[0] === 'g') group = p.slice(1).join(' ');
    else if (p[0] === 'usemtl') material = p[1];
    else if (p[0] === 'mtllib') Object.assign(textures, parseMtl(path.join(dir, p[1]), dir));
    else if (p[0] === 'f') {
      const idx = (s, arr) => { const i = parseInt(s); return i < 0 ? arr.length + i : i - 1; };
      const verts = p.slice(1).map((s) => {
        const [a, b, c] = s.split('/');
        return { p: v[idx(a, v)], uv: b ? vt[idx(b, vt)] : null, n: c ? vn[idx(c, vn)] : null };
      });
      const k = `${group}|${material}`;
      if (!parts.has(k)) parts.set(k, { group, material, tris: [] });
      for (let i = 1; i + 1 < verts.length; i++) {
        const tri = [verts[0], verts[i], verts[i + 1]];
        parts.get(k).tris.push({ p: tri.map((x) => [...x.p]), n: tri[0].n ? tri.map((x) => [...x.n]) : null, uv: tri[0].uv ? tri.map((x) => [...x.uv]) : null });
      }
    }
  }
  for (const [m, tex] of Object.entries(textures)) alphaPaint[m] = tex.endsWith('.png');
  return { parts: [...parts.values()], textures, alphaPaint };
}

function parseMtl(file, dir) {
  const out = {};
  let cur = null;
  for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const p = l.trim().split(/\s+/);
    if (p[0] === 'newmtl') cur = p[1];
    else if (p[0] === 'map_Kd' && cur) out[cur] = findTexture(dir, p[1]);
  }
  return out;
}

function findTexture(meshDir, ref) {
  const base = path.basename(ref.replace(/^model:\/\//, ''));
  for (const d of [meshDir, path.join(meshDir, '..', 'materials', 'textures')]) {
    const hit = fs.existsSync(d) && fs.readdirSync(d).find((f) => f.toLowerCase() === base.toLowerCase());
    if (hit) return path.join(d, hit);
  }
  throw new Error(`texture ${ref} not found`);
}

/** Minimal COLLADA 1.4 reader: one geometry, <triangles> with VERTEX/NORMAL/TEXCOORD inputs. */
function parseDae(file) {
  const xml = fs.readFileSync(file, 'utf8');
  const dir = path.dirname(file);
  const arrays = {};
  for (const m of xml.matchAll(/<source id="([^"]+)">\s*<float_array[^>]*>([^<]*)<\/float_array>[\s\S]*?stride="(\d+)"/g)) {
    arrays[m[1]] = { data: m[2].trim().split(/\s+/).map(Number), stride: +m[3] };
  }
  const vertsId = /<vertices id="([^"]+)">\s*<input semantic="POSITION" source="#([^"]+)"/.exec(xml);
  const images = {};
  for (const m of xml.matchAll(/<image id="([^"]+)">\s*<init_from>([^<]+)<\/init_from>/g)) images[m[1]] = m[2];
  const effectTex = {};
  for (const m of xml.matchAll(/<effect id="([^"]+)">([\s\S]*?)<\/effect>/g)) {
    const img = /<init_from>([^<]+)<\/init_from>/.exec(m[2]);
    if (img) effectTex[m[1]] = findTexture(dir, images[img[1]]);
  }
  const textures = {};
  for (const m of xml.matchAll(/<material id="[^"]+" name="([^"]+)">\s*<instance_effect url="#([^"]+)"/g)) if (effectTex[m[2]]) textures[m[1]] = effectTex[m[2]];
  const translate = (/<node id="[^"]+" name="[^"]+">\s*<translate>([^<]+)<\/translate>/.exec(xml)?.[1] ?? '0 0 0').trim().split(/\s+/).map(Number);
  const parts = [];
  for (const m of xml.matchAll(/<triangles material="([^"]+)" count="(\d+)">([\s\S]*?)<\/triangles>/g)) {
    const inputs = [...m[3].matchAll(/<input semantic="(\w+)" source="#([^"]+)" offset="(\d+)"/g)].map((i) => ({ sem: i[1], src: i[2] === vertsId[1] ? vertsId[2] : i[2], off: +i[3] }));
    const stride = Math.max(...inputs.map((i) => i.off)) + 1;
    const p = /<p>([^<]*)<\/p>/.exec(m[3])[1].trim().split(/\s+/).map(Number);
    const get = (sem, vi) => {
      const inp = inputs.find((i) => i.sem === sem);
      if (!inp) return null;
      const a = arrays[inp.src];
      const idx = p[vi * stride + inp.off];
      return a.data.slice(idx * a.stride, idx * a.stride + (sem === 'TEXCOORD' ? 2 : 3));
    };
    const tris = [];
    for (let t = 0; t < +m[2]; t++) {
      const ids = [t * 3, t * 3 + 1, t * 3 + 2];
      tris.push({
        p: ids.map((i) => get('VERTEX', i).map((v, k) => v + translate[k])),
        n: inputs.some((i) => i.sem === 'NORMAL') ? ids.map((i) => get('NORMAL', i)) : null,
        uv: inputs.some((i) => i.sem === 'TEXCOORD') ? ids.map((i) => get('TEXCOORD', i)) : null,
      });
    }
    parts.push({ group: m[1], material: m[1], tris });
  }
  return { parts, textures, alphaPaint: {} };
}

// ---- texture helpers --------------------------------------------------------------------------

async function loadRGBA(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

/** lossless for masks: lossy WebP's 4:2:0 chroma subsampling smears single-channel masks */
async function toWebp(img, size, quality, channels, lossless = false) {
  let s = sharp(img.data, { raw: { width: img.w, height: img.h, channels: 4 } });
  if (channels === 3) s = s.removeAlpha();
  return s.resize(Math.min(size, img.w), Math.min(size, img.h)).webp(lossless ? { lossless: true } : { quality, smartSubsample: true }).toBuffer();
}

/** Fill a rectangle by blending its left/right (and top/bottom) border pixels, removing marks. */
function paintOut(img, [x0, y0, w, h]) {
  const px = (x, y) => (y * img.w + x) * 4;
  const src = Buffer.from(img.data);
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    const fx = (x - x0 + 0.5) / w, fy = (y - y0 + 0.5) / h;
    const L = px(x0 - 1, y), R = px(x0 + w, y), T = px(x, y0 - 1), B = px(x, y0 + h);
    for (let c = 0; c < 4; c++) {
      const hz = src[L + c] * (1 - fx) + src[R + c] * fx;
      const vt = src[T + c] * (1 - fy) + src[B + c] * fy;
      img.data[px(x, y) + c] = Math.round((hz + vt) / 2);
    }
  }
}

/**
 * Mask: R = paint, G = tail lights, B = headlights. Lights are found by rasterising the triangles in
 * the front/rear lamp zones in UV space and keeping their red (tail) / bright unpainted (head) texels.
 */
function buildMask(img, tris, bb, paintMode, headRects) {
  const { w, h } = img;
  const mask = { data: Buffer.alloc(w * h * 4), w, h };
  for (let i = 0; i < w * h; i++) {
    const r = img.data[i * 4], g = img.data[i * 4 + 1], b = img.data[i * 4 + 2], a = img.data[i * 4 + 3];
    let paint;
    if (paintMode === 'alpha') paint = a / 255;
    else {
      const lum = (r + g + b) / 765, mx = Math.max(r, g, b), sat = mx ? (mx - Math.min(r, g, b)) / mx : 0;
      paint = smooth(0.3, 0.5, lum) * (1 - smooth(0.12, 0.25, sat));
    }
    mask.data[i * 4] = Math.round(paint * 255);
    mask.data[i * 4 + 3] = 255;
  }
  const len = bb.max[2] - bb.min[2];
  const height = bb.max[1] - bb.min[1];
  for (const t of tris) {
    if (!t.uv) continue;
    const cz = (t.p[0][2] + t.p[1][2] + t.p[2][2]) / 3;
    const cy = (t.p[0][1] + t.p[1][1] + t.p[2][1]) / 3;
    const front = cz > bb.max[2] - len * 0.09, rear = cz < bb.min[2] + len * 0.09;
    if (!front && !rear) continue;
    if (cy < bb.min[1] + height * 0.2 || cy > bb.min[1] + height * 0.72) continue;
    rasterUV(t.uv, w, h, (x, y) => {
      const i = (y * w + x) * 4;
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
      const lum = (r + g + b) / 765;
      if (rear && r > 90 && r > g * 1.7 && r > b * 1.7) { mask.data[i + 1] = 255; mask.data[i] = 0; }
      if (front && !headRects && mask.data[i] < 128 && lum > 0.62 && Math.abs(r - b) < 40) mask.data[i + 2] = Math.round(smooth(0.62, 0.8, lum) * 255);
    });
  }
  for (const [x0, y0, rw, rh] of headRects ?? []) for (let y = y0; y < y0 + rh; y++) for (let x = x0; x < x0 + rw; x++) {
    const i = (y * w + x) * 4;
    const lum = (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 765;
    if (paintMode === 'derive') mask.data[i] = 0; // lamp islands are separate in the UV layout
    if (mask.data[i] < 128) mask.data[i + 2] = Math.round(smooth(0.5, 0.75, lum) * 255);
  }

  // grow the paint over bright, unsaturated neighbours (UV padding, anti-aliased panel edges) so dark
  // paints don't get white outlines
  const R = 6;
  const tmp = new Float32Array(w * h), dil = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = Math.max(0, x - R); k <= Math.min(w - 1, x + R); k++) m = Math.max(m, mask.data[(y * w + k) * 4]);
    tmp[y * w + x] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = Math.max(0, y - R); k <= Math.min(h - 1, y + R); k++) m = Math.max(m, tmp[k * w + x]);
    dil[y * w + x] = m;
  }
  for (let i = 0; i < w * h; i++) {
    if (mask.data[i * 4 + 1] || mask.data[i * 4 + 2]) continue;
    const r = img.data[i * 4], g = img.data[i * 4 + 1], b = img.data[i * 4 + 2];
    const lum = (r + g + b) / 765, mx = Math.max(r, g, b), sat = mx ? (mx - Math.min(r, g, b)) / mx : 0;
    const bright = smooth(0.35, 0.55, lum) * (1 - smooth(0.15, 0.3, sat));
    mask.data[i * 4] = Math.max(mask.data[i * 4], Math.round(dil[i] * bright));
  }

  // normalise the painted texels to a bright base so the paint colour reads true (keeps the shading)
  // (75th percentile, so black trim inside the paint mask doesn't skew it)
  const lums = [];
  for (let i = 0; i < w * h; i++) if (mask.data[i * 4] > 200) lums.push((img.data[i * 4] + img.data[i * 4 + 1] + img.data[i * 4 + 2]) / 765);
  lums.sort((a, b) => a - b);
  const p75 = lums[Math.floor(lums.length * 0.75)] ?? 1;
  const gain = Math.max(1, Math.min(1.5, 0.9 / p75));
  for (let i = 0; i < w * h; i++) {
    const s = 1 + (gain - 1) * (mask.data[i * 4] / 255);
    for (let c = 0; c < 3; c++) img.data[i * 4 + c] = Math.min(255, Math.round(img.data[i * 4 + c] * s));
  }
  console.log(`  paint gain ${gain.toFixed(2)}`);
  return mask;
}

function smooth(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function rasterUV(uv, w, h, cb) {
  const P = uv.map(([u, v]) => [((u % 1) + 1) % 1 * w, (1 - (((v % 1) + 1) % 1)) * h]);
  const minX = Math.max(0, Math.floor(Math.min(...P.map((p) => p[0])))), maxX = Math.min(w - 1, Math.ceil(Math.max(...P.map((p) => p[0]))));
  const minY = Math.max(0, Math.floor(Math.min(...P.map((p) => p[1])))), maxY = Math.min(h - 1, Math.ceil(Math.max(...P.map((p) => p[1]))));
  const [a, b, c] = P;
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  if (Math.abs(area) < 1e-6) return;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const px = x + 0.5, py = y + 0.5;
    const w0 = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) / area;
    const w1 = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) / area;
    const w2 = 1 - w0 - w1;
    if (w0 >= -0.01 && w1 >= -0.01 && w2 >= -0.01) cb(x, y);
  }
}
