/**
 * Pure ballistics helpers (no Three.js / Rapier): ray vs upright capsule (people have no
 * physics colliders), spread cone sampling and the melee reach test. Unit-tested.
 */
import type { V3 } from '../../shared/math';

/**
 * Distance along a normalised ray to an upright capsule standing on `feet`
 * (segment from feet+radius to feet+height-radius), or -1 when missed / beyond maxT.
 */
export function rayCapsule(o: V3, d: V3, feet: V3, height: number, radius: number, maxT: number): number {
  // closest approach between the ray and the capsule's vertical axis, solved in 2D (XZ) first
  const ox = o.x - feet.x;
  const oz = o.z - feet.z;
  const a = d.x * d.x + d.z * d.z;
  const y0 = feet.y + radius;
  const y1 = feet.y + height - radius;
  let best = -1;
  if (a > 1e-8) {
    const b = 2 * (ox * d.x + oz * d.z);
    const c = ox * ox + oz * oz - radius * radius;
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / (2 * a);
      if (t >= 0 && t <= maxT) {
        const y = o.y + d.y * t;
        if (y >= y0 && y <= y1) best = t;
      }
    }
  }
  // end caps (spheres)
  for (const cy of [y0, y1]) {
    const t = raySphere(o, d, { x: feet.x, y: cy, z: feet.z }, radius, maxT);
    if (t >= 0 && (best < 0 || t < best)) best = t;
  }
  return best;
}

export function raySphere(o: V3, d: V3, c: V3, r: number, maxT: number): number {
  const lx = o.x - c.x;
  const ly = o.y - c.y;
  const lz = o.z - c.z;
  const b = lx * d.x + ly * d.y + lz * d.z;
  const cc = lx * lx + ly * ly + lz * lz - r * r;
  const disc = b * b - cc;
  if (disc < 0) return -1;
  const s = Math.sqrt(disc);
  let t = -b - s;
  if (t < 0) t = -b + s;
  return t >= 0 && t <= maxT ? t : -1;
}

/**
 * Perturb a normalised direction by a random angle up to `halfAngle` (uniform over the cone's disc).
 * `r1`, `r2` in [0,1) are injected so tests are deterministic.
 */
export function spreadDir(d: V3, halfAngle: number, r1: number, r2: number): V3 {
  if (halfAngle <= 0) return { ...d };
  // orthonormal basis around d
  const up = Math.abs(d.y) < 0.95 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  let ux = up.y * d.z - up.z * d.y;
  let uy = up.z * d.x - up.x * d.z;
  let uz = up.x * d.y - up.y * d.x;
  const ul = Math.hypot(ux, uy, uz);
  ux /= ul; uy /= ul; uz /= ul;
  const vx = d.y * uz - d.z * uy;
  const vy = d.z * ux - d.x * uz;
  const vz = d.x * uy - d.y * ux;
  const ang = Math.sqrt(r1) * halfAngle;
  const phi = r2 * Math.PI * 2;
  const s = Math.tan(ang);
  const x = d.x + (ux * Math.cos(phi) + vx * Math.sin(phi)) * s;
  const y = d.y + (uy * Math.cos(phi) + vy * Math.sin(phi)) * s;
  const z = d.z + (uz * Math.cos(phi) + vz * Math.sin(phi)) * s;
  const l = Math.hypot(x, y, z);
  return { x: x / l, y: y / l, z: z / l };
}

/** Is `target` within melee reach in front of an attacker at `from` facing `yaw`? */
export function inMeleeReach(from: V3, yaw: number, target: V3, reach: number, halfAngle = 0.9): boolean {
  const dx = target.x - from.x;
  const dz = target.z - from.z;
  const d = Math.hypot(dx, dz);
  if (d > reach || Math.abs(target.y - from.y) > 1.6) return false;
  if (d < 0.35) return true;
  const cos = (dx * Math.sin(yaw) + dz * Math.cos(yaw)) / d;
  return cos >= Math.cos(halfAngle);
}

/** Closest point parameter on a ray to a point (clamped >= 0). */
export function closestT(o: V3, d: V3, p: V3): number {
  return Math.max(0, (p.x - o.x) * d.x + (p.y - o.y) * d.y + (p.z - o.z) * d.z);
}
