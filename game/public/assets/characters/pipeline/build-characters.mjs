// Character asset pipeline: source GLBs -> optimized, crowd-ready GLBs in game/public/assets/characters.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { simplify, weld, prune, dedup, meshopt, resample, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import fs from 'fs';
import path from 'path';

const [SRC, OUT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;

const boneBase = (n) => n.replace(/^mixamorig:?/, '');

function stripAnimations(doc, keep = () => false) {
  for (const a of doc.getRoot().listAnimations()) {
    if (!keep(a.getName())) {
      for (const c of a.listChannels()) c.dispose();
      for (const s of a.listSamplers()) s.dispose();
      a.dispose();
      continue;
    }
    // keep rotation tracks for all bones and translation only for hips; drop scale
    for (const c of a.listChannels()) {
      const path_ = c.getTargetPath();
      const name = boneBase(c.getTargetNode()?.getName() ?? '');
      if (path_ === 'scale' || (path_ === 'translation' && name !== 'Hips') || path_ === 'weights') {
        const s = c.getSampler();
        c.dispose();
        s?.dispose();
      }
    }
  }
}

/** Per-vertex RGBA mask from skin weights: r=top, g=bottom, b=shoes, a=hair. */
function regionOf(bone) {
  const b = boneBase(bone);
  if (/Hand|Thumb|Index|Middle|Ring|Pinky/.test(b)) return -1;
  if (/Head|Neck|Eye/.test(b)) return 3;
  if (/Spine|Shoulder|Arm/.test(b)) return 0;
  if (/Hips|UpLeg|^LeftLeg|^RightLeg/.test(b)) return 1;
  if (/Foot|Toe/.test(b)) return 2;
  return -1;
}

async function rawImage(tex) {
  const { data, info } = await sharp(Buffer.from(tex.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}
function sample(img, u, v) {
  u = u - Math.floor(u);
  v = v - Math.floor(v);
  const x = Math.min(img.w - 1, Math.floor(u * img.w));
  const y = Math.min(img.h - 1, Math.floor(v * img.h));
  const i = (y * img.w + x) * 3;
  return [img.data[i] / 255, img.data[i + 1] / 255, img.data[i + 2] / 255];
}
function skinLike([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const v = mx, s = mx > 0 ? (mx - mn) / mx : 0;
  let h = 0;
  if (mx !== mn) {
    if (mx === r) h = ((g - b) / (mx - mn)) * 60;
    else if (mx === g) h = (2 + (b - r) / (mx - mn)) * 60;
    else h = (4 + (r - g) / (mx - mn)) * 60;
  }
  if (h < 0) h += 360;
  return h >= 4 && h <= 42 && s > 0.18 && s < 0.78 && v > 0.22 ? 1 : 0;
}

async function weightMask(doc, prim, skin, { useTexture = true } = {}) {
  const joints = skin.listJoints().map((j) => j.getName());
  const J = prim.getAttribute('JOINTS_0');
  const W = prim.getAttribute('WEIGHTS_0');
  const UV = prim.getAttribute('TEXCOORD_0');
  const tex = prim.getMaterial()?.getBaseColorTexture();
  const img = useTexture && tex ? await rawImage(tex) : null;
  const n = J.getCount();
  const out = new Float32Array(n * 4);
  const j = [], w = [], uv = [];
  for (let i = 0; i < n; i++) {
    J.getElement(i, j);
    W.getElement(i, w);
    const m = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const r = regionOf(joints[j[k]] ?? '');
      if (r >= 0) m[r] += w[k];
    }
    let keep = 1;
    if (img) {
      UV.getElement(i, uv);
      keep = 1 - skinLike(sample(img, uv[0], uv[1]));
    }
    for (let k = 0; k < 4; k++) out[i * 4 + k] = Math.min(1, m[k]) * keep;
  }
  return doc.createAccessor().setType('VEC4').setArray(out);
}

function constMask(doc, n, region) {
  const a = new Float32Array(n * 4);
  if (region >= 0) for (let i = 0; i < n; i++) a[i * 4 + region] = 1;
  return doc.createAccessor().setType('VEC4').setArray(a);
}

function trisOf(doc) {
  let t = 0;
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) t += p.getIndices().getCount() / 3;
  return t;
}

async function finish(doc, file, { ratio, tex = 512, error = 0.002 }) {
  await doc.transform(
    dedup(),
    weld(),
    ...(ratio < 1 ? [simplify({ simplifier: MeshoptSimplifier, ratio, error, lockBorder: false })] : []),
    resample({ tolerance: 1e-4 }),
    prune({ keepAttributes: true }),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [tex, tex], quality: 86 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  const outPath = path.join(OUT, file);
  await io.write(outPath, doc);
  console.log(file, 'tris', Math.round(trisOf(doc)), 'size', (fs.statSync(outPath).size / 1024).toFixed(0), 'KB');
}

// ---------------------------------------------------------------- Michelle (woman, casual)
{
  const doc = await io.read(path.join(SRC, 'Michelle.glb'));
  stripAnimations(doc);
  const skin = doc.getRoot().listSkins()[0];
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) p.setAttribute('COLOR_0', await weightMask(doc, p, skin));
  for (const mat of doc.getRoot().listMaterials()) {
    mat.setMetallicFactor(0);
    mat.setMetallicRoughnessTexture(null);
    mat.setRoughnessFactor(0.85);
    mat.setDoubleSided(false);
    for (const e of mat.listExtensions()) mat.setExtension(e.extensionName, null);
  }
  await finish(doc, 'woman.glb', { ratio: 0.32, tex: 512 });
}

// (The male civilian body is derived from officer.glb at load time: src/player/CharacterAssets.ts.)

// ---------------------------------------------------------------- Soldier -> police officer (keeps Idle/Walk/Run)
{
  const doc = await io.read(path.join(SRC, 'Soldier.glb'));
  stripAnimations(doc, (n) => ['Idle', 'Walk', 'Run'].includes(n));
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) p.setAttribute('COLOR_0', constMask(doc, p.getAttribute('POSITION').getCount(), /visor/i.test(m.getName()) ? -1 : 0));
  for (const mat of doc.getRoot().listMaterials()) mat.setRoughnessFactor(0.75);
  await finish(doc, 'officer.glb', { ratio: 0.8, tex: 512 });
}

// ---------------------------------------------------------------- Xbot -> animation library (skeleton only)
{
  const doc = await io.read(path.join(SRC, 'Xbot.glb'));
  stripAnimations(doc, (n) => ['idle', 'walk', 'run', 'agree', 'headShake', 'sad_pose', 'sneak_pose'].includes(n));
  for (const n of doc.getRoot().listNodes()) if (n.getMesh()) { n.getMesh().dispose(); n.setSkin(null); n.dispose(); }
  for (const s of doc.getRoot().listSkins()) s.dispose();
  await doc.transform(resample({ tolerance: 1e-4 }), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const outPath = path.join(OUT, 'anims.glb');
  await io.write(outPath, doc);
  console.log('anims.glb', (fs.statSync(outPath).size / 1024).toFixed(0), 'KB');
}

