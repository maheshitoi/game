/**
 * [phone-map] Full-screen district map ("Atlas"): the whole of Harrow Point drawn from CityLayout,
 * live blips, pan / zoom (mouse drag + wheel, keyboard, gamepad sticks, touch drag / pinch) and
 * click / press to drop a GPS waypoint. The static district is rendered once into an offscreen
 * canvas; per frame only that image, the route, blips and labels are drawn, and only while open.
 *
 * Pure helpers (view transform, zoom clamp, road snapping) are exported for unit tests.
 */
import type { V3 } from '../../shared/math';
import { CityLayout, GRID, roadCoord, HALF_SPAN, DOCK_DEPTH, ROAD_WIDTH, WORLD_MIN_X, WORLD_MAX_X, WORLD_MIN_Z, WORLD_MAX_Z, SIDEWALK, PITCH } from '../world/CityLayout';

// ------------------------------------------------------------------ pure helpers

export interface MapView {
  /** world point at the centre of the screen */
  cx: number;
  cz: number;
  /** CSS pixels per metre */
  zoom: number;
}

export const MAP_ZOOM_MIN = 0.55;
export const MAP_ZOOM_MAX = 7;

export function clampZoom(z: number): number {
  return Math.max(MAP_ZOOM_MIN, Math.min(MAP_ZOOM_MAX, z));
}

/** Keep the view centre inside the district (+ a margin) so you cannot pan into the void. */
export function clampView(v: MapView): MapView {
  return {
    zoom: clampZoom(v.zoom),
    cx: Math.max(WORLD_MIN_X - 20, Math.min(WORLD_MAX_X + 20, v.cx)),
    cz: Math.max(WORLD_MIN_Z - 20, Math.min(WORLD_MAX_Z + 40, v.cz)),
  };
}

/** World (x, z) -> screen px for a w x h viewport. North (−Z) is up. */
export function worldToScreen(v: MapView, w: number, h: number, x: number, z: number): { sx: number; sy: number } {
  return { sx: w / 2 + (x - v.cx) * v.zoom, sy: h / 2 + (z - v.cz) * v.zoom };
}

export function screenToWorld(v: MapView, w: number, h: number, sx: number, sy: number): { x: number; z: number } {
  return { x: v.cx + (sx - w / 2) / v.zoom, z: v.cz + (sy - h / 2) / v.zoom };
}

/** Zoom by `factor` keeping the world point under screen (sx, sy) fixed. */
export function zoomAt(v: MapView, w: number, h: number, sx: number, sy: number, factor: number): MapView {
  const before = screenToWorld(v, w, h, sx, sy);
  const zoom = clampZoom(v.zoom * factor);
  // solve cx so that before.x maps back to sx at the new zoom
  return clampView({ zoom, cx: before.x - (sx - w / 2) / zoom, cz: before.z - (sy - h / 2) / zoom });
}

/**
 * Snap a picked point to something drivable: inside the road grid it goes to the nearest road
 * centreline; on the docks (south of the last road) it stays where it is; outside it is clamped.
 */
export function snapToRoad(x: number, z: number): V3 {
  const lim = HALF_SPAN;
  const cx = Math.max(-lim, Math.min(lim, x));
  if (z > HALF_SPAN + ROAD_WIDTH / 2 && z <= HALF_SPAN + DOCK_DEPTH - 6) return { x: cx, y: 0, z }; // docks
  const cz = Math.max(-lim, Math.min(lim, z));
  const ix = roadCoord(Math.max(0, Math.min(GRID, Math.round((cx + HALF_SPAN) / PITCH))));
  const iz = roadCoord(Math.max(0, Math.min(GRID, Math.round((cz + HALF_SPAN) / PITCH))));
  return Math.abs(cx - ix) <= Math.abs(cz - iz) ? { x: ix, y: 0, z: cz } : { x: cx, y: 0, z: iz };
}

/** Initial zoom that fits the whole district into a w x h viewport. */
export function fitZoom(w: number, h: number): number {
  return clampZoom(Math.min(w / (WORLD_MAX_X - WORLD_MIN_X + 40), h / (WORLD_MAX_Z - WORLD_MIN_Z + 40)));
}

// ------------------------------------------------------------------ landmarks / blips

export interface Landmark {
  id: string;
  name: string;
  sub: string;
  pos: V3;
  color: string;
}

export function landmarksOf(layout: CityLayout): Landmark[] {
  const L = layout.locations;
  return [
    { id: 'cellar', name: 'The Cellar', sub: 'Safehouse · garage', pos: L.cellarGarage, color: '#ff4fd8' },
    { id: 'market', name: 'Night Market', sub: 'Open-air lot', pos: L.nightMarket, color: '#ffb547' },
    { id: 'tower', name: 'Crane Tower', sub: "Odessa's high-rise", pos: L.craneTower, color: '#b48cff' },
    { id: 'pier9', name: 'Pier 9', sub: 'Container quay', pos: L.pier9, color: '#ff7a59' },
    { id: 'saints', name: 'Saints Yard', sub: 'Hollow Saints turf', pos: L.saintsYard, color: '#46e39a' },
  ];
}

export type BlipKind = 'player' | 'nightshade' | 'police' | 'target' | 'waypoint' | 'rival' | 'car' | 'traffic';

export interface MapFrame {
  player: V3;
  /** player heading (radians, 0 = +Z / south, like the minimap) */
  heading: number;
  nightshade: V3 | null;
  police: V3[];
  rival: V3 | null;
  /** a car the player took and left */
  car: V3 | null;
  target: V3 | null;
  waypoint: V3 | null;
  route: V3[];
  clock?: string;
}

// ------------------------------------------------------------------ the screen

const STATIC_PPM = 2.5; // offscreen raster resolution, px per metre
const SX0 = WORLD_MIN_X - 60;
const SX1 = WORLD_MAX_X + 60;
const SZ0 = WORLD_MIN_Z - 60;
const SZ1 = WORLD_MAX_Z + 90;

export class MapScreen {
  readonly root: HTMLElement;
  isOpen = false;
  /** fired when the player sets (V3) or clears (null) the waypoint */
  onWaypoint: (p: V3 | null) => void = () => undefined;
  onClose: () => void = () => undefined;

  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private statics: HTMLCanvasElement | null = null;
  private view: MapView = { cx: 0, cz: 30, zoom: 1 };
  private landmarks: Landmark[];
  private frameData: MapFrame | null = null;
  private hover: { x: number; y: number } | null = null;
  private pointers = new Map<number, { x: number; y: number; sx: number; sy: number }>();
  private pinch: { d: number; zoom: number } | null = null;
  private dragged = false;
  private keys = new Set<string>();
  private padPrev: boolean[] = [];
  private t = 0;
  private dpr = 1;
  private coordEl: HTMLElement;
  private hintEl: HTMLElement;
  private wpInfoEl: HTMLElement;

  constructor(parent: HTMLElement, private layout: CityLayout) {
    this.landmarks = landmarksOf(layout);
    this.root = document.createElement('div');
    this.root.className = 'atlas hidden interactive';
    this.root.innerHTML = `
      <canvas class="atlas-canvas"></canvas>
      <div class="atlas-top">
        <div class="atlas-title"><span>HARROW POINT</span><small>District atlas</small></div>
        <div class="atlas-coord" data-k="coord"></div>
        <button class="atlas-close" data-k="close" aria-label="Close map">✕</button>
      </div>
      <aside class="atlas-legend">
        <h4>Legend</h4>
        <ul>
          <li><i class="lg-player"></i>You</li>
          <li><i class="lg-dot" style="--c:#ff3fb4"></i>Nightshade R</li>
          <li><i class="lg-dot lg-police"></i>Police unit</li>
          <li><i class="lg-ring" style="--c:#ffd34d"></i>Job objective</li>
          <li><i class="lg-diamond"></i>Your waypoint</li>
          <li><i class="lg-line"></i>GPS route</li>
          <li><i class="lg-sq" style="--c:#183323"></i>Park</li>
          <li><i class="lg-sq" style="--c:#2b3140"></i>Buildings</li>
        </ul>
        <h4>Places</h4>
        <div class="atlas-places" data-k="places"></div>
        <div class="atlas-wp" data-k="wp"></div>
      </aside>
      <div class="atlas-hint" data-k="hint"></div>`;
    parent.appendChild(this.root);
    this.canvas = this.root.querySelector('canvas')!;
    this.g = this.canvas.getContext('2d')!;
    this.coordEl = this.root.querySelector('[data-k=coord]')!;
    this.hintEl = this.root.querySelector('[data-k=hint]')!;
    this.wpInfoEl = this.root.querySelector('[data-k=wp]')!;
    const places = this.root.querySelector('[data-k=places]')!;
    for (const lm of this.landmarks) {
      const b = document.createElement('button');
      b.className = 'atlas-place';
      b.style.setProperty('--c', lm.color);
      b.innerHTML = `<b></b><small></small>`;
      b.querySelector('b')!.textContent = lm.name;
      b.querySelector('small')!.textContent = lm.sub;
      b.addEventListener('click', () => {
        this.view = clampView({ ...this.view, cx: lm.pos.x, cz: lm.pos.z });
        this.setWaypoint({ x: lm.pos.x, y: 0, z: lm.pos.z });
      });
      places.appendChild(b);
    }
    this.root.querySelector('[data-k=close]')!.addEventListener('click', () => this.close());
    this.bindPointer();
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      this.keys.add(e.code);
      if (e.code === 'Enter' || e.code === 'Space') this.pickAtCrosshair();
      else if (e.code === 'Backspace' || e.code === 'KeyX' || e.code === 'Delete') this.setWaypoint(null);
      else if (e.code === 'KeyC' || e.code === 'Home') this.centreOnPlayer();
      else if (e.code === 'Equal' || e.code === 'NumpadAdd') this.zoomBy(1.25);
      else if (e.code === 'Minus' || e.code === 'NumpadSubtract') this.zoomBy(0.8);
      else return;
      e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener('resize', () => this.isOpen && this.resize());
  }

  open(frame: MapFrame | null, device: 'keyboard' | 'gamepad' | 'touch' = 'keyboard'): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.root.classList.remove('hidden');
    this.root.classList.toggle('is-touch', device === 'touch');
    this.keys.clear();
    this.padPrev = currentPad()?.buttons.map((b) => b.pressed) ?? [];
    this.frameData = frame;
    this.resize();
    const fit = fitZoom(this.canvas.clientWidth - (window.innerWidth > 760 ? 280 : 0), this.canvas.clientHeight);
    // open zoomed in around the player, but never closer than 2x the fit
    const p = frame?.player ?? { x: 0, y: 0, z: 0 };
    this.view = clampView({ cx: p.x, cz: p.z, zoom: Math.max(fit, Math.min(fit * 2.2, 2)) });
    this.hintEl.innerHTML =
      device === 'gamepad'
        ? '<b>LS</b> pan · <b>RS</b> zoom · <b>Ⓐ</b> set waypoint · <b>Ⓧ</b> clear · <b>Ⓨ</b> centre · <b>Ⓑ</b> close'
        : device === 'touch'
          ? 'Drag to pan · pinch to zoom · tap a road to set a waypoint · tap the waypoint to clear'
          : '<span class="kbd">Drag</span>/<span class="kbd">WASD</span> pan · <span class="kbd">Wheel</span>/<span class="kbd">Q</span><span class="kbd">E</span> zoom · <span class="kbd">Click</span>/<span class="kbd">Enter</span> waypoint · <span class="kbd">X</span> clear · <span class="kbd">C</span> centre · <span class="kbd">M</span>/<span class="kbd">Esc</span> close';
    this.draw();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.add('hidden');
    this.pointers.clear();
    this.pinch = null;
    this.onClose();
  }

  /** Per-frame: input + redraw. Cheap no-op while closed. */
  update(dt: number, frame: MapFrame): void {
    if (!this.isOpen) return;
    this.frameData = frame;
    this.t += dt;
    // keyboard pan / zoom
    const k = (c: string) => this.keys.has(c);
    let px = (k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0);
    let py = (k('KeyS') || k('ArrowDown') ? 1 : 0) - (k('KeyW') || k('ArrowUp') ? 1 : 0);
    let zoomRate = (k('KeyE') || k('PageUp') ? 1 : 0) - (k('KeyQ') || k('PageDown') ? 1 : 0);
    // gamepad
    const pad = currentPad();
    if (pad) {
      const dzv = (v: number) => (Math.abs(v) < 0.2 ? 0 : v);
      const b = (i: number) => !!pad.buttons[i]?.pressed;
      const edge = (i: number) => b(i) && !this.padPrev[i];
      px += dzv(pad.axes[0] ?? 0) + (b(15) ? 1 : 0) - (b(14) ? 1 : 0);
      py += dzv(pad.axes[1] ?? 0) + (b(13) ? 1 : 0) - (b(12) ? 1 : 0);
      zoomRate += -dzv(pad.axes[3] ?? 0) + (pad.buttons[7]?.value ?? 0) - (pad.buttons[6]?.value ?? 0);
      if (edge(0)) this.pickAtCrosshair();
      if (edge(2)) this.setWaypoint(null);
      if (edge(3)) this.centreOnPlayer();
      if (edge(1)) {
        this.padPrev = pad.buttons.map((x) => x.pressed);
        this.close();
        return;
      }
      this.padPrev = pad.buttons.map((x) => x.pressed);
    }
    if (px || py) {
      const speed = 520 / this.view.zoom; // ~520 css px per second at any zoom
      this.view = clampView({ ...this.view, cx: this.view.cx + px * speed * dt, cz: this.view.cz + py * speed * dt });
    }
    if (zoomRate) this.zoomBy(Math.exp(zoomRate * 1.6 * dt));
    this.draw();
  }

  /** current view (tests / e2e) */
  getView(): MapView {
    return { ...this.view };
  }

  // ---------------------------------------------------------------- interaction

  private zoomBy(f: number): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.view = zoomAt(this.view, w, h, w / 2, h / 2, f);
  }

  private centreOnPlayer(): void {
    const p = this.frameData?.player;
    if (p) this.view = clampView({ ...this.view, cx: p.x, cz: p.z });
  }

  private pickAtCrosshair(): void {
    this.pickAt(this.canvas.clientWidth / 2, this.canvas.clientHeight / 2);
  }

  /** Click / tap at screen point: landmark -> its spot, existing waypoint -> clear, else snap to road. */
  private pickAt(sx: number, sy: number): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const wp = this.frameData?.waypoint;
    if (wp) {
      const s = worldToScreen(this.view, w, h, wp.x, wp.z);
      if (Math.hypot(s.sx - sx, s.sy - sy) < 18) {
        this.setWaypoint(null);
        return;
      }
    }
    for (const lm of this.landmarks) {
      const s = worldToScreen(this.view, w, h, lm.pos.x, lm.pos.z);
      if (Math.hypot(s.sx - sx, s.sy - sy) < 14) {
        this.setWaypoint({ x: lm.pos.x, y: 0, z: lm.pos.z });
        return;
      }
    }
    const p = screenToWorld(this.view, w, h, sx, sy);
    this.setWaypoint(snapToRoad(p.x, p.z));
  }

  private setWaypoint(p: V3 | null): void {
    if (this.frameData) this.frameData.waypoint = p;
    this.onWaypoint(p);
  }

  private bindPointer(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY, sx: e.offsetX, sy: e.offsetY });
      if (this.pointers.size === 1) this.dragged = false;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: this.view.zoom };
        this.dragged = true;
      }
    });
    c.addEventListener('pointermove', (e) => {
      this.hover = { x: e.offsetX, y: e.offsetY };
      const p = this.pointers.get(e.pointerId);
      if (!p) return; // hover readout refreshes on the next update()
      const dx = e.offsetX - p.x;
      const dy = e.offsetY - p.y;
      p.x = e.offsetX;
      p.y = e.offsetY;
      if (Math.hypot(p.x - p.sx, p.y - p.sy) > 6) this.dragged = true;
      if (this.pinch && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const w = c.clientWidth;
        const h = c.clientHeight;
        const target = clampZoom(this.pinch.zoom * (d / this.pinch.d));
        this.view = zoomAt(this.view, w, h, (a.x + b.x) / 2, (a.y + b.y) / 2, target / this.view.zoom);
      } else if (this.pointers.size === 1) {
        this.view = clampView({ ...this.view, cx: this.view.cx - dx / this.view.zoom, cz: this.view.cz - dy / this.view.zoom });
      }
    });
    const up = (e: PointerEvent) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (!this.dragged && this.pointers.size === 0 && e.type === 'pointerup') this.pickAt(e.offsetX, e.offsetY);
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => {
      this.hover = null;
    });
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.view = zoomAt(this.view, c.clientWidth, c.clientHeight, e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015));
      },
      { passive: false },
    );
  }

  private resize(): void {
    this.dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
  }

  // ---------------------------------------------------------------- drawing

  /** The static district (water, docks, blocks, buildings, roads, markings), rendered once. */
  private buildStatics(): HTMLCanvasElement {
    const cv = document.createElement('canvas');
    cv.width = Math.ceil((SX1 - SX0) * STATIC_PPM);
    cv.height = Math.ceil((SZ1 - SZ0) * STATIC_PPM);
    const g = cv.getContext('2d')!;
    g.setTransform(STATIC_PPM, 0, 0, STATIC_PPM, -SX0 * STATIC_PPM, -SZ0 * STATIC_PPM);
    // land
    g.fillStyle = '#10131b';
    g.fillRect(SX0, SZ0, SX1 - SX0, SZ1 - SZ0);
    // water (south of the docks) with a fine diagonal hatch
    const waterZ = HALF_SPAN + DOCK_DEPTH;
    g.fillStyle = '#0a2032';
    g.fillRect(SX0, waterZ, SX1 - SX0, SZ1 - waterZ);
    // quay edge
    g.strokeStyle = '#3c6c88';
    g.lineWidth = 1.2;
    g.beginPath();
    g.moveTo(SX0, waterZ);
    g.lineTo(SX1, waterZ);
    g.stroke();
    // dock apron
    g.fillStyle = '#1b1e25';
    g.fillRect(-HALF_SPAN - 40, HALF_SPAN + ROAD_WIDTH / 2, HALF_SPAN * 2 + 80, DOCK_DEPTH - ROAD_WIDTH / 2);
    // container stacks hint (deterministic stripes west of Saints Yard)
    const cols = ['#5a2f2f', '#2f4a5a', '#5a522f', '#2f5a3e'];
    for (let i = 0; i < 26; i++) {
      const x = -HALF_SPAN + 20 + ((i * 37) % (HALF_SPAN * 2 - 120));
      const z = HALF_SPAN + 20 + ((i * 13) % 34);
      g.fillStyle = cols[i % 4];
      g.fillRect(x, z, 12, 2.6);
    }
    // blocks
    for (const b of this.layout.blocks) {
      const fill = b.kind === 'park' ? '#183323' : b.kind === 'safehouse' ? '#2a1733' : b.kind === 'parking' ? '#262019' : '#191d27';
      g.fillStyle = '#232835'; // sidewalk
      g.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
      g.fillStyle = fill;
      g.fillRect(b.minX + SIDEWALK, b.minZ + SIDEWALK, b.maxX - b.minX - SIDEWALK * 2, b.maxZ - b.minZ - SIDEWALK * 2);
      if (b.kind === 'park') {
        g.fillStyle = 'rgba(70,160,100,0.35)';
        for (let i = 0; i < 18; i++) {
          const tx = b.minX + 10 + ((i * 23) % (b.maxX - b.minX - 20));
          const tz = b.minZ + 10 + ((i * 17) % (b.maxZ - b.minZ - 20));
          g.beginPath();
          g.arc(tx, tz, 2.6, 0, Math.PI * 2);
          g.fill();
        }
        g.strokeStyle = 'rgba(140,120,90,0.4)';
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(b.minX + SIDEWALK, b.minZ + SIDEWALK);
        g.lineTo(b.maxX - SIDEWALK, b.maxZ - SIDEWALK);
        g.moveTo(b.maxX - SIDEWALK, b.minZ + SIDEWALK);
        g.lineTo(b.minX + SIDEWALK, b.maxZ - SIDEWALK);
        g.stroke();
      }
      if (b.kind === 'parking') {
        g.strokeStyle = 'rgba(255,200,120,0.18)';
        g.lineWidth = 0.4;
        for (let z = b.minZ + 10; z < b.maxZ - 8; z += 3) {
          g.beginPath();
          g.moveTo(b.minX + 22, z);
          g.lineTo(b.maxX - 10, z);
          g.stroke();
        }
      }
    }
    // buildings: lighter = taller, with a soft drop shadow to the south-east
    let maxH = 1;
    for (const l of this.layout.lots) maxH = Math.max(maxH, l.h);
    for (const l of this.layout.lots) {
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.fillRect(l.x - l.w / 2 + 1.6, l.z - l.d / 2 + 1.6, l.w, l.d);
    }
    for (const l of this.layout.lots) {
      const t = l.h / maxH;
      const c = Math.round(38 + t * 34);
      g.fillStyle = `rgb(${c},${c + 4},${c + 16})`;
      g.fillRect(l.x - l.w / 2, l.z - l.d / 2, l.w, l.d);
      g.strokeStyle = 'rgba(255,255,255,0.06)';
      g.lineWidth = 0.5;
      g.strokeRect(l.x - l.w / 2 + 0.6, l.z - l.d / 2 + 0.6, l.w - 1.2, l.d - 1.2);
    }
    // safehouse building footprint
    const sb = this.layout.blocks[0];
    g.fillStyle = '#4a2a58';
    g.fillRect(sb.minX + SIDEWALK + 2, sb.minZ + SIDEWALK + 2, 30, sb.maxZ - sb.minZ - SIDEWALK * 2 - 4);
    // roads
    g.lineCap = 'square';
    g.strokeStyle = '#3a4152';
    g.lineWidth = ROAD_WIDTH;
    g.beginPath();
    for (let k = 0; k <= GRID; k++) {
      const c = roadCoord(k);
      g.moveTo(c, -HALF_SPAN);
      g.lineTo(c, HALF_SPAN);
      g.moveTo(-HALF_SPAN, c);
      g.lineTo(HALF_SPAN, c);
    }
    g.stroke();
    // centre dashes
    g.strokeStyle = 'rgba(255,214,120,0.35)';
    g.lineWidth = 0.4;
    g.setLineDash([3, 3]);
    g.beginPath();
    for (let k = 0; k <= GRID; k++) {
      const c = roadCoord(k);
      g.moveTo(c, -HALF_SPAN);
      g.lineTo(c, HALF_SPAN);
      g.moveTo(-HALF_SPAN, c);
      g.lineTo(HALF_SPAN, c);
    }
    g.stroke();
    g.setLineDash([]);
    // intersections
    g.fillStyle = '#3d4456';
    for (const n of this.layout.nodes) g.fillRect(n.x - ROAD_WIDTH / 2, n.z - ROAD_WIDTH / 2, ROAD_WIDTH, ROAD_WIDTH);
    // pier 9 jetty
    const p9 = this.layout.locations.pier9;
    g.fillStyle = '#2a2e36';
    g.fillRect(p9.x - 9, HALF_SPAN + DOCK_DEPTH - 2, 18, 34);
    g.strokeStyle = '#3c6c88';
    g.strokeRect(p9.x - 9, HALF_SPAN + DOCK_DEPTH - 2, 18, 34);
    return cv;
  }

  private draw(): void {
    if (!this.isOpen) return;
    if (!this.statics) this.statics = this.buildStatics();
    const g = this.g;
    const dpr = this.dpr;
    const W = this.canvas.width / dpr;
    const H = this.canvas.height / dpr;
    const v = this.view;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#10131b'; // land, same as the static layer's border so its edge is invisible
    g.fillRect(0, 0, W, H);
    const wy = worldToScreen(v, W, H, 0, HALF_SPAN + DOCK_DEPTH).sy; // open water continues past the raster
    if (wy < H) {
      g.fillStyle = '#0a2032';
      g.fillRect(0, Math.max(0, wy), W, H - Math.max(0, wy));
    }
    // static layer
    const o = worldToScreen(v, W, H, SX0, SZ0);
    g.imageSmoothingEnabled = true;
    g.drawImage(this.statics, o.sx, o.sy, (SX1 - SX0) * v.zoom, (SZ1 - SZ0) * v.zoom);
    // grid ticks (every road) with letters / numbers along the edges
    g.font = '600 11px Rajdhani, "Segoe UI", sans-serif';
    g.fillStyle = 'rgba(180,190,210,0.55)';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let k = 0; k < GRID; k++) {
      const mid = (roadCoord(k) + roadCoord(k + 1)) / 2;
      const sx = worldToScreen(v, W, H, mid, 0).sx;
      const sy = worldToScreen(v, W, H, 0, mid).sy;
      if (sx > 20 && sx < W - 20) g.fillText(String.fromCharCode(65 + k), sx, 70);
      if (sy > 80 && sy < H - 20) g.fillText(String(k + 1), 14, sy);
    }
    const f = this.frameData;
    const S = (p: { x: number; z: number }) => worldToScreen(v, W, H, p.x, p.z);
    // GPS route
    if (f && f.route.length > 1) {
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.strokeStyle = 'rgba(0,0,0,0.55)';
      g.lineWidth = Math.max(5, 6 * v.zoom * 0.5) + 3;
      g.beginPath();
      f.route.forEach((p, i) => (i ? g.lineTo(S(p).sx, S(p).sy) : g.moveTo(S(p).sx, S(p).sy)));
      g.stroke();
      g.strokeStyle = f.target ? '#ff3fb4' : '#36e0ff';
      g.lineWidth = Math.max(4, 6 * v.zoom * 0.5);
      g.setLineDash([10, 7]);
      g.lineDashOffset = -this.t * 30;
      g.stroke();
      g.setLineDash([]);
    }
    // landmarks
    g.textAlign = 'left';
    for (const lm of this.landmarks) {
      const s = S(lm.pos);
      g.fillStyle = lm.color;
      g.strokeStyle = '#05070b';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(s.sx, s.sy - 9);
      g.lineTo(s.sx + 7, s.sy);
      g.lineTo(s.sx, s.sy + 9);
      g.lineTo(s.sx - 7, s.sy);
      g.closePath();
      g.stroke();
      g.fill();
      label(g, lm.name.toUpperCase(), s.sx + 12, s.sy - 1, lm.color, 13);
    }
    if (f) {
      // other blips
      for (const p of f.police) {
        const s = S(p);
        g.fillStyle = Math.floor(this.t * 4) % 2 ? '#ff2b3a' : '#2f6bff';
        dot(g, s.sx, s.sy, 6);
      }
      if (f.rival) dot(g, S(f.rival).sx, S(f.rival).sy, 6, '#f2f2f2');
      if (f.car) dot(g, S(f.car).sx, S(f.car).sy, 5, '#d9c7ff');
      if (f.nightshade) {
        const s = S(f.nightshade);
        dot(g, s.sx, s.sy, 7, '#ff3fb4');
        const home = this.landmarks[0].pos; // parked at the Cellar: its label already says where it is
        if (Math.hypot(f.nightshade.x - home.x, f.nightshade.z - home.z) > 30 || v.zoom > 2.5) label(g, 'NIGHTSHADE', s.sx + 10, s.sy, '#ff8fd2', 11);
      }
      // mission target: pulsing ring
      if (f.target) {
        const s = S(f.target);
        const r = 9 + Math.sin(this.t * 5) * 2;
        g.strokeStyle = '#ffd34d';
        g.lineWidth = 3;
        g.beginPath();
        g.arc(s.sx, s.sy, r, 0, Math.PI * 2);
        g.stroke();
        dot(g, s.sx, s.sy, 4, '#ffd34d');
      }
      // waypoint: cyan diamond on a stalk
      if (f.waypoint) {
        const s = S(f.waypoint);
        g.strokeStyle = '#36e0ff';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(s.sx, s.sy);
        g.lineTo(s.sx, s.sy - 18);
        g.stroke();
        g.fillStyle = '#36e0ff';
        g.strokeStyle = '#05070b';
        g.beginPath();
        g.moveTo(s.sx, s.sy - 30);
        g.lineTo(s.sx + 8, s.sy - 20);
        g.lineTo(s.sx, s.sy - 10);
        g.lineTo(s.sx - 8, s.sy - 20);
        g.closePath();
        g.fill();
        g.stroke();
        dot(g, s.sx, s.sy, 3, '#36e0ff');
      }
      // player arrow (north-up map: rotate by heading)
      const s = S(f.player);
      g.save();
      g.translate(s.sx, s.sy);
      g.rotate(Math.PI - f.heading);
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.beginPath();
      g.arc(0, 0, 16 + Math.sin(this.t * 3) * 2, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#ffffff';
      g.strokeStyle = '#05070b';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(0, -12);
      g.lineTo(8, 9);
      g.lineTo(0, 4);
      g.lineTo(-8, 9);
      g.closePath();
      g.stroke();
      g.fill();
      g.restore();
    }
    // crosshair (keyboard / gamepad aiming) – centre of the map area
    g.strokeStyle = 'rgba(255,255,255,0.55)';
    g.lineWidth = 1;
    const cx = W / 2;
    const cy = H / 2;
    g.beginPath();
    g.moveTo(cx - 14, cy);
    g.lineTo(cx - 5, cy);
    g.moveTo(cx + 5, cy);
    g.lineTo(cx + 14, cy);
    g.moveTo(cx, cy - 14);
    g.lineTo(cx, cy - 5);
    g.moveTo(cx, cy + 5);
    g.lineTo(cx, cy + 14);
    g.stroke();
    // scale bar
    const metres = niceScale(120 / v.zoom);
    const px = metres * v.zoom;
    g.strokeStyle = '#cfd6e4';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(24, H - 64);
    g.lineTo(24 + px, H - 64);
    g.moveTo(24, H - 69);
    g.lineTo(24, H - 59);
    g.moveTo(24 + px, H - 69);
    g.lineTo(24 + px, H - 59);
    g.stroke();
    label(g, `${metres} m`, 24, H - 78, '#cfd6e4', 11);
    // compass
    g.save();
    g.translate(W - (W > 760 ? 300 : 40), H - 70);
    g.fillStyle = 'rgba(10,13,20,0.8)';
    dot(g, 0, 0, 18, 'rgba(10,13,20,0.8)');
    g.fillStyle = '#ff3fb4';
    g.beginPath();
    g.moveTo(0, -14);
    g.lineTo(5, 0);
    g.lineTo(-5, 0);
    g.closePath();
    g.fill();
    g.fillStyle = '#8d94a6';
    g.beginPath();
    g.moveTo(0, 14);
    g.lineTo(5, 0);
    g.lineTo(-5, 0);
    g.closePath();
    g.fill();
    g.restore();
    label(g, 'N', W - (W > 760 ? 300 : 40) - 4, H - 100, '#ff8fd2', 12);
    // readouts
    const aim = this.hover && !this.pointers.size ? this.hover : { x: cx, y: cy };
    const wpos = screenToWorld(v, W, H, aim.x, aim.y);
    const col = Math.floor((wpos.x + HALF_SPAN) / PITCH);
    const row = Math.floor((wpos.z + HALF_SPAN) / PITCH);
    const cell = col >= 0 && col < GRID && row >= 0 && row < GRID ? `${String.fromCharCode(65 + col)}${row + 1}` : wpos.z > HALF_SPAN ? 'DOCKS' : 'OUTSKIRTS';
    const dist = f ? Math.hypot(wpos.x - f.player.x, wpos.z - f.player.z) : 0;
    const txt = `${cell} · ${dist < 1000 ? Math.round(dist) + ' m' : (dist / 1000).toFixed(1) + ' km'} away${f?.clock ? ' · ' + f.clock : ''}`;
    if (this.coordEl.textContent !== txt) this.coordEl.textContent = txt;
    const wp = f?.waypoint;
    const wtxt = wp && f ? `Waypoint set · ${Math.round(routeLength(f.route) || Math.hypot(wp.x - f.player.x, wp.z - f.player.z))} m by road` : f?.target ? 'Job objective active' : 'No waypoint';
    if (this.wpInfoEl.textContent !== wtxt) this.wpInfoEl.textContent = wtxt;
  }
}

function dot(g: CanvasRenderingContext2D, x: number, y: number, r: number, color?: string): void {
  if (color) g.fillStyle = color;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}

function label(g: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, size: number): void {
  g.font = `700 ${size}px Rajdhani, "Segoe UI", sans-serif`;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.lineWidth = 3;
  g.strokeStyle = 'rgba(4,6,10,0.9)';
  g.strokeText(text, x, y);
  g.fillStyle = color;
  g.fillText(text, x, y);
}

/** Round a distance to 1/2/5 x 10^n for the scale bar. */
export function niceScale(m: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, m))));
  const n = m / p;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p;
}

export function routeLength(route: V3[]): number {
  let s = 0;
  for (let i = 1; i < route.length; i++) s += Math.hypot(route[i].x - route[i - 1].x, route[i].z - route[i - 1].z);
  return s;
}

function currentPad(): Gamepad | null {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
  const pads = Array.from(navigator.getGamepads());
  return pads.find((g) => g && g.connected && g.mapping === 'standard') ?? pads.find((g) => g && g.connected) ?? null;
}
