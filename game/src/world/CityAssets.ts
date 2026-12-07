/**
 * External city art (CC0 PBR texture sets + night HDRIs from Poly Haven, see
 * public/assets/city/CREDITS.md) and the shared city materials built from them.
 *
 * Materials are created once here so CityBuilder can merge geometry per material and
 * Environment can tune them (quality level, time uniform) without knowing the details.
 * Every load is optional: if a file is missing the material falls back to a flat colour,
 * so the game still runs (just plainer).
 */
import * as THREE from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { loadTexture, assetUrl } from '../assets/AssetLoader';
import type { QualityProfile } from '../core/Settings';
import { HALF_SPAN, PITCH, ROAD_WIDTH } from './CityLayout';

export interface PbrSet {
  map: THREE.Texture | null;
  normalMap: THREE.Texture | null;
  /** packed AO (r) / roughness (g) / metalness (b) */
  arm: THREE.Texture | null;
}

export type FacadeKind = 0 | 1 | 2 | 3;
export const FACADE_BRICK = 0;
export const FACADE_CONCRETE = 1;
export const FACADE_PLASTER = 2;
export const FACADE_GLASS = 3;

export interface CityUniforms {
  uTime: { value: number };
  /** 1 = interior-mapped windows + puddles (medium/high), 0 = flat (low) */
  uDetail: { value: number };
  /** brightness of lit windows / shop interiors */
  uWindowGain: { value: number };
  /** time-of-day hook (Environment): 0 day .. 1 night - scales lamp bounce on facades */
  uNight: { value: number };
  /** weather hook (Environment): road / pavement wetness 0..1 (darker, glossier, puddles) */
  uWet: { value: number };
  /** weather hook (Environment): current rain amount 0..1 (puddle ripples) */
  uRain: { value: number };
}

export interface CityMaterials {
  facades: THREE.MeshStandardMaterial[]; // indexed by FacadeKind
  trim: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
  road: THREE.MeshStandardMaterial;
  paving: THREE.MeshStandardMaterial;
  kerb: THREE.MeshStandardMaterial;
  grass: THREE.MeshStandardMaterial;
  dock: THREE.MeshStandardMaterial;
  container: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  water: THREE.MeshStandardMaterial;
}

export interface CityAssets {
  maxAnisotropy: number;
  sets: Record<'asphalt' | 'paving' | 'brick' | 'concrete' | 'plaster' | 'dock' | 'grass' | 'corrugated', PbrSet>;
  /** prefiltered night-city environment for reflections (null if the HDRI failed to load) */
  envMap: THREE.Texture | null;
  /** equirectangular light-polluted overcast night sky (linear HDR) */
  skyTexture: THREE.Texture | null;
  uniforms: CityUniforms;
  mats: CityMaterials;
  /** switch shader detail for a quality profile */
  setQuality(profile: QualityProfile): void;
}

/** Real-world size (metres) covered by one tile of each texture set. */
export const TEX_SIZE = { asphalt: 5, paving: 2.4, brick: 1.1, concrete: 2.7, plaster: 2.2, dock: 4, grass: 2.5, corrugated: 2.7 } as const;

const TEX_FILES: Record<keyof CityAssets['sets'], [string, ('diff' | 'nor' | 'arm')[]]> = {
  asphalt: ['asphalt_02', ['diff', 'nor', 'arm']],
  paving: ['concrete_pavement', ['diff', 'nor', 'arm']],
  brick: ['red_brick_03', ['diff', 'nor', 'arm']],
  concrete: ['concrete_wall_008', ['diff', 'nor', 'arm']],
  plaster: ['plastered_wall_02', ['diff', 'nor', 'arm']],
  dock: ['concrete_floor_worn_001', ['diff', 'nor', 'arm']],
  grass: ['leafy_grass', ['diff', 'nor']],
  corrugated: ['corrugated_iron_02', ['nor', 'arm']],
};

async function tryTex(path: string, srgb: boolean, aniso: number, size: number): Promise<THREE.Texture | null> {
  try {
    const t = await loadTexture(path, { srgb, repeat: true, anisotropy: aniso });
    t.repeat.set(1 / size, 1 / size);
    return t;
  } catch {
    console.warn(`[city] texture missing: ${path}`);
    return null;
  }
}

async function tryHdr(path: string): Promise<THREE.DataTexture | null> {
  try {
    const t = await new HDRLoader().loadAsync(assetUrl(path));
    t.mapping = THREE.EquirectangularReflectionMapping;
    return t;
  } catch {
    console.warn(`[city] HDRI missing: ${path}`);
    return null;
  }
}

export async function loadCityAssets(renderer: THREE.WebGLRenderer, maxAnisotropy: number): Promise<CityAssets> {
  const keys = Object.keys(TEX_FILES) as (keyof CityAssets['sets'])[];
  const setPromises = keys.map(async (k) => {
    const [name, maps] = TEX_FILES[k];
    const size = TEX_SIZE[k];
    const aniso = k === 'asphalt' || k === 'paving' || k === 'dock' ? maxAnisotropy : Math.min(4, maxAnisotropy);
    const [map, normalMap, arm] = await Promise.all([
      maps.includes('diff') ? tryTex(`city/tex/${name}_diff.jpg`, true, aniso, size) : null,
      maps.includes('nor') ? tryTex(`city/tex/${name}_nor.jpg`, false, aniso, size) : null,
      maps.includes('arm') ? tryTex(`city/tex/${name}_arm.jpg`, false, aniso, size) : null,
    ]);
    return [k, { map, normalMap, arm }] as const;
  });
  const [sets, envHdr, skyHdr] = await Promise.all([
    Promise.all(setPromises),
    tryHdr('city/hdri/shanghai_bund_1k.hdr'),
    tryHdr('city/hdri/kloppenheim_07_puresky_1k.hdr'),
  ]);

  let envMap: THREE.Texture | null = null;
  if (envHdr) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    envMap = pmrem.fromEquirectangular(envHdr).texture;
    pmrem.dispose();
    envHdr.dispose();
  }

  const uniforms: CityUniforms = { uTime: { value: 0 }, uDetail: { value: 1 }, uWindowGain: { value: 0.6 }, uNight: { value: 1 }, uWet: { value: 0.6 }, uRain: { value: 0 } };
  const setMap = Object.fromEntries(sets) as CityAssets['sets'];
  const mats = createMaterials(setMap, uniforms);
  return {
    maxAnisotropy,
    sets: setMap,
    envMap,
    skyTexture: skyHdr,
    uniforms,
    mats,
    setQuality(profile: QualityProfile) {
      applyQuality(mats, uniforms, profile);
    },
  };
}

/**
 * Normal maps are the most expensive part of the city on an iGPU (derivative tangent frames on
 * screen-filling surfaces). High keeps them all; medium only on the road (asphalt;
 * brick normals and the puddle/interior detail are High only); low drops them all.
 */
const savedMaps = new WeakMap<THREE.MeshStandardMaterial, THREE.Texture | null>();
function applyQuality(mats: CityMaterials, uniforms: CityUniforms, profile: QualityProfile): void {
  const level = !profile.shadows ? 0 : profile.bloom ? 2 : 1;
  uniforms.uDetail.value = level === 2 ? 1 : 0; // interior-mapped windows + puddles only on High (fill-rate bound on iGPUs)
  const keepOnMedium = new Set<THREE.MeshStandardMaterial>([mats.road]);
  const all = [...mats.facades, mats.trim, mats.roof, mats.road, mats.paving, mats.kerb, mats.grass, mats.dock, mats.container];
  for (const m of all) {
    if (!savedMaps.has(m)) savedMaps.set(m, m.normalMap);
    const orig = savedMaps.get(m) ?? null;
    const want = level === 2 || (level === 1 && keepOnMedium.has(m)) ? orig : null;
    if (m.normalMap !== want) {
      m.normalMap = want;
      m.needsUpdate = true;
    }
  }
}

/** Fallback used when buildCity is called without loaded assets (plain colours, same shaders). */
export function createFallbackAssets(maxAnisotropy = 1): CityAssets {
  const empty: PbrSet = { map: null, normalMap: null, arm: null };
  const sets = { asphalt: empty, paving: empty, brick: empty, concrete: empty, plaster: empty, dock: empty, grass: empty, corrugated: empty };
  const uniforms: CityUniforms = { uTime: { value: 0 }, uDetail: { value: 1 }, uWindowGain: { value: 1 }, uNight: { value: 1 }, uWet: { value: 0.6 }, uRain: { value: 0 } };
  return {
    maxAnisotropy,
    sets,
    envMap: null,
    skyTexture: null,
    uniforms,
    mats: createMaterials(sets, uniforms),
    setQuality(profile) {
      uniforms.uDetail.value = profile.shadows ? 1 : 0;
    },
  };
}

// ---------------------------------------------------------------------------------------
// Shader snippets
// ---------------------------------------------------------------------------------------

const GLSL_COMMON = /* glsl */ `
uniform float uTime;
uniform float uDetail;
uniform float uWindowGain;
uniform float uNight;
uniform float uWet;
uniform float uRain;
varying vec3 vWPos;
float cHash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float cNoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(cHash(i), cHash(i + vec2(1.0, 0.0)), u.x), mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
`;

/** Per-building facade: windows with frames/mullions, interior-mapped rooms, storefronts. */
const FACADE_PARS = /* glsl */ `
varying vec4 vFac;   // bay (or shop width), floor height, ground floor height, seed
varying vec4 vFac2;  // floors, mode, variant, -
varying vec2 vFUv;   // metres along wall / above building base
varying vec3 vWN;
float boxAA(vec2 p, vec2 lo, vec2 hi, float w){
  vec2 a = smoothstep(lo - w, lo + w, p) * (1.0 - smoothstep(hi - w, hi + w, p));
  return a.x * a.y;
}
// Interior mapping: p = point on the window plane in room metres (x across, y up from floor),
// rd = view ray in room space (z into the building). Returns lit room colour.
vec3 roomColor(vec2 p, vec3 rd, vec3 size, vec3 light, float h, float shop){
  vec3 inv = 1.0 / max(abs(rd), vec3(1e-3));
  float tx = (rd.x > 0.0 ? size.x - p.x : p.x) * inv.x;
  float ty = (rd.y > 0.0 ? size.y - p.y : p.y) * inv.y;
  float tz = size.z * inv.z;
  float t = min(min(tx, ty), tz);
  vec3 hp = vec3(p, 0.0) + rd * t;
  vec3 wallC = mix(vec3(0.78, 0.72, 0.62), vec3(0.62, 0.68, 0.74), step(0.5, fract(h * 13.0)));
  if (shop > 0.5) wallC = mix(vec3(0.55, 0.42, 0.32), vec3(0.3, 0.42, 0.5), step(0.5, fract(h * 7.0)));
  vec3 c;
  if (t == tz) {
    c = wallC;
    if (shop > 0.5) {
      vec2 cell = floor(hp.xy * vec2(2.5, 2.0));
      float shelf = step(0.22, fract(hp.y * 2.0)) * step(hp.y, 2.3) * step(0.4, hp.y);
      vec3 prod = vec3(cHash(cell + h * 7.0), cHash(cell + 3.1), cHash(cell + 8.7)) * 0.9 + 0.1;
      c = mix(c * 0.8, prod, shelf);
    } else {
      float door = step(abs(hp.x - size.x * (0.25 + 0.5 * h)), 0.45) * step(hp.y, 2.1);
      c = mix(c, c * 0.45, door);
      float pic = step(abs(hp.x - size.x * (0.75 - 0.4 * h)), 0.35) * step(abs(hp.y - 1.6), 0.25);
      c = mix(c, vec3(0.3, 0.35, 0.5) * (0.5 + h), pic);
    }
  } else if (t == ty) {
    c = rd.y > 0.0 ? vec3(0.9) : (shop > 0.5 ? vec3(0.75) : mix(vec3(0.38, 0.26, 0.17), vec3(0.45), step(0.6, h)));
  } else {
    c = wallC * 0.82;
  }
  // furniture: a low block (sofa / desk / counter) part-way into the room
  float fz = size.z * (0.45 + 0.3 * h);
  float tf = fz * inv.z;
  if (tf < t) {
    vec3 fp = vec3(p, 0.0) + rd * tf;
    if (fp.y < 0.85 && abs(fp.x - size.x * 0.5) < size.x * 0.32) { c = vec3(0.16, 0.13, 0.12) + shop * 0.4; hp = fp; t = tf; }
  }
  vec3 lp = vec3(size.x * 0.5, size.y - 0.05, size.z * 0.5);
  vec3 dl = hp - lp;
  float illum = 1.5 / (1.0 + dot(dl, dl) * 0.09);
  c *= illum * light;
  if (t == ty && rd.y > 0.0) c += light * 3.0 * (1.0 - smoothstep(0.15, 0.45, length(hp.xz - lp.xz)));
  return c;
}
`;

/** kind-specific window layout: sets lo, hi (metres in cell), frame width, glass dividers. */
const WINDOW_RECT: Record<FacadeKind, string> = {
  // brick walk-up: tall double-hung sash windows, stone lintel and sill
  0: `lo = vec2((bay - 1.15) * 0.5, 0.85); hi = lo + vec2(1.15, min(1.7, fh - 1.2)); frameW = 0.07;
      divider = 1.0 - step(abs(lm.y - (lo.y + hi.y) * 0.5), 0.035);
      trimBand = max(boxAA(lm, vec2(lo.x - 0.12, hi.y), vec2(hi.x + 0.12, hi.y + 0.22), aaw), boxAA(lm, vec2(lo.x - 0.08, lo.y - 0.09), vec2(hi.x + 0.08, lo.y), aaw));`,
  // concrete office: wide ribbon windows, vertical mullion
  1: `lo = vec2(0.22, 0.95); hi = vec2(bay - 0.22, fh - 0.55); frameW = 0.05;
      divider = 1.0 - step(abs(lm.x - bay * 0.5), 0.03);`,
  // plaster residential: casement windows with colour shutters
  2: `lo = vec2((bay - 1.25) * 0.5, 0.9); hi = lo + vec2(1.25, min(1.55, fh - 1.2)); frameW = 0.06;
      divider = 1.0 - step(abs(lm.x - bay * 0.5), 0.03);
      shutter = (boxAA(lm, vec2(lo.x - 0.62, lo.y), vec2(lo.x - 0.02, hi.y), aaw) + boxAA(lm, vec2(hi.x + 0.02, lo.y), vec2(hi.x + 0.62, hi.y), aaw)) * step(0.45, variant);
      trimBand = boxAA(lm, vec2(lo.x - 0.06, lo.y - 0.08), vec2(hi.x + 0.06, lo.y), aaw);`,
  // glass curtain wall: floor-to-ceiling glass, spandrel band, thin mullions
  3: `lo = vec2(0.04, 0.0); hi = vec2(bay - 0.04, fh - 0.8); frameW = 0.0;
      divider = 1.0;`,
};

/** Wall-tile-specific: frame colour, glass base colour and how sparse lit windows are. */
const KIND_PARAMS: Record<FacadeKind, { frame: string; glass: string; litRule: string; light: string }> = {
  0: { frame: 'vec3(0.75, 0.73, 0.68)', glass: 'vec3(0.02, 0.025, 0.03)', litRule: 'step(h, 0.34)', light: 'warm' },
  1: { frame: 'vec3(0.1, 0.11, 0.12)', glass: 'vec3(0.02, 0.03, 0.035)', litRule: 'max(step(floorH, 0.4) * step(h, 0.85), step(h, 0.14))', light: 'cool' },
  2: { frame: 'vec3(0.8, 0.8, 0.78)', glass: 'vec3(0.02, 0.025, 0.03)', litRule: 'step(h, 0.3)', light: 'warm' },
  3: { frame: 'vec3(0.12, 0.13, 0.15)', glass: 'vec3(0.05, 0.07, 0.09)', litRule: 'max(step(floorH, 0.35) * step(h, 0.9), step(h, 0.1))', light: 'cool' },
};

function facadeFragment(kind: FacadeKind): string {
  const P = KIND_PARAMS[kind];
  return /* glsl */ `
  float fGlass = 0.0; float fFrame = 0.0; float fShutter = 0.0; vec3 fEmit = vec3(0.0);
  {
    vec2 f = vFUv;
    float bay = vFac.x; float fh = vFac.y; float gh = vFac.z; float seed = vFac.w;
    float nFl = vFac2.x; float mode = vFac2.y; float variant = vFac2.z;
    float pxw = max(length(fwidth(f)), 1e-4);
    float aaw = pxw * 0.6;
    vec3 tint = diffuseColor.rgb;
    if (mode > 0.5 && mode < 1.5) {
      float fy = f.y - gh;
      float fl = floor(fy / fh);
      if (fl >= 0.0 && fl < nFl) {
        vec2 cell = vec2(floor(f.x / bay), fl);
        vec2 lm = vec2(fract(f.x / bay) * bay, fract(fy / fh) * fh);
        vec2 lo; vec2 hi; float frameW; float divider = 1.0; float trimBand = 0.0; float shutter = 0.0;
        ${WINDOW_RECT[kind]}
        float inWin = boxAA(lm, lo, hi, aaw);
        float inGlass = boxAA(lm, lo + frameW, hi - frameW, aaw) * divider;
        // far away: fade shapes into their average so the procedural grid does not shimmer
        float aaFade = smoothstep(0.12, 0.35, pxw / min(bay, fh));
        float area = (hi.x - lo.x) * (hi.y - lo.y) / (bay * fh);
        inGlass = mix(inGlass, area * 0.85, aaFade);
        inWin = mix(inWin, area, aaFade);
        trimBand *= 1.0 - aaFade;
        shutter *= 1.0 - aaFade;
        float h = cHash(cell + seed * 137.0);
        float h2 = cHash(cell.yx * 1.7 + seed * 71.0 + 5.0);
        float floorH = cHash(vec2(cell.y * 3.1, seed * 53.0));
        float lit = max(${P.litRule}, step(0.5, vFac2.w)); // w = landmark crown: every floor lit
        vec3 warm = mix(vec3(1.0, 0.62, 0.32), vec3(1.0, 0.8, 0.55), h2);
        vec3 cool = mix(vec3(0.72, 0.84, 1.0), vec3(0.95, 0.95, 0.88), h2);
        vec3 lc = ${P.light === 'warm' ? 'mix(warm, cool, step(0.82, h2))' : 'mix(cool, warm, step(0.85, h2))'};
        lc *= 0.55 + 0.7 * cHash(cell + 9.0);
        if (h2 > 0.93) lc = vec3(0.35, 0.5, 1.0) * (0.55 + 0.45 * sin(uTime * 6.0 + h * 40.0) * sin(uTime * 2.3 + h2 * 9.0));
        vec3 light = lc * lit + vec3(0.012, 0.014, 0.02);
        float wy = clamp((lm.y - lo.y) / max(hi.y - lo.y, 0.01), 0.0, 1.0);
        vec3 interior;
        if (uDetail > 0.5 && aaFade < 0.98) {
          vec3 N = normalize(vWN);
          vec3 T = normalize(cross(vec3(0.0, 1.0, 0.0), N));
          vec3 V = normalize(vWPos - cameraPosition);
          vec3 rd = vec3(dot(V, T), V.y, max(-dot(V, N), 0.05));
          interior = roomColor(vec2(lm.x, lm.y), rd, vec3(bay, fh, 4.0 + 3.0 * h2), light, h, 0.0);
        } else {
          interior = light * (0.45 + 0.6 * wy);
        }
        // blinds / curtains drawn part-way down
        float blind = step(0.5, fract(h2 * 3.7)) * (0.15 + 0.7 * fract(h2 * 11.0));
        float bl = step(1.0 - blind, wy) * (1.0 - aaFade);
        interior = mix(interior, light * 0.6 * (0.85 + 0.15 * step(0.5, fract(lm.y * 12.0))), bl);
        fGlass = inGlass;
        fFrame = clamp(inWin - inGlass, 0.0, 1.0);
        fEmit = interior * inGlass * (${kind === 3 ? '0.75' : '1.0'});
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.82, 0.76), trimBand * 0.85);
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.12, 0.25, 0.18), vec3(0.32, 0.12, 0.08), step(0.7, variant)), shutter);
        // recess shadow just inside the opening (reads as wall depth)
        float reveal = boxAA(lm, lo, vec2(hi.x, hi.y), aaw) - boxAA(lm, lo + vec2(0.0, 0.0), vec2(hi.x, hi.y - 0.12), aaw);
        diffuseColor.rgb *= 1.0 - 0.5 * reveal * (1.0 - aaFade);
      } else if (fl >= nFl) {
        // ${kind === 3 ? 'top mechanical band of the tower: dark louvres' : 'parapet zone: plain wall'}
        ${kind === 3 ? 'fFrame = 1.0; diffuseColor.rgb = vec3(0.05) * (0.8 + 0.2 * step(0.5, fract(f.y * 4.0)));' : ''}
      }
    } else if (mode > 1.5) {
      // ground floor: 2 open shop, 3 closed (rolling shutter), 4 lobby
      float sw = bay;
      float si = floor(f.x / sw);
      vec2 lm = vec2(fract(f.x / sw) * sw, f.y);
      float lobby = step(3.5, mode);
      vec2 lo = vec2(0.3, 0.3);
      vec2 hi = vec2(sw - 0.3, gh - mix(1.1, 0.45, lobby));
      float inWin = boxAA(lm, lo, hi, aaw);
      float mull = 1.0 - step(abs(lm.x - sw * 0.68), 0.045);
      if (lobby > 0.5) mull = 1.0 - step(abs(fract(lm.x / 1.6) - 0.5) * 1.6, 0.04);
      float inGlass = boxAA(lm, lo + 0.07, hi - 0.07, aaw) * mull;
      float h = cHash(vec2(si, seed * 91.0));
      float fascia = step(gh - 1.05, lm.y) * step(lm.y, gh - 0.1) * (1.0 - lobby);
      if (mode > 2.5 && mode < 3.5) {
        fShutter = inWin;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.32, 0.33, 0.35) * (0.8 + 0.2 * step(0.5, fract(lm.y * 9.0))), inWin);
      } else {
        vec3 light = mix(vec3(1.0, 0.93, 0.8), vec3(0.85, 0.95, 1.0), step(0.5, h)) * (lobby > 0.5 ? 0.9 : 1.25);
        if (h > 0.8 && lobby < 0.5) light = mix(vec3(1.0, 0.45, 0.6), vec3(0.4, 0.9, 1.0), fract(h * 9.0)) * 1.1;
        vec3 interior;
        if (uDetail > 0.5) {
          vec3 N = normalize(vWN);
          vec3 T = normalize(cross(vec3(0.0, 1.0, 0.0), N));
          vec3 V = normalize(vWPos - cameraPosition);
          vec3 rd = vec3(dot(V, T), V.y, max(-dot(V, N), 0.05));
          interior = roomColor(vec2(lm.x, lm.y), rd, vec3(sw, gh - 0.4, 6.0 + 4.0 * h), light, h, 1.0 - lobby);
        } else {
          interior = light * 0.8;
        }
        fGlass = inGlass;
        fFrame = clamp(inWin - inGlass, 0.0, 1.0);
        fEmit = interior * inGlass;
      }
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03, 0.03, 0.035), fascia);
      fFrame = max(fFrame, fascia * 0.5);
    }
    vec3 frameCol = ${kind === 3 ? 'tint * 0.6' : P.frame};
    diffuseColor.rgb = mix(diffuseColor.rgb, frameCol, fFrame);
    diffuseColor.rgb = mix(diffuseColor.rgb, ${kind === 3 ? `tint * ${P.glass} * 8.0` : P.glass}, fGlass);
  }
  `;
}

function applyCommon(shader: THREE.WebGLProgramParametersWithUniforms, uniforms: CityUniforms): void {
  shader.uniforms.uTime = uniforms.uTime;
  shader.uniforms.uDetail = uniforms.uDetail;
  shader.uniforms.uWindowGain = uniforms.uWindowGain;
  shader.uniforms.uNight = uniforms.uNight;
  shader.uniforms.uWet = uniforms.uWet;
  shader.uniforms.uRain = uniforms.uRain;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\nvarying vec3 vWPos;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${GLSL_COMMON}`);
}

function makeFacadeMaterial(kind: FacadeKind, set: PbrSet | null, uniforms: CityUniforms): THREE.MeshStandardMaterial {
  const glass = kind === FACADE_GLASS;
  const m = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: set?.map ?? null,
    normalMap: set?.normalMap ?? null,
    roughnessMap: set?.arm ?? null,
    roughness: glass ? 0.25 : 1.0,
    metalness: glass ? 0.6 : 0.0,
    vertexColors: true,
  });
  if (m.normalMap) m.normalScale.set(1, 1);
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\nattribute vec4 aFac;\nattribute vec4 aFac2;\nvarying vec4 vFac;\nvarying vec4 vFac2;\nvarying vec2 vFUv;\nvarying vec3 vWN;`,
      )
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvFac = aFac; vFac2 = aFac2; vFUv = uv; vWN = normalize(mat3(modelMatrix) * objectNormal);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FACADE_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${facadeFragment(kind)}`)
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        #ifdef USE_ROUGHNESSMAP
          float wallOnly = (1.0 - fGlass) * (1.0 - fFrame) * (1.0 - fShutter);
          diffuseColor.rgb *= mix(1.0, texture2D(roughnessMap, vRoughnessMapUv).r, wallOnly);
        #endif
        roughnessFactor = mix(roughnessFactor, 0.45, fFrame);
        roughnessFactor = mix(roughnessFactor, 0.4, fShutter);
        roughnessFactor = mix(roughnessFactor, ${glass ? '0.06' : '0.04'}, fGlass);`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.5, fShutter);
        metalnessFactor = mix(metalnessFactor, ${glass ? '0.85' : '0.0'}, fGlass);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>\nnormal = normalize(mix(normal, normalize(vNormal) * faceDirection, max(fGlass, max(fFrame, fShutter))));`,
      )
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance += fEmit * uWindowGain;
// bounce from street lamps and shop windows warming the lower storeys
totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.72, 0.45) * 0.09 * uNight * exp(-max(vFUv.y, 0.0) / 5.0) * (1.0 - fGlass);`);
    applyCommon(shader, uniforms); // last: puts the shared helpers ahead of FACADE_PARS
  };
  m.customProgramCacheKey = () => `city-facade-${kind}`;
  return m;
}

/** Wet asphalt: two-scale sampling to hide tiling, puddles, polished wheel tracks. */
/** Tileable value-noise fbm baked once: R = macro brightness variation, G = puddle mask. Covers ROAD_NOISE_M metres. */
const ROAD_NOISE_M = 96;
function makeRoadNoiseTexture(): THREE.DataTexture {
  const N = 256;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const lattice = (cells: number) => {
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    return (x: number, y: number) => {
      const xi = Math.floor(x), yi = Math.floor(y);
      const fx = x - xi, fy = y - yi;
      const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
      const at = (a: number, b: number) => g[(((b % cells) + cells) % cells) * cells + (((a % cells) + cells) % cells)];
      const a = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * ux;
      const b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * ux;
      return a + (b - a) * uy;
    };
  };
  // periods chosen so every octave tiles exactly over ROAD_NOISE_M
  const m1 = lattice(3), m2 = lattice(11), p1 = lattice(8), p2 = lattice(30);
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      const macro = m1(u * 3, v * 3) * 0.6 + m2(u * 11, v * 11) * 0.4;
      const n = p1(u * 8, v * 8) * 0.65 + p2(u * 30, v * 30) * 0.35;
      const t = Math.min(1, Math.max(0, (n - 0.63) / 0.08));
      const puddle = t * t * (3 - 2 * t);
      const i = (y * N + x) * 4;
      data[i] = Math.round(macro * 255);
      data[i + 1] = Math.round(puddle * 255);
      data[i + 2] = 0;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function makeRoadMaterial(set: PbrSet, uniforms: CityUniforms): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color: 0xb8b8b8,
    map: set.map,
    normalMap: set.normalMap,
    roughnessMap: set.arm,
    roughness: 0.95,
    metalness: 0.0,
    envMapIntensity: 0.5,
  });
  m.onBeforeCompile = (shader) => {
    applyCommon(shader, uniforms);
    shader.uniforms.uRoadNoise = { value: roadNoise };
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uRoadNoise;
        float roadPuddle;
        float roadWheel(float c){
          float k = mod(c + ${HALF_SPAN.toFixed(1)}, ${PITCH.toFixed(1)});
          float d = min(k, ${PITCH.toFixed(1)} - k);
          float lane = abs(d - 1.9);
          return 1.0 - smoothstep(0.25, 0.6, abs(lane - 0.85));
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        vec2 wp = vWPos.xz;
        vec4 rn = texture2D(uRoadNoise, wp / ${ROAD_NOISE_M.toFixed(1)});
        float macro = rn.r;
        diffuseColor.rgb *= 0.78 + 0.42 * macro;
        roadPuddle = 0.0;
        float inGridP = step(abs(wp.x), ${(HALF_SPAN + 10).toFixed(1)}) * step(abs(wp.y), ${(HALF_SPAN + 10).toFixed(1)});
        // puddles fill with wetness (weather hook)
        roadPuddle = rn.g * inGridP * smoothstep(0.15, 0.9, uWet) * mix(0.75, 1.0, uDetail);
        // wheel tracks: darker, polished bands on each lane, only on the road surface
        float kx = mod(wp.x + ${HALF_SPAN.toFixed(1)}, ${PITCH.toFixed(1)}); float dx = min(kx, ${PITCH.toFixed(1)} - kx);
        float kz = mod(wp.y + ${HALF_SPAN.toFixed(1)}, ${PITCH.toFixed(1)}); float dz = min(kz, ${PITCH.toFixed(1)} - kz);
        float onX = step(dx, ${(ROAD_WIDTH / 2).toFixed(1)}) * step(${(ROAD_WIDTH / 2 + 1).toFixed(1)}, dz);
        float onZ = step(dz, ${(ROAD_WIDTH / 2).toFixed(1)}) * step(${(ROAD_WIDTH / 2 + 1).toFixed(1)}, dx);
        float inGrid = step(abs(wp.x), ${(HALF_SPAN + ROAD_WIDTH / 2).toFixed(1)}) * step(abs(wp.y), ${(HALF_SPAN + ROAD_WIDTH / 2).toFixed(1)});
        float wheel = max(roadWheel(wp.x) * onX, roadWheel(wp.y) * onZ) * inGrid;
        diffuseColor.rgb *= 1.0 - 0.22 * wheel;
        diffuseColor.rgb *= mix(1.0, 0.42, roadPuddle);
        diffuseColor.rgb *= 1.0 - 0.28 * uWet; // wet asphalt is darker
        float roadWheelMask = wheel;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.62, roadWheelMask);
        roughnessFactor *= mix(1.0, 0.62, uWet); // dry .. soaked
        roughnessFactor = mix(roughnessFactor, 0.03, roadPuddle);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = normalize(mix(normal, normalize(vNormal) * faceDirection, roadPuddle));
        // rain hitting puddles: cheap expanding rings (only where puddles are, only while raining)
        if (uRain > 0.02 && roadPuddle > 0.05) {
          vec2 rc = vWPos.xz * 2.2;
          vec2 ci = floor(rc); vec2 cf = fract(rc) - 0.5;
          float ph = fract(uTime * 1.3 + cHash(ci) * 7.0);
          vec2 rp = cf + (vec2(cHash(ci + 3.1), cHash(ci + 7.7)) - 0.5) * 0.4;
          float r = length(rp);
          float ring = sin((r - ph * 0.5) * 60.0) * (1.0 - ph) * smoothstep(0.5 * ph + 0.06, 0.5 * ph, r);
          vec2 g = (rp / max(r, 1e-3)) * ring * 0.25 * uRain * roadPuddle;
          normal = normalize(normal + (viewMatrix * vec4(g.x, 0.0, g.y, 0.0)).xyz);
        }`,
      );
  };
  const roadNoise = makeRoadNoiseTexture();
  m.customProgramCacheKey = () => 'city-road';
  return m;
}

/** Harbour water: small animated ripples so lights streak across it. */
function makeWaterMaterial(uniforms: CityUniforms): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x050c12, roughness: 0.07, metalness: 0.35 });
  m.onBeforeCompile = (shader) => {
    applyCommon(shader, uniforms);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_maps>',
      `#include <normal_fragment_maps>
      {
        vec2 p = vWPos.xz; float t = uTime;
        float gx = cos(p.x * 0.9 + t * 1.1) * 0.6 + cos(p.x * 2.3 - p.y * 1.1 + t * 1.7) * 0.35 + cos((p.x + p.y) * 4.1 + t * 2.3) * 0.15;
        float gz = cos(p.y * 0.7 + t * 0.9) * 0.6 + cos(p.y * 2.9 + p.x * 0.8 - t * 1.3) * 0.35 + cos((p.y - p.x) * 3.7 + t * 2.1) * 0.15;
        vec3 wn = normalize(vec3(gx * 0.07, 1.0, gz * 0.07));
        normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
      }`,
    );
  };
  m.customProgramCacheKey = () => 'city-water';
  return m;
}

function createMaterials(sets: CityAssets['sets'], uniforms: CityUniforms): CityMaterials {
  const std = (set: PbrSet, color: number, roughness = 1, extra: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, map: set.map, normalMap: set.normalMap, roughnessMap: set.arm, roughness, metalness: 0, ...extra });
  const facades = [
    makeFacadeMaterial(0, sets.brick, uniforms),
    makeFacadeMaterial(1, sets.concrete, uniforms),
    makeFacadeMaterial(2, sets.plaster, uniforms),
    makeFacadeMaterial(3, null, uniforms),
  ];
  const paving = std(sets.paving, 0x9a9690, 1.0);
  // damp pavement: slightly glossier than the texture says
  paving.onBeforeCompile = (shader) => {
    applyCommon(shader, uniforms);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
      roughnessFactor *= mix(0.9, 0.55, uWet); // weather hook: dry .. soaked
      diffuseColor.rgb *= 1.0 - 0.2 * uWet;`,
    );
  };
  paving.customProgramCacheKey = () => 'city-paving';
  return {
    facades,
    trim: std(sets.concrete, 0xffffff, 0.9, { vertexColors: true }),
    roof: std(sets.dock, 0x77777a, 1.0),
    road: makeRoadMaterial(sets.asphalt, uniforms),
    paving,
    kerb: std(sets.concrete, 0xb4b2ac, 0.8),
    grass: std(sets.grass, 0x9aa890, 1.0),
    dock: std(sets.dock, 0x8a8a8a, 0.9),
    container: new THREE.MeshStandardMaterial({ color: 0xffffff, normalMap: sets.corrugated.normalMap, roughnessMap: sets.corrugated.arm, roughness: 0.75, metalness: 0.45 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.45, metalness: 0.7 }),
    water: makeWaterMaterial(uniforms),
  };
}
