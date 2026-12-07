import { describe, it, expect } from 'vitest';
import { CityLayout, HALF_SPAN, ROAD_WIDTH, roadCoord } from '../src/world/CityLayout';
import { clampZoom, clampView, worldToScreen, screenToWorld, zoomAt, snapToRoad, fitZoom, landmarksOf, niceScale, routeLength, MAP_ZOOM_MAX, MAP_ZOOM_MIN } from '../src/ui/MapScreen';
import { unlockedMessages, messagesFor, PHONE_MESSAGES, CONTACTS, odessaHint, deliverySpot, deliverySpots, type HintContext } from '../src/ui/Phone';
import { STORY } from '../src/mission/missions/index';

const city = new CityLayout();

describe('map view transform', () => {
  const v = { cx: 30, cz: -40, zoom: 2 };
  it('world <-> screen round-trips', () => {
    const s = worldToScreen(v, 1280, 720, 100, 50);
    const w = screenToWorld(v, 1280, 720, s.sx, s.sy);
    expect(w.x).toBeCloseTo(100);
    expect(w.z).toBeCloseTo(50);
  });
  it('the view centre is the screen centre and north is up', () => {
    expect(worldToScreen(v, 800, 600, 30, -40)).toEqual({ sx: 400, sy: 300 });
    expect(worldToScreen(v, 800, 600, 30, -50).sy).toBeLessThan(300); // -Z (north) is up
  });
  it('zoomAt keeps the point under the cursor fixed', () => {
    const before = screenToWorld(v, 1000, 800, 200, 650);
    const z = zoomAt(v, 1000, 800, 200, 650, 1.7);
    const after = screenToWorld(z, 1000, 800, 200, 650);
    expect(z.zoom).toBeCloseTo(3.4);
    expect(after.x).toBeCloseTo(before.x, 4);
    expect(after.z).toBeCloseTo(before.z, 4);
  });
  it('clamps zoom and pan', () => {
    expect(clampZoom(100)).toBe(MAP_ZOOM_MAX);
    expect(clampZoom(0)).toBe(MAP_ZOOM_MIN);
    const c = clampView({ cx: 1e5, cz: -1e5, zoom: 1 });
    expect(c.cx).toBeLessThan(400);
    expect(c.cz).toBeGreaterThan(-400);
  });
  it('fit zoom shows the whole district', () => {
    const z = fitZoom(1000, 700);
    expect(z * (HALF_SPAN * 2)).toBeLessThanOrEqual(1000);
    expect(z * (HALF_SPAN * 2)).toBeLessThanOrEqual(700);
  });
});

describe('waypoint snapping', () => {
  it('snaps points inside blocks to the nearest road centreline', () => {
    const p = snapToRoad(roadCoord(2) + 10, roadCoord(3) + 30);
    expect(city.isOnRoad(p.x, p.z)).toBe(true);
    expect(p.x).toBe(roadCoord(2));
  });
  it('keeps points on the road where they are (along the road)', () => {
    const p = snapToRoad(roadCoord(1) + 2, 17);
    expect(p).toEqual({ x: roadCoord(1), y: 0, z: 17 });
  });
  it('leaves dock points alone and clamps far-out points into the district', () => {
    const dock = snapToRoad(40, HALF_SPAN + 30);
    expect(dock).toEqual({ x: 40, y: 0, z: HALF_SPAN + 30 });
    const far = snapToRoad(-5000, -5000);
    expect(far.x).toBeGreaterThanOrEqual(-HALF_SPAN);
    expect(far.z).toBeGreaterThanOrEqual(-HALF_SPAN);
    expect(city.isOnRoad(far.x, far.z)).toBe(true);
  });
  it('random picks inside the grid always land on a road', () => {
    for (let i = 0; i < 300; i++) {
      const x = (Math.sin(i * 12.9898) * 0.5) * HALF_SPAN * 2;
      const z = (Math.cos(i * 78.233) * 0.5) * HALF_SPAN * 2;
      const p = snapToRoad(x, z);
      expect(city.isOnRoad(p.x, p.z)).toBe(true);
    }
  });
});

describe('landmarks + helpers', () => {
  it('names the five story places at their layout positions', () => {
    const lm = landmarksOf(city);
    expect(lm.map((l) => l.name)).toEqual(['The Cellar', 'Night Market', 'Crane Tower', 'Pier 9', 'Saints Yard']);
    expect(lm[3].pos).toEqual(city.locations.pier9);
  });
  it('niceScale rounds to 1/2/5 steps', () => {
    expect(niceScale(43)).toBe(50);
    expect(niceScale(130)).toBe(100);
    expect(niceScale(260)).toBe(200);
  });
  it('routeLength sums segments', () => {
    expect(routeLength([{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 4 }, { x: 3, y: 0, z: 10 }])).toBe(11);
  });
});

describe('phone messages', () => {
  it('starts with only the always-on texts', () => {
    const m = unlockedMessages(() => false);
    expect(m.length).toBeGreaterThan(0);
    expect(m.every((x) => x.after === '')).toBe(true);
  });
  it('each story mission unlocks texts, all from known contacts', () => {
    for (const s of STORY) expect(messagesFor(s.id).length).toBeGreaterThan(0);
    for (const m of PHONE_MESSAGES) {
      expect(CONTACTS[m.from]).toBeTruthy();
      if (m.after) expect(STORY.some((s) => s.id === m.after)).toBe(true);
    }
    expect(new Set(PHONE_MESSAGES.map((m) => m.id)).size).toBe(PHONE_MESSAGES.length);
  });
  it('completion unlocks cumulatively in order', () => {
    const done = new Set(['midnight_escape']);
    const m = unlockedMessages((id) => done.has(id));
    expect(m.map((x) => x.id)).toContain('me1');
    expect(m.map((x) => x.id)).not.toContain('hs1');
    expect(unlockedMessages(() => true).length).toBe(PHONE_MESSAGES.length);
  });
});

describe('Odessa hints', () => {
  const base: HintContext = { heat: 0, missionRunning: false, objective: '', nextMission: null, carHealth: 1, hasWaypoint: true, cash: 0 };
  it('prioritises heat, then the job, then car damage, then the next mission', () => {
    expect(odessaHint({ ...base, heat: 4, missionRunning: true })).toMatch(/roadblocks/);
    expect(odessaHint({ ...base, heat: 1 })).toMatch(/tail/);
    expect(odessaHint({ ...base, missionRunning: true, objective: 'Reach Pier 9' })).toMatch(/Reach Pier 9/);
    expect(odessaHint({ ...base, carHealth: 0.2, nextMission: 'X' })).toMatch(/garage/);
    expect(odessaHint({ ...base, nextMission: 'Heat Signature' })).toMatch(/Heat Signature/);
    expect(odessaHint({ ...base, hasWaypoint: false })).toMatch(/waypoint/);
  });
});

describe('Tamsin car delivery', () => {
  it('drops the car on a road lane close to the player, facing along the road', () => {
    const player = { x: roadCoord(2) + 20, y: 1, z: roadCoord(3) + 3 };
    const s = deliverySpot(city, player);
    expect(city.isOnRoad(s.pos.x, s.pos.z)).toBe(true);
    expect(Math.hypot(s.pos.x - player.x, s.pos.z - player.z)).toBeLessThan(40);
    expect(Math.hypot(s.pos.x - player.x, s.pos.z - player.z)).toBeGreaterThan(3.5);
    // yaw is axis aligned (grid roads)
    expect(Math.abs(Math.sin(s.yaw) * Math.cos(s.yaw))).toBeLessThan(1e-9);
  });
  it('offers several alternative spots, all on roads, nearest first', () => {
    const player = { x: 0, y: 1, z: 0 };
    const spots = deliverySpots(city, player);
    expect(spots.length).toBeGreaterThanOrEqual(8);
    for (const s of spots) expect(city.isOnRoad(s.pos.x, s.pos.z)).toBe(true);
    const d = spots.map((s) => Math.hypot(s.pos.x, s.pos.z)).filter((x) => x > 3.5);
    for (let i = 1; i < d.length; i++) expect(d[i]).toBeGreaterThanOrEqual(d[i - 1] - 1e-9);
  });
  it('works from the docks and the corners', () => {
    for (const p of [city.locations.pier9, city.locations.saintsYard, { x: -HALF_SPAN, y: 0, z: -HALF_SPAN }]) {
      const s = deliverySpot(city, p);
      expect(city.isOnRoad(s.pos.x, s.pos.z) || s.pos.z <= HALF_SPAN + ROAD_WIDTH).toBe(true);
    }
  });
});
