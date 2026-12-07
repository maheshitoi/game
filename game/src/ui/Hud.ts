/**
 * In-game HUD: objective + timer, notifications, wallet, heat level with escape/bust meters,
 * rotating minimap with GPS route, health/stamina, speedometer (km/h, gear, rpm, nitro,
 * car health), interaction prompts, subtitles, letterbox, fades and banners.
 */
import type { V3 } from '../../shared/math';
import { CityLayout, GRID, roadCoord, HALF_SPAN, DOCK_DEPTH, ROAD_WIDTH } from '../world/CityLayout';

const h = (html: string): HTMLElement => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};

export interface MapBlip {
  pos: V3;
  color: string;
  size?: number;
}

export class Hud {
  readonly root: HTMLElement;
  private el: Record<string, HTMLElement> = {};
  private map: HTMLCanvasElement;
  private mapCtx: CanvasRenderingContext2D;
  private toastsEl: HTMLElement;
  private subtitleTimer = 0;
  private bannerTimer = 0;

  constructor(parent: HTMLElement, private layout: CityLayout) {
    this.root = h(`
      <div class="hud hidden">
        <div class="objective"><div class="mission" data-k="mission"></div><div class="text" data-k="objective"></div><div class="timer" data-k="timer"></div></div>
        <div class="toasts" data-k="toasts"></div>
        <div class="status">
          <div class="wallet"><span data-k="cash">$0</span><small data-k="rep">REP 0 · LV 1</small></div>
          <div class="heat" data-k="heat">${'<i></i>'.repeat(5)}</div>
          <div class="meter-label hidden" data-k="meterLabel"></div>
          <div class="meter hidden" data-k="escape"><i></i></div>
          <div class="meter bust hidden" data-k="bust"><i></i></div>
        </div>
        <div class="minimap-wrap">
          <canvas class="minimap" width="380" height="380" data-k="map"></canvas>
          <div class="bars"><div class="bar" data-k="hp"><i style="width:100%"></i></div><div class="bar stamina" data-k="stamina"><i style="width:100%"></i></div></div>
        </div>
        <div class="speedo hidden" data-k="speedo">
          <div class="gear" data-k="gear">1</div>
          <div class="kmh" data-k="kmh">0</div><div class="unit">KM/H</div>
          <div class="rpm"><i data-k="rpm"></i></div>
          <div class="nitro" data-k="nitroWrap"><i data-k="nitro"></i></div>
          <div class="labels"><span>NITRO</span><span>CAR</span></div>
          <div class="carhp"><i data-k="carhp"></i></div>
        </div>
        <div class="prompt hidden" data-k="prompt"></div>
        <div class="subtitles" data-k="subs"></div>
        <div class="skip-hint hidden" data-k="skip">Skip ▸ Space / Ⓐ / tap</div>
        <div data-k="banner"></div>
        <div class="fps hidden" data-k="fps"></div>
      </div>`);
    parent.appendChild(this.root);
    this.root.querySelectorAll<HTMLElement>('[data-k]').forEach((e) => (this.el[e.dataset.k!] = e));
    this.map = this.el.map as HTMLCanvasElement;
    this.mapCtx = this.map.getContext('2d')!;
    this.toastsEl = this.el.toasts;
  }

  show(on: boolean): void {
    this.root.classList.toggle('hidden', !on);
  }

  setObjective(mission: string, text: string): void {
    this.el.mission.textContent = mission;
    this.el.objective.textContent = text;
  }

  setTimer(seconds: number | null): void {
    if (seconds === null) {
      this.el.timer.textContent = '';
      return;
    }
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    this.el.timer.textContent = `${m}:${s.toString().padStart(2, '0')}`;
    this.el.timer.classList.toggle('low', seconds < 60);
  }

  toast(text: string, kind: '' | 'warn' | 'bad' = '', seconds = 3.5): void {
    const t = h(`<div class="toast ${kind}"></div>`);
    t.textContent = text;
    this.toastsEl.appendChild(t);
    while (this.toastsEl.children.length > 4) this.toastsEl.firstElementChild?.remove();
    setTimeout(() => t.remove(), seconds * 1000);
  }

  banner(text: string, kind: 'good' | 'bad'): void {
    const b = h(`<div class="banner ${kind}"></div>`);
    b.textContent = text;
    this.el.banner.replaceChildren(b);
    this.bannerTimer = 2.6;
  }

  setWallet(cash: number, rep: number, level: number): void {
    this.el.cash.textContent = `$${cash.toLocaleString('en-US')}`;
    this.el.rep.textContent = `REP ${rep.toLocaleString('en-US')} · LV ${level}`;
  }

  setHeat(level: number, phase: string, escape: number, bust: number): void {
    const icons = this.el.heat.children;
    for (let i = 0; i < icons.length; i++) icons[i].classList.toggle('on', i < level);
    this.el.heat.classList.toggle('search', phase === 'search');
    const searching = phase === 'search' && level > 0;
    const busting = bust > 0.02 && level > 0;
    this.el.escape.classList.toggle('hidden', !searching);
    this.el.bust.classList.toggle('hidden', !busting);
    (this.el.escape.firstElementChild as HTMLElement).style.width = `${escape * 100}%`;
    (this.el.bust.firstElementChild as HTMLElement).style.width = `${bust * 100}%`;
    this.el.meterLabel.classList.toggle('hidden', !(searching || busting));
    this.el.meterLabel.textContent = busting ? 'BUSTED' : searching ? 'EVADING' : '';
  }

  setVitals(health: number, stamina: number): void {
    (this.el.hp.firstElementChild as HTMLElement).style.width = `${Math.max(0, health)}%`;
    (this.el.stamina.firstElementChild as HTMLElement).style.width = `${stamina * 100}%`;
  }

  setVehicle(visible: boolean, kmh = 0, gear = 1, rpmFrac = 0, nitro = 0, nitroActive = false, healthFrac = 1): void {
    this.el.speedo.classList.toggle('hidden', !visible);
    if (!visible) return;
    this.el.kmh.textContent = Math.round(kmh).toString();
    this.el.gear.textContent = gear === -1 ? 'R' : String(gear);
    this.el.rpm.style.width = `${Math.min(100, rpmFrac * 100)}%`;
    this.el.nitro.style.width = `${nitro * 100}%`;
    this.el.nitroWrap.classList.toggle('active', nitroActive);
    this.el.carhp.style.width = `${healthFrac * 100}%`;
    this.el.carhp.style.background = healthFrac > 0.5 ? 'var(--good)' : healthFrac > 0.25 ? 'var(--warn)' : 'var(--bad)';
  }

  setPrompt(text: string | null): void {
    this.el.prompt.classList.toggle('hidden', !text);
    if (text) this.el.prompt.innerHTML = text;
  }

  subtitle(speaker: string, text: string, seconds: number): void {
    this.el.subs.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = speaker;
    this.el.subs.append(b, document.createTextNode(text));
    this.subtitleTimer = seconds;
  }

  clearSubtitle(): void {
    this.el.subs.innerHTML = '';
    this.subtitleTimer = 0;
  }

  setCinematic(on: boolean): void {
    this.root.classList.toggle('letterbox', on);
    this.root.classList.toggle('cinematic', on);
    this.el.skip.classList.toggle('hidden', !on);
  }

  setFps(visible: boolean, fps: number, ms: number, quality: string): void {
    this.el.fps.classList.toggle('hidden', !visible);
    if (visible) this.el.fps.textContent = `${fps.toFixed(0)} fps · ${ms.toFixed(1)} ms · ${quality}`;
  }

  // [time-weather hook] in-game clock + weather glyph, top-right above the wallet (created lazily)
  private clockEl: HTMLElement | null = null;
  setClock(text: string, icon: string): void {
    if (!this.clockEl) {
      this.clockEl = h(`<div class="clock" style="font:700 15px/1 system-ui,sans-serif;letter-spacing:.08em;color:#e8ecf4;text-shadow:0 2px 6px rgba(0,0,0,.85);margin-bottom:6px"></div>`);
      this.root.querySelector('.status')?.prepend(this.clockEl);
    }
    const s = `${icon} ${text}`;
    if (this.clockEl.textContent !== s) this.clockEl.textContent = s;
  }

  tick(dt: number): void {
    if (this.subtitleTimer > 0) {
      this.subtitleTimer -= dt;
      if (this.subtitleTimer <= 0) this.el.subs.innerHTML = '';
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.el.banner.replaceChildren();
    }
  }

  /** Draw the rotating minimap centred on the player (heading up). */
  drawMinimap(center: V3, heading: number, blips: MapBlip[], route: V3[], target: V3 | null, waypoint = false): void {
    const gpsCol = waypoint ? '#36e0ff' : '#ff3fb4'; // [phone-map hook] player waypoint = cyan route + marker
    const tgtCol = waypoint ? '#36e0ff' : '#ffd34d'; // [phone-map hook]
    const g = this.mapCtx;
    const W = this.map.width;
    const scale = 1.25; // px per metre (canvas is 2x css size)
    g.save();
    g.clearRect(0, 0, W, W);
    g.beginPath();
    g.arc(W / 2, W / 2, W / 2, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = 'rgba(8,11,18,0.92)';
    g.fillRect(0, 0, W, W);
    // Screen x = s·(v·right), screen y = -s·(v·forward), with forward=(sin h, cos h), right=(-cos h, sin h).
    const ch = Math.cos(heading);
    const sh = Math.sin(heading);
    const a = -scale * ch;
    const c = scale * sh;
    const b = -scale * sh;
    const d = -scale * ch;
    g.setTransform(a, b, c, d, W / 2 - (a * center.x + c * center.z), W / 2 - (b * center.x + d * center.z));
    // water & docks
    g.fillStyle = '#0a1b2b';
    g.fillRect(-1000, HALF_SPAN + DOCK_DEPTH, 2000, 600);
    g.fillStyle = '#1a1c22';
    g.fillRect(-HALF_SPAN - 40, HALF_SPAN + ROAD_WIDTH / 2, HALF_SPAN * 2 + 80, DOCK_DEPTH - ROAD_WIDTH / 2);
    // blocks
    for (const b of this.layout.blocks) {
      g.fillStyle = b.kind === 'park' ? '#13261a' : b.kind === 'safehouse' ? '#2a1530' : '#1b1f2a';
      g.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
    }
    // roads
    g.strokeStyle = '#4a5163';
    g.lineWidth = ROAD_WIDTH * 0.8;
    g.beginPath();
    for (let k = 0; k <= GRID; k++) {
      const c = roadCoord(k);
      g.moveTo(c, -HALF_SPAN);
      g.lineTo(c, HALF_SPAN);
      g.moveTo(-HALF_SPAN, c);
      g.lineTo(HALF_SPAN, c);
    }
    g.stroke();
    // GPS route
    if (route.length > 1) {
      g.strokeStyle = gpsCol; // [phone-map hook]
      g.lineWidth = 5;
      g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(route[0].x, route[0].z);
      for (const p of route) g.lineTo(p.x, p.z);
      g.stroke();
    }
    if (target) {
      g.fillStyle = tgtCol; // [phone-map hook]
      g.beginPath();
      g.arc(target.x, target.z, 7, 0, Math.PI * 2);
      g.fill();
    }
    for (const b of blips) {
      g.fillStyle = b.color;
      g.beginPath();
      g.arc(b.pos.x, b.pos.z, b.size ?? 4, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
    // player arrow (always centre, pointing up)
    g.save();
    g.translate(W / 2, W / 2);
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.moveTo(0, -14);
    g.lineTo(10, 12);
    g.lineTo(0, 6);
    g.lineTo(-10, 12);
    g.closePath();
    g.fill();
    g.restore();
    // off-map target indicator: clamp direction to ring
    if (target) {
      const dx = target.x - center.x;
      const dz = target.z - center.z;
      const d = Math.hypot(dx, dz);
      if (d * scale > W / 2 - 10) {
        const ch = Math.cos(heading);
        const sh = Math.sin(heading);
        const vr = (-dx * ch + dz * sh) / d; // along right
        const vf = (dx * sh + dz * ch) / d; // along forward
        const r = W / 2 - 12;
        g.fillStyle = tgtCol; // [phone-map hook]
        g.beginPath();
        g.arc(W / 2 + vr * r, W / 2 - vf * r, 8, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
}
