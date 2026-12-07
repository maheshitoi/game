/**
 * Builds Harrow Point's render meshes and static physics colliders from CityLayout.
 *
 * Look: PBR materials (CC0 Poly Haven sets via CityAssets), per-building facade types with
 * interior-mapped windows and storefronts, cornices/parapets/rooftop plant, wet asphalt,
 * paving + kerbs, painted markings, LED street lamps, cycling traffic signals, the Night
 * Market and the Crane Tower landmark.
 *
 * Performance strategy for integrated GPUs: all geometry is merged per material (one draw
 * call per facade type, trim, roofs, glow, awnings...) and repeated props are instanced.
 *
 * Physics: colliders are the same as the original box city (lots, kerb slabs, park trees,
 * containers, crane legs, lamps, world bounds). New solid props (traffic-signal poles,
 * market stalls/poles/tables, tower plaza planters, dock masts) get matching colliders.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { RAPIER, Group, groups, ALL } from '../../shared/physics';
import type { V3 } from '../../shared/math';
import {
  CityLayout, GRID, ROAD_WIDTH, BLOCK, HALF_SPAN, CURB_HEIGHT, PITCH, DOCK_DEPTH, LANE_OFFSET, roadCoord, rng,
  WORLD_MIN_X, WORLD_MAX_X, WORLD_MIN_Z, WORLD_MAX_Z, type Block,
} from './CityLayout';
import {
  makeGlowTexture, makeSignTexture, makeSignAtlas, makeAwningTexture, makePaintTexture, makeManholeTexture,
  makeLandmarkSignTexture, makePosterTexture, SHOP_NAMES,
} from './Textures';
import { type CityAssets, createFallbackAssets, FACADE_BRICK, FACADE_CONCRETE, FACADE_PLASTER, FACADE_GLASS, type FacadeKind } from './CityAssets';

export interface CityBuildResult {
  root: THREE.Group;
  lampHeads: V3[];
  /** colliders that block police line of sight */
  staticBodies: RAPIER_NS.RigidBody[];
  beaconLights: THREE.InstancedMesh | null;
  water: THREE.Mesh;
  /** kerbside benches: seat centre at kerb level and the yaw a sitter faces (atan2(dx, dz)) */
  benches: { x: number; z: number; yaw: number }[];
}

const STATIC_GROUPS = groups(Group.STATIC, ALL);
/** bench spots collected while building the street furniture (see CityBuildResult.benches) */
const benchSpots: { x: number; z: number; yaw: number }[] = [];
const UP = new THREE.Vector3(0, 1, 0);
const KERB_W = 0.3;

// ---------------------------------------------------------------------------------------
// Geometry accumulator: quads/boxes/arbitrary geometry with colour (+ facade attributes)
// ---------------------------------------------------------------------------------------
class GeoBuf {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  fac: number[] = [];
  fac2: number[] = [];
  constructor(readonly withFac = false) {}

  private vert(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, c: THREE.Color, fac?: number[], fac2?: number[]) {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.col.push(c.r, c.g, c.b);
    if (this.withFac) {
      this.fac.push(...(fac ?? [1, 1, 0, 0]));
      this.fac2.push(...(fac2 ?? [0, 0, 0, 0]));
    }
  }

  /** Quad from corner o spanning u*w and v*h; faces cross(u, v). uv = uv0 + metres*scale (or rect). */
  quad(o: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3, w: number, h: number, c: THREE.Color, uv0: [number, number] = [0, 0], fac?: number[], fac2?: number[], rect?: [number, number, number, number], uvScale = 1) {
    const n = new THREE.Vector3().crossVectors(u, v).normalize();
    const A = o.clone();
    const B = o.clone().addScaledVector(u, w);
    const C = B.clone().addScaledVector(v, h);
    const D = o.clone().addScaledVector(v, h);
    let uvA: [number, number], uvB: [number, number], uvC: [number, number], uvD: [number, number];
    if (rect) {
      uvA = [rect[0], rect[1]];
      uvB = [rect[2], rect[1]];
      uvC = [rect[2], rect[3]];
      uvD = [rect[0], rect[3]];
    } else {
      uvA = [uv0[0], uv0[1]];
      uvB = [uv0[0] + w * uvScale, uv0[1]];
      uvC = [uv0[0] + w * uvScale, uv0[1] + h * uvScale];
      uvD = [uv0[0], uv0[1] + h * uvScale];
    }
    this.vert(A, n, ...uvA, c, fac, fac2);
    this.vert(B, n, ...uvB, c, fac, fac2);
    this.vert(C, n, ...uvC, c, fac, fac2);
    this.vert(A, n, ...uvA, c, fac, fac2);
    this.vert(C, n, ...uvC, c, fac, fac2);
    this.vert(D, n, ...uvD, c, fac, fac2);
  }

  /** Axis-aligned box (uv in metres). */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, c: THREE.Color, bottom = false) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    this.quad(V(cx + hx, cy - hy, cz + hz), V(0, 0, -1), UP, sz, sy, c, [cz, cy]);
    this.quad(V(cx - hx, cy - hy, cz - hz), V(0, 0, 1), UP, sz, sy, c, [cz, cy]);
    this.quad(V(cx - hx, cy - hy, cz + hz), V(1, 0, 0), UP, sx, sy, c, [cx, cy]);
    this.quad(V(cx + hx, cy - hy, cz - hz), V(-1, 0, 0), UP, sx, sy, c, [cx, cy]);
    this.quad(V(cx - hx, cy + hy, cz + hz), V(1, 0, 0), V(0, 0, -1), sx, sz, c, [cx, -cz]);
    if (bottom) this.quad(V(cx - hx, cy - hy, cz - hz), V(1, 0, 0), V(0, 0, 1), sx, sz, c, [cx, cz]);
  }

  /** Append any geometry (transformed) with a flat colour. */
  geom(g: THREE.BufferGeometry, m: THREE.Matrix4, c: THREE.Color) {
    const ng = (g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(m);
    const p = ng.getAttribute('position');
    const n = ng.getAttribute('normal');
    const uv = ng.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      this.nor.push(n.getX(i), n.getY(i), n.getZ(i));
      this.uv.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
      this.col.push(c.r, c.g, c.b);
      if (this.withFac) {
        this.fac.push(1, 1, 0, 0);
        this.fac2.push(0, 0, 0, 0);
      }
    }
    ng.dispose();
  }

  get empty() {
    return this.pos.length === 0;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.withFac) {
      g.setAttribute('aFac', new THREE.Float32BufferAttribute(this.fac, 4));
      g.setAttribute('aFac2', new THREE.Float32BufferAttribute(this.fac2, 4));
    }
    g.computeBoundingSphere();
    return g;
  }

  mesh(mat: THREE.Material, cast = false, receive = true): THREE.Mesh {
    const m = new THREE.Mesh(this.build(), mat);
    m.castShadow = cast;
    m.receiveShadow = receive;
    return m;
  }
}

/** Instanced-mesh helper collecting transforms (and optional colours). */
class Inst {
  mats: THREE.Matrix4[] = [];
  cols: THREE.Color[] = [];
  add(m: THREE.Matrix4, c?: THREE.Color) {
    this.mats.push(m.clone());
    if (c) this.cols.push(c.clone());
  }
  mesh(geo: THREE.BufferGeometry, mat: THREE.Material, cast = false): THREE.InstancedMesh | null {
    if (!this.mats.length) return null;
    const im = new THREE.InstancedMesh(geo, mat, this.mats.length);
    this.mats.forEach((m, i) => im.setMatrixAt(i, m));
    if (this.cols.length === this.mats.length) this.cols.forEach((c, i) => im.setColorAt(i, c));
    im.castShadow = cast;
    im.receiveShadow = true;
    im.computeBoundingSphere();
    return im;
  }
}

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpS = new THREE.Vector3();
const tmpP = new THREE.Vector3();
function trs(x: number, y: number, z: number, rotY = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  tmpQ.setFromAxisAngle(UP, rotY);
  return tmpM.compose(tmpP.set(x, y, z), tmpQ, tmpS.set(sx, sy, sz));
}
const col = (hex: number, k = 1) => new THREE.Color(hex).multiplyScalar(k);
/** fire-escape stair flight of unit length along +z (scaled per flight) */
const STAIR_GEO = mergeGeometries([
  new THREE.BoxGeometry(0.05, 0.12, 1).translate(-0.3, 0, 0),
  new THREE.BoxGeometry(0.05, 0.12, 1).translate(0.3, 0, 0),
  ...[-0.35, -0.2, -0.05, 0.1, 0.25, 0.4].map((z) => new THREE.BoxGeometry(0.6, 0.03, 0.06).translate(0, 0, z)),
]);

// ---------------------------------------------------------------------------------------
// Facade types
// ---------------------------------------------------------------------------------------
interface KindDef {
  bay: number;
  fh: number;
  gh: number;
  parapet: number;
  cornice: boolean;
  tints: number[][];
}
const KINDS: Record<FacadeKind, KindDef> = {
  0: { bay: 2.7, fh: 3.1, gh: 4.3, parapet: 1.0, cornice: true, tints: [[1, 1, 1], [0.86, 0.72, 0.62], [0.62, 0.58, 0.58], [1.05, 0.9, 0.78], [0.7, 0.55, 0.5]] },
  1: { bay: 3.3, fh: 3.7, gh: 5.0, parapet: 1.2, cornice: false, tints: [[0.95, 0.94, 0.9], [0.78, 0.77, 0.75], [0.98, 0.92, 0.82], [0.62, 0.64, 0.68]] },
  2: { bay: 3.1, fh: 3.05, gh: 4.3, parapet: 0.9, cornice: true, tints: [[1.0, 0.92, 0.78], [1.0, 0.78, 0.66], [0.74, 0.86, 0.84], [0.82, 0.82, 0.84], [0.95, 0.8, 0.52]] },
  3: { bay: 1.6, fh: 3.8, gh: 6.0, parapet: 1.6, cornice: false, tints: [[0.3, 0.45, 0.62], [0.3, 0.52, 0.5], [0.62, 0.5, 0.38], [0.45, 0.5, 0.56]] },
};

interface Tier {
  w: number;
  d: number;
  y0: number;
  y1: number;
}

interface BuildingSpec {
  x: number;
  z: number;
  baseY: number;
  kind: FacadeKind;
  tiers: Tier[];
  seed: number;
  tint: THREE.Color;
  /** street-facing per side: +z, +x, -z, -x */
  street: [boolean, boolean, boolean, boolean];
  shops: boolean;
  props: boolean;
  collide: boolean;
  /** override of ground-floor modes per side (e.g. garage shutters) */
  groundMode?: [number, number, number, number];
  crown?: boolean;
  /** per-building bay width / floor height (defaults: the kind's) */
  bayM?: number;
  fhM?: number;
}

export function buildCity(layout: CityLayout, world: RAPIER_NS.World, maxAnisotropy: number, assets: CityAssets = createFallbackAssets(maxAnisotropy)): CityBuildResult {
  const root = new THREE.Group();
  root.name = 'HarrowPoint';
  const M = assets.mats;
  const U = assets.uniforms;
  const staticBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number, rotY = 0) => {
    const d = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setCollisionGroups(STATIC_GROUPS).setFriction(0.8);
    if (rotY) d.setRotation({ x: 0, y: Math.sin(rotY / 2), z: 0, w: Math.cos(rotY / 2) });
    world.createCollider(d, staticBody);
  };
  const cylinder = (x: number, y: number, z: number, halfH: number, r: number) =>
    world.createCollider(RAPIER.ColliderDesc.cylinder(halfH, r).setTranslation(x, y, z).setCollisionGroups(STATIC_GROUPS), staticBody);

  // The original city consumed rng(99) in a fixed order and some of those values place
  // colliders (park trees, container stacks, skyline). `rand` replays exactly that order;
  // all new visual randomness comes from `vr` so physics stays identical.
  const rand = rng(99);
  const vr = rng(2024);

  const lampHeads: V3[] = [];
  const beacons: V3[] = [];
  const atlas = makeSignAtlas();

  // shared accumulators
  const facadeBufs = [new GeoBuf(true), new GeoBuf(true), new GeoBuf(true), new GeoBuf(true)];
  const trim = new GeoBuf(); // cornices, copings, bulkheads, market woodwork (concrete texture, vertex colour)
  const roofs = new GeoBuf();
  const glow = new GeoBuf(); // emissive: signs, LED strips (atlas)
  const awnings = new GeoBuf();
  const metal = new GeoBuf(); // dark painted steel
  const paving = new GeoBuf();
  const kerbs = new GeoBuf();
  const grass = new GeoBuf();
  const skyline = new GeoBuf();
  const groundGlow = new Inst(); // light spill decals (shops, market)
  const acUnits = new Inst();
  const tanks = new Inst();
  const antennas = new Inst();
  const white = new THREE.Color(1, 1, 1);

  const blockAt = (x: number, z: number): Block | undefined => layout.blocks.find((b) => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ);

  // ---------- Ground (wet asphalt everywhere; blocks sit on top) ----------
  const groundW = WORLD_MAX_X - WORLD_MIN_X + 200;
  const groundD = WORLD_MAX_Z - WORLD_MIN_Z + 200;
  {
    // visual ground reaches the horizon (fog hides the edge); the collider below keeps its old size
    const g = new THREE.PlaneGeometry(3000, 3000, 1, 1);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0, WORLD_MAX_Z - 1500); // south edge = quay line, water beyond
    const p = g.getAttribute('position');
    const uv = g.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i), -p.getZ(i));
    const ground = new THREE.Mesh(g, M.road);
    ground.receiveShadow = true;
    root.add(Object.assign(ground, { name: 'ground' }));
  }
  box(0, -0.5, (WORLD_MIN_Z + WORLD_MAX_Z) / 2, groundW / 2, 0.5, groundD / 2);

  // ---------- Blocks: paving + kerb stones (collider = original slab), parks ----------
  const parkTrees: { x: number; z: number }[] = [];
  const kerbC = new THREE.Color(1, 1, 1);
  for (const b of layout.blocks) {
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    if (b.kind === 'safehouse') continue;
    box(cx, CURB_HEIGHT / 2, cz, BLOCK / 2, CURB_HEIGHT / 2, BLOCK / 2);
    // paving top (uv = world metres so the slab pattern is continuous)
    const x0 = b.minX + KERB_W, z1 = b.maxZ - KERB_W;
    paving.quad(new THREE.Vector3(x0, CURB_HEIGHT, z1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), BLOCK - KERB_W * 2, BLOCK - KERB_W * 2, white, [x0, -z1]);
    // kerb ring
    kerbs.box(cx, CURB_HEIGHT / 2 + 0.005, b.minZ + KERB_W / 2, BLOCK, CURB_HEIGHT + 0.01, KERB_W, kerbC);
    kerbs.box(cx, CURB_HEIGHT / 2 + 0.005, b.maxZ - KERB_W / 2, BLOCK, CURB_HEIGHT + 0.01, KERB_W, kerbC);
    kerbs.box(b.minX + KERB_W / 2, CURB_HEIGHT / 2 + 0.005, cz, KERB_W, CURB_HEIGHT + 0.01, BLOCK - KERB_W * 2, kerbC);
    kerbs.box(b.maxX - KERB_W / 2, CURB_HEIGHT / 2 + 0.005, cz, KERB_W, CURB_HEIGHT + 0.01, BLOCK - KERB_W * 2, kerbC);
    if (b.kind === 'park') {
      const gx0 = b.minX + 5, gz1 = b.maxZ - 5;
      grass.quad(new THREE.Vector3(gx0, CURB_HEIGHT + 0.03, gz1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), BLOCK - 10, BLOCK - 10, white, [gx0, -gz1]);
      // low granite edging around the lawn
      const ec = new THREE.Color(0.8, 0.8, 0.78);
      kerbs.box(cx, CURB_HEIGHT + 0.08, b.minZ + 5, BLOCK - 10, 0.16, 0.2, ec);
      kerbs.box(cx, CURB_HEIGHT + 0.08, b.maxZ - 5, BLOCK - 10, 0.16, 0.2, ec);
      kerbs.box(b.minX + 5, CURB_HEIGHT + 0.08, cz, 0.2, 0.16, BLOCK - 10, ec);
      kerbs.box(b.maxX - 5, CURB_HEIGHT + 0.08, cz, 0.2, 0.16, BLOCK - 10, ec);
      for (let k = 0; k < 14; k++) parkTrees.push({ x: b.minX + 8 + rand() * (BLOCK - 16), z: b.minZ + 8 + rand() * (BLOCK - 16) });
    }
  }

  // Park trees (same positions + colliders as before; rand order preserved)
  const treeSpots: { x: number; y: number; z: number; s: number; r: number }[] = [];
  for (const p of parkTrees) {
    const s = 0.8 + rand() * 0.5;
    const r = rand() * 6;
    treeSpots.push({ x: p.x, y: CURB_HEIGHT, z: p.z, s, r });
    cylinder(p.x, CURB_HEIGHT + 1.5, p.z, 1.5, 0.3);
  }

  // ---------- Buildings ----------
  const streetSides = (b: Block | undefined, x: number, z: number, w: number, d: number): [boolean, boolean, boolean, boolean] => {
    if (!b) return [true, true, true, true];
    const lim = 8;
    return [b.maxZ - (z + d / 2) < lim, b.maxX - (x + w / 2) < lim, z - d / 2 - b.minZ < lim, x - w / 2 - b.minX < lim];
  };

  const addBuilding = (s: BuildingSpec) => {
    const K = KINDS[s.kind];
    const buf = facadeBufs[s.kind];
    const gh = K.gh;
    const FH = s.fhM ?? K.fh;
    const BAY = s.bayM ?? K.bay;
    const topTier = s.tiers[s.tiers.length - 1];
    s.tiers.forEach((t, ti) => {
      const isTop = ti === s.tiers.length - 1;
      const parapet = K.parapet;
      const yTopWall = t.y1 + parapet;
      const nFl = Math.max(0, Math.floor((t.y1 - s.baseY - gh - (isTop ? 0.3 : 0)) / FH + 0.001));
      const sides = [
        { n: new THREE.Vector3(0, 0, 1), u: new THREE.Vector3(1, 0, 0), o: new THREE.Vector3(s.x - t.w / 2, 0, s.z + t.d / 2), L: t.w },
        { n: new THREE.Vector3(1, 0, 0), u: new THREE.Vector3(0, 0, -1), o: new THREE.Vector3(s.x + t.w / 2, 0, s.z + t.d / 2), L: t.d },
        { n: new THREE.Vector3(0, 0, -1), u: new THREE.Vector3(-1, 0, 0), o: new THREE.Vector3(s.x + t.w / 2, 0, s.z - t.d / 2), L: t.w },
        { n: new THREE.Vector3(-1, 0, 0), u: new THREE.Vector3(0, 0, 1), o: new THREE.Vector3(s.x - t.w / 2, 0, s.z - t.d / 2), L: t.d },
      ];
      sides.forEach((sd, si) => {
        const bay = sd.L / Math.max(1, Math.round(sd.L / BAY));
        const variant = vr();
        const fac = [bay, FH, gh, s.seed];
        const fac2 = [nFl, 1, variant, s.crown && isTop ? 1 : 0];
        let yStart = t.y0;
        if (ti === 0) {
          const yG = s.baseY + gh;
          const street = s.street[si];
          const gm = s.groundMode?.[si];
          if (gm !== undefined) {
            const nU = Math.max(1, Math.round(sd.L / 6));
            const uw = sd.L / nU;
            for (let k = 0; k < nU; k++) {
              buf.quad(sd.o.clone().addScaledVector(sd.u, k * uw).setY(s.baseY), sd.u, UP, uw, gh, s.tint, [k * uw, 0], [uw, FH, gh, s.seed], [0, gm, variant, 0]);
            }
          } else if (street && s.shops) {
            const nShops = Math.max(1, Math.round(sd.L / 6.5));
            const sw = sd.L / nShops;
            for (let k = 0; k < nShops; k++) {
              const r = vr();
              let mode = r < 0.68 ? 2 : 3;
              if (s.kind === FACADE_GLASS || (s.kind === FACADE_CONCRETE && k === Math.floor(nShops / 2) && r < 0.8)) mode = 4;
              const o = sd.o.clone().addScaledVector(sd.u, k * sw).setY(s.baseY);
              buf.quad(o, sd.u, UP, sw, gh, s.tint, [k * sw, 0], [sw, FH, gh, s.seed], [0, mode, variant, 0]);
              if (s.kind !== FACADE_GLASS) shopDressing(o, sd.u, sd.n, sw, s.baseY, gh, mode);
              else if (k === Math.floor(nShops / 2)) {
                // lobby entrance canopy
                const c = o.clone().addScaledVector(sd.u, sw / 2).addScaledVector(sd.n, 1.2);
                metal.box(c.x, s.baseY + 4.0, c.z, Math.abs(sd.u.x) * (sw - 1) + Math.abs(sd.n.x) * 2.4 + 0.1, 0.25, Math.abs(sd.u.z) * (sw - 1) + Math.abs(sd.n.z) * 2.4 + 0.1, col(0x202326));
                const lg = c.clone();
                glow.quad(new THREE.Vector3(lg.x - (Math.abs(sd.u.x) * (sw - 1.4) + Math.abs(sd.n.x) * 2) / 2, s.baseY + 3.86, lg.z + (Math.abs(sd.u.z) * (sw - 1.4) + Math.abs(sd.n.z) * 2) / 2), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1),
                  Math.abs(sd.u.x) * (sw - 1.4) + Math.abs(sd.n.x) * 2, Math.abs(sd.u.z) * (sw - 1.4) + Math.abs(sd.n.z) * 2, col(0xfff0d8, 1.4), [0, 0], undefined, undefined, atlas.white);
                // flip to face down
                const n = glow.nor.length;
                for (let q = n - 18; q < n; q += 3) glow.nor[q + 1] = -1;
                groundGlow.add(trs(c.x + sd.n.x * 1.5, CURB_HEIGHT + 0.025, c.z + sd.n.z * 1.5, Math.atan2(sd.u.x, sd.u.z), 6, 1, 5));
              }
            }
          } else {
            buf.quad(sd.o.clone().setY(s.baseY), sd.u, UP, sd.L, gh, s.tint, [0, 0], fac, [0, 0, variant, 0]);
          }
          yStart = yG;
        }
        buf.quad(sd.o.clone().setY(yStart), sd.u, UP, sd.L, yTopWall - yStart, s.tint, [0, yStart - s.baseY], fac, fac2);
      });
      // roof + parapet inner faces + coping
      const rw = t.w - 0.5, rd = t.d - 0.5;
      roofs.quad(new THREE.Vector3(s.x - t.w / 2, t.y1, s.z + t.d / 2), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), t.w, t.d, white, [s.x - t.w / 2, -(s.z + t.d / 2)]);
      const pc = s.kind === FACADE_GLASS ? new THREE.Color(0.22, 0.23, 0.25) : s.tint.clone().multiplyScalar(0.85);
      const ph = parapet;
      trim.box(s.x, t.y1 + ph / 2, s.z + t.d / 2 - 0.15, rw + 0.3, ph, 0.25, pc);
      trim.box(s.x, t.y1 + ph / 2, s.z - t.d / 2 + 0.15, rw + 0.3, ph, 0.25, pc);
      trim.box(s.x + t.w / 2 - 0.15, t.y1 + ph / 2, s.z, 0.25, ph, rd, pc);
      trim.box(s.x - t.w / 2 + 0.15, t.y1 + ph / 2, s.z, 0.25, ph, rd, pc);
      const copC = s.kind === FACADE_GLASS ? new THREE.Color(0.3, 0.32, 0.35) : new THREE.Color(0.78, 0.76, 0.72);
      const out = K.cornice ? 0.38 : 0.06;
      const ch = K.cornice ? 0.45 : 0.14;
      trim.box(s.x, yTopWall + ch / 2 - 0.02, s.z + t.d / 2 - 0.15 + out / 2, t.w + out * 2, ch, 0.3 + out, copC);
      trim.box(s.x, yTopWall + ch / 2 - 0.02, s.z - t.d / 2 + 0.15 - out / 2, t.w + out * 2, ch, 0.3 + out, copC);
      trim.box(s.x + t.w / 2 - 0.15 + out / 2, yTopWall + ch / 2 - 0.02, s.z, 0.3 + out, ch, t.d, copC);
      trim.box(s.x - t.w / 2 + 0.15 - out / 2, yTopWall + ch / 2 - 0.02, s.z, 0.3 + out, ch, t.d, copC);
      if (ti === 0 && s.kind !== FACADE_GLASS && s.shops) {
        // belt course above the storefronts
        const by = s.baseY + gh + 0.12;
        const bo = 0.14;
        trim.box(s.x, by, s.z + t.d / 2 + bo / 2, t.w + bo * 2, 0.26, bo, copC);
        trim.box(s.x, by, s.z - t.d / 2 - bo / 2, t.w + bo * 2, 0.26, bo, copC);
        trim.box(s.x + t.w / 2 + bo / 2, by, s.z, bo, 0.26, t.d, copC);
        trim.box(s.x - t.w / 2 - bo / 2, by, s.z, bo, 0.26, t.d, copC);
      }
      if (s.kind === FACADE_GLASS && (isTop || s.crown)) {
        // LED crown line just under the coping
        const ly = yTopWall - 0.35;
        const lc = s.crown ? col(0x9fd8ff, 2.2) : col(0xbfdcff, 1.1);
        const e = 0.04;
        glow.quad(new THREE.Vector3(s.x - t.w / 2, ly, s.z + t.d / 2 + e), new THREE.Vector3(1, 0, 0), UP, t.w, 0.14, lc, [0, 0], undefined, undefined, atlas.white);
        glow.quad(new THREE.Vector3(s.x + t.w / 2 + e, ly, s.z + t.d / 2), new THREE.Vector3(0, 0, -1), UP, t.d, 0.14, lc, [0, 0], undefined, undefined, atlas.white);
        glow.quad(new THREE.Vector3(s.x + t.w / 2, ly, s.z - t.d / 2 - e), new THREE.Vector3(-1, 0, 0), UP, t.w, 0.14, lc, [0, 0], undefined, undefined, atlas.white);
        glow.quad(new THREE.Vector3(s.x - t.w / 2 - e, ly, s.z - t.d / 2), new THREE.Vector3(0, 0, 1), UP, t.d, 0.14, lc, [0, 0], undefined, undefined, atlas.white);
      }
      if (s.collide) box(s.x, (t.y0 + t.y1) / 2, s.z, t.w / 2, (t.y1 - t.y0) / 2, t.d / 2);
    });

    // ---- street-level relief and walk-up details on the lowest tier ----
    {
      const t0 = s.tiers[0];
      const nFl0 = Math.max(0, Math.floor((t0.y1 - s.baseY - gh - (s.tiers.length === 1 ? 0.3 : 0)) / FH + 0.001));
      const stone = s.kind === FACADE_GLASS ? new THREE.Color(0.16, 0.16, 0.17) : new THREE.Color(0.56, 0.54, 0.5);
      const iron = new THREE.Color(0.09, 0.09, 0.1);
      const sides = [
        { n: new THREE.Vector3(0, 0, 1), u: new THREE.Vector3(1, 0, 0), o: new THREE.Vector3(s.x - t0.w / 2, 0, s.z + t0.d / 2), L: t0.w },
        { n: new THREE.Vector3(1, 0, 0), u: new THREE.Vector3(0, 0, -1), o: new THREE.Vector3(s.x + t0.w / 2, 0, s.z + t0.d / 2), L: t0.d },
        { n: new THREE.Vector3(0, 0, -1), u: new THREE.Vector3(-1, 0, 0), o: new THREE.Vector3(s.x + t0.w / 2, 0, s.z - t0.d / 2), L: t0.w },
        { n: new THREE.Vector3(-1, 0, 0), u: new THREE.Vector3(0, 0, 1), o: new THREE.Vector3(s.x - t0.w / 2, 0, s.z - t0.d / 2), L: t0.d },
      ];
      type Side = (typeof sides)[number];
      // axis-aligned box in wall space: centre ua along the wall, nb out from it; a along, b out, h tall from y
      const wbox = (g: GeoBuf, sd: Side, ua: number, nb: number, y: number, a: number, b: number, h: number, c: THREE.Color) => {
        const cx = sd.o.x + sd.u.x * ua + sd.n.x * nb;
        const cz = sd.o.z + sd.u.z * ua + sd.n.z * nb;
        g.box(cx, y + h / 2, cz, Math.abs(sd.u.x) * a + Math.abs(sd.n.x) * b, h, Math.abs(sd.u.z) * a + Math.abs(sd.n.z) * b, c);
      };
      // stone plinth all round
      if (s.props || s.shops) for (const sd of sides) wbox(trim, sd, sd.L / 2, 0.04, s.baseY, sd.L + 0.16, 0.08, s.kind === FACADE_GLASS ? 0.35 : 0.55, stone);
      let escapeDone = false;
      sides.forEach((sd, si) => {
        if (!s.street[si]) return;
        // pilasters between storefronts give the ground floor real relief
        if (s.shops && s.kind !== FACADE_GLASS && !s.groundMode) {
          const nShops = Math.max(1, Math.round(sd.L / 6.5));
          const sw = sd.L / nShops;
          for (let k = 0; k <= nShops; k++) wbox(trim, sd, Math.min(sd.L - 0.2, Math.max(0.2, k * sw)), 0.07, s.baseY, 0.42, 0.14, gh - 0.02, stone);
        }
        const bay = sd.L / Math.max(1, Math.round(sd.L / BAY));
        const nb = Math.round(sd.L / bay);
        // fire escape: one per brick walk-up, on its longest street face
        if (s.kind === FACADE_BRICK && !escapeDone && nb >= 4 && nFl0 >= 2 && sd.L >= Math.max(t0.w, t0.d) - 0.01) {
          escapeDone = true;
          const j = Math.floor(nb / 2) - 1;
          const u0 = j * bay;
          const uw = 2 * bay;
          const out = 1.25;
          for (let f = 0; f < nFl0; f++) {
            const y = s.baseY + gh + f * FH + 0.62;
            wbox(metal, sd, u0 + uw / 2, out / 2 + 0.02, y, uw, out, 0.06, iron); // grating
            wbox(metal, sd, u0 + uw / 2, out, y + 0.96, uw, 0.05, 0.05, iron); // top rail
            wbox(metal, sd, u0 + uw / 2, out, y + 0.5, uw, 0.04, 0.04, iron); // mid rail
            for (const ua of [u0, u0 + uw / 2, u0 + uw]) wbox(metal, sd, ua, out, y, 0.05, 0.05, 1.0, iron); // posts
            for (const ua of [u0, u0 + uw]) wbox(metal, sd, ua, out / 2, y + 0.96, 0.04, out, 0.04, iron); // end rails
            if (f + 1 < nFl0) {
              // stair flight up to the next landing, alternating direction
              const a0 = f % 2 === 0 ? u0 + 0.5 : u0 + uw - 0.5;
              const a1 = f % 2 === 0 ? u0 + uw - 0.6 : u0 + 0.6;
              const A = sd.o.clone().addScaledVector(sd.u, a0).addScaledVector(sd.n, out - 0.4).setY(y + 0.06);
              const B = sd.o.clone().addScaledVector(sd.u, a1).addScaledVector(sd.n, out - 0.4).setY(y + FH);
              const len = A.distanceTo(B);
              const m = new THREE.Matrix4().lookAt(A, B, UP).setPosition(A.clone().add(B).multiplyScalar(0.5));
              metal.geom(STAIR_GEO, m.multiply(new THREE.Matrix4().makeScale(1, 1, len)), iron);
            }
          }
          // drop ladder below the first landing
          wbox(metal, sd, u0 + 0.6, out - 0.3, s.baseY + gh - 1.4, 0.45, 0.05, 2.0, iron);
        }
        // stacked balconies on residential plaster blocks (whole columns, like the real thing)
        if (s.kind === FACADE_PLASTER && nFl0 >= 3) {
          const slab = s.tint.clone().multiplyScalar(0.92);
          for (let k = 0; k < nb; k++) {
            if (vr() > 0.38) continue;
            const ua = (k + 0.5) * bay;
            const bw = Math.min(bay * 0.82, 2.6);
            const dep = 1.05;
            for (let f = 1; f < nFl0; f++) {
              const y = s.baseY + gh + f * FH;
              wbox(trim, sd, ua, dep / 2, y - 0.16, bw, dep, 0.16, slab); // slab
              wbox(trim, sd, ua, dep - 0.04, y, bw, 0.08, 0.95, slab); // front parapet
              wbox(metal, sd, ua, dep - 0.02, y + 0.95, bw, 0.06, 0.05, iron); // handrail
              for (const e of [-1, 1]) wbox(trim, sd, ua + (e * (bw - 0.08)) / 2, dep / 2, y, 0.08, dep, 0.95, slab); // side cheeks
            }
          }
        }
      });
    }

    // rooftop plant
    const t = topTier;
    const hRel = t.y1 - s.baseY;
    if (s.props) {
      const mx = t.w / 2 - 2, mz = t.d / 2 - 2;
      if (mx > 1 && mz > 1) {
        if (hRel > 14) {
          const bx = s.x + (vr() - 0.5) * mx, bz = s.z + (vr() - 0.5) * mz;
          trim.box(bx, t.y1 + 1.5, bz, 3.2, 3.0, 4.0, s.kind === FACADE_BRICK ? s.tint.clone().multiplyScalar(0.8) : new THREE.Color(0.7, 0.7, 0.68));
        }
        const nAc = Math.min(7, Math.floor((t.w * t.d) / 140) + 1);
        for (let k = 0; k < nAc; k++) acUnits.add(trs(s.x + (vr() * 2 - 1) * mx, t.y1, s.z + (vr() * 2 - 1) * mz, vr() < 0.5 ? 0 : Math.PI / 2, 0.8 + vr() * 0.6, 0.8 + vr() * 0.4, 0.8 + vr() * 0.6));
        if ((s.kind === FACADE_BRICK || s.kind === FACADE_PLASTER) && vr() < 0.65) tanks.add(trs(s.x + (vr() * 2 - 1) * mx * 0.7, t.y1, s.z + (vr() * 2 - 1) * mz * 0.7, vr() * 6, 1, 0.9 + vr() * 0.3, 1));
        if (hRel > 50) {
          // mechanical penthouse / crown block on towers
          const pc = s.kind === FACADE_GLASS ? new THREE.Color(0.2, 0.22, 0.25) : s.tint.clone().multiplyScalar(0.75);
          trim.box(s.x, t.y1 + 2.6, s.z, t.w * 0.5, 5.2, t.d * 0.5, pc);
          trim.box(s.x, t.y1 + 5.3, s.z, t.w * 0.5 + 0.4, 0.25, t.d * 0.5 + 0.4, new THREE.Color(0.3, 0.3, 0.32));
        }
        if (hRel > 40) {
          const n = 1 + Math.floor(vr() * 2);
          for (let k = 0; k < n; k++) {
            const ax = s.x + (vr() * 2 - 1) * mx * 0.5, az = s.z + (vr() * 2 - 1) * mz * 0.5;
            const ah = 6 + vr() * 8;
            antennas.add(trs(ax, t.y1, az, 0, 1, ah, 1));
            if (k === 0 && hRel > 45) beacons.push({ x: ax, y: t.y1 + ah + 0.2, z: az });
          }
        }
      }
    }
  };

  // Storefront dressing: sign, awning, light spill on the pavement
  const AWNING_COLS = [0x8c1d1d, 0x1d4d8c, 0x1d6b3e, 0x8c5a1d, 0x2a2a2a, 0x6b1d5e, 0xa88a2a];
  function shopDressing(o: THREE.Vector3, u: THREE.Vector3, n: THREE.Vector3, sw: number, baseY: number, gh: number, mode: number) {
    const open = mode === 2;
    const centre = o.clone().addScaledVector(u, sw / 2);
    if (open || vr() < 0.35) {
      const signW = Math.min(sw - 1.0, 3.6);
      const signH = signW / 4;
      const slot = atlas.slots[Math.floor(vr() * SHOP_NAMES.length)];
      const so = centre.clone().addScaledVector(u, -signW / 2).addScaledVector(n, 0.08).setY(baseY + gh - 0.58 - signH / 2);
      glow.quad(so, u, UP, signW, signH, open ? col(0xffffff, 1.15) : col(0xffffff, 0.7), [0, 0], undefined, undefined, slot);
    }
    if (open && vr() < 0.45) {
      // fabric awning: sloped canopy + valance
      const depth = 1.4;
      const drop = 0.55;
      const c = col(AWNING_COLS[Math.floor(vr() * AWNING_COLS.length)]);
      const yTop = baseY + gh - 1.12;
      const a0 = o.clone().addScaledVector(u, 0.25).setY(yTop);
      const slope = n.clone().multiplyScalar(depth).add(new THREE.Vector3(0, -drop, 0));
      const sl = slope.length();
      awnings.quad(a0, u, slope.clone().normalize(), sw - 0.5, sl, c, [0, 0], undefined, undefined, undefined, 0.5);
      const v0 = a0.clone().add(slope);
      awnings.quad(v0.clone().add(new THREE.Vector3(0, -0.28, 0)), u, UP, sw - 0.5, 0.28, c, [0, 0], undefined, undefined, undefined, 0.5);
    }
    if (open) groundGlow.add(trs(centre.x + n.x * 2.4, CURB_HEIGHT + 0.02, centre.z + n.z * 2.4, Math.atan2(u.x, u.z), 5.2, 1, sw * 0.95));
  }

  const kindForLot = (h: number, style: number): FacadeKind => {
    if (h > 62) return style % 2 === 0 ? FACADE_GLASS : FACADE_CONCRETE;
    if (h > 34) return ([FACADE_CONCRETE, FACADE_PLASTER, FACADE_GLASS, FACADE_CONCRETE] as FacadeKind[])[style];
    return ([FACADE_BRICK, FACADE_PLASTER, FACADE_BRICK, FACADE_CONCRETE] as FacadeKind[])[style];
  };
  const tintFor = (kind: FacadeKind) => {
    const t = KINDS[kind].tints[Math.floor(vr() * KINDS[kind].tints.length)];
    const k = 0.92 + vr() * 0.16;
    return new THREE.Color(t[0] * k, t[1] * k, t[2] * k);
  };
  const tiersFor = (kind: FacadeKind, _x: number, _z: number, w: number, d: number, h: number, baseY: number, fh = KINDS[kind].fh): Tier[] => {
    const K = { ...KINDS[kind], fh };
    if (h > 50 && Math.min(w, d) > 18 && kind !== FACADE_BRICK) {
      const floors = Math.round((h * 0.62 - K.gh) / K.fh);
      const h1 = K.gh + floors * K.fh;
      const inset = 2.6;
      return [
        { w, d, y0: baseY, y1: baseY + h1 },
        { w: w - inset * 2, d: d - inset * 2, y0: baseY + h1, y1: baseY + h },
      ];
    }
    return [{ w, d, y0: baseY, y1: baseY + h }];
  };

  // Crane Tower replaces the lots of block (col 2, row 1)
  const craneBlock = layout.blocks.find((b) => b.col === 2 && b.row === 1)!;
  const inCrane = (x: number, z: number) => x > craneBlock.minX && x < craneBlock.maxX && z > craneBlock.minZ && z < craneBlock.maxZ;

  layout.lots.forEach((lot, i) => {
    rand();
    rand();
    rand(); // original per-building consumption (uv offsets + tint)
    if (inCrane(lot.x, lot.z)) return;
    const kind = kindForLot(lot.h, lot.style);
    const b = blockAt(lot.x, lot.z);
    const bayM = KINDS[kind].bay * (0.9 + vr() * 0.24);
    const fhM = KINDS[kind].fh * (0.94 + vr() * 0.12);
    addBuilding({
      x: lot.x, z: lot.z, baseY: CURB_HEIGHT, kind, seed: (i * 0.618) % 1, tint: tintFor(kind), bayM, fhM,
      tiers: tiersFor(kind, lot.x, lot.z, lot.w, lot.d, lot.h, CURB_HEIGHT, fhM),
      street: streetSides(b, lot.x, lot.z, lot.w, lot.d), shops: true, props: true, collide: true,
    });
  });

  // ---------- Crane Tower (landmark) ----------
  {
    const b = craneBlock;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const base = CURB_HEIGHT;
    const K = KINDS[FACADE_GLASS];
    const h0 = K.gh + 29 * K.fh; // ~116 m
    const h1 = h0 + 7 * K.fh;
    const h2 = h1 + 3 * K.fh;
    addBuilding({
      x: cx, z: cz, baseY: base, kind: FACADE_GLASS, seed: 0.77, tint: new THREE.Color(0.32, 0.46, 0.64),
      tiers: [
        { w: 38, d: 38, y0: base, y1: base + h0 },
        { w: 31, d: 31, y0: base + h0, y1: base + h1 },
        { w: 24, d: 24, y0: base + h1, y1: base + h2 },
      ],
      street: [true, true, true, true], shops: true, props: false, collide: true, crown: true,
    });
    // vertical LED fins on the crown tier + "CRANE" lettering on all four faces
    const top = base + h2 + K.parapet;
    const finC = col(0x8fd0ff, 2.4);
    for (let side = 0; side < 4; side++) {
      const ang = (side * Math.PI) / 2;
      const n = new THREE.Vector3(Math.sin(ang), 0, Math.cos(ang));
      const u = new THREE.Vector3().crossVectors(UP, n);
      for (let k = -5; k <= 5; k++) {
        const p = new THREE.Vector3(cx, base + h1, cz).addScaledVector(n, 12.06).addScaledVector(u, k * 2.2 - 0.06);
        glow.quad(p, u, UP, 0.35, top - (base + h1) - 0.2, finC, [0, 0], undefined, undefined, atlas.white);
      }
    }
    const signTex = makeLandmarkSignTexture('CRANE', '#ffb347');
    const signMat = new THREE.MeshBasicMaterial({ map: signTex, transparent: true, depthWrite: false, color: new THREE.Color(2.2, 2.2, 2.2) });
    for (let side = 0; side < 4; side++) {
      const ang = (side * Math.PI) / 2;
      const sgn = new THREE.Mesh(new THREE.PlaneGeometry(29, 7.2), signMat);
      sgn.position.set(cx + Math.sin(ang) * 15.7, base + h0 + 3.6 * K.fh, cz + Math.cos(ang) * 15.7);
      sgn.rotation.y = ang;
      root.add(sgn);
    }
    // spire with beacon
    const spire = new THREE.CylinderGeometry(0.15, 0.6, 24, 8);
    metal.geom(spire, trs(cx, top + 12, cz), col(0x9aa0a8));
    beacons.push({ x: cx, y: top + 24.3, z: cz });
    // plaza: planters with trees at the corners (with colliders), light spill around the lobby
    for (const [dx, dz] of [[-24, -24], [24, -24], [-24, 24], [24, 24]]) {
      trim.box(cx + dx, base + 0.35, cz + dz, 4, 0.7, 4, new THREE.Color(0.55, 0.55, 0.55));
      box(cx + dx, base + 0.35, cz + dz, 2, 0.35, 2);
      treeSpots.push({ x: cx + dx, y: base + 0.7, z: cz + dz, s: 0.9, r: vr() * 6 });
      cylinder(cx + dx, base + 2.2, cz + dz, 1.5, 0.3);
    }
  }

  // ---------- The Cellar (safehouse) ----------
  const sb = layout.blocks[0];
  rand();
  rand();
  rand();
  addBuilding({
    x: sb.minX + 17, z: sb.minZ + 32, baseY: 0, kind: FACADE_BRICK, seed: 0.31, tint: new THREE.Color(0.62, 0.5, 0.46),
    tiers: [{ w: 26, d: 56, y0: 0, y1: 9 }], street: [false, false, false, false], shops: false, props: true, collide: true,
    groundMode: [0, 3, 0, 0],
  });
  {
    // forecourt concrete
    const fx0 = sb.minX + 30, fz1 = sb.maxZ;
    const g = new GeoBuf();
    g.quad(new THREE.Vector3(fx0, 0.012, fz1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), sb.maxX - fx0, BLOCK, white, [fx0, -fz1]);
    root.add(g.mesh(M.dock));
  }
  const wallC = new THREE.Color(0.5, 0.48, 0.46);
  const wall = (x: number, z: number, w: number, d: number, h = 1.4) => {
    trim.box(x, h / 2, z, w, h, d, wallC);
    box(x, h / 2, z, w / 2, h / 2, d / 2);
  };
  wall((sb.minX + sb.maxX) / 2, sb.minZ + 0.3, BLOCK, 0.6);
  wall((sb.minX + sb.maxX) / 2, sb.maxZ - 0.3, BLOCK, 0.6);
  wall(sb.minX + 0.3, (sb.minZ + sb.maxZ) / 2, 0.6, BLOCK);
  const gx = sb.minX + 43;
  const gz = sb.minZ + 48;
  metal.box(gx, 4.6, gz, 18, 0.4, 20, col(0x34373b));
  glow.quad(new THREE.Vector3(gx - 7, 4.39, gz - 8), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), 14, 0.3, col(0xfff2dd, 1.5), [0, 0], undefined, undefined, atlas.white);
  glow.quad(new THREE.Vector3(gx - 7, 4.39, gz + 7.7), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), 14, 0.3, col(0xfff2dd, 1.5), [0, 0], undefined, undefined, atlas.white);
  for (const [px, pz] of [[-8.5, -9.5], [8.5, -9.5], [-8.5, 9.5], [8.5, 9.5]]) {
    metal.box(gx + px, 2.3, gz + pz, 0.4, 4.6, 0.4, col(0x34373b));
    box(gx + px, 2.3, gz + pz, 0.2, 2.3, 0.2);
  }
  groundGlow.add(trs(gx, 0.03, gz, 0, 16, 1, 18));
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 2),
    new THREE.MeshBasicMaterial({ map: makeSignTexture('THE CELLAR', '#ff4fd8'), transparent: true, depthWrite: false }),
  );
  sign.position.set(sb.minX + 30.2, 6.5, sb.minZ + 26);
  sign.rotation.y = Math.PI / 2;
  root.add(sign);

  // ---------- The Night Market (former parking block) ----------
  const marketLights: V3[] = [];
  buildNightMarket();
  function buildNightMarket() {
    const b = layout.blocks.find((bb) => bb.kind === 'parking');
    if (!b) return;
    const cz = (b.minZ + b.maxZ) / 2;
    const y0 = CURB_HEIGHT;
    // warm-tinted market floor (painted asphalt) inside the sidewalk ring
    {
      const g = new GeoBuf();
      const x0 = b.minX + 4, z1 = b.maxZ - 4;
      g.quad(new THREE.Vector3(x0, y0 + 0.02, z1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), BLOCK - 8, BLOCK - 8, new THREE.Color(0.85, 0.78, 0.72), [x0, -z1]);
      const m = g.mesh(M.dock);
      root.add(m);
    }
    const STALL_COLS = [0xb03a2e, 0x2e6fb0, 0x2e9b5b, 0xd08a1e, 0x7a3fa0, 0xc0c0b8, 0x1f8a8a];
    const FOOD = SHOP_NAMES.map((n, i) => ({ n, i })).filter((s) => ['NOODLE HOUSE', 'DUMPLINGS', 'PIZZA SLICE', 'TACOS', 'SUSHI', 'PHO 88', 'BAKERY', 'CAFE 9', 'COCKTAILS', 'DINER', 'FLOWERS', 'RECORDS'].includes(s.n));
    const stall = (x: number, z: number, face: 1 | -1) => {
      // face: +1 = opens toward +z, -1 toward -z
      const w = 3.4, d = 2.4, hBack = 2.75, hFront = 2.45;
      const front = z + face * (d / 2);
      const back = z - face * (d / 2);
      const pc = col(0x2c2f33);
      for (const sx of [-1, 1]) {
        metal.box(x + sx * (w / 2 - 0.05), hFront / 2 + y0, front - face * 0.05, 0.08, hFront, 0.08, pc);
        metal.box(x + sx * (w / 2 - 0.05), hBack / 2 + y0, back + face * 0.05, 0.08, hBack, 0.08, pc);
      }
      const c = col(STALL_COLS[Math.floor(vr() * STALL_COLS.length)]);
      // back + side panels
      trim.box(x, y0 + 1.2, back + face * 0.04, w, 2.4, 0.06, c.clone().multiplyScalar(0.7));
      trim.box(x - w / 2 + 0.03, y0 + 0.55, z, 0.06, 1.1, d, c.clone().multiplyScalar(0.6));
      trim.box(x + w / 2 - 0.03, y0 + 0.55, z, 0.06, 1.1, d, c.clone().multiplyScalar(0.6));
      // counter (timber) with a lit menu board above the back panel
      trim.box(x, y0 + 0.5, front - face * 0.35, w - 0.1, 1.0, 0.6, col(0x6b4a2f));
      trim.box(x, y0 + 1.03, front - face * 0.35, w + 0.05, 0.06, 0.75, col(0x8a6440));
      // canopy (striped fabric) sloping to the front + valance
      const a0 = new THREE.Vector3(x - w / 2 - 0.1, y0 + hBack, back);
      const slope = new THREE.Vector3(0, hFront - hBack - 0.2, (front - back) + face * 0.7);
      const sl = slope.length();
      const uDir = new THREE.Vector3(face, 0, 0);
      if (face === 1) awnings.quad(a0, uDir, slope.clone().normalize(), w + 0.2, sl, c, [0, 0], undefined, undefined, undefined, 0.5);
      else awnings.quad(a0.clone().setX(x + w / 2 + 0.1), uDir, slope.clone().normalize(), w + 0.2, sl, c, [0, 0], undefined, undefined, undefined, 0.5);
      const ve = a0.clone().add(slope);
      awnings.quad(new THREE.Vector3(face === 1 ? x - w / 2 - 0.1 : x + w / 2 + 0.1, ve.y - 0.3, ve.z), uDir, UP, w + 0.2, 0.3, c, [0, 0], undefined, undefined, undefined, 0.5);
      // sign board on the canopy front + warm light strip under the canopy
      const food = FOOD[Math.floor(vr() * FOOD.length)] ?? { i: 0 };
      const slot = atlas.slots[food.i];
      const sy = ve.y + 0.05;
      glow.quad(new THREE.Vector3(x - face * 1.3, sy, ve.z + face * 0.02), uDir, UP, 2.6, 0.65, col(0xffffff, 1.0), [0, 0], undefined, undefined, slot);
      const lightStrip = new THREE.Vector3(x - face * (w / 2 - 0.3), y0 + hFront - 0.15, front - face * 0.2);
      glow.quad(lightStrip, uDir, new THREE.Vector3(0, 0, -face), w - 0.6, 0.12, col(0xffd9a0, 2.2), [0, 0], undefined, undefined, atlas.white);
      const ln = glow.nor.length;
      for (let q = ln - 18; q < ln; q += 3) glow.nor[q + 1] = -1;
      groundGlow.add(trs(x, y0 + 0.02, front + face * 1.2, 0, 5, 1, 4));
      // collider: whole stall footprint
      box(x, y0 + hBack / 2, z, w / 2, hBack / 2, d / 2);
    };
    const xs: number[] = [];
    for (let x = b.minX + 6.5; x <= b.maxX - 6.5; x += 4.1) xs.push(x);
    const rowN = b.minZ + 6.5; // faces +z
    const rowNi = cz - 11.2; // faces -z
    const rowSi = cz + 11.2; // faces +z
    const rowS = b.maxZ - 6.5; // faces -z
    for (const x of xs) {
      stall(x, rowN, 1);
      stall(x, rowNi, -1);
      stall(x, rowSi, 1);
      stall(x, rowS, -1);
      // stalls lining the central drive lane, opening onto it (fronts stay outside |z - cz| < 7)
      stall(x, cz - 8.7, 1);
      stall(x, cz + 8.7, -1);
    }
    // string-light poles along the aisles (outside the drive lane), festoon strings across aisles
    const bulbs = new Inst();
    const wire: number[] = [];
    const poleH = 5.2;
    const aisles: [number, number][] = [
      [rowN + 1.4, rowNi - 1.4],
      [rowSi + 1.4, rowS - 1.4],
    ];
    const poleXs = xs.filter((_, i) => i % 2 === 0).map((x) => x + 2.05);
    for (const [za, zb] of aisles) {
      for (const px of poleXs) {
        for (const pz of [za, zb]) {
          metal.box(px, y0 + poleH / 2, pz, 0.1, poleH, 0.1, col(0x2a2c30));
          cylinder(px, y0 + poleH / 2, pz, poleH / 2, 0.08);
        }
      }
      // zig-zag strings between opposite poles
      for (let i = 0; i < poleXs.length; i++) {
        const segs: [THREE.Vector3, THREE.Vector3][] = [
          [new THREE.Vector3(poleXs[i], y0 + poleH - 0.1, za), new THREE.Vector3(poleXs[i], y0 + poleH - 0.1, zb)],
        ];
        if (i + 1 < poleXs.length) segs.push([new THREE.Vector3(poleXs[i], y0 + poleH - 0.1, za), new THREE.Vector3(poleXs[i + 1], y0 + poleH - 0.1, zb)]);
        for (const [a, c] of segs) {
          const len = a.distanceTo(c);
          const nb = Math.floor(len / 0.55);
          let prev = a.clone();
          for (let k = 1; k <= nb; k++) {
            const t = k / nb;
            const p = a.clone().lerp(c, t);
            p.y -= Math.sin(t * Math.PI) * 0.9;
            wire.push(prev.x, prev.y, prev.z, p.x, p.y, p.z);
            prev = p;
            if (k < nb) bulbs.add(trs(p.x, p.y - 0.08, p.z));
          }
        }
      }
    }
    // festoons across the central lane (poles just outside the lane, between stalls)
    {
      const lanePoles = poleXs.filter((x) => x < b.minX + 32);
      for (const px of lanePoles) {
        for (const pz of [cz - 7.75, cz + 7.75]) {
          metal.box(px, y0 + poleH / 2, pz, 0.1, poleH, 0.1, col(0x2a2c30));
          cylinder(px, y0 + poleH / 2, pz, poleH / 2, 0.08);
        }
      }
      for (let i = 0; i < lanePoles.length; i++) {
        const ends: [number, number][] = [[lanePoles[i], lanePoles[i]]];
        if (i + 1 < lanePoles.length) ends.push([lanePoles[i], lanePoles[i + 1]]);
        for (const [xa, xb] of ends) {
          const a = new THREE.Vector3(xa, y0 + poleH - 0.1, cz - 7.75);
          const c = new THREE.Vector3(xb, y0 + poleH - 0.1, cz + 7.75);
          const nb = Math.floor(a.distanceTo(c) / 0.55);
          let prev = a.clone();
          for (let k = 1; k <= nb; k++) {
            const t = k / nb;
            const p = a.clone().lerp(c, t);
            p.y -= Math.sin(t * Math.PI) * 0.9;
            wire.push(prev.x, prev.y, prev.z, p.x, p.y, p.z);
            prev = p;
            if (k < nb) bulbs.add(trs(p.x, p.y - 0.08, p.z));
          }
        }
      }
      groundGlow.add(trs(b.minX + 17, y0 + 0.02, cz, 0, 30, 1, 15));
    }
    // central seating area east of the drive lane, plus a covered bar counter
    const tables = new Inst();
    for (let x = b.minX + 36; x <= b.maxX - 8; x += 4.2) {
      for (const dz of [-3.6, 0, 3.6]) {
        const tz = cz + dz + (vr() - 0.5) * 0.4;
        tables.add(trs(x + (vr() - 0.5) * 0.5, y0, tz, vr() < 0.5 ? 0 : Math.PI / 2));
        box(x, y0 + 0.4, tz, 0.95, 0.4, 0.95);
      }
    }
    // festoons over the seating area (same lane-safe poles at the corners)
    {
      const sx0 = b.minX + 34, sx1 = b.maxX - 5;
      for (const pz of [cz - 6.5, cz + 6.5]) {
        for (const px of [sx0, sx1]) {
          metal.box(px, y0 + poleH / 2, pz, 0.1, poleH, 0.1, col(0x2a2c30));
          cylinder(px, y0 + poleH / 2, pz, poleH / 2, 0.08);
        }
      }
      for (let k = 0; k <= 6; k++) {
        const x = sx0 + ((sx1 - sx0) * k) / 6;
        const a = new THREE.Vector3(x, y0 + poleH - 0.1, cz - 6.5), c = new THREE.Vector3(x, y0 + poleH - 0.1, cz + 6.5);
        let prev = a.clone();
        const nb = 22;
        for (let i = 1; i <= nb; i++) {
          const t = i / nb;
          const p = a.clone().lerp(c, t);
          p.y -= Math.sin(t * Math.PI) * 0.7;
          wire.push(prev.x, prev.y, prev.z, p.x, p.y, p.z);
          prev = p;
          if (i < nb) bulbs.add(trs(p.x, p.y - 0.08, p.z));
        }
      }
      groundGlow.add(trs((sx0 + sx1) / 2, y0 + 0.02, cz, 0, sx1 - sx0 + 6, 1, 16));
    }
    const bulbMesh = bulbs.mesh(new THREE.SphereGeometry(0.065, 6, 4), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.05, 0.55) }));
    if (bulbMesh) root.add(Object.assign(bulbMesh, { name: 'market-bulbs' }));
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wire, 3));
    root.add(new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x141414 })));
    // table + 2 benches
    const tg = mergeGeometries([
      new THREE.BoxGeometry(1.4, 0.06, 0.8).translate(0, 0.76, 0),
      new THREE.BoxGeometry(0.08, 0.74, 0.08).translate(0, 0.37, 0),
      new THREE.BoxGeometry(0.7, 0.04, 0.6).translate(0, 0.02, 0),
      new THREE.BoxGeometry(1.4, 0.05, 0.3).translate(0, 0.45, 0.65),
      new THREE.BoxGeometry(1.4, 0.05, 0.3).translate(0, 0.45, -0.65),
      new THREE.BoxGeometry(1.2, 0.43, 0.06).translate(0, 0.21, 0.65),
      new THREE.BoxGeometry(1.2, 0.43, 0.06).translate(0, 0.21, -0.65),
    ]);
    const tm = tables.mesh(tg, new THREE.MeshStandardMaterial({ color: 0x7a5434, roughness: 0.7 }));
    if (tm) root.add(Object.assign(tm, { name: 'market-tables' }));
    // entrance arch over the drive lane (posts outside |z - cz| < 7)
    const ax = b.minX + 1.2;
    for (const dz of [-8.6, 8.6]) {
      metal.box(ax, y0 + 2.9, cz + dz, 0.35, 5.8, 0.35, col(0x8a1c1c));
      box(ax, y0 + 2.9, cz + dz, 0.18, 2.9, 0.18);
    }
    metal.box(ax, y0 + 5.95, cz, 0.5, 0.5, 18.2, col(0x8a1c1c));
    const archTex = makeSignTexture('NIGHT MARKET', '#ffcf5a');
    const archMat = new THREE.MeshBasicMaterial({ map: archTex, transparent: true, depthWrite: false, side: THREE.DoubleSide, color: new THREE.Color(1.4, 1.4, 1.4) });
    const arch = new THREE.Mesh(new THREE.PlaneGeometry(10, 2.5), archMat);
    arch.position.set(ax - 0.3, y0 + 7.3, cz);
    arch.rotation.y = -Math.PI / 2;
    root.add(arch);
    // let the dynamic lamp pool light the market when the player is close
    marketLights.push({ x: b.minX + 20, y: 4.2, z: rowN + 6 }, { x: b.minX + 44, y: 4.2, z: rowN + 6 }, { x: b.minX + 20, y: 4.2, z: rowSi + 6 }, { x: b.minX + 44, y: 4.2, z: rowSi + 6 }, { x: b.minX + 46, y: 4.2, z: cz });
  }

  // ---------- Docks (Ironmouth) ----------
  const dockZ0 = HALF_SPAN + ROAD_WIDTH / 2;
  const dockZ1 = HALF_SPAN + DOCK_DEPTH;
  {
    const g = new GeoBuf();
    g.quad(new THREE.Vector3(WORLD_MIN_X, 0.01, dockZ1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), WORLD_MAX_X - WORLD_MIN_X, dockZ1 - dockZ0, white, [WORLD_MIN_X, -dockZ1]);
    root.add(g.mesh(M.dock));
    // quay edge capstone with yellow safety line
    kerbs.box(0, 0.04, dockZ1 - 0.4, WORLD_MAX_X - WORLD_MIN_X, 0.08, 0.8, new THREE.Color(0.75, 0.74, 0.7));
  }
  const containerSpots: { x: number; y: number; z: number; r: number; c: number }[] = [];
  const containerColors = [0x8c2f24, 0x1f4f7a, 0x2f6b3a, 0xa8742a, 0x5b5f66];
  for (let row = 0; row < 2; row++) {
    for (let k = -9; k <= 9; k++) {
      const x = k * 14 + (row ? 7 : 0);
      if (Math.abs(x - roadCoord(4)) < 18) continue; // Pier 9 approach
      const z = dockZ0 + 14 + row * 18;
      const stack = 1 + Math.floor(rand() * 3);
      for (let s = 0; s < stack; s++) containerSpots.push({ x, y: 1.3 + s * 2.6, z, r: Math.PI / 2, c: containerColors[Math.floor(rand() * containerColors.length)] });
      box(x, (stack * 2.6) / 2, z, 6, (stack * 2.6) / 2, 1.25);
    }
  }
  {
    const cg = new THREE.BoxGeometry(2.44, 2.59, 12.0);
    const uv = cg.getAttribute('uv') as THREE.BufferAttribute;
    // metres per face: +x/-x (d,h), +y/-y (w,d), +z/-z (w,h)
    const dims: [number, number][] = [[12, 2.59], [12, 2.59], [2.44, 12], [2.44, 12], [2.44, 2.59], [2.44, 2.59]];
    for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      uv.setXY(i, uv.getX(i) * dims[f][0], uv.getY(i) * dims[f][1]);
    }
    const tint = [0x9c3a2a, 0x23517e, 0x2f6e44, 0xb8782a, 0x6a6e74, 0xd9d6cc, 0x7a2430];
    const ci = new Inst();
    containerSpots.forEach((s) => {
      const c = vr() < 0.25 ? tint[Math.floor(vr() * tint.length)] : s.c;
      ci.add(trs(s.x, s.y, s.z, s.r), col(c, 0.9 + vr() * 0.2));
    });
    const cm = ci.mesh(cg, M.container, true);
    if (cm) root.add(Object.assign(cm, { name: 'containers' }));
  }
  // gantry crane over Pier 9: lattice legs, braced portal, trussed boom, lit cab
  {
    const px9 = layout.locations.pier9.x;
    const pz9 = layout.locations.pier9.z;
    const cg: THREE.BufferGeometry[] = [];
    const beam = (a: THREE.Vector3, b: THREE.Vector3, t: number) => {
      const len = a.distanceTo(b);
      const g = new THREE.BoxGeometry(t, t, len);
      const m = new THREE.Matrix4().lookAt(a, b, Math.abs(b.y - a.y) > len * 0.99 ? new THREE.Vector3(1, 0, 0) : UP);
      m.setPosition(a.clone().add(b).multiplyScalar(0.5));
      g.applyMatrix4(m);
      cg.push(g);
    };
    const V = (x: number, y: number, z: number) => new THREE.Vector3(px9 + x, y, pz9 + z);
    for (const dx of [-12, 12]) {
      for (const dz of [-6, 6]) {
        const leg = new THREE.BoxGeometry(1, 24, 1);
        leg.translate(px9 + dx, 12, pz9 + dz);
        cg.push(leg);
        box(px9 + dx, 12, pz9 + dz, 0.5, 12, 0.5);
      }
      // side portal bracing
      for (let y = 2; y < 22; y += 6) {
        beam(V(dx, y, -6), V(dx, y + 6, 6), 0.3);
        beam(V(dx, y, 6), V(dx, y + 6, -6), 0.3);
        beam(V(dx, y, -6), V(dx, y, 6), 0.35);
      }
      cg.push(new THREE.BoxGeometry(1.4, 1.2, 15).translate(px9 + dx, 0.6, pz9)); // sill beam / bogie
    }
    // top girders (two box girders) + cross beams
    for (const dz of [-6, 6]) cg.push(new THREE.BoxGeometry(30, 2.2, 1.2).translate(px9, 25, pz9 + dz));
    for (let x = -12; x <= 12; x += 6) cg.push(new THREE.BoxGeometry(0.6, 0.8, 12).translate(px9 + x, 25.6, pz9));
    // boom: two chords with diagonal lacing, reaching out over the water
    for (const dx of [-0.9, 0.9]) {
      cg.push(new THREE.BoxGeometry(0.4, 0.4, 44).translate(px9 + dx, 26.6, pz9 + 22));
      cg.push(new THREE.BoxGeometry(0.4, 0.4, 44).translate(px9 + dx, 24.6, pz9 + 22));
      for (let z = 0; z < 44; z += 2.2) beam(V(dx, 24.6, z), V(dx, 26.6, z + 2.2), 0.16);
    }
    // A-frame + stays
    beam(V(-2, 26, -4), V(0, 36, -2), 0.5);
    beam(V(2, 26, -4), V(0, 36, -2), 0.5);
    beam(V(0, 36, -2), V(0, 26.6, 40), 0.12);
    beam(V(0, 36, -2), V(0, 26.6, 22), 0.12);
    // machinery house on the portal
    cg.push(new THREE.BoxGeometry(8, 3.2, 6).translate(px9, 27.6, pz9 - 2));
    const crane = new THREE.Mesh(mergeGeometries(cg), new THREE.MeshStandardMaterial({ color: 0xc28a17, metalness: 0.45, roughness: 0.55 }));
    crane.castShadow = true;
    root.add(crane);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(3, 2.4, 3), new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffe2a0, emissiveIntensity: 1.6 }));
    cab.position.set(px9, 22.6, pz9 + 18);
    root.add(cab);
    // floodlights under the girders + warning beacons
    for (const dz of [-6, 6]) {
      glow.quad(new THREE.Vector3(px9 - 10, 23.85, pz9 + dz - 0.4), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), 20, 0.3, col(0xfff1d0, 2.4), [0, 0], undefined, undefined, atlas.white);
      const ln = glow.nor.length;
      for (let q = ln - 18; q < ln; q += 3) glow.nor[q + 1] = -1;
    }
    beacons.push({ x: px9, y: 36.4, z: pz9 - 2 }, { x: px9, y: 27.2, z: pz9 + 44 });
    groundGlow.add(trs(px9, 0.03, pz9, 0, 30, 1, 20));
    // cables down to the spreader
    const cab2 = new THREE.BufferGeometry();
    cab2.setAttribute('position', new THREE.Float32BufferAttribute([px9 - 0.5, 24.5, pz9 + 18, px9 - 0.5, 12, pz9 + 18, px9 + 0.5, 24.5, pz9 + 18, px9 + 0.5, 12, pz9 + 18], 3));
    root.add(new THREE.LineSegments(cab2, new THREE.LineBasicMaterial({ color: 0x111111 })));
    metal.box(px9, 11.8, pz9 + 18, 2.6, 0.4, 12, col(0x9a7a20));
    const pierSign = new THREE.Mesh(
      new THREE.PlaneGeometry(6, 1.5),
      new THREE.MeshBasicMaterial({ map: makeSignTexture('PIER 9', '#ffd34d'), transparent: true, side: THREE.DoubleSide, depthWrite: false }),
    );
    pierSign.position.set(px9, 23, pz9 - 7.2);
    root.add(pierSign);
  }
  // quay: bollards (instanced), flood-light masts, water
  {
    const bollardGeo = mergeGeometries([new THREE.CylinderGeometry(0.22, 0.3, 0.7, 10).translate(0, 0.35, 0), new THREE.SphereGeometry(0.3, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.7, 0)]);
    const bi = new Inst();
    const bollardCount = Math.floor((WORLD_MAX_X - WORLD_MIN_X) / 8);
    for (let i = 0; i < bollardCount; i++) bi.add(trs(WORLD_MIN_X + 4 + i * 8, 0.24, dockZ1 - 1));
    const bm = bi.mesh(bollardGeo, new THREE.MeshStandardMaterial({ color: 0x23262a, roughness: 0.5, metalness: 0.6 }));
    if (bm) root.add(bm);
    // tall flood masts along the quay (skip the Pier 9 approach)
    for (let x = WORLD_MIN_X + 30; x < WORLD_MAX_X - 20; x += 70) {
      if (Math.abs(x - roadCoord(4)) < 22) continue;
      const z = dockZ1 - 4;
      metal.geom(new THREE.CylinderGeometry(0.18, 0.32, 22, 8), trs(x, 11, z), col(0x7a7f86));
      metal.box(x, 22.2, z, 3.2, 0.5, 1.2, col(0x3a3d42));
      glow.quad(new THREE.Vector3(x - 1.5, 21.94, z - 0.5), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), 3.0, 1.0, col(0xffe8c0, 2.6), [0, 0], undefined, undefined, atlas.white);
      const ln = glow.nor.length;
      for (let q = ln - 18; q < ln; q += 3) glow.nor[q + 1] = -1;
      cylinder(x, 11, z, 11, 0.32);
      lampHeads.push({ x, y: 21, z: z - 2 });
      groundGlow.add(trs(x, 0.03, z - 6, 0, 26, 1, 22));
    }
  }
  const water = new THREE.Mesh(new THREE.PlaneGeometry(2000, 400), M.water);
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, -1.2, dockZ1 + 200);
  root.add(water);
  // quay wall face down to the water
  {
    const g = new GeoBuf();
    g.quad(new THREE.Vector3(WORLD_MIN_X - 100, -1.4, dockZ1), new THREE.Vector3(1, 0, 0), UP, WORLD_MAX_X - WORLD_MIN_X + 200, 1.4, new THREE.Color(0.55, 0.55, 0.55), [0, 0]);
    root.add(g.mesh(M.dock));
  }

  // ---------- World boundary (barriers + invisible walls) ----------
  const bh = 3;
  box(WORLD_MIN_X - 1, bh, (WORLD_MIN_Z + WORLD_MAX_Z) / 2, 1, bh, (WORLD_MAX_Z - WORLD_MIN_Z) / 2 + 2);
  box(WORLD_MAX_X + 1, bh, (WORLD_MIN_Z + WORLD_MAX_Z) / 2, 1, bh, (WORLD_MAX_Z - WORLD_MIN_Z) / 2 + 2);
  box(0, bh, WORLD_MIN_Z - 1, (WORLD_MAX_X - WORLD_MIN_X) / 2 + 2, bh, 1);
  box(0, bh, WORLD_MAX_Z + 1, (WORLD_MAX_X - WORLD_MIN_X) / 2 + 2, bh, 1);
  {
    // concrete jersey barriers (sloped profile) along three edges
    const prof = new THREE.Shape();
    prof.moveTo(-0.3, 0);
    prof.lineTo(0.3, 0);
    prof.lineTo(0.12, 0.3);
    prof.lineTo(0.08, 1.05);
    prof.lineTo(-0.08, 1.05);
    prof.lineTo(-0.12, 0.3);
    prof.closePath();
    const seg = new THREE.ExtrudeGeometry(prof, { depth: 1, bevelEnabled: false });
    const bc = new THREE.Color(0.72, 0.72, 0.7);
    const edges: [number, number, number, number][] = [
      [WORLD_MIN_X, WORLD_MIN_Z, WORLD_MIN_X, WORLD_MAX_Z],
      [WORLD_MAX_X, WORLD_MIN_Z, WORLD_MAX_X, WORLD_MAX_Z],
      [WORLD_MIN_X, WORLD_MIN_Z, WORLD_MAX_X, WORLD_MIN_Z],
    ];
    for (const [ax, az, bx, bz] of edges) {
      const len = Math.hypot(bx - ax, bz - az);
      const rot = Math.atan2(bx - ax, bz - az);
      trim.geom(seg, new THREE.Matrix4().compose(new THREE.Vector3(ax, 0, az), new THREE.Quaternion().setFromAxisAngle(UP, rot), new THREE.Vector3(1, 1, len)), bc);
    }
  }
  // Distant skyline outside the playable area (same RNG sequence/colliders as before)
  for (let k = 0; k < 40; k++) {
    const ang = (k / 40) * Math.PI * 2;
    const r = 520 + rand() * 120;
    const x = Math.cos(ang) * r;
    const z = Math.sin(ang) * r - 60;
    if (z > dockZ1 + 20) continue; // keep the sea open
    const w = 30 + rand() * 30, d = 30 + rand() * 30, h = 40 + rand() * 120;
    const style = Math.floor(rand() * 4);
    rand();
    rand();
    rand();
    // silhouette tower with hazy lit window dots (own cheap shader, never far-clipped)
    const seedC = new THREE.Color(vr(), style / 4, 0);
    const V = (px: number, py: number, pz: number) => new THREE.Vector3(px, py, pz);
    skyline.quad(V(x - w / 2, 0, z + d / 2), V(1, 0, 0), UP, w, h, seedC);
    skyline.quad(V(x + w / 2, 0, z + d / 2), V(0, 0, -1), UP, d, h, seedC);
    skyline.quad(V(x + w / 2, 0, z - d / 2), V(-1, 0, 0), UP, w, h, seedC);
    skyline.quad(V(x - w / 2, 0, z - d / 2), V(0, 0, 1), UP, d, h, seedC);
    skyline.quad(V(x - w / 2, h, z + d / 2), V(1, 0, 0), V(0, 0, -1), w, d, new THREE.Color(0, 0, 1));
    box(x, h / 2, z, w / 2, h / 2, d / 2);
    if (h > 45) beacons.push({ x, y: h + 0.6, z });
  }
  {
    const sm = new THREE.ShaderMaterial({
      uniforms: { uHaze: { value: new THREE.Color(0x1d1a22) } },
      vertexShader: /* glsl */ `
        attribute vec3 color;
        varying vec2 vUv;
        varying vec3 vSeed;
        void main() {
          vUv = uv; vSeed = color;
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          p.z = min(p.z, p.w * 0.99998); // beyond the draw distance: pin to the far plane instead of clipping
          gl_Position = p;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uHaze;
        varying vec2 vUv;
        varying vec3 vSeed;
        float h21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        void main() {
          vec3 c = uHaze * 0.55;
          if (vSeed.b < 0.5) {
            vec2 cs = vec2(3.4, 3.6);
            vec2 cell = floor(vUv / cs);
            vec2 f = fract(vUv / cs);
            float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.25, f.y) * step(f.y, 0.8);
            float aa = smoothstep(0.4, 1.2, length(fwidth(vUv / cs)));
            win = mix(win, 0.36, aa);
            float floorLit = step(h21(vec2(cell.y, vSeed.r * 97.0)), 0.5);
            float lit = max(step(h21(cell + vSeed.r * 53.0), 0.22), floorLit * step(0.5, vSeed.g) * step(h21(cell + 7.0), 0.8));
            vec3 wc = mix(vec3(1.0, 0.72, 0.42), vec3(0.75, 0.85, 1.0), step(0.5, vSeed.g));
            c += win * mix(lit, 0.3, aa) * wc * 0.55;
          }
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    if (!skyline.empty) root.add(Object.assign(skyline.mesh(sm, false, false), { name: 'skyline' }));
  }

  // ---------- Road markings (instanced, worn paint) ----------
  const paintTex = makePaintTexture();
  const paint = new Inst();
  const YEL = new THREE.Color(0.95, 0.7, 0.15);
  const WHT = new THREE.Color(0.92, 0.92, 0.9);
  const stripe = (x: number, z: number, alongX: boolean, len: number, wid: number, c: THREE.Color) =>
    paint.add(trs(x, 0.014, z, alongX ? 0 : Math.PI / 2, len, 1, wid), c);
  const crossings: { x: number; z: number; alongX: boolean }[] = [];
  const manholes = new Inst();
  for (let k = 0; k <= GRID; k++) {
    const c = roadCoord(k);
    for (let s = 0; s < GRID; s++) {
      const a = roadCoord(s) + ROAD_WIDTH / 2 + 3.4;
      const b2 = roadCoord(s + 1) - ROAD_WIDTH / 2 - 3.4;
      const mid = (a + b2) / 2;
      const len = b2 - a;
      // double yellow centre line + white lane edge lines (parking shoulder beyond)
      for (const off of [-0.11, 0.11]) {
        stripe(mid, c + off, true, len, 0.1, YEL);
        stripe(c + off, mid, false, len, 0.1, YEL);
      }
      for (const off of [-3.85, 3.85]) {
        stripe(mid, c + off, true, len, 0.12, WHT);
        stripe(c + off, mid, false, len, 0.12, WHT);
      }
      // manholes in alternating lanes
      const mt = a + len * (0.3 + vr() * 0.4);
      manholes.add(trs(mt, 0.013, c + (vr() < 0.5 ? -1 : 1) * LANE_OFFSET, vr() * 6));
      manholes.add(trs(c + (vr() < 0.5 ? -1 : 1) * LANE_OFFSET, 0.013, mt, vr() * 6));
    }
    for (let s = 0; s <= GRID; s++) {
      const n = roadCoord(s);
      for (const side of [-1, 1]) {
        crossings.push({ x: n + side * (ROAD_WIDTH / 2 + 1.8), z: c, alongX: false });
        crossings.push({ x: c, z: n + side * (ROAD_WIDTH / 2 + 1.8), alongX: true });
      }
    }
  }
  // stop lines on every approach (right-hand side of the road, before the crosswalk)
  for (const node of layout.nodes) {
    for (const nb of node.neighbors) {
      const o = layout.node(nb);
      const tx = Math.sign(node.x - o.x), tz = Math.sign(node.z - o.z); // travel direction toward node
      const rx = -tz, rz = tx; // right of travel
      const d = ROAD_WIDTH / 2 + 3.6 + 0.3;
      const cx = node.x - tx * d + rx * 3.5;
      const cz = node.z - tz * d + rz * 3.5;
      stripe(cx, cz, tz !== 0, 6.8, 0.45, WHT);
    }
  }
  {
    const pg = new THREE.PlaneGeometry(1, 1);
    pg.rotateX(-Math.PI / 2);
    const pm = new THREE.MeshStandardMaterial({ map: paintTex, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const im = paint.mesh(pg, pm);
    if (im) root.add(Object.assign(im, { name: 'paint' }));
    const crossGeo = new THREE.PlaneGeometry(ROAD_WIDTH - 1, 3.0);
    crossGeo.rotateX(-Math.PI / 2);
    const crossMesh = new THREE.InstancedMesh(
      crossGeo,
      new THREE.MeshStandardMaterial({ map: makeCrossingTexture(), transparent: true, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false }),
      crossings.length,
    );
    const q = new THREE.Quaternion();
    const mm = new THREE.Matrix4();
    crossings.forEach((d, i) => {
      // the 13 m side must span the road: alongX = the zebra spans x (it sits on a road running along z)
      q.setFromAxisAngle(UP, d.alongX ? 0 : Math.PI / 2);
      mm.compose(new THREE.Vector3(d.x, 0.016, d.z), q, new THREE.Vector3(1, 1, 1));
      crossMesh.setMatrixAt(i, mm);
    });
    crossMesh.receiveShadow = true;
    root.add(Object.assign(crossMesh, { name: 'crossings' }));
    const mg = new THREE.CircleGeometry(0.42, 16);
    mg.rotateX(-Math.PI / 2);
    const mh = manholes.mesh(mg, new THREE.MeshStandardMaterial({ map: makeManholeTexture(), alphaTest: 0.5, metalness: 0.6, roughness: 0.4, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    if (mh) root.add(Object.assign(mh, { name: 'manholes' }));
  }

  // ---------- Street lamps (LED, instanced) ----------
  const lampBases: { x: number; z: number; rot: number }[] = [];
  for (let k = 0; k <= GRID; k++) {
    const c = roadCoord(k);
    for (let s = 0; s < GRID; s++) {
      for (const frac of [0.3, 0.7]) {
        const t = roadCoord(s) + PITCH * frac;
        const side = frac < 0.5 ? 1 : -1;
        lampBases.push({ x: t, z: c + side * (ROAD_WIDTH / 2 + 0.8), rot: side > 0 ? Math.PI : 0 });
        lampBases.push({ x: c + side * (ROAD_WIDTH / 2 + 0.8), z: t, rot: side > 0 ? -Math.PI / 2 : Math.PI / 2 });
      }
    }
  }
  {
    const pole = new THREE.CylinderGeometry(0.07, 0.13, 8, 10).translate(0, 4, 0);
    const baseG = new THREE.CylinderGeometry(0.2, 0.24, 0.6, 10).translate(0, 0.3, 0);
    const armG = new THREE.CylinderGeometry(0.04, 0.05, 2.5, 6).rotateX(Math.PI / 2 - 0.08).translate(0, 7.95, 1.2);
    const headG = new THREE.BoxGeometry(0.38, 0.1, 0.85).translate(0, 8.04, 2.5);
    const lampGeo = mergeGeometries([pole, baseG, armG, headG]);
    const lensGeo = new THREE.PlaneGeometry(0.3, 0.7).rotateX(Math.PI / 2).translate(0, 7.985, 2.5);
    const poles = new Inst();
    const lenses = new Inst();
    const pools = new Inst();
    lampBases.forEach((l) => {
      const m = trs(l.x, CURB_HEIGHT, l.z, l.rot);
      poles.add(m);
      lenses.add(m);
      const head = new THREE.Vector3(0, 7.9, 2.5).applyAxisAngle(UP, l.rot).add(new THREE.Vector3(l.x, CURB_HEIGHT, l.z));
      pools.add(trs(head.x, 0.03, head.z, l.rot, 12, 1, 13));
      lampHeads.push({ x: head.x, y: head.y - 0.3, z: head.z });
      cylinder(l.x, 3.5, l.z, 3.5, 0.15);
    });
    const pm = poles.mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x3a3e44, metalness: 0.6, roughness: 0.4 }), true);
    const lm = lenses.mesh(lensGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.9, 1.5) }));
    const poolMat = new THREE.MeshBasicMaterial({ map: makeGlowTexture('rgba(255,205,150,0.5)'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true });
    const plm = pools.mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), poolMat);
    for (const m of [pm, lm, plm]) if (m) root.add(Object.assign(m, { name: 'lamps' }));
  }
  lampHeads.push(...marketLights);

  // ---------- Traffic signals at every intersection approach ----------
  const signalPoleMats: THREE.Matrix4[] = [];
  {
    const poleG = mergeGeometries([
      new THREE.CylinderGeometry(0.11, 0.14, 6.0, 8).translate(0, 3.0, 0),
      new THREE.BoxGeometry(6.2, 0.14, 0.14).translate(3.1, 5.8, 0),
      new THREE.BoxGeometry(2.2, 0.06, 0.06).rotateZ(0.5).translate(0.95, 5.3, 0),
    ]);
    const headG = mergeGeometries([new THREE.BoxGeometry(0.34, 0.98, 0.26), new THREE.BoxGeometry(0.56, 1.2, 0.03).translate(0, 0, 0.14)]);
    const lensG = new THREE.CircleGeometry(0.1, 10).rotateY(Math.PI);
    const poles = new Inst();
    const heads = new Inst();
    const lensM: THREE.Matrix4[] = [];
    const sig: number[] = [];
    const basis = new THREE.Matrix4();
    for (const node of layout.nodes) {
      const phase = ((node.i * 7 + node.j * 13) % 10) * 3.0;
      for (const nb of node.neighbors) {
        const o = layout.node(nb);
        const t = new THREE.Vector3(Math.sign(node.x - o.x), 0, Math.sign(node.z - o.z));
        const right = new THREE.Vector3(-t.z, 0, t.x);
        const xAxis = right.clone().negate();
        const zAxis = new THREE.Vector3().crossVectors(xAxis, UP);
        const corner = new THREE.Vector3(node.x, CURB_HEIGHT, node.z).addScaledVector(t, ROAD_WIDTH / 2 + 0.7).addScaledVector(right, ROAD_WIDTH / 2 + 0.7);
        const cb = blockAt(corner.x, corner.z);
        if (!cb || cb.kind === 'safehouse') continue; // only on real kerbed corners
        basis.makeBasis(xAxis, UP, zAxis).setPosition(corner);
        poles.add(basis);
        signalPoleMats.push(basis.clone());
        cylinder(corner.x, 3, corner.z, 3, 0.15);
        const axis = t.z !== 0 ? 0 : 1;
        for (const [hx, hy] of [[ROAD_WIDTH / 2 + 0.7 - LANE_OFFSET, 5.1], [0, 3.0]]) {
          const hz = hx === 0 ? -0.3 : 0;
          const hm = basis.clone().multiply(new THREE.Matrix4().makeTranslation(hx, hy, hz));
          heads.add(hm);
          for (let li = 0; li < 3; li++) {
            lensM.push(hm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.31 - li * 0.31, -0.135)));
            sig.push(li === 0 ? 0 : li === 1 ? 1 : 2, axis, phase);
          }
        }
      }
    }
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.5, metalness: 0.5 });
    const pm = poles.mesh(poleG, new THREE.MeshStandardMaterial({ color: 0x3b3f45, roughness: 0.45, metalness: 0.6 }));
    const hm = heads.mesh(headG, darkMat);
    for (const m of [pm, hm]) if (m) root.add(Object.assign(m, { name: 'signals' }));
    lensG.setAttribute('aSig', new THREE.InstancedBufferAttribute(new Float32Array(sig), 3));
    const lensMat = new THREE.ShaderMaterial({
      uniforms: { uTime: U.uTime },
      vertexShader: /* glsl */ `
        attribute vec3 aSig;
        uniform float uTime;
        varying vec3 vCol;
        void main() {
          float t = mod(uTime + aSig.z, 30.0);
          if (aSig.y > 0.5) t = mod(t + 15.0, 30.0);
          float state = t < 12.0 ? 2.0 : (t < 15.0 ? 1.0 : 0.0);
          float on = 1.0 - step(0.5, abs(state - aSig.x));
          vec3 c = aSig.x < 0.5 ? vec3(1.0, 0.06, 0.04) : (aSig.x < 1.5 ? vec3(1.0, 0.5, 0.04) : vec3(0.15, 1.0, 0.55));
          vCol = c * mix(0.03, 3.2, on);
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vCol;
        void main() {
          gl_FragColor = vec4(vCol, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const lenses = new THREE.InstancedMesh(lensG, lensMat, lensM.length);
    lensM.forEach((m, i) => lenses.setMatrixAt(i, m));
    lenses.computeBoundingSphere();
    root.add(Object.assign(lenses, { name: 'signal-lenses' }));
  }

  // ---------- Street furniture (instanced, kerb-side strip; pedestrians walk 2 m in) ----------
  {
    const colored = (parts: [THREE.BufferGeometry, number][]) => {
      const gs = parts.map(([g, hex]) => {
        const ng = g.index ? g.toNonIndexed() : g;
        const c = new THREE.Color(hex);
        const n = ng.getAttribute('position').count;
        const a = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
        ng.setAttribute('color', new THREE.BufferAttribute(a, 3));
        return ng;
      });
      return mergeGeometries(gs);
    };
    const cyl = (r: number, h: number, y: number, seg = 10, r2 = r) => new THREE.CylinderGeometry(r, r2, h, seg).translate(0, y + h / 2, 0);
    const bx = (sx: number, sy: number, sz: number, x: number, y: number, z: number) => new THREE.BoxGeometry(sx, sy, sz).translate(x, y + sy / 2, z);
    const IRON = 0x2a2c2f;
    const hydrantG = colored([
      [cyl(0.17, 0.08, 0), IRON], [cyl(0.13, 0.55, 0.08, 12), 0xa8231c], [cyl(0.15, 0.06, 0.6, 12), 0xa8231c],
      [new THREE.SphereGeometry(0.1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.66, 0), 0xa8231c],
      [new THREE.CylinderGeometry(0.05, 0.05, 0.36, 8).rotateZ(Math.PI / 2).translate(0, 0.42, 0), 0xc9c4b8],
      [new THREE.CylinderGeometry(0.065, 0.065, 0.12, 8).rotateX(Math.PI / 2).translate(0, 0.4, 0.14), 0xc9c4b8],
    ]);
    const signG = colored([[cyl(0.03, 2.7, 0, 6), 0x8b9096], [bx(0.5, 0.62, 0.02, 0, 2.05, 0.03), 0xb81d1d], [bx(0.42, 0.54, 0.02, 0, 2.09, 0.045), 0xeeeeea]]);
    const meterG = colored([[cyl(0.04, 1.1, 0, 6), IRON], [bx(0.2, 0.34, 0.15, 0, 1.1, 0), 0x6d7378], [bx(0.13, 0.1, 0.02, 0, 1.28, 0.08), 0x111418]]);
    const binG = colored([[cyl(0.27, 0.86, 0, 12, 0.25), 0x1f3a2a], [cyl(0.3, 0.06, 0.86, 12), 0x1a1c1d], [new THREE.SphereGeometry(0.28, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.4, 1).translate(0, 0.92, 0), 0x1a1c1d]]);
    const benchG = colored([
      ...[-0.18, 0, 0.18].map((z) => [bx(1.8, 0.04, 0.13, 0, 0.44, z), 0x6a4a30] as [THREE.BufferGeometry, number]),
      [bx(1.8, 0.11, 0.04, 0, 0.62, -0.26), 0x6a4a30], [bx(1.8, 0.11, 0.04, 0, 0.8, -0.27), 0x6a4a30],
      [bx(0.06, 0.44, 0.5, -0.8, 0, -0.02), IRON], [bx(0.06, 0.44, 0.5, 0.8, 0, -0.02), IRON],
      [bx(0.06, 0.48, 0.05, -0.8, 0.44, -0.27), IRON], [bx(0.06, 0.48, 0.05, 0.8, 0.44, -0.27), IRON],
    ]);
    // bus shelter: open toward the road (+z), back to the buildings
    const shelterG = colored([
      ...[[-2, -0.6], [2, -0.6], [-2, 0.55], [2, 0.55]].map(([x, z]) => [bx(0.08, 2.5, 0.08, x, 0, z), 0x3b3f44] as [THREE.BufferGeometry, number]),
      [bx(4.3, 0.12, 1.55, 0, 2.5, 0), 0x3b3f44],
      [bx(4.0, 0.06, 0.06, 0, 0.12, -0.6), 0x3b3f44],
      ...[-0.1, 0.1].map((z) => [bx(3.0, 0.04, 0.16, 0, 0.45, -0.35 + z), 0x7a7f86] as [THREE.BufferGeometry, number]),
      [bx(0.06, 0.45, 0.06, -1.2, 0, -0.35), 0x3b3f44], [bx(0.06, 0.45, 0.06, 1.2, 0, -0.35), 0x3b3f44],
      [cyl(0.04, 2.9, 0, 6).translate(2.6, 0, 0.6), 0x8b9096],
      [new THREE.CylinderGeometry(0.25, 0.25, 0.03, 16).rotateX(Math.PI / 2).translate(2.6, 2.7, 0.62), 0x1d4f9c],
    ]);
    const shelterGlassG = mergeGeometries([bx(4.0, 2.2, 0.02, 0, 0.25, -0.62), bx(0.02, 2.2, 1.1, -2.0, 0.25, -0.05)]);
    const adG = new THREE.PlaneGeometry(1.08, 1.9).rotateY(Math.PI / 2).translate(2.02, 1.4, -0.05);
    const bladeG = colored([[bx(1.3, 0.24, 0.02, 0.85, 0, 0), 0xeeeeee], [bx(1.26, 0.2, 0.03, 0.85, 0.02, 0), 0x0f5a32]]);

    const hydrants = new Inst(), signs = new Inst(), meters = new Inst(), bins = new Inst(), benches = new Inst(), shelters = new Inst();
    benchSpots.length = 0;
    let shelterCount = 0;
    for (let k = 0; k <= GRID; k++) {
      const c = roadCoord(k);
      for (let sg = 0; sg < GRID; sg++) {
        const n0 = roadCoord(sg);
        for (const side of [-1, 1]) {
          for (const alongX of [true, false]) {
            // point on this kerb at distance d from the node, inset from the kerb edge
            const P = (d: number, inset: number) => {
              const off = side * (ROAD_WIDTH / 2 + inset);
              return alongX ? { x: n0 + d, z: c + off } : { x: c + off, z: n0 + d };
            };
            const probe = P(PITCH / 2, 3);
            const blk = blockAt(probe.x, probe.z);
            if (!blk || (blk.kind !== 'buildings' && blk.kind !== 'park')) continue;
            // yaw so local +z points at the road (out of the block)
            const yaw = alongX ? (side > 0 ? Math.PI : 0) : side > 0 ? -Math.PI / 2 : Math.PI / 2;
            const put = (inst: Inst, d: number, inset: number, extraYaw = 0) => {
              const p = P(d, inset);
              inst.add(trs(p.x, CURB_HEIGHT, p.z, yaw + extraYaw));
              return p;
            };
            const busy = blk.kind === 'buildings';
            const sideSel = vr();
            if (sideSel < 0.7) {
              const p = put(hydrants, 12.5 + vr() * 2, 0.75);
              cylinder(p.x, CURB_HEIGHT + 0.35, p.z, 0.35, 0.17);
            }
            const p2 = put(signs, 16.5, 0.45);
            cylinder(p2.x, CURB_HEIGHT + 1.35, p2.z, 1.35, 0.05);
            const shelter = busy && side > 0 && vr() < 0.22 && shelterCount < 40;
            if (busy) {
              for (const d of shelter ? [29, 33] : [29, 33, 61, 65]) {
                if (vr() < 0.25) continue;
                const p = put(meters, d, 0.5);
                cylinder(p.x, CURB_HEIGHT + 0.6, p.z, 0.6, 0.08);
              }
            }
            const pb = put(bins, 46.5, 0.65);
            cylinder(pb.x, CURB_HEIGHT + 0.45, pb.z, 0.45, 0.3);
            if (!busy || vr() < 0.5) {
              // bench faces the buildings, back to the traffic
              const p = put(benches, 50, 1.05, Math.PI);
              benchSpots.push({ x: p.x, z: p.z, yaw: yaw + Math.PI });
              box(p.x, CURB_HEIGHT + 0.45, p.z, alongX ? 0.92 : 0.32, 0.45, alongX ? 0.32 : 0.92);
            }
            if (shelter) {
              shelterCount++;
              const p = put(shelters, 59.5, 0.95);
              box(p.x, CURB_HEIGHT + 1.3, p.z, alongX ? 2.05 : 0.7, 1.3, alongX ? 0.7 : 2.05);
              groundGlow.add(trs(p.x, CURB_HEIGHT + 0.02, p.z, yaw, 6, 1, 4));
            }
          }
        }
      }
    }
    // street-name blades on every signal pole (same transforms as the poles)
    const blades = new Inst();
    for (const m of signalPoleMats) blades.add(m.clone().multiply(new THREE.Matrix4().makeTranslation(0, 4.55, 0)));
    const furnMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0.35 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x9fb4c4, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.28, depthWrite: false });
    const adMat = new THREE.MeshBasicMaterial({ map: makePosterTexture(), color: new THREE.Color(1.3, 1.3, 1.3) });
    const furn: [Inst, THREE.BufferGeometry, THREE.Material, string][] = [
      [hydrants, hydrantG, furnMat, 'hydrants'], [signs, signG, furnMat, 'signposts'], [meters, meterG, furnMat, 'meters'],
      [bins, binG, furnMat, 'bins'], [benches, benchG, furnMat, 'benches'], [shelters, shelterG, furnMat, 'shelters'],
      [shelters, shelterGlassG, glassMat, 'shelter-glass'], [shelters, adG, adMat, 'shelter-ads'], [blades, bladeG, furnMat, 'street-blades'],
    ];
    for (const [inst, g, mat, name] of furn) {
      const m = inst.mesh(g, mat);
      if (m) root.add(Object.assign(m, { name }));
    }
  }

  // ---------- Street trees in pits (buildings / park blocks) ----------
  for (let k = 0; k <= GRID; k++) {
    const c = roadCoord(k);
    for (let s = 0; s < GRID; s++) {
      const t = roadCoord(s) + PITCH * 0.5;
      for (const side of [-1, 1]) {
        const off = ROAD_WIDTH / 2 + 1.2;
        for (const [x, z] of [[t, c + side * off], [c + side * off, t]]) {
          const b = blockAt(x, z);
          if (!b || (b.kind !== 'buildings' && b.kind !== 'park') || inCrane(x, z)) continue;
          if (vr() < 0.4) continue;
          for (const dt of [0]) {
            const tx = x === t ? x + dt : x;
            const tz = x === t ? z : z + dt;
            treeSpots.push({ x: tx, y: CURB_HEIGHT, z: tz, s: 0.75 + vr() * 0.25, r: vr() * 6 });
            cylinder(tx, CURB_HEIGHT + 1.5, tz, 1.5, 0.22);
            kerbs.box(tx, CURB_HEIGHT + 0.02, tz, 1.4, 0.04, 1.4, new THREE.Color(0.25, 0.22, 0.2));
          }
        }
      }
    }
  }
  // ---------- Trees (instanced trunk + clustered canopy) ----------
  if (treeSpots.length) {
    const trunk = mergeGeometries([
      new THREE.CylinderGeometry(0.12, 0.22, 3.4, 7).translate(0, 1.7, 0),
      new THREE.CylinderGeometry(0.05, 0.09, 1.6, 5).rotateZ(0.7).translate(0.45, 3.2, 0),
      new THREE.CylinderGeometry(0.05, 0.09, 1.5, 5).rotateZ(-0.6).rotateY(2.1).translate(-0.25, 3.1, 0.35),
    ]);
    const blobs: THREE.BufferGeometry[] = [];
    // lumpy blobs: jitter is a function of the vertex direction (shared corners stay welded),
    // normals point away from each blob centre so the canopy shades softly instead of faceted
    const lump = (x: number, y: number, z: number) => {
      const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
      return 0.8 + (h - Math.floor(h)) * 0.38;
    };
    for (const [bx, by, bz, br] of [[0, 4.7, 0, 2.0], [1.0, 4.1, 0.5, 1.5], [-0.9, 4.2, -0.5, 1.6]]) {
      const g = new THREE.IcosahedronGeometry(br, 1);
      const p = g.getAttribute('position');
      const n = g.getAttribute('normal');
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const k = lump(Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(z * 100) / 100);
        p.setXYZ(i, x * k + bx, y * k * 0.85 + by, z * k + bz);
        const l = Math.hypot(x, y, z) || 1;
        n.setXYZ(i, x / l, y / l, z / l);
      }
      blobs.push(g.index ? g.toNonIndexed() : g);
    }
    const canopy = mergeGeometries(blobs);
    // darker underside
    const cp = canopy.getAttribute('position');
    const cc = new Float32Array(cp.count * 3);
    for (let i = 0; i < cp.count; i++) {
      const k = THREE.MathUtils.clamp((cp.getY(i) - 3.0) / 3.5, 0, 1);
      const v = 0.45 + 0.55 * k;
      cc[i * 3] = v;
      cc[i * 3 + 1] = v;
      cc[i * 3 + 2] = v;
    }
    canopy.setAttribute('color', new THREE.BufferAttribute(cc, 3));
    const trunks = new Inst();
    const canopies = new Inst();
    for (const p of treeSpots) {
      const m = trs(p.x, p.y, p.z, p.r, p.s, p.s, p.s);
      trunks.add(m);
      canopies.add(m, new THREE.Color().setHSL(0.27 + vr() * 0.06, 0.45, 0.16 + vr() * 0.06));
    }
    const tm = trunks.mesh(trunk, new THREE.MeshStandardMaterial({ color: 0x3a2b20, roughness: 0.9 }), true);
    const leaf = assets.sets.grass.map ? assets.sets.grass.map.clone() : null;
    if (leaf) leaf.repeat.set(4, 3);
    const leafN = assets.sets.grass.normalMap ? assets.sets.grass.normalMap.clone() : null;
    if (leafN) leafN.repeat.set(4, 3);
    const cm = canopies.mesh(canopy, new THREE.MeshStandardMaterial({ color: leaf ? 0xb8c8a8 : 0xffffff, map: leaf, normalMap: leafN, vertexColors: true, roughness: 0.85 }), true);
    for (const m of [tm, cm]) if (m) root.add(Object.assign(m, { name: 'trees' }));
  }

  // ---------- Flush merged meshes ----------
  facadeBufs.forEach((b, k) => {
    if (b.empty) return;
    root.add(Object.assign(b.mesh(M.facades[k], true, true), { name: `facade-${k}` }));
  });
  if (!trim.empty) root.add(Object.assign(trim.mesh(M.trim, false, true), { name: 'trim' }));
  if (!roofs.empty) root.add(Object.assign(roofs.mesh(M.roof, false, true), { name: 'roofs' }));
  if (!paving.empty) root.add(Object.assign(paving.mesh(M.paving), { name: 'paving' }));
  if (!kerbs.empty) root.add(Object.assign(kerbs.mesh(M.kerb), { name: 'kerbs' }));
  if (!grass.empty) root.add(Object.assign(grass.mesh(M.grass), { name: 'grass' }));
  if (!metal.empty) {
    const mm = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.45, metalness: 0.6 });
    root.add(Object.assign(metal.mesh(mm, false, true), { name: 'metal' }));
  }
  if (!awnings.empty) {
    const am = new THREE.MeshStandardMaterial({ map: makeAwningTexture(), vertexColors: true, roughness: 0.85, side: THREE.DoubleSide });
    root.add(Object.assign(awnings.mesh(am, false, true), { name: 'awnings' }));
  }
  if (!glow.empty) root.add(Object.assign(glow.mesh(new THREE.MeshBasicMaterial({ map: atlas.texture, vertexColors: true, side: THREE.DoubleSide }), false, false), { name: 'glow' }));
  {
    const gm = new THREE.MeshBasicMaterial({ map: makeGlowTexture('rgba(255,215,170,0.42)'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const g = groundGlow.mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), gm);
    if (g) root.add(Object.assign(g, { name: 'ground-glow' }));
  }
  // rooftop plant
  {
    const acG = mergeGeometries([
      new THREE.BoxGeometry(2.0, 1.1, 1.4).translate(0, 0.55, 0),
      new THREE.CylinderGeometry(0.45, 0.45, 0.08, 12).translate(0.45, 1.14, 0),
      new THREE.BoxGeometry(2.1, 0.12, 1.5).translate(0, 0.06, 0),
    ]);
    const acMat = new THREE.MeshStandardMaterial({ color: 0x8d9195, roughness: 0.5, metalness: 0.5 });
    const tankG = mergeGeometries([
      new THREE.CylinderGeometry(1.5, 1.5, 3.0, 14).translate(0, 4.5, 0),
      new THREE.ConeGeometry(1.65, 1.0, 14).translate(0, 6.5, 0),
      ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, z]) => new THREE.BoxGeometry(0.16, 3.0, 0.16).translate(x * 1.0, 1.5, z * 1.0)),
    ]);
    const tankMat = new THREE.MeshStandardMaterial({ color: 0x4a3a2e, roughness: 0.85 });
    const antG = mergeGeometries([new THREE.CylinderGeometry(0.04, 0.08, 1, 5).translate(0, 0.5, 0), new THREE.BoxGeometry(0.9, 0.02, 0.02).translate(0, 0.7, 0)]);
    const ac = acUnits.mesh(acG, acMat);
    const tk = tanks.mesh(tankG, tankMat);
    const an = antennas.mesh(antG, new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.7, roughness: 0.4 }));
    for (const m of [ac, tk, an]) if (m) root.add(Object.assign(m, { name: 'roof-plant' }));
  }

  let beaconLights: THREE.InstancedMesh | null = null;
  if (beacons.length) {
    const bmat = new THREE.MeshBasicMaterial({ color: 0xff2020 });
    beaconLights = new THREE.InstancedMesh(new THREE.SphereGeometry(0.35, 6, 4), bmat, beacons.length);
    const mm = new THREE.Matrix4();
    beacons.forEach((p, i) => {
      mm.makeTranslation(p.x, p.y, p.z);
      beaconLights!.setMatrixAt(i, mm);
    });
    beaconLights.computeBoundingSphere();
    // slow aircraft-warning blink
    beaconLights.onBeforeRender = () => {
      const t = U.uTime.value % 2.0;
      const on = t < 0.25 ? 1 : t < 0.5 ? 0.4 : 0.06;
      bmat.color.setRGB(3.0 * on + 0.15, 0.08 * on, 0.05 * on);
    };
    root.add(beaconLights);
  }

  root.traverse((o) => {
    o.matrixAutoUpdate = false;
    o.updateMatrix();
  });
  return { root, lampHeads, staticBodies: [staticBody], beaconLights, water, benches: benchSpots.slice() };
}

function makeCrossingTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 512, 64);
  const r = rng(17);
  // continental zebra bars, slightly worn where tyres run
  for (let x = 8; x < 512; x += 40) {
    g.fillStyle = 'rgba(232,232,228,0.9)';
    g.fillRect(x, 0, 22, 64);
  }
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 420; i++) {
    g.fillStyle = `rgba(0,0,0,${0.2 + r() * 0.4})`;
    g.fillRect(r() * 512, r() * 64, 1 + r() * 3, 1 + r() * 3);
  }
  g.globalCompositeOperation = 'source-over';
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
