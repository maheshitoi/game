/**
 * Skinned character library: loads the optimized character GLBs (public/assets/characters),
 * retargets the Mixamo animation clips onto every body model (world-space rest-pose
 * retargeting, so rigs with different bone orientations/proportions share one clip set),
 * measures each locomotion clip's natural ground speed (for foot-locked playback) and
 * installs the clothing-tint shader used for crowd variety.
 *
 * Call `await loadCharacterAssets()` once before constructing any Humanoid.
 */
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadGLB } from '../assets/AssetLoader';

export type BodyModel = 'woman' | 'man' | 'officer';
export type ClipName = 'idle' | 'walk' | 'run' | 'agree' | 'headShake';

export interface ClipInfo {
  clip: THREE.AnimationClip;
  /** ground speed (m/s) at timeScale 1 for locomotion clips, 0 otherwise */
  speed: number;
  /** normalized time at which the left foot is furthest forward (for phase sync) */
  phase: number;
}

export interface BodyTemplate {
  model: BodyModel;
  scene: THREE.Object3D;
  clips: Partial<Record<ClipName, ClipInfo>>;
  /** standing height in metres (bind pose) */
  height: number;
}

const FILES: Record<'woman' | 'officer', string> = {
  woman: 'characters/woman.glb',
  officer: 'characters/officer.glb',
};

/** Which animation set drives which body. */
const ANIM_SOURCE: Record<BodyModel, 'library' | 'officer'> = {
  woman: 'library',
  man: 'library',
  officer: 'officer',
};

const LIBRARY_CLIPS: Record<string, ClipName> = { idle: 'idle', walk: 'walk', run: 'run', agree: 'agree', headShake: 'headShake' };
const OFFICER_CLIPS: Record<string, ClipName> = { Idle: 'idle', Walk: 'walk', Run: 'run' };

const templates = new Map<BodyModel, BodyTemplate>();
let loading: Promise<void> | null = null;

export function charactersLoaded(): boolean {
  return templates.has('woman') && templates.has('officer');
}

/** Whether a body template is available (all are once loadCharacterAssets() resolved). */
export function hasBody(model: BodyModel): boolean {
  return templates.has(model);
}

export function getBodyTemplate(model: BodyModel): BodyTemplate {
  const t = templates.get(model);
  if (!t) throw new Error(`Character assets not loaded (call loadCharacterAssets() first): ${model}`);
  return t;
}

/** Skinned clone of a body template (own skeleton, shared geometry). */
export function cloneBody(model: BodyModel): THREE.Object3D {
  return cloneSkinned(getBodyTemplate(model).scene);
}

export function loadCharacterAssets(): Promise<void> {
  loading ??= (async () => {
    const [woman, officer, lib] = await Promise.all([loadGLB(FILES.woman), loadGLB(FILES.officer), loadGLB('characters/anims.glb')]);
    const sources = {
      library: { root: lib.scene, clips: lib.animations, names: LIBRARY_CLIPS },
      officer: { root: officer.scene, clips: officer.animations, names: OFFICER_CLIPS },
    };
    // the soldier rig is authored facing -Z; turn it so every body faces +Z
    officer.scene.rotation.y = Math.PI;
    // male civilian body: derived from the woman body (see deriveCivilianMale)
    const man = deriveCivilianMale(woman.scene);
    const gltfs: Record<BodyModel, THREE.Object3D> = { woman: woman.scene, officer: officer.scene, man };
    for (const model of Object.keys(gltfs) as BodyModel[]) {
      const scene = gltfs[model]!;
      prepareMaterials(scene);
      const src = sources[ANIM_SOURCE[model]];
      const clips: Partial<Record<ClipName, ClipInfo>> = {};
      for (const c of src.clips) {
        const name = src.names[c.name];
        if (!name) continue;
        const rc = retargetClip(c, src.root, scene, name);
        clips[name] = { clip: rc, speed: 0, phase: 0 };
      }
      const box = new THREE.Box3().setFromObject(scene);
      const tpl: BodyTemplate = { model, scene, clips, height: box.max.y - box.min.y };
      measureLocomotion(tpl);
      templates.set(model, tpl);
    }
  })();
  return loading;
}

// ------------------------------------------------------------------ male civilian body

const dominantBone = (si: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, sw: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number): [number, number] => {
  let best = 0;
  let bw = -1;
  for (let k = 0; k < 4; k++) {
    const w = sw.getComponent(i, k);
    if (w > bw) {
      bw = w;
      best = si.getComponent(i, k);
    }
  }
  return [best, bw];
};

/** Tunables for the male derivation (exposed for the dev lineup). */
export const MALE_SHAPE = {
  /** hair cap: centre offset from the skull centre (m), radii x/y/z, face / brow limits, lowest point */
  capY: -0.012,
  capZ: -0.012,
  capR: [0.083, 0.098, 0.1] as [number, number, number],
  faceZ: 0.035,
  faceHalf: 0.068,
  browY: 0.05,
  neckR: 0.056,
  capDrop: 0.075,
  /** chest: forward offset of the flattening plane from the chest joint (m) and kept fraction */
  chestPlane: 0.035,
  chestKeep: 0.12,
  /** hips: half-width beyond which the hips are narrowed, and kept fraction */
  hipHalf: 0.1,
  hipKeep: 0.45,
};

/**
 * Male civilian body, derived at load time from the (Mixamo) woman body so no separate file is
 * needed: the hair buns are pulled in to a short crop, the chest flattened, the hips narrowed,
 * the bare midriff and upper arms re-masked as shirt (so the top tint reads as a T-shirt). Own
 * geometry, shared textures and skeleton layout; the crowd then varies clothing, skin, hair,
 * height / build, caps, beanies and bags. Replaces the earlier Ready Player Me avatar (unclear licence).
 */
function deriveCivilianMale(woman: THREE.Object3D): THREE.Object3D {
  const man = cloneSkinned(woman);
  man.name = 'CivilianMale';
  man.updateMatrixWorld(true);
  const bones = bonesByBase(man);
  const wp = (n: string) => bones.get(n)?.getWorldPosition(new THREE.Vector3()) ?? null;
  const head = wp('Head');
  const neck = wp('Neck');
  const chest = wp('Spine2');
  const hips = wp('Hips');
  const S = MALE_SHAPE;
  man.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const geo = mesh.geometry.clone();
    mesh.geometry = geo;
    mesh.material = (mesh.material as THREE.Material).clone();
    const qpos = geo.getAttribute('position');
    if (!qpos) return;
    // de-quantize into a plain float attribute (vertices are moved below)
    const pos = new THREE.BufferAttribute(new Float32Array(qpos.count * 3), 3);
    for (let i = 0; i < qpos.count; i++) pos.setXYZ(i, qpos.getX(i), qpos.getY(i), qpos.getZ(i));
    geo.setAttribute('position', pos);
    const col = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
    const si = geo.getAttribute('skinIndex');
    const sw = geo.getAttribute('skinWeight');
    if (!si || !sw) return;
    const names = mesh.skeleton.bones.map((b) => baseName(b.name));
    // bind-pose skinning matrix per vertex (positions may be quantized, with the dequantization
    // folded into the inverse bind matrices, so the mesh's own matrix alone is not enough)
    const boneM = mesh.skeleton.bones.map((b, k) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, mesh.skeleton.boneInverses[k]));
    const toWorld = new THREE.Matrix4();
    const toLocal = new THREE.Matrix4();
    const acc = new THREE.Matrix4();
    const v = new THREE.Vector3();
    const mask = col ? new Float32Array(col.count * 4) : null;
    // skull centre: between the head joint and the crown
    const skull = head && neck ? head.clone().add(new THREE.Vector3(0, (head.y - neck.y) * 0.9, 0)) : null;
    for (let i = 0; i < pos.count; i++) {
      toWorld.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
      for (let k = 0; k < 4; k++) {
        const w = sw.normalized ? THREE.MathUtils.denormalize(sw.getComponent(i, k), sw.array as Uint8Array) : sw.getComponent(i, k);
        if (w <= 0) continue;
        acc.copy(boneM[si.getComponent(i, k)]);
        for (let e = 0; e < 16; e++) toWorld.elements[e] += acc.elements[e] * w;
      }
      toWorld.multiply(mesh.bindMatrix);
      toLocal.copy(toWorld).invert();
      v.fromBufferAttribute(pos, i).applyMatrix4(toWorld);
      const [bi] = dominantBone(si, sw, i);
      const bn = names[bi] ?? '';
      // (getX..getW denormalize quantized masks)
      let m0 = col ? col.getX(i) : 0;
      let m1 = col ? col.getY(i) : 0;
      const m2 = col ? col.getZ(i) : 0;
      let m3 = col && col.itemSize > 3 ? col.getW(i) : 0;
      // short hair: the buns and the back / top of the head are laid onto a close ellipsoidal cap
      // (marked as hair so the hair tint colours it); the face in front of the brow is untouched
      if (skull && /Head/.test(bn)) {
        const cx = skull.x;
        const cy = skull.y + S.capY;
        const cz = skull.z + S.capZ;
        const dx = v.x - cx;
        const dy = v.y - cy;
        const dz = v.z - cz;
        const face = Math.abs(dx) < S.faceHalf && dz > S.faceZ && dy < S.browY;
        // hanging strands (well off the neck axis below the cap) are tucked up into the cap rim
        const hanging = dy <= -S.capDrop && Math.hypot(dx, dz) > S.neckR;
        if (!face && (dy > -S.capDrop || hanging)) {
          const ey = Math.max(dy, -S.capDrop);
          const e = Math.hypot(dx / S.capR[0], ey / S.capR[1], dz / S.capR[2]) || 1;
          v.set(cx + dx / e, cy + ey / e, cz + dz / e);
          m3 = 1;
        } else if (face) m3 = 0; // keep the face (eyes, brows) as textured

      }
      // flatter chest
      if (chest && /^Spine/.test(bn) && v.y > chest.y - 0.16 && v.y < chest.y + 0.08) {
        const plane = chest.z + S.chestPlane;
        if (v.z > plane) v.z = plane + (v.z - plane) * S.chestKeep;
      }
      // narrower hips
      if (hips && /Hips|UpLeg/.test(bn) && v.y > hips.y - 0.2 && v.y < hips.y + 0.1) {
        const dx = v.x - hips.x;
        if (Math.abs(dx) > S.hipHalf) v.x = hips.x + Math.sign(dx) * (S.hipHalf + (Math.abs(dx) - S.hipHalf) * S.hipKeep);
      }
      // T-shirt: bare torso and upper arms become shirt
      if (/^Spine|Shoulder|^LeftArm$|^RightArm$/.test(bn) && m0 + m1 + m2 + m3 < 0.5) m0 = 1;
      // bare waist: shirt above the belt line, trousers below
      if (bn === 'Hips' && m0 + m1 + m2 + m3 < 0.5) {
        if (hips && v.y > hips.y + 0.02) m0 = 1;
        else m1 = 1;
      }
      if (mask) mask.set([m0, m1, m2, m3], i * 4);
      v.applyMatrix4(toLocal);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    if (mask) geo.setAttribute('color', new THREE.BufferAttribute(mask, 4));
  });
  return man;
}

// ------------------------------------------------------------------ retargeting

const baseName = (n: string) => n.replace(/^mixamorig:?/, '');

function bonesByBase(root: THREE.Object3D): Map<string, THREE.Object3D> {
  const m = new Map<string, THREE.Object3D>();
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone || /Hips|Spine|Leg|Arm|Head|Neck|Foot|Hand|Shoulder|Toe/.test(o.name)) {
      const b = baseName(o.name);
      if (!m.has(b)) m.set(b, o);
    }
  });
  return m;
}

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();

/**
 * Re-express a clip recorded on `srcRoot`'s skeleton for `dstRoot`'s skeleton.
 * For every bone: dstLocal = (dstParentRest⁻¹ · srcParentRest) · srcLocal · (srcRest⁻¹ · dstRest), all world rest rotations.
 * Hips translation is converted through world space and scaled by the hip-height ratio;
 * any horizontal root drift (root motion) is removed so the character stays on its controller.
 */
function retargetClip(clip: THREE.AnimationClip, srcRoot: THREE.Object3D, dstRoot: THREE.Object3D, name: string): THREE.AnimationClip {
  srcRoot.updateMatrixWorld(true);
  dstRoot.updateMatrixWorld(true);
  const src = bonesByBase(srcRoot);
  const dst = bonesByBase(dstRoot);
  const worldQ = (o: THREE.Object3D) => o.getWorldQuaternion(new THREE.Quaternion());
  const parentWorldQ = (o: THREE.Object3D) => (o.parent ? worldQ(o.parent) : new THREE.Quaternion());
  const tracks: THREE.KeyframeTrack[] = [];
  const srcHips = src.get('Hips');
  const dstHips = dst.get('Hips');
  for (const t of clip.tracks) {
    const dot = t.name.lastIndexOf('.');
    const node = t.name.slice(0, dot);
    const prop = t.name.slice(dot + 1);
    const bn = baseName(node);
    const s = src.get(bn);
    const d = dst.get(bn);
    if (!s || !d) continue;
    if (prop === 'quaternion') {
      const pre = parentWorldQ(d).invert().multiply(parentWorldQ(s));
      const post = worldQ(s).invert().multiply(worldQ(d));
      const v = new Float32Array(t.values.length);
      for (let i = 0; i < v.length; i += 4) {
        _q.fromArray(t.values, i);
        _q.premultiply(pre).multiply(post).normalize();
        _q.toArray(v, i);
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${d.name}.quaternion`, Array.from(t.times), Array.from(v)));
    } else if (prop === 'position' && bn === 'Hips' && srcHips && dstHips && srcHips.parent && dstHips.parent) {
      const sP = srcHips.parent.matrixWorld;
      const dPinv = new THREE.Matrix3().setFromMatrix4(dstHips.parent.matrixWorld).invert();
      const sLin = new THREE.Matrix3().setFromMatrix4(sP);
      const sRestW = srcHips.getWorldPosition(new THREE.Vector3());
      const dRestW = dstHips.getWorldPosition(new THREE.Vector3());
      const srcGround = new THREE.Box3().setFromObject(srcRoot).min.y;
      const k = (dRestW.y - 0) / Math.max(0.01, sRestW.y - (Number.isFinite(srcGround) ? srcGround : 0));
      const n = t.times.length;
      const deltas: THREE.Vector3[] = [];
      for (let i = 0; i < n; i++) {
        _v.fromArray(t.values, i * 3).sub(srcHips.position).applyMatrix3(sLin).multiplyScalar(k);
        deltas.push(_v.clone());
      }
      const first = deltas[0].clone();
      const last = deltas[n - 1].clone();
      const dur = t.times[n - 1] - t.times[0] || 1;
      const v = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const f = (t.times[i] - t.times[0]) / dur;
        const dW = deltas[i];
        dW.x -= first.x + (last.x - first.x) * f;
        dW.z -= first.z + (last.z - first.z) * f;
        dW.applyMatrix3(dPinv).add(dstHips.position);
        dW.toArray(v, i * 3);
      }
      tracks.push(new THREE.VectorKeyframeTrack(`${dstHips.name}.position`, Array.from(t.times), Array.from(v)));
    }
  }
  const out = new THREE.AnimationClip(name, clip.duration, tracks);
  out.optimize();
  return out;
}

/** Natural ground speed of walk/run clips from stance-foot velocity, and left-foot-forward phase. */
function measureLocomotion(tpl: BodyTemplate): void {
  const body = cloneSkinned(tpl.scene);
  const bones = bonesByBase(body);
  const lf = bones.get('LeftFoot');
  const rf = bones.get('RightFoot');
  if (!lf || !rf) return;
  const mixer = new THREE.AnimationMixer(body);
  for (const name of ['walk', 'run'] as const) {
    const info = tpl.clips[name];
    if (!info) continue;
    const action = mixer.clipAction(info.clip);
    action.play();
    const N = 60;
    const dt = info.clip.duration / N;
    const L = new THREE.Vector3();
    const R = new THREE.Vector3();
    const Ls: THREE.Vector3[] = [];
    const Rs: THREE.Vector3[] = [];
    let best = -Infinity;
    let bestT = 0;
    let minY = Infinity;
    for (let i = 0; i <= N; i++) {
      mixer.setTime(i * dt);
      body.updateMatrixWorld(true);
      lf.getWorldPosition(L);
      rf.getWorldPosition(R);
      Ls.push(L.clone());
      Rs.push(R.clone());
      minY = Math.min(minY, L.y, R.y);
      if (L.z - R.z > best) {
        best = L.z - R.z;
        bestT = (i * dt) / info.clip.duration;
      }
    }
    // a planted foot (within 4 cm of the lowest foot height) moves backwards at body speed
    let sum = 0;
    let cnt = 0;
    const thr = minY + 0.04 * (tpl.height / 1.75);
    for (let i = 1; i <= N; i++) {
      for (const F of [Ls, Rs]) {
        if (F[i].y < thr && F[i - 1].y < thr) {
          sum += -(F[i].z - F[i - 1].z) / dt;
          cnt++;
        }
      }
    }
    info.speed = Math.max(0.5, cnt ? sum / cnt : 1.4);
    info.phase = bestT;
    action.stop();
    mixer.uncacheAction(info.clip);
  }
}

// ------------------------------------------------------------------ materials / tint shader

export interface TintUniforms {
  tintTop: { value: THREE.Color };
  tintBottom: { value: THREE.Color };
  tintShoes: { value: THREE.Color };
  tintHair: { value: THREE.Color };
  /** recolour strength per region (top, bottom, shoes, hair) */
  tintAmount: { value: THREE.Vector4 };
  /** multiplier for uncovered skin */
  skinTone: { value: THREE.Color };
}

export function makeTintUniforms(): TintUniforms {
  return {
    tintTop: { value: new THREE.Color(1, 1, 1) },
    tintBottom: { value: new THREE.Color(1, 1, 1) },
    tintShoes: { value: new THREE.Color(1, 1, 1) },
    tintHair: { value: new THREE.Color(1, 1, 1) },
    tintAmount: { value: new THREE.Vector4(0, 0, 0, 0) },
    skinTone: { value: new THREE.Color(1, 1, 1) },
  };
}

function prepareMaterials(scene: THREE.Object3D): void {
  scene.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isMesh) return;
    const old = mesh.material as THREE.MeshStandardMaterial;
    const g = mesh.geometry;
    const col = g.getAttribute('color');
    if (col) {
      g.setAttribute('tintMask', col);
      g.deleteAttribute('color');
    }
    const mat = new THREE.MeshStandardMaterial({
      name: old.name,
      map: old.map,
      normalMap: old.normalMap,
      roughness: Math.max(0.55, old.roughness ?? 0.8),
      metalness: 0,
      envMapIntensity: 0.6,
    });
    if (old.map) old.map.anisotropy = 4;
    mat.userData.tint = makeTintUniforms();
    mat.userData.hasMask = !!col;
    installTint(mat);
    old.dispose();
    mesh.material = mat;
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    mesh.frustumCulled = true;
  });
  // Generous fixed skinned bounds (computed once from the bind pose, in mesh space — which may be
  // centimetres under a 0.01 armature scale) so animated limbs never get culled and clones never
  // recompute skinned bounds.
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    mesh.computeBoundingSphere();
    mesh.boundingSphere!.radius *= 1.5;
    mesh.computeBoundingBox();
  });
}

const TINT_VERT_DECL = /* glsl */ `
attribute vec4 tintMask;
varying vec4 vTintMask;
`;
const TINT_FRAG_DECL = /* glsl */ `
uniform vec3 tintTop;
uniform vec3 tintBottom;
uniform vec3 tintShoes;
uniform vec3 tintHair;
uniform vec4 tintAmount;
uniform vec3 skinTone;
varying vec4 vTintMask;
vec3 odRecolor(vec3 c, vec3 tint, float amt) {
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  // keep the fabric's shading detail (luminance) but take the hue/brightness of the tint
  vec3 r = tint * clamp(0.35 + l * 1.3, 0.0, 1.6);
  return mix(c, r, amt);
}
`;
const TINT_FRAG = /* glsl */ `
{
  vec4 m = clamp(vTintMask, 0.0, 1.0);
  vec3 c = diffuseColor.rgb;
  float cover = clamp(m.r + m.g + m.b + m.a, 0.0, 1.0);
  c = mix(c * skinTone, c, cover);
  c = odRecolor(c, tintTop, m.r * tintAmount.x);
  c = odRecolor(c, tintBottom, m.g * tintAmount.y);
  c = odRecolor(c, tintShoes, m.b * tintAmount.z);
  c = odRecolor(c, tintHair, m.a * tintAmount.w);
  diffuseColor.rgb = c;
}
`;

function installTint(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (shader, _r) => {
    const u = mat.userData.tint as TintUniforms;
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${TINT_VERT_DECL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvTintMask = tintMask;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TINT_FRAG_DECL}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${TINT_FRAG}`);
  };
  mat.customProgramCacheKey = () => 'od-tint';
}

/**
 * Per-instance material copies (each humanoid owns its tint uniforms; the shader program is shared).
 * Returns the tint uniforms of the body's main material.
 */
export function instanceMaterials(body: THREE.Object3D): TintUniforms {
  let main: TintUniforms | null = null;
  body.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const src = mesh.material as THREE.MeshStandardMaterial;
    const mat = src.clone();
    mat.userData = { ...src.userData, tint: main ?? makeTintUniforms() };
    main ??= mat.userData.tint as TintUniforms;
    installTint(mat);
    mesh.material = mat;
  });
  return main ?? makeTintUniforms();
}
