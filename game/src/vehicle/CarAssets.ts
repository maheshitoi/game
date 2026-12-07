/**
 * Real vehicle models, flattened at load time into templates: the body merged into one mesh per
 * material (few draw calls per car), each wheel into its own small group around its hub, all in the
 * game's vehicle frame (+Z forward, +Y up, +X = left, origin at the model's ground centre).
 *
 * Models (see public/assets/cars/CREDITS.md):
 *   hero    cars/nightshade_hero.glb   Khronos "CarConcept" (CC BY 4.0), ~90k tris  -> player's Nightshade R
 *   racer   cars/sedan_lod.glb         same concept car, ~12k tris                 -> the Saints rival racer
 *   sedan   cars/traffic_sedan.glb     Open Robotics hybrid saloon (CC0)            -> traffic, taxi, police
 *   hatch   cars/traffic_hatch.glb     Open Robotics hatchback (CC0)               -> traffic
 *   suv     cars/traffic_suv.glb       Open Robotics SUV (CC0)                     -> traffic
 *   pickup  cars/traffic_pickup.glb    Open Robotics pickup (CC0)                  -> traffic
 * The traffic models are built by tools/build-traffic-cars.mjs; their single "Body" material carries the
 * photo texture plus a mask (stored in the emissive slot): R = paint, G = tail lights, B = headlights.
 * makeBodyMaterial() turns that into a per-car material with paint colour, livery and switchable lights.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { loadGLB } from '../assets/AssetLoader';
import { CAR_COMMON_FRAG, CAR_PAINT_COLOR, CAR_PAINT_ROUGH, CAR_MASK_EMISSIVE, type CarSurfaceUniforms } from './CarShaders';

export type CarModelId = 'hero' | 'racer' | 'sedan' | 'hatch' | 'suv' | 'pickup';
export type BodyType = 'supercar' | 'sedan' | 'hatchback' | 'suv' | 'pickup';

export interface CarModelInfo {
  id: CarModelId;
  /** fictional in-game name (no real-world brands) */
  name: string;
  file: string;
  bodyType: BodyType;
  /** material names that take the car's paint colour */
  paint: string[];
  /** secondary paint (two-tone) */
  accent?: string;
  glass: string;
  /** emissive light materials, or 'mask' when lights live in the body mask texture */
  lights: { head: string; tail: string } | 'mask';
  /** source scale factor applied by the build (model units -> metres) */
  scale: number;
  /** body length in metres after the build */
  length: number;
  /** window line as a fraction of the body height (liveries) */
  beltFrac: number;
}

/** Manifest of every car model the game can show. */
export const CAR_MODELS: Record<CarModelId, CarModelInfo> = {
  hero: { id: 'hero', name: 'Aurex Nightshade R', file: 'cars/nightshade_hero.glb', bodyType: 'supercar', paint: ['Paint 1 Carmine'], accent: 'Paint 2 Carmine', glass: 'Glass', lights: { head: 'Headlight', tail: 'Brakelight' }, scale: 1, length: 4.6, beltFrac: 0.62 },
  racer: { id: 'racer', name: 'Saints Halo GT', file: 'cars/sedan_lod.glb', bodyType: 'supercar', paint: ['Paint 1 Carmine'], accent: 'Paint 2 Carmine', glass: 'Glass', lights: { head: 'Headlight', tail: 'Brakelight' }, scale: 1, length: 4.6, beltFrac: 0.62 },
  sedan: { id: 'sedan', name: 'Meridian Aero', file: 'cars/traffic_sedan.glb', bodyType: 'sedan', paint: ['Body'], glass: 'Glass', lights: 'mask', scale: 0.01, length: 4.62, beltFrac: 0.6 },
  hatch: { id: 'hatch', name: 'Pell Civetta', file: 'cars/traffic_hatch.glb', bodyType: 'hatchback', paint: ['Body'], glass: 'Glass', lights: 'mask', scale: 0.0254, length: 4.36, beltFrac: 0.6 },
  suv: { id: 'suv', name: 'Bastion Ridgeline', file: 'cars/traffic_suv.glb', bodyType: 'suv', paint: ['Body'], glass: 'Glass', lights: 'mask', scale: 0.06, length: 4.8, beltFrac: 0.62 },
  pickup: { id: 'pickup', name: 'Talon Workhorse', file: 'cars/traffic_pickup.glb', bodyType: 'pickup', paint: ['Body'], glass: 'Glass', lights: 'mask', scale: 0.0254, length: 5.0, beltFrac: 0.6 },
};

export interface WheelTemplate {
  /** hub position in the model frame (y relative to the model origin before the ride-height offset) */
  hub: THREE.Vector3;
  parts: { geometry: THREE.BufferGeometry; material: THREE.Material }[];
}

export interface CarTemplate {
  info: CarModelInfo;
  body: { geometry: THREE.BufferGeometry; material: THREE.Material; name: string }[];
  wheels: WheelTemplate[]; // FL, FR, RL, RR
  /** wheel radius measured from the tyre mesh */
  wheelRadius: number;
  /** body length (m) */
  length: number;
  /** body bounds in the model frame */
  bounds: THREE.Box3;
  /** body roof height above the hub line */
  roofAboveHub: number;
  /** z of the highest part of the roof */
  roofZ: number;
  /** [car-realism] left-side (+X) head and tail lamp centres in the model frame (mirror x for the right) */
  lamps: { head: THREE.Vector3; tail: THREE.Vector3; headSize: number };
  /** [car-realism] |x| where a lamp's outer (indicator) part starts */
  lampX: number;
  /** [car-realism] hero only: steering wheel parts around `pivot`, rotating about `axis` (points at the driver) */
  steering: { pivot: THREE.Vector3; axis: THREE.Vector3; parts: { geometry: THREE.BufferGeometry; material: THREE.Material }[] } | null;
  /** [car-realism] cockpit camera eye in the model frame (hero only) */
  eye: THREE.Vector3 | null;
}

const templates = new Map<CarModelId, CarTemplate>();

/** Material names in the concept-car asset that receive the player's paint. */
export const PAINT_MAIN = 'Paint 1 Carmine';
export const PAINT_ACCENT = 'Paint 2 Carmine';

export async function loadCarAssets(): Promise<void> {
  const ids = Object.keys(CAR_MODELS) as CarModelId[];
  const gltfs = await Promise.all(ids.map((id) => loadGLB(CAR_MODELS[id].file)));
  ids.forEach((id, i) => templates.set(id, buildTemplate(gltfs[i].scene, CAR_MODELS[id])));
}

export function carTemplate(id: CarModelId): CarTemplate {
  const t = templates.get(id);
  if (!t) throw new Error('loadCarAssets() must finish before creating cars');
  return t;
}

const WHEEL_NODES = ['WheelFrontL', 'WheelFrontR', 'WheelRearL', 'WheelRearR'];
/** [car-realism] the hero's steering wheel assembly (rim, spokes, emblem) */
const STEERING_NODE = 'InteriorSteeringCylinder';

function buildTemplate(scene: THREE.Object3D, info: CarModelInfo): CarTemplate {
  const hero = info.id === 'hero';
  scene.updateMatrixWorld(true);
  const wheelRoots = WHEEL_NODES.map((n) => scene.getObjectByName(n));
  if (wheelRoots.some((w) => !w)) throw new Error(`car model ${info.id} is missing wheel nodes`);
  const hubs = wheelRoots.map((w) => new THREE.Box3().setFromObject(w!).getCenter(new THREE.Vector3()));

  // material replacement: cheaper/cleaner versions of the asset's materials
  const matCache = new Map<THREE.Material, THREE.Material>();
  const fixMat = (m: THREE.Material): THREE.Material => {
    let out = matCache.get(m);
    if (out) return out;
    out = m;
    if (m.name === info.glass) {
      out = new THREE.MeshPhysicalMaterial({
        name: 'Glass', color: 0x0b0f14, metalness: 0, roughness: 0.04, transparent: hero, opacity: hero ? 0.62 : 1,
        clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.4, depthWrite: !hero,
      });
      if (!hero) out = toStandard(out as THREE.MeshPhysicalMaterial); // traffic: one cheap glossy layer
    } else if (m.name === 'License') {
      out = new THREE.MeshStandardMaterial({ name: 'License', map: plateTexture(hero ? 'NGHT 9R' : 'HP 4417'), roughness: 0.5, metalness: 0.2 });
    } else if (info.lights === 'mask' && m.name === 'Body') {
      // the mask is data, not colour: sample it without sRGB decoding
      const s = m as THREE.MeshStandardMaterial;
      if (s.emissiveMap) s.emissiveMap.colorSpace = THREE.NoColorSpace;
      if (s.map) s.map.anisotropy = 4;
    } else if (m instanceof THREE.MeshPhysicalMaterial && !hero) {
      out = toStandard(m); // traffic: drop clearcoat/iridescence layers (extra shader cost) but keep the look
    }
    matCache.set(m, out);
    return out;
  };

  const bodyByMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const wheelParts: Map<THREE.Material, THREE.BufferGeometry[]>[] = WHEEL_NODES.map(() => new Map());
  const steerParts = new Map<THREE.Material, THREE.BufferGeometry[]>(); // [car-realism]
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    let wi = -1;
    let steering = false;
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      const k = WHEEL_NODES.indexOf(p.name);
      if (k >= 0) {
        wi = k;
        break;
      }
      if (hero && p.name === STEERING_NODE) steering = true;
    }
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const src = o.geometry as THREE.BufferGeometry;
    const pieces: [THREE.BufferGeometry, THREE.Material][] = [];
    if (mats.length === 1 || !src.groups.length) pieces.push([src.clone(), mats[0]]);
    else for (const g of src.groups) pieces.push([extractGroup(src, g.start, g.count), mats[g.materialIndex ?? 0]]);
    for (const [raw, mat] of pieces) {
      const geo = normalizeAttributes(raw); // de-quantize before transforming
      geo.applyMatrix4(o.matrixWorld);
      if (wi >= 0) geo.translate(-hubs[wi].x, -hubs[wi].y, -hubs[wi].z);
      const key = fixMat(mat);
      const bucket = wi >= 0 ? wheelParts[wi] : steering ? steerParts : bodyByMat;
      if (!bucket.has(key)) bucket.set(key, []);
      bucket.get(key)!.push(geo);
    }
  });

  const body = [...bodyByMat.entries()].map(([material, geos]) => ({ geometry: mergeGeometries(geos)!, material, name: material.name }));
  const wheels = wheelParts.map((parts, i) => ({
    hub: hubs[i],
    parts: [...parts.entries()].map(([material, geos]) => ({ geometry: mergeGeometries(geos)!, material })),
  }));
  const bbox = new THREE.Box3();
  for (const b of body) {
    b.geometry.computeBoundingBox();
    bbox.union(b.geometry.boundingBox!);
  }
  // roof peak: average z of the vertices in the top 4 cm
  let roofZ = 0;
  let n = 0;
  for (const b of body) {
    const pos = b.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      if (pos.getY(i) > bbox.max.y - 0.04) {
        roofZ += pos.getZ(i);
        n++;
      }
    }
  }
  const tyreBox = new THREE.Box3().setFromObject(wheelRoots[0]!);
  // [car-realism] lamp positions, steering wheel, driver's eye (behind the wheel along the column)
  const lamps = findLamps(body, info, bbox);
  // the column axis is the steering node's local +Y (its child meshes include the column shaft, which
  // would fool a shape-based estimate); fall back to the vertex-cloud estimate if the node is missing
  const steerNode = hero ? scene.getObjectByName(STEERING_NODE) : undefined;
  const column = steerNode ? new THREE.Vector3(0, 1, 0).applyQuaternion(steerNode.getWorldQuaternion(new THREE.Quaternion())).normalize() : null;
  const steering = steerParts.size ? buildSteering(steerParts, column) : null;
  // driver's head: ~0.65 m behind and ~0.3 m above the wheel hub (low seat of a supercar), so the rim sits at the bottom of the view
  const eye = steering ? steering.pivot.clone().add(new THREE.Vector3(0, 0.35, -0.66)) : null;
  return {
    lamps,
    lampX: Math.max(0.2, lamps.head.x - lamps.headSize * 0.1),
    steering,
    eye,
    info,
    body,
    wheels,
    wheelRadius: (tyreBox.max.y - tyreBox.min.y) / 2,
    length: bbox.max.z - bbox.min.z,
    bounds: bbox,
    roofAboveHub: bbox.max.y - hubs[0].y,
    roofZ: n ? roofZ / n : 0,
  };
}

// ---- [car-realism] lamps, steering wheel ------------------------------------------------------------

/** Left-side head/tail lamp centres: from the lamp materials (hero) or the body mask texture (traffic). */
function findLamps(body: CarTemplate['body'], info: CarModelInfo, b: THREE.Box3): CarTemplate['lamps'] {
  const head = new THREE.Vector3();
  const tail = new THREE.Vector3();
  let nh = 0;
  let nt = 0;
  const headBox = new THREE.Box3();
  const tmp = new THREE.Vector3();
  const add = (which: 'h' | 't', x: number, y: number, z: number) => {
    if (x <= 0) return; // left side only
    if (which === 'h') {
      head.add(tmp.set(x, y, z));
      headBox.expandByPoint(tmp);
      nh++;
    } else {
      tail.add(tmp.set(x, y, z));
      nt++;
    }
  };
  if (info.lights !== 'mask') {
    const lights = info.lights;
    for (const part of body) {
      const which = part.name === lights.head ? 'h' : part.name === lights.tail ? 't' : null;
      if (!which) continue;
      const pos = part.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) add(which, pos.getX(i), pos.getY(i), pos.getZ(i));
    }
  } else {
    const part = body.find((p) => p.name === 'Body');
    const mask = part ? sampleMask((part.material as THREE.MeshStandardMaterial).emissiveMap) : null;
    if (part && mask) {
      const g = part.geometry;
      const pos = g.getAttribute('position');
      const uv = g.getAttribute('uv');
      const idx = g.getIndex();
      const tris = idx ? idx.count / 3 : pos.count / 3;
      for (let t = 0; t < tris; t++) {
        const a = idx ? idx.getX(t * 3) : t * 3;
        const b2 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        // sample the mask at the triangle centre and at its corners (small lamps can sit between vertices)
        for (const [wa, wb, wc] of [[1 / 3, 1 / 3, 1 / 3], [0.7, 0.15, 0.15], [0.15, 0.7, 0.15], [0.15, 0.15, 0.7]]) {
          const u = uv.getX(a) * wa + uv.getX(b2) * wb + uv.getX(c) * wc;
          const v = uv.getY(a) * wa + uv.getY(b2) * wb + uv.getY(c) * wc;
          const m = mask(u, v);
          const which = m[2] > 0.5 ? 'h' : m[1] > 0.5 ? 't' : null;
          if (which) add(which, pos.getX(a) * wa + pos.getX(b2) * wb + pos.getX(c) * wc, pos.getY(a) * wa + pos.getY(b2) * wb + pos.getY(c) * wc, pos.getZ(a) * wa + pos.getZ(b2) * wb + pos.getZ(c) * wc);
        }
      }
    }
  }
  const w = b.max.x - b.min.x;
  const hgt = b.max.y - b.min.y;
  if (nh) head.divideScalar(nh);
  else head.set(w * 0.33, b.min.y + hgt * 0.45, b.max.z - 0.12);
  if (nt) tail.divideScalar(nt);
  else tail.set(w * 0.36, b.min.y + hgt * 0.55, b.min.z + 0.1);
  const size = nh ? Math.max(0.12, headBox.max.x - headBox.min.x) : 0.3;
  return { head, tail, headSize: size };
}

/** CPU sampler for a small copy of a mask texture; uv in glTF convention (no flip). */
function sampleMask(tex: THREE.Texture | null): ((u: number, v: number) => [number, number, number]) | null {
  const img = tex?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (!img || !img.width || typeof document === 'undefined') return null;
  try {
    const W = 256;
    const H = 256;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(img, 0, 0, W, H);
    const data = g.getImageData(0, 0, W, H).data;
    return (u, v) => {
      const x = Math.min(W - 1, Math.max(0, Math.floor((u - Math.floor(u)) * W)));
      const y = Math.min(H - 1, Math.max(0, Math.floor((v - Math.floor(v)) * H)));
      const i = (y * W + x) * 4;
      return [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
    };
  } catch {
    return null;
  }
}

/** Merge the steering wheel parts around their centre and find the column axis (least-variance direction). */
function buildSteering(parts: Map<THREE.Material, THREE.BufferGeometry[]>, column: THREE.Vector3 | null = null): NonNullable<CarTemplate['steering']> {
  const all = [...parts.values()].flat();
  const box = new THREE.Box3();
  for (const g of all) {
    g.computeBoundingBox();
    box.union(g.boundingBox!);
  }
  const pivot = box.getCenter(new THREE.Vector3());
  // covariance of the vertex cloud; the wheel is a disc, so its smallest axis is the column
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const d = [0, 0, 0];
  for (const g of all) {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      d[0] = p.getX(i) - pivot.x;
      d[1] = p.getY(i) - pivot.y;
      d[2] = p.getZ(i) - pivot.z;
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) C[r * 3 + c] += d[r] * d[c];
    }
  }
  const tr = C[0] + C[4] + C[8];
  // power iteration on (tr*I - C): its dominant eigenvector is C's smallest
  const v = new THREE.Vector3(0, 0.3, -1).normalize();
  if (column) v.copy(column);
  else for (let it = 0; it < 60; it++) {
    const x = tr * v.x - (C[0] * v.x + C[1] * v.y + C[2] * v.z);
    const y = tr * v.y - (C[3] * v.x + C[4] * v.y + C[5] * v.z);
    const z = tr * v.z - (C[6] * v.x + C[7] * v.y + C[8] * v.z);
    v.set(x, y, z).normalize();
  }
  if (v.z > 0) v.negate(); // point back at the driver (-Z)
  return {
    pivot,
    axis: v,
    parts: [...parts.entries()].map(([material, geos]) => ({ geometry: mergeGeometries(geos)!.translate(-pivot.x, -pivot.y, -pivot.z), material })),
  };
}

function toStandard(m: THREE.MeshPhysicalMaterial): THREE.MeshStandardMaterial {
  const s = new THREE.MeshStandardMaterial();
  THREE.MeshStandardMaterial.prototype.copy.call(s, m);
  s.name = m.name;
  return s;
}

// ---- masked body material ------------------------------------------------------------------------

/** Liveries drawn in the body shader (no extra geometry or textures). */
export const Livery = {
  None: 0,
  /** police: black front/rear, white doors and roof */
  Police: 1,
  /** taxi: checker band along the sides */
  Checker: 2,
} as const;

export interface BodyMaterialUniforms {
  headIntensity: { value: number };
  livery: { value: THREE.Vector4 };
  liveryColor: { value: THREE.Color };
}

/**
 * Per-car material for a masked traffic body. `color` is the paint, `emissive`/`emissiveIntensity`
 * drive the tail lights (through the mask's G channel); `userData.uniforms.headIntensity` the headlights.
 * All instances share one shader program.
 */
export function makeBodyMaterial(template: THREE.MeshStandardMaterial, t: CarTemplate, decal: 'police' | null = null, surface?: CarSurfaceUniforms):THREE.MeshStandardMaterial & { userData: { uniforms: BodyMaterialUniforms } } {
  const m = new THREE.MeshStandardMaterial({
    name: 'Body',
    map: template.map,
    emissiveMap: template.emissiveMap,
    emissive: 0xb30000,
    emissiveIntensity: 2.2,
    roughness: 0.32,
    metalness: 0.35,
  });
  const b = t.bounds;
  const uniforms: BodyMaterialUniforms = {
    headIntensity: { value: 3 },
    // police: x = mode, y = front split z, z = rear split z, w = belt line y
    livery: { value: new THREE.Vector4(Livery.None, b.max.z - t.length * 0.3, b.min.z + t.length * 0.27, b.min.y + (b.max.y - b.min.y) * t.info.beltFrac) },
    liveryColor: { value: new THREE.Color(0x0b0c0f) },
  };
  m.userData.uniforms = uniforms;
  if (decal) m.defines = { CAR_DECAL: '' };
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { carHead: uniforms.headIntensity, carLivery: uniforms.livery, carLiveryColor: uniforms.liveryColor });
    if (decal) shader.uniforms.carDecal = { value: policeDecal() };
    if (surface) Object.assign(shader.uniforms, surface); // [car-realism] wet/dirt/lamps
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCarPos;\nvarying vec3 vCarNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCarPos = position;\nvCarNormal = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCarPos;\nvarying vec3 vCarNormal;\nuniform float carHead;\nuniform vec4 carLivery;\nuniform vec3 carLiveryColor;\n#ifdef CAR_DECAL\nuniform sampler2D carDecal;\n#endif')
      .replace('#include <map_fragment>', BODY_MAP_FRAGMENT)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.55, roughnessFactor, carMask.r);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(0.0, metalnessFactor, carMask.r);');
    if (surface) {
      // [car-realism] dirt/wet paint, per-corner broken lamps, amber indicators in the lamp clusters
      shader.fragmentShader = shader.fragmentShader
        .replace('uniform vec3 carLiveryColor;', `uniform vec3 carLiveryColor;\n${CAR_COMMON_FRAG}`)
        .replace('diffuseColor.rgb = carTexel.rgb * mix( vec3( 1.0 ), carPaint, carMask.r );', `diffuseColor.rgb = carTexel.rgb * mix( vec3( 1.0 ), carPaint, carMask.r );\n${CAR_PAINT_COLOR}`)
        .replace('metalnessFactor = mix(0.0, metalnessFactor, carMask.r);', `metalnessFactor = mix(0.0, metalnessFactor, carMask.r);\n${CAR_PAINT_ROUGH}`)
        .replace('#include <emissivemap_fragment>', CAR_MASK_EMISSIVE);
    } else {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = carMask.g * emissive + carMask.b * vec3(1.0, 0.95, 0.85) * carHead;');
    }
  };
  m.customProgramCacheKey = () => (decal ? 'car-body-mask-v1-decal' : 'car-body-mask-v1') + (surface ? '-s' : '');
  return m as THREE.MeshStandardMaterial & { userData: { uniforms: BodyMaterialUniforms } };
}

const BODY_MAP_FRAGMENT = /* glsl */ `
  vec4 carTexel = texture2D( map, vMapUv );
  vec3 carMask = texture2D( emissiveMap, vEmissiveMapUv ).rgb;
  vec3 carPaint = diffuse;
  if ( carLivery.x > 0.5 && carLivery.x < 1.5 ) {
    // police two-tone: black ends below the belt line, white doors and roof
    float ends = 1.0 - step( carLivery.z, vCarPos.z ) * step( vCarPos.z, carLivery.y );
    carPaint = mix( carPaint, carLiveryColor, ends * step( vCarPos.y, carLivery.w ) );
    #ifdef CAR_DECAL
    // door lettering, reading front-to-back on both sides
    float side = vCarNormal.x > 0.0 ? 1.0 : -1.0;
    float doorC = 0.5 * ( carLivery.y + carLivery.z );
    vec2 duv = vec2( ( doorC - vCarPos.z ) * side / 1.45 + 0.5, ( vCarPos.y - ( carLivery.w - 0.36 ) ) / 0.24 );
    if ( abs( vCarNormal.x ) > 0.45 && duv.x > 0.0 && duv.x < 1.0 && duv.y > 0.0 && duv.y < 1.0 ) {
      vec4 dc = texture2D( carDecal, duv );
      carPaint = mix( carPaint, dc.rgb, dc.a );
    }
    #endif
  } else if ( carLivery.x > 1.5 ) {
    // taxi: two rows of checks along the sides, just under the belt line
    float band = step( carLivery.w - 0.17, vCarPos.y ) * step( vCarPos.y, carLivery.w - 0.05 ) * step( 0.55, abs( vCarNormal.x ) );
    float check = mod( floor( vCarPos.z / 0.06 ) + floor( ( vCarPos.y - carLivery.w ) / 0.06 ), 2.0 );
    carPaint = mix( carPaint, carLiveryColor, band * check * step( abs( vCarPos.z ), 1.5 ) );
  }
  diffuseColor.rgb = carTexel.rgb * mix( vec3( 1.0 ), carPaint, carMask.r );
`;

let policeDecalTex: THREE.Texture | null = null;
/** "POLICE" door lettering for the city's cruisers (shared by every police car). */
function policeDecal(): THREE.Texture {
  if (policeDecalTex) return policeDecalTex;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const g = c.getContext('2d')!;
  g.fillStyle = '#0d1a3a';
  g.font = 'bold 78px "Arial Black", Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('POLICE', 256, 52);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return (policeDecalTex = t);
}

/** Original Harrow Point licence plate (replaces the source asset's logo plate). */
function plateTexture(text: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e9e7df';
  g.fillRect(0, 0, 512, 128);
  g.strokeStyle = '#1b2a4a';
  g.lineWidth = 8;
  g.strokeRect(6, 6, 500, 116);
  g.fillStyle = '#1b2a4a';
  g.font = 'bold 18px Arial, sans-serif';
  g.textAlign = 'center';
  g.fillText('HARROW POINT', 256, 30);
  g.font = 'bold 72px "Arial Narrow", Arial, sans-serif';
  g.fillText(text, 256, 104);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false; // glTF UV convention
  return t;
}

/** Copy one draw group of an indexed geometry into its own geometry. */
function extractGroup(src: THREE.BufferGeometry, start: number, count: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(src.attributes)) g.setAttribute(name, attr);
  const index = src.getIndex();
  if (index) g.setIndex(Array.from(index.array as ArrayLike<number>).slice(start, start + count));
  return g;
}

/** mergeGeometries needs identical attribute sets; keep position/normal/uv only, de-quantized. */
function normalizeAttributes(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  const pos = g.getAttribute('position');
  const count = pos.count;
  const take = (name: string, size: number, fallback: (i: number, a: Float32Array) => void) => {
    const a = new Float32Array(count * size);
    const src = g.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
    if (src) for (let i = 0; i < count; i++) for (let c = 0; c < size; c++) a[i * size + c] = src.getComponent(i, c);
    else for (let i = 0; i < count; i++) fallback(i, a);
    out.setAttribute(name, new THREE.BufferAttribute(a, size));
  };
  take('position', 3, () => undefined);
  take('normal', 3, (i, a) => (a[i * 3 + 1] = 1));
  take('uv', 2, () => undefined);
  const idx = g.getIndex();
  if (idx) out.setIndex(Array.from(idx.array as ArrayLike<number>));
  if (!g.getAttribute('normal')) out.computeVertexNormals();
  return out;
}
