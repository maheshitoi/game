/**
 * Harrow Point district layout as pure data: road grid, intersection graph, lanes,
 * sidewalk loops, building lots and named mission locations. No rendering or physics here,
 * so AI, the minimap, GPS and tests can all use it.
 *
 * Coordinates: X east, Z south, Y up. Right-hand traffic.
 */
import type { V3 } from '../../shared/math';

export const GRID = 6; // blocks per axis
export const ROAD_WIDTH = 14;
export const BLOCK = 64; // block side (kerb to kerb)
export const PITCH = BLOCK + ROAD_WIDTH; // 78 m between road centrelines
export const HALF_SPAN = (GRID / 2) * PITCH; // 234
export const SIDEWALK = 4;
export const CURB_HEIGHT = 0.12;
export const LANE_OFFSET = 1.9;
/** Docks extend south of the last road. */
export const DOCK_DEPTH = 70;
export const WORLD_MIN_X = -HALF_SPAN - 40;
export const WORLD_MAX_X = HALF_SPAN + 40;
export const WORLD_MIN_Z = -HALF_SPAN - 40;
export const WORLD_MAX_Z = HALF_SPAN + DOCK_DEPTH;

/** Road centreline coordinate for grid line i (0..GRID). */
export const roadCoord = (i: number): number => -HALF_SPAN + i * PITCH;

export interface RoadNode {
  id: number;
  i: number;
  j: number;
  x: number;
  z: number;
  neighbors: number[];
}

export type BlockKind = 'buildings' | 'park' | 'parking' | 'safehouse';

export interface Block {
  col: number;
  row: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  kind: BlockKind;
}

export interface Lot {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  style: number;
}

export interface Locations {
  cellarSpawn: V3;
  cellarSpawnYaw: number;
  cellarCar: V3;
  cellarCarYaw: number;
  cellarGarage: V3;
  pier9: V3;
  pier9Car: V3;
  pier9CarYaw: number;
  /** Night Market (the open 'parking' block, col 4 row 4): meeting point inside its west lane */
  nightMarket: V3;
  marketCar: V3;
  marketCarYaw: number;
  /** Crane Tower (block col 2 row 1): kerbside drop-off on the road south of the tower */
  craneTower: V3;
  towerCar: V3;
  towerCarYaw: number;
  /** Hollow Saints' yard: open dock area east of the container stacks */
  saintsYard: V3;
  yardCar: V3;
  yardCarYaw: number;
}

/** Deterministic PRNG (mulberry32) so the city is identical on every machine and in tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class CityLayout {
  readonly nodes: RoadNode[] = [];
  readonly blocks: Block[] = [];
  readonly lots: Lot[] = [];
  readonly locations: Locations;

  constructor(seed = 1337) {
    const rand = rng(seed);
    for (let j = 0; j <= GRID; j++) {
      for (let i = 0; i <= GRID; i++) {
        this.nodes.push({ id: this.nodeId(i, j), i, j, x: roadCoord(i), z: roadCoord(j), neighbors: [] });
      }
    }
    for (const n of this.nodes) {
      const add = (i: number, j: number) => {
        if (i >= 0 && i <= GRID && j >= 0 && j <= GRID) n.neighbors.push(this.nodeId(i, j));
      };
      add(n.i + 1, n.j);
      add(n.i - 1, n.j);
      add(n.i, n.j + 1);
      add(n.i, n.j - 1);
    }

    for (let row = 0; row < GRID; row++) {
      for (let col = 0; col < GRID; col++) {
        const minX = roadCoord(col) + ROAD_WIDTH / 2;
        const minZ = roadCoord(row) + ROAD_WIDTH / 2;
        let kind: BlockKind = 'buildings';
        if (col === 0 && row === 0) kind = 'safehouse';
        else if ((col === 3 && row === 2) || (col === 1 && row === 4)) kind = 'park';
        else if (col === 4 && row === 4) kind = 'parking';
        const block: Block = { col, row, minX, maxX: minX + BLOCK, minZ, maxZ: minZ + BLOCK, kind };
        this.blocks.push(block);
        if (kind === 'buildings') this.fillLots(block, rand);
      }
    }

    // The Cellar: safehouse in the north-west block. Building on the west side, a flush
    // forecourt + garage canopy on the east side opening onto road x = roadCoord(1).
    const sb = this.blocks[0];
    this.locations = {
      cellarSpawn: { x: sb.minX + 33, y: 1.2, z: sb.minZ + 26 },
      cellarSpawnYaw: Math.PI / 2,
      cellarCar: { x: sb.minX + 43, y: 1.0, z: sb.minZ + 30 },
      cellarCarYaw: Math.PI / 2, // facing east, toward the road
      cellarGarage: { x: sb.minX + 43, y: 0, z: sb.minZ + 48 },
      pier9: { x: roadCoord(4), y: 0, z: HALF_SPAN + 45 },
      pier9Car: { x: roadCoord(4) - 6, y: 1.0, z: HALF_SPAN + 40 },
      pier9CarYaw: Math.PI,
      ...this.storyLocations(),
    };
  }

  private storyLocations() {
    const market = this.blocks[4 * GRID + 4];
    const tower = this.blocks[1 * GRID + 2];
    const mz = (market.minZ + market.maxZ) / 2;
    const tx = (tower.minX + tower.maxX) / 2;
    const towerKerbZ = tower.maxZ + ROAD_WIDTH / 2 - LANE_OFFSET; // westbound lane of the road south of the tower
    return {
      nightMarket: { x: market.minX + 16, y: 0, z: mz },
      marketCar: { x: market.minX + 8, y: 1.0, z: mz },
      marketCarYaw: -Math.PI / 2, // facing west, out to the road
      craneTower: { x: tx, y: 0, z: towerKerbZ },
      towerCar: { x: tx + 10, y: 1.0, z: towerKerbZ },
      towerCarYaw: -Math.PI / 2,
      saintsYard: { x: roadCoord(GRID) - 38, y: 0, z: HALF_SPAN + 34 },
      yardCar: { x: roadCoord(GRID) - 44, y: 1.0, z: HALF_SPAN + 28 },
      yardCarYaw: Math.PI, // facing north, toward the city
    };
  }

  nodeId(i: number, j: number): number {
    return j * (GRID + 1) + i;
  }

  node(id: number): RoadNode {
    return this.nodes[id];
  }

  /** Nearest intersection to a world position. */
  nearestNode(x: number, z: number): RoadNode {
    const i = Math.max(0, Math.min(GRID, Math.round((x + HALF_SPAN) / PITCH)));
    const j = Math.max(0, Math.min(GRID, Math.round((z + HALF_SPAN) / PITCH)));
    return this.nodes[this.nodeId(i, j)];
  }

  /** Shortest path of node ids (BFS; all edges equal length on a grid). */
  route(fromId: number, toId: number): number[] {
    if (fromId === toId) return [fromId];
    const prev = new Map<number, number>();
    const queue = [fromId];
    prev.set(fromId, -1);
    while (queue.length) {
      const cur = queue.shift()!;
      if (cur === toId) break;
      for (const n of this.nodes[cur].neighbors) {
        if (!prev.has(n)) {
          prev.set(n, cur);
          queue.push(n);
        }
      }
    }
    if (!prev.has(toId)) return [];
    const path: number[] = [];
    for (let c = toId; c !== -1; c = prev.get(c)!) path.push(c);
    return path.reverse();
  }

  /** Point on the right-hand lane of the road from node a to node b, at parameter t (0..1). */
  lanePoint(a: RoadNode, b: RoadNode, t: number): V3 {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const fx = dx / len;
    const fz = dz / len;
    // right of travel direction = (-fz, fx)
    return { x: a.x + dx * t - fz * LANE_OFFSET, y: 0, z: a.z + dz * t + fx * LANE_OFFSET };
  }

  /** Whether a point lies on a road surface (between kerbs) – used for spawning and AI. */
  isOnRoad(x: number, z: number): boolean {
    const near = (c: number) => {
      const k = Math.round((c + HALF_SPAN) / PITCH);
      return k >= 0 && k <= GRID && Math.abs(c - roadCoord(k)) <= ROAD_WIDTH / 2;
    };
    const inside = x >= -HALF_SPAN - ROAD_WIDTH / 2 && x <= HALF_SPAN + ROAD_WIDTH / 2 && z >= -HALF_SPAN - ROAD_WIDTH / 2 && z <= HALF_SPAN + ROAD_WIDTH / 2;
    return inside && (near(x) || near(z));
  }

  /** Closed sidewalk loop (clockwise) around a block, inset from the kerb. */
  sidewalkLoop(b: Block): V3[] {
    const inset = SIDEWALK / 2;
    return [
      { x: b.minX + inset, y: CURB_HEIGHT, z: b.minZ + inset },
      { x: b.maxX - inset, y: CURB_HEIGHT, z: b.minZ + inset },
      { x: b.maxX - inset, y: CURB_HEIGHT, z: b.maxZ - inset },
      { x: b.minX + inset, y: CURB_HEIGHT, z: b.maxZ - inset },
    ];
  }

  private fillLots(b: Block, rand: () => number): void {
    const inner = BLOCK - SIDEWALK * 2;
    const x0 = b.minX + SIDEWALK;
    const z0 = b.minZ + SIDEWALK;
    // Taller towers toward the centre of the district.
    const centrality = 1 - Math.hypot(b.col - 2.5, b.row - 2.5) / 3.6;
    const split = rand();
    const cells: { x: number; z: number; w: number; d: number }[] = [];
    if (split < 0.3) cells.push({ x: 0, z: 0, w: inner, d: inner });
    else if (split < 0.6) {
      cells.push({ x: 0, z: 0, w: inner / 2, d: inner }, { x: inner / 2, z: 0, w: inner / 2, d: inner });
    } else {
      const h = inner / 2;
      cells.push({ x: 0, z: 0, w: h, d: h }, { x: h, z: 0, w: h, d: h }, { x: 0, z: h, w: h, d: h }, { x: h, z: h, w: h, d: h });
    }
    for (const c of cells) {
      const gap = 1.5;
      const w = c.w - gap * 2;
      const d = c.d - gap * 2;
      const base = 10 + rand() * 18;
      const h = base + Math.max(0, centrality) * (25 + rand() * 45);
      this.lots.push({ x: x0 + c.x + c.w / 2, z: z0 + c.z + c.d / 2, w, d, h, style: Math.floor(rand() * 4) });
    }
  }
}
