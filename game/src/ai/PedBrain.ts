/**
 * Pure (three.js-free) decision logic for the pedestrian crowd, so it can be unit tested:
 * sidewalk-loop geometry, zebra-crossing routes and the "is it safe to cross" gate, group
 * formation and conversation slots, panic flee direction and the sidewalk ring constraint.
 */

export interface XZ {
  x: number;
  z: number;
}

/** Axis-aligned block rectangle (kerb to kerb). */
export interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Sidewalk centre-line inset from the kerb (matches CityLayout.sidewalkLoop: SIDEWALK / 2). */
export const LOOP_INSET = 2;

export const loopSide = (b: Rect): number => b.maxX - b.minX - LOOP_INSET * 2;
export const loopPerimeter = (b: Rect): number => loopSide(b) * 4;

/** Loop corners, clockwise from (minX, minZ) — same order as CityLayout.sidewalkLoop. */
export function loopCorners(b: Rect): XZ[] {
  const i = LOOP_INSET;
  return [
    { x: b.minX + i, z: b.minZ + i },
    { x: b.maxX - i, z: b.minZ + i },
    { x: b.maxX - i, z: b.maxZ - i },
    { x: b.minX + i, z: b.maxZ - i },
  ];
}

/** Point on the loop at arc length s, offset `lateral` toward the block interior. */
export function loopPoint(b: Rect, s: number, lateral: number): XZ {
  const side = loopSide(b);
  const per = side * 4;
  let t = ((s % per) + per) % per;
  const k = Math.min(3, Math.floor(t / side));
  t -= k * side;
  const c = loopCorners(b);
  const a = c[k];
  const e = c[(k + 1) % 4];
  const dx = (e.x - a.x) / side;
  const dz = (e.z - a.z) / side;
  return { x: a.x + dx * t - dz * lateral, z: a.z + dz * t + dx * lateral };
}

/** Inverse of loopPoint: nearest arc length and lateral offset (clamped) for a position. */
export function projectToLoop(b: Rect, p: XZ, maxLateral = 1.7): { s: number; lateral: number } {
  const c = loopCorners(b);
  const side = loopSide(b);
  let best = { s: 0, lateral: 0, d: Infinity };
  for (let k = 0; k < 4; k++) {
    const a = c[k];
    const e = c[(k + 1) % 4];
    const dx = (e.x - a.x) / side;
    const dz = (e.z - a.z) / side;
    const t = Math.max(0, Math.min(side, (p.x - a.x) * dx + (p.z - a.z) * dz));
    const qx = a.x + dx * t;
    const qz = a.z + dz * t;
    const d = Math.hypot(p.x - qx, p.z - qz);
    if (d < best.d) {
      // interior normal is (-dz, dx)
      const lat = (p.x - qx) * -dz + (p.z - qz) * dx;
      best = { s: k * side + t, lateral: Math.max(-maxLateral, Math.min(maxLateral, lat)), d };
    }
  }
  return { s: best.s, lateral: best.lateral };
}

/**
 * Keep a free-moving (fleeing) pedestrian on its block's sidewalk ring: inside the kerb
 * (with a little gutter) and outside the building line.
 */
export function constrainToRing(b: Rect, p: XZ, sidewalk = 4, gutter = 0.6): XZ {
  let x = Math.max(b.minX - gutter, Math.min(b.maxX + gutter, p.x));
  let z = Math.max(b.minZ - gutter, Math.min(b.maxZ + gutter, p.z));
  const ix0 = b.minX + sidewalk - 0.3;
  const ix1 = b.maxX - sidewalk + 0.3;
  const iz0 = b.minZ + sidewalk - 0.3;
  const iz1 = b.maxZ - sidewalk + 0.3;
  if (x > ix0 && x < ix1 && z > iz0 && z < iz1) {
    // inside the building line: push out through the nearest face
    const d = [x - ix0, ix1 - x, z - iz0, iz1 - z];
    const m = d.indexOf(Math.min(...d));
    if (m === 0) x = ix0;
    else if (m === 1) x = ix1;
    else if (m === 2) z = iz0;
    else z = iz1;
  }
  return { x, z };
}

// ------------------------------------------------------------------ zebra crossings

export interface CrossingRoute {
  /** kerb-side start (on this block's loop corner) */
  from: XZ;
  /** far kerb (corner of the neighbouring block's loop) */
  to: XZ;
  /** centre of the zebra (used by the traffic gate) */
  mid: XZ;
  /** neighbour block column / row offsets */
  dCol: number;
  dRow: number;
  /** corner index of the destination loop */
  toCorner: number;
}

/**
 * The two crossings available at loop corner `corner` of block b: across the road on the
 * x-side (to the block at col ± 1) and on the z-side (row ± 1). CityBuilder draws a zebra on
 * every intersection approach, ROAD_WIDTH / 2 + 1.8 m from the node — i.e. on the loop corner
 * line, so the walk runs straight from corner to corner.
 */
export function crossingsAtCorner(b: Rect, corner: number, roadWidth: number): CrossingRoute[] {
  const c = loopCorners(b)[corner];
  const sx = corner === 0 || corner === 3 ? -1 : 1; // which x side of the block this corner is on
  const sz = corner === 0 || corner === 1 ? -1 : 1;
  const span = roadWidth + LOOP_INSET * 2;
  // across the x-side road: same z, x shifted by the road; lands on the mirrored corner
  const xTo = { x: c.x + sx * span, z: c.z };
  const zTo = { x: c.x, z: c.z + sz * span };
  const mirrorX = [1, 0, 3, 2][corner];
  const mirrorZ = [3, 2, 1, 0][corner];
  return [
    { from: c, to: xTo, mid: { x: (c.x + xTo.x) / 2, z: c.z }, dCol: sx, dRow: 0, toCorner: mirrorX },
    { from: c, to: zTo, mid: { x: c.x, z: (c.z + zTo.z) / 2 }, dCol: 0, dRow: sz, toCorner: mirrorZ },
  ];
}

/**
 * Crossing gate: only step onto the road when no vehicle is within `radius` of the zebra
 * centre (and nothing fast is about to arrive).
 */
export function crossingClear(mid: XZ, cars: { pos: XZ; vel?: XZ }[], radius = 25, stillIgnoreBeyond = 3.5): boolean {
  for (const c of cars) {
    const dx = c.pos.x - mid.x;
    const dz = c.pos.z - mid.z;
    const d = Math.hypot(dx, dz);
    const sp = c.vel ? Math.hypot(c.vel.x, c.vel.z) : Infinity;
    // parked cars / cars already waiting for the crossing do not hold people back
    if (sp < 0.5 && d > stillIgnoreBeyond) continue;
    if (d < radius) return false;
    if (c.vel) {
      // approaching fast: would reach the crossing within ~4 s
      if (sp > 1 && -(dx * c.vel.x + dz * c.vel.z) / (d * sp) > 0.7 && d < radius + sp * 4) return false;
    }
  }
  return true;
}

// ------------------------------------------------------------------ groups

export interface GroupCandidate {
  x: number;
  z: number;
  /** may join a group right now (walking, not busy) */
  free: boolean;
}

/**
 * Pick a conversation group around `self`: the nearest free candidates within `radius`
 * (up to maxSize including self). Returns indices (self first) or [] if nobody is near.
 */
export function pickGroup(self: number, cands: GroupCandidate[], maxSize = 3, radius = 8): number[] {
  const me = cands[self];
  if (!me) return [];
  const near = cands
    .map((c, i) => ({ i, d: Math.hypot(c.x - me.x, c.z - me.z), c }))
    .filter((o) => o.i !== self && o.c.free && o.d <= radius)
    .sort((a, b) => a.d - b.d)
    .slice(0, Math.max(0, maxSize - 1))
    .map((o) => o.i);
  return near.length ? [self, ...near] : [];
}

/** Standing slots for n people around a centre, each facing the centre. */
export function groupSlots(center: XZ, n: number, radius = 0.62, start = 0): { x: number; z: number; heading: number }[] {
  const out: { x: number; z: number; heading: number }[] = [];
  for (let i = 0; i < n; i++) {
    const a = start + (i * Math.PI * 2) / n;
    const x = center.x + Math.sin(a) * radius;
    const z = center.z + Math.cos(a) * radius;
    out.push({ x, z, heading: Math.atan2(center.x - x, center.z - z) });
  }
  return out;
}

// ------------------------------------------------------------------ panic

/**
 * Flee heading (radians, atan2(dx, dz) convention) away from a threat, randomised inside a
 * cone of ±coneHalf; u in [0, 1).
 */
export function fleeHeading(pos: XZ, threat: XZ, u: number, coneHalf = 0.6): number {
  let dx = pos.x - threat.x;
  let dz = pos.z - threat.z;
  if (Math.hypot(dx, dz) < 1e-3) {
    dx = 0;
    dz = 1;
  }
  return Math.atan2(dx, dz) + (u * 2 - 1) * coneHalf;
}

/** Whether a panicking pedestrian cowers instead of running (close to gunfire, some people freeze). */
export function shouldCower(dist: number, u: number, gunfire: boolean): boolean {
  if (!gunfire) return false;
  return dist < 14 && u < 0.3;
}
