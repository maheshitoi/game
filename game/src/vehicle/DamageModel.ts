/**
 * Pure vehicle-damage maths (no Three.js, no DOM) so it can be unit-tested:
 *  - mapping a physics contact point onto the visual model's bounds
 *  - soft-body-style dent: vertices near the hit move inward with a smooth falloff, capped per vertex
 *  - which corner light an impact breaks
 *  - the car camera cycle (chase -> hood -> cockpit)
 * Frames: +X left, +Y up, +Z forward (same as VehiclePhysics and the car models).
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Box {
  min: Vec3;
  max: Vec3;
}

/** Corner order used everywhere: front-left, front-right, rear-left, rear-right. */
export const Corner = { FL: 0, FR: 1, RL: 2, RR: 3 } as const;

/** Map a point on the physics box (half extents h, centred at origin) onto the visual bounds. */
export function physicsToVisual(p: Vec3, h: Vec3, bounds: Box): Vec3 {
  const cx = (bounds.min.x + bounds.max.x) / 2;
  const cy = (bounds.min.y + bounds.max.y) / 2;
  const cz = (bounds.min.z + bounds.max.z) / 2;
  const sx = (bounds.max.x - bounds.min.x) / 2;
  const sy = (bounds.max.y - bounds.min.y) / 2;
  const sz = (bounds.max.z - bounds.min.z) / 2;
  const u = (v: number, e: number) => Math.max(-1, Math.min(1, v / Math.max(1e-6, e)));
  // keep impacts off the roof/underside: most real hits are in the bumper/door band
  const uy = Math.max(-0.55, Math.min(0.25, u(p.y, h.y)));
  return { x: cx + u(p.x, h.x) * sx, y: cy + uy * sy, z: cz + u(p.z, h.z) * sz };
}

/** Dent radius (m) and depth (m) for an impact of `strength` m/s velocity change. */
export function dentSize(strength: number): { radius: number; depth: number } {
  const s = Math.max(0, strength - 3);
  // tuned on real crashes: a ~80 km/h hit into a car is only ~10 m/s of dv (the other car gives way),
  // which should still read as a clearly caved-in corner (~14 cm), while kerb taps stay subtle
  return { radius: Math.min(1.15, 0.45 + s * 0.06), depth: Math.min(0.2, s * 0.02) };
}

/** Deterministic hash noise in [0,1) for a position (same vertex in different meshes -> same value). */
export function hash3(x: number, y: number, z: number): number {
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return h - Math.floor(h);
}

export interface DentParams {
  /** hit point in mesh coordinates */
  hit: Vec3;
  /** unit push direction (into the car) */
  push: Vec3;
  radius: number;
  depth: number;
  /** max distance any vertex may end up from its original position */
  maxDent: number;
}

/**
 * Deform `pos` (xyz triplets, modified in place) around the hit. `orig` holds the undamaged positions and
 * caps the total displacement. `nor` (optional) is tilted for crumpled shading. Returns the vertex count moved.
 */
export function applyDent(pos: Float32Array, orig: ArrayLike<number>, d: DentParams, nor?: Float32Array): number {
  const { hit, push, radius, depth, maxDent } = d;
  const r2 = radius * radius;
  const maxD2 = maxDent * maxDent;
  let moved = 0;
  for (let i = 0; i < pos.length; i += 3) {
    const ox = orig[i];
    const oy = orig[i + 1];
    const oz = orig[i + 2];
    const dx = ox - hit.x;
    const dy = oy - hit.y;
    const dz = oz - hit.z;
    const dist2 = dx * dx + dy * dy + dz * dz;
    if (dist2 >= r2) continue;
    const t = 1 - Math.sqrt(dist2) / radius;
    const fall = t * t * (3 - 2 * t); // smoothstep falloff
    const n = hash3(ox, oy, oz);
    const amt = depth * fall * (0.7 + 0.6 * n);
    let px = pos[i] + push.x * amt;
    let py = pos[i + 1] + push.y * amt - amt * 0.15 * (n - 0.3); // a little crumple jitter
    let pz = pos[i + 2] + push.z * amt;
    // cap the total displacement from the undamaged shape
    const ex = px - ox;
    const ey = py - oy;
    const ez = pz - oz;
    const e2 = ex * ex + ey * ey + ez * ez;
    if (e2 > maxD2) {
      const k = maxDent / Math.sqrt(e2);
      px = ox + ex * k;
      py = oy + ey * k;
      pz = oz + ez * k;
    }
    pos[i] = px;
    pos[i + 1] = py;
    pos[i + 2] = pz;
    if (nor) {
      // crumpled panels: tilt the normal by position noise (scaled by how hard this spot was hit)
      const k = fall * Math.min(1, depth * 6);
      let nx = nor[i] + (hash3(oy, oz, ox) - 0.5) * 1.3 * k - push.x * 0.25 * k;
      let ny = nor[i + 1] + (hash3(oz, ox, oy) - 0.5) * 1.3 * k;
      let nz = nor[i + 2] + (n - 0.5) * 1.3 * k - push.z * 0.25 * k;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      nor[i] = nx;
      nor[i + 1] = ny;
      nor[i + 2] = nz;
    }
    moved++;
  }
  return moved;
}

/**
 * Loose bumper: vertices low at the hit end of the car sag down and out once that end is badly damaged.
 * `end` is +1 (front) or -1 (rear); `side` +1 left / -1 right / 0 both. Capped like applyDent.
 */
export function sagBumper(pos: Float32Array, orig: ArrayLike<number>, bounds: Box, end: 1 | -1, side: number, amount: number, maxDent: number): void {
  const zEdge = end > 0 ? bounds.max.z : bounds.min.z;
  const len = bounds.max.z - bounds.min.z;
  const yLow = bounds.min.y + (bounds.max.y - bounds.min.y) * 0.42;
  const halfW = (bounds.max.x - bounds.min.x) / 2 || 1;
  const maxD2 = maxDent * maxDent;
  for (let i = 0; i < pos.length; i += 3) {
    const ox = orig[i];
    const oy = orig[i + 1];
    const oz = orig[i + 2];
    const along = (oz - zEdge) * end * -1; // 0 at the bumper face, grows into the car
    if (along > len * 0.12 || oy > yLow) continue;
    const zf = 1 - along / (len * 0.12);
    // hangs from the opposite corner: the hit side drops the most
    const sx = side === 0 ? 1 : Math.max(0, Math.min(1, 0.5 + (ox / halfW) * side * 0.5));
    const k = amount * zf * zf * sx;
    let py = pos[i + 1] - k;
    let pz = pos[i + 2] + end * k * 0.35;
    const ey = py - oy;
    const ez = pz - oz;
    const ex = pos[i] - ox;
    const e2 = ex * ex + ey * ey + ez * ez;
    if (e2 > maxD2) {
      const c = maxDent / Math.sqrt(e2);
      py = oy + ey * c;
      pz = oz + ez * c;
    }
    pos[i + 1] = py;
    pos[i + 2] = pz;
  }
}

/**
 * Which corner light an impact at physics-local point `p` breaks, or -1 when the hit is not near a
 * corner light or too weak. hz = half length of the collider.
 */
export function cornerHit(p: Vec3, hz: number, strength: number, threshold = 6): number {
  if (strength < threshold) return -1;
  if (Math.abs(p.z) < hz * 0.55) return -1; // a door hit does not reach the lamps
  const left = p.x >= 0;
  if (p.z > 0) return left ? Corner.FL : Corner.FR;
  return left ? Corner.RL : Corner.RR;
}

export type CarCameraMode = 'car' | 'hood' | 'cockpit';

/** C / R3 cycle: chase -> hood -> cockpit (only when the car has an interior) -> chase. */
export function nextCarCamera(mode: string, hasCockpit: boolean): CarCameraMode {
  if (mode === 'car') return 'hood';
  if (mode === 'hood') return hasCockpit ? 'cockpit' : 'car';
  return 'car';
}

/** Indicator blink: on for the first 55% of each 0.72 s period. */
export function blinkOn(t: number, phase = 0): boolean {
  const p = (t + phase) / 0.72;
  return p - Math.floor(p) < 0.55;
}

/** Steering wheel angle (rad) for a road-wheel steer angle, ~2.4 turns lock-to-lock style ratio. */
export function steeringWheelAngle(steer: number, maxSteer: number): number {
  const f = Math.max(-1, Math.min(1, steer / Math.max(1e-3, maxSteer)));
  return f * 2.4;
}
