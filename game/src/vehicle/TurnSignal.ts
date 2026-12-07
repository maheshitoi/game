/**
 * [car-realism] AI turn signals: blink ~2 s before a turn at the next intersection and through the corner.
 * Pure (no Three.js) so it is unit-testable. Frame: +X is left, +Z forward (same as the car models).
 */
export interface NodeXZ {
  x: number;
  z: number;
}

/** A lane follower as seen by the signal logic (LaneFollower in src/ai/AiDriver.ts). */
export interface LaneLike {
  from: NodeXZ;
  to: NodeXZ;
  readonly nextNode: NodeXZ;
}

/** Turn from segment from->to into to->next: -1 left, 1 right, 0 straight on (< ~17 degrees). */
export function turnDirection(from: NodeXZ, to: NodeXZ, next: NodeXZ): -1 | 0 | 1 {
  const d1x = to.x - from.x;
  const d1z = to.z - from.z;
  const d2x = next.x - to.x;
  const d2z = next.z - to.z;
  const l = Math.hypot(d1x, d1z) * Math.hypot(d2x, d2z) || 1;
  const s = (d1x * d2z - d1z * d2x) / l; // sine of the turn angle; heading +Z, turning to +X (left) gives -1
  if (Math.abs(s) < 0.3) return 0;
  return s < 0 ? -1 : 1;
}

export class TurnSignal {
  private dir: -1 | 0 | 1 = 0;
  private hold = 0;

  /** Seconds the signal keeps blinking after the car has passed the junction node. */
  static readonly HOLD = 1.8;

  /** Current indicator for a car at (x, z) driving `speed` m/s along `lane`. */
  update(lane: LaneLike, x: number, z: number, speed: number, dt: number): -1 | 0 | 1 {
    const { from, to } = lane;
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const len = Math.hypot(dx, dz) || 1;
    const t = ((x - from.x) * dx + (z - from.z) * dz) / (len * len);
    const distToNode = (1 - t) * len;
    // ~2 s ahead of the junction (at least 14 m so slow cars still signal early)
    const dir = distToNode < Math.max(14, speed * 2.2 + 4) ? turnDirection(from, to, lane.nextNode) : 0;
    if (dir !== 0) {
      this.dir = dir;
      this.hold = TurnSignal.HOLD;
    } else if (this.hold > 0) {
      // the follower switches segment before the apex: keep blinking through the corner
      this.hold -= dt;
      if (this.hold <= 0) this.dir = 0;
    } else this.dir = 0;
    return this.dir;
  }

  reset(): void {
    this.dir = 0;
    this.hold = 0;
  }
}
