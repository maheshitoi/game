import { describe, it, expect } from 'vitest';
import { CityLayout, GRID, roadCoord, HALF_SPAN, ROAD_WIDTH, SIDEWALK } from '../src/world/CityLayout';

describe('CityLayout', () => {
  const city = new CityLayout();

  it('builds a fully connected road grid', () => {
    expect(city.nodes.length).toBe((GRID + 1) ** 2);
    for (const a of city.nodes) {
      for (const b of city.nodes) expect(city.route(a.id, b.id).length).toBeGreaterThan(0);
    }
  });

  it('routes are shortest Manhattan paths', () => {
    const a = city.node(city.nodeId(0, 0));
    const b = city.node(city.nodeId(4, 6));
    expect(city.route(a.id, b.id).length).toBe(4 + 6 + 1);
  });

  it('is deterministic for a given seed', () => {
    const again = new CityLayout();
    expect(again.lots).toEqual(city.lots);
  });

  it('lanes are on the right-hand side of travel', () => {
    const a = city.node(city.nodeId(2, 2));
    const east = city.node(city.nodeId(3, 2));
    const p = city.lanePoint(a, east, 0.5);
    // travelling +X, right side is +Z
    expect(p.z).toBeGreaterThan(a.z);
    expect(city.isOnRoad(p.x, p.z)).toBe(true);
  });

  it('buildings never intrude on roads or sidewalks', () => {
    for (const lot of city.lots) {
      for (const [x, z] of [[lot.x - lot.w / 2, lot.z - lot.d / 2], [lot.x + lot.w / 2, lot.z + lot.d / 2]]) {
        expect(city.isOnRoad(x, z)).toBe(false);
      }
      expect(lot.w).toBeGreaterThan(5);
      expect(lot.h).toBeGreaterThan(9);
    }
    // a lot edge is at least a sidewalk away from its block's kerb
    const b = city.blocks.find((bb) => bb.kind === 'buildings')!;
    const inBlock = city.lots.filter((l) => l.x > b.minX && l.x < b.maxX && l.z > b.minZ && l.z < b.maxZ);
    for (const l of inBlock) expect(l.x - l.w / 2).toBeGreaterThanOrEqual(b.minX + SIDEWALK);
  });

  it('mission locations are reachable and sensible', () => {
    const L = city.locations;
    const sb = city.blocks[0];
    expect(sb.kind).toBe('safehouse');
    expect(L.cellarCar.x).toBeGreaterThan(sb.minX);
    expect(L.cellarCar.x).toBeLessThan(sb.maxX);
    // Pier 9 is in the docks, south of the last road
    expect(L.pier9.z).toBeGreaterThan(HALF_SPAN + ROAD_WIDTH / 2);
    expect(Math.abs(L.pier9.x - roadCoord(4))).toBeLessThan(1);
    expect(Math.hypot(L.pier9.x - L.cellarCar.x, L.pier9.z - L.cellarCar.z)).toBeGreaterThan(300);
  });

  it('story locations sit on drivable ground in the right places', () => {
    const L = city.locations;
    const market = city.blocks.find((b) => b.kind === 'parking')!;
    expect(L.nightMarket.x).toBeGreaterThan(market.minX);
    expect(L.nightMarket.x).toBeLessThan(market.minX + 30);
    expect(city.isOnRoad(L.craneTower.x, L.craneTower.z)).toBe(true);
    expect(city.isOnRoad(L.towerCar.x, L.towerCar.z)).toBe(true);
    expect(L.saintsYard.z).toBeGreaterThan(HALF_SPAN + ROAD_WIDTH / 2);
    // no building lot overlaps a story location
    for (const p of [L.nightMarket, L.marketCar, L.craneTower, L.towerCar, L.saintsYard, L.yardCar]) {
      for (const lot of city.lots) {
        const inside = Math.abs(p.x - lot.x) < lot.w / 2 + 2 && Math.abs(p.z - lot.z) < lot.d / 2 + 2;
        expect(inside).toBe(false);
      }
    }
  });

  it('nearestNode clamps to the grid', () => {
    expect(city.nearestNode(-9999, -9999).id).toBe(city.nodeId(0, 0));
    expect(city.nearestNode(9999, 9999).id).toBe(city.nodeId(GRID, GRID));
  });
});
