import { describe, it, expect } from 'vitest';
import {
  constrainToRing, crossingClear, crossingsAtCorner, fleeHeading, groupSlots, loopCorners, loopPerimeter, loopPoint,
  pickGroup, projectToLoop, shouldCower,
} from '../src/ai/PedBrain';
import { CityLayout, ROAD_WIDTH, SIDEWALK } from '../src/world/CityLayout';

const B = { minX: 7, maxX: 71, minZ: 7, maxZ: 71 };

describe('sidewalk loop geometry', () => {
  it('matches CityLayout.sidewalkLoop corners', () => {
    const layout = new CityLayout();
    const b = layout.blocks[0];
    const a = layout.sidewalkLoop(b);
    const c = loopCorners(b);
    a.forEach((p, i) => {
      expect(c[i].x).toBeCloseTo(p.x);
      expect(c[i].z).toBeCloseTo(p.z);
    });
  });

  it('loopPoint / projectToLoop round-trip, positive lateral points inward', () => {
    for (const s of [5, 70, 130, 200, 233]) {
      for (const lat of [-1.2, 0, 1.5]) {
        const p = loopPoint(B, s, lat);
        const r = projectToLoop(B, p);
        expect(r.s).toBeCloseTo(s, 4);
        expect(r.lateral).toBeCloseTo(lat, 4);
      }
    }
    const inner = loopPoint(B, 30, 1);
    expect(inner.z).toBeGreaterThan(loopPoint(B, 30, 0).z); // first side runs along minZ; inward is +z
    expect(loopPerimeter(B)).toBe(240);
  });

  it('constrainToRing keeps fleeing people out of buildings and off the road', () => {
    const inBuilding = constrainToRing(B, { x: 30, z: 14 }, SIDEWALK);
    expect(inBuilding.z).toBeLessThanOrEqual(B.minZ + SIDEWALK);
    const onRoad = constrainToRing(B, { x: 30, z: -5 }, SIDEWALK);
    expect(onRoad.z).toBeGreaterThanOrEqual(B.minZ - 1);
    const ok = constrainToRing(B, { x: 30, z: 9 }, SIDEWALK);
    expect(ok).toEqual({ x: 30, z: 9 });
  });
});

describe('zebra crossings', () => {
  it('routes run corner to corner across the road, through the zebra', () => {
    const routes = crossingsAtCorner(B, 0, ROAD_WIDTH);
    const [xr, zr] = routes;
    expect(xr.from).toEqual({ x: 9, z: 9 });
    expect(xr.to.x).toBeCloseTo(9 - ROAD_WIDTH - 4);
    expect(xr.to.z).toBe(9);
    expect(xr.mid.x).toBeCloseTo(0); // road centreline between the blocks
    expect(xr.dCol).toBe(-1);
    expect(zr.to.z).toBeCloseTo(9 - ROAD_WIDTH - 4);
    expect(zr.dRow).toBe(-1);
    // CityBuilder puts the zebra ROAD_WIDTH/2 + 1.8 m from the node: within 0.3 m of the route line
    const zebraOffset = ROAD_WIDTH / 2 + 1.8;
    expect(Math.abs(B.minZ + 2 - (0 + zebraOffset))).toBeLessThan(0.3);
    // destination corner is the mirrored one on the neighbouring block
    expect(xr.toCorner).toBe(1);
    expect(zr.toCorner).toBe(3);
  });

  it('gate: waits while any moving car is within 25 m, crosses when clear', () => {
    const mid = { x: 0, z: 9 };
    expect(crossingClear(mid, [])).toBe(true);
    expect(crossingClear(mid, [{ pos: { x: 20, z: 9 }, vel: { x: -8, z: 0 } }])).toBe(false);
    expect(crossingClear(mid, [{ pos: { x: 26, z: 9 }, vel: { x: 0.2, z: 0 } }])).toBe(true);
    // fast car approaching from 60 m: would arrive within 4 s
    expect(crossingClear(mid, [{ pos: { x: 0, z: 70 }, vel: { x: 0, z: -15 } }])).toBe(false);
    // fast car driving away
    expect(crossingClear(mid, [{ pos: { x: 0, z: 40 }, vel: { x: 0, z: 15 } }])).toBe(true);
    // parked car 10 m away does not block; a stopped car right on the zebra does
    expect(crossingClear(mid, [{ pos: { x: 10, z: 3 }, vel: { x: 0, z: 0 } }])).toBe(true);
    expect(crossingClear(mid, [{ pos: { x: 1, z: 9 }, vel: { x: 0, z: 0 } }])).toBe(false);
  });
});

describe('conversation groups', () => {
  const cands = [
    { x: 0, z: 0, free: true },
    { x: 2, z: 0, free: true },
    { x: 0, z: 3, free: true },
    { x: 1, z: 1, free: false },
    { x: 30, z: 0, free: true },
  ];
  it('picks the nearest free people within range, self first, up to the size cap', () => {
    expect(pickGroup(0, cands, 3, 8)).toEqual([0, 1, 2]);
    expect(pickGroup(0, cands, 2, 8)).toEqual([0, 1]);
    expect(pickGroup(4, cands, 3, 8)).toEqual([]); // nobody near
  });
  it('slots surround the centre and face it', () => {
    const c = { x: 5, z: -3 };
    for (const s of groupSlots(c, 3, 0.6, 0.4)) {
      expect(Math.hypot(s.x - c.x, s.z - c.z)).toBeCloseTo(0.6);
      const fx = Math.sin(s.heading);
      const fz = Math.cos(s.heading);
      // heading vector points from the slot to the centre
      expect(fx * (c.x - s.x) + fz * (c.z - s.z)).toBeCloseTo(0.6);
    }
  });
});

describe('panic', () => {
  it('flees away from the threat inside the cone', () => {
    const pos = { x: 10, z: 0 };
    const threat = { x: 0, z: 0 };
    for (const u of [0, 0.25, 0.5, 0.75, 0.999]) {
      const h = fleeHeading(pos, threat, u, 0.6);
      const away = Math.sin(h) * 1; // dot with +x (away direction)
      expect(away).toBeGreaterThan(Math.cos(0.61));
    }
    expect(fleeHeading(pos, threat, 0.5)).toBeCloseTo(Math.PI / 2);
  });
  it('only some people close to gunfire cower', () => {
    expect(shouldCower(5, 0.1, true)).toBe(true);
    expect(shouldCower(5, 0.9, true)).toBe(false);
    expect(shouldCower(30, 0.1, true)).toBe(false);
    expect(shouldCower(5, 0.1, false)).toBe(false);
  });
});
