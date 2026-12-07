/**
 * Rebuilds public/assets/cars/*.glb from the Khronos CarConcept sample (CC BY 4.0).
 *   1. download https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/CarConcept/glTF-Binary/CarConcept.glb
 *   2. npm i --no-save @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions meshoptimizer sharp
 *   3. node tools/build-car-assets.mjs path/to/CarConcept.glb
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { prune, dedup, weld, simplify, textureCompress, meshopt, flatten, join, resample } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
const SRC = process.argv[2] ?? 'CarConcept.glb';
await MeshoptSimplifier.ready; await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

async function build(out, { lod }) {
  const doc = await io.read(SRC);
  const root = doc.getRoot();
  removeTrademarks(doc);
  // drop material variants (we recolour paint at runtime)
  for (const ext of root.listExtensionsUsed()) if (ext.extensionName === 'KHR_materials_variants') ext.dispose();
  const kill = lod === 'hero'
    ? [/Wipers/, /Pedal/, /^Engine$/]
    : [/Wipers/, /Pedal/, /^Engine$/, /^Interior(?!SeatsColor)/, /BrakePad/, /BrakeDisc/, /Handle/, /HoodInterior/, /HoodUnder/, /Gasket/, /^Axles$/, /InteriorRear/, /Mirror$/];
  for (const n of root.listNodes()) {
    const name = n.getName() || '';
    if (kill.some((r) => r.test(name))) {
      // keep children that are not killed by re-parenting is unnecessary here: killed nodes' children are all interior/detail
      n.listChildren().forEach((c) => c.dispose());
      n.dispose();
    }
  }
  // unnamed tyre nodes -> give names so runtime can find them
  for (const n of root.listNodes()) if (!n.getName() && n.getMesh()) n.setName('Tyre');
  await doc.transform(prune(), dedup(), weld());
  // simplify heavy meshes
  const ratio = lod === 'hero' ? 0.35 : 0.04;
  const err = lod === 'hero' ? 0.0008 : 0.012;
  await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio, error: err, lockBorder: false }));
  await doc.transform(
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: lod === 'hero' ? [1024, 1024] : [256, 256], quality: 80 }),
    prune(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  await io.write(out, doc);
  let tris = 0; for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) tris += (p.getIndices()?.getCount() ?? 0) / 3;
  console.log(out, 'tris', tris, 'nodes', doc.getRoot().listNodes().length, 'mats', doc.getRoot().listMaterials().map(m=>m.getName()).join('|'));
}
const outDir = process.argv[3] ?? fileURLToPath(new URL('../public/assets/cars', import.meta.url));
import fs from 'fs'; fs.mkdirSync(outDir, { recursive: true });
await build(outDir + '/nightshade_hero.glb', { lod: 'hero' });
await build(outDir + '/sedan_lod.glb', { lod: 'traffic' });

/**
 * The sample embeds the Khronos and 3D Commerce logos (trademarks) in the tyre sidewall, the licence
 * plate and every emissive map except the dashboard gauges. Strip them so the game ships no third-party marks.
 */
function removeTrademarks(doc) {
  for (const m of doc.getRoot().listMaterials()) {
    const name = m.getName();
    if (m.getEmissiveTexture() && name !== 'Dashboard') {
      m.setEmissiveTexture(null);
      m.setEmissiveFactor([0, 0, 0]);
    }
    if (name === 'Tireside') {
      m.setBaseColorTexture(null);
      m.setBaseColorFactor([0.014, 0.014, 0.014, 1]);
    }
    if (name === 'License') {
      m.setBaseColorTexture(null); // the game draws its own plate at runtime
      m.setBaseColorFactor([0.9, 0.9, 0.88, 1]);
    }
  }
}
