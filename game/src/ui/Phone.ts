/**
 * [phone-map] The player's phone ("Relay OS"): a slide-up handset with Contacts, Map, Messages,
 * Jobs and a Settings shortcut, plus incoming-text notifications. The world keeps running while
 * it is open; Game routes player input to the phone instead of the character / car.
 *
 * Story texts are derived from mission completion in the offline save (so they survive reloads
 * and sync with whatever the save says); only the read / unread flags live in a small extra key.
 * Pure content + helpers are exported for unit tests.
 */
import type { V3 } from '../../shared/math';
import type { CityLayout } from '../world/CityLayout';

// ------------------------------------------------------------------ content (original)

export interface PhoneMessage {
  id: string;
  from: ContactId;
  text: string;
  /** mission whose completion unlocks this text; '' = always there */
  after: string;
}

export type ContactId = 'mara' | 'tamsin' | 'odessa';

export const CONTACTS: Record<ContactId, { name: string; role: string; color: string }> = {
  mara: { name: 'Mara Quell', role: 'Fixer · jobs', color: '#ff3fb4' },
  tamsin: { name: 'Tamsin Holt', role: 'Mechanic · car delivery', color: '#36e0ff' },
  odessa: { name: 'Odessa Crane', role: 'Broker · advice', color: '#9b8cff' },
};

export const PHONE_MESSAGES: readonly PhoneMessage[] = [
  { id: 'm0', after: '', from: 'mara', text: 'New number, same rules. Calls only when it matters. I will text when there is work.' },
  { id: 't0', after: '', from: 'tamsin', text: "If you leave my car somewhere stupid, call me. I'll bring it round. Don't make it a habit." },
  { id: 'me1', after: 'midnight_escape', from: 'mara', text: "Case is locked in the Cellar safe. Whoever tipped Hale knew the pier and the hour. Short list. I'm working it." },
  { id: 'me2', after: 'midnight_escape', from: 'tamsin', text: 'Pulled two slugs out of the rear quarter. Nightshade is fine. I am not.' },
  { id: 'hs1', after: 'heat_signature', from: 'odessa', text: "You drive better than you negotiate. Keep the other half of that ledger away from Hale's people." },
  { id: 'hs2', after: 'heat_signature', from: 'mara', text: 'Odessa talks in riddles but she paid in full. Next stop is Saints country. Get some sleep.' },
  { id: 'st1', after: 'saints_toll', from: 'tamsin', text: "Rook's crew sent a bottle and a tyre quote. I think that means they like you." },
  { id: 'st2', after: 'saints_toll', from: 'odessa', text: 'The Saints keep their word longer than most cops. Use their roads while it lasts.' },
  { id: 'sl1', after: 'static_line', from: 'mara', text: 'Tracker is ash. Whoever "Static" is, they know our numbers now. Lie low, keep the phone close.' },
  { id: 'sl2', after: 'static_line', from: 'odessa', text: 'Saltline is next. I will send coordinates when the tide turns.' },
];

/** Texts the player has, in arrival order (oldest first). */
export function unlockedMessages(completed: (missionId: string) => boolean): PhoneMessage[] {
  return PHONE_MESSAGES.filter((m) => !m.after || completed(m.after));
}

/** Texts that arrive when `missionId` is completed (for the notification toasts). */
export function messagesFor(missionId: string): PhoneMessage[] {
  return PHONE_MESSAGES.filter((m) => m.after === missionId);
}

export interface HintContext {
  heat: number;
  missionRunning: boolean;
  objective: string;
  nextMission: string | null;
  carHealth: number; // 0..1
  hasWaypoint: boolean;
  cash: number;
}

/** Odessa's advice line for the current situation. */
export function odessaHint(c: HintContext): string {
  if (c.heat >= 3) return 'Three stars or more and they bring roadblocks. Break line of sight, then go dark in an alley or the Cellar garage.';
  if (c.heat > 0) return 'You have a tail. Get out of their sight and keep moving until the search gives up. Side streets, not boulevards.';
  if (c.missionRunning && c.objective) return `Focus. "${c.objective}" Follow the line on your map, it knows the streets better than you.`;
  if (c.carHealth < 0.45) return "That car sounds like a cough. Tamsin's garage at the Cellar will patch it for a price.";
  if (c.nextMission) return `Mara has something called "${c.nextMission}". Call her when you're ready. I'd go in with a full tank.`;
  if (!c.hasWaypoint) return 'Open the map and drop a waypoint. Even a night drive needs a destination.';
  if (c.cash > 4000) return 'Money sitting still is money losing value. Engine work at the Cellar, perhaps?';
  return 'Quiet night. Enjoy it. They never last in Harrow Point.';
}

/**
 * Where Tamsin drops the car: on the right-hand lane a quarter of the way from the road node
 * nearest the player toward its neighbour closest to the player, facing along the lane.
 */
export function deliverySpot(layout: CityLayout, player: V3): { pos: V3; yaw: number } {
  return deliverySpots(layout, player)[0];
}

/**
 * All candidate drop spots around the nearest road node (both lanes of every road leaving it,
 * a quarter and half way along), nearest to the player first; spots within 3.5 m of the player
 * go last so the car never lands on top of them. Game picks the first one free of traffic.
 */
export function deliverySpots(layout: CityLayout, player: V3): { pos: V3; yaw: number }[] {
  const a = layout.nearestNode(player.x, player.z);
  const out: { pos: V3; yaw: number; d: number }[] = [];
  for (const id of a.neighbors) {
    const n = layout.node(id);
    for (const t of [0.22, 0.5]) {
      for (const [from, to, tt] of [[a, n, t], [n, a, 1 - t]] as const) {
        const p = layout.lanePoint(from, to, tt);
        const d = Math.hypot(p.x - player.x, p.z - player.z);
        out.push({ pos: { x: p.x, y: 1.0, z: p.z }, yaw: Math.atan2(to.x - from.x, to.z - from.z), d: d < 3.5 ? d + 1e4 : d });
      }
    }
  }
  return out.sort((p, q) => p.d - q.d).map(({ pos, yaw }) => ({ pos, yaw }));
}

// ------------------------------------------------------------------ read state

const READ_KEY = 'overdrive.phone';

function loadRead(): Set<string> {
  try {
    const raw = localStorage.getItem(READ_KEY);
    const arr = raw ? (JSON.parse(raw) as { read?: unknown }).read : null;
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveRead(s: Set<string>): void {
  try {
    localStorage.setItem(READ_KEY, JSON.stringify({ read: [...s] }));
  } catch {
    /* storage blocked: read flags are a convenience only */
  }
}

// ------------------------------------------------------------------ hooks

export interface CallResult {
  /** lines the contact says, shown one by one on the call screen */
  lines: string[];
  /** run when the call ends normally (not when hung up before connecting) */
  action?: () => void;
  /** close the phone when the call ends (e.g. a mission starts) */
  closeAfter?: boolean;
}

export interface JobEntry {
  id: string;
  name: string;
  chapter: string;
  tagline: string;
  unlocked: boolean;
  completed: boolean;
  bestTimeMs: number | null;
}

export interface PhoneHooks {
  clock(): string;
  completed(missionId: string): boolean;
  call(who: ContactId): CallResult;
  openMap(): void;
  openSettings(): void;
  jobs(): JobEntry[];
  /** start a job replay; returns a refusal reason or null when it started */
  playJob(id: string): string | null;
  sound(kind: 'tap' | 'open' | 'ring' | 'text'): void;
}

type Screen = 'home' | 'contacts' | 'messages' | 'thread' | 'jobs' | 'call';

const ICONS: Record<string, string> = {
  contacts: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>',
  map: '<svg viewBox="0 0 24 24"><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/></svg>',
  messages: '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  jobs: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V4h6v3"/></svg>',
  settings: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>',
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmtTime = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

export class Phone {
  readonly root: HTMLElement;
  isOpen = false;
  onClose: () => void = () => undefined;

  private body: HTMLElement;
  private clockEl: HTMLElement;
  private notifEl: HTMLElement;
  private touchBtn: HTMLElement;
  private screen: Screen = 'home';
  private thread: ContactId = 'mara';
  private sel = 0;
  private read = loadRead();
  private padPrev: boolean[] = [];
  private padRepeat = 0;
  private call: { who: ContactId; t: number; result: CallResult | null; line: number; lineT: number } | null = null;
  private notifQueue: { from: ContactId; text: string }[] = [];
  private notifT = 0;
  private active = false;
  private keyHandler: (e: KeyboardEvent) => void;

  constructor(parent: HTMLElement, private hooks: PhoneHooks) {
    this.root = document.createElement('div');
    this.root.className = 'relay-layer';
    this.root.innerHTML = `
      <div class="relay-notif" data-k="notif"></div>
      <button class="relay-touch interactive hidden" data-k="tbtn" aria-label="Phone"><svg viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M10.5 18.5h3"/></svg></button>
      <div class="relay interactive" data-k="phone" aria-hidden="true">
        <div class="relay-frame">
          <div class="relay-status"><span data-k="clock">--:--</span><span class="relay-net">RELAY<i></i><i></i><i></i></span></div>
          <div class="relay-body" data-k="body"></div>
          <div class="relay-nav"><button data-nav="back" aria-label="Back">‹</button><button data-nav="home" aria-label="Home"><i></i></button><button data-nav="close" aria-label="Close">✕</button></div>
        </div>
      </div>`;
    parent.appendChild(this.root);
    this.body = this.root.querySelector('[data-k=body]')!;
    this.clockEl = this.root.querySelector('[data-k=clock]')!;
    this.notifEl = this.root.querySelector('[data-k=notif]')!;
    this.touchBtn = this.root.querySelector('[data-k=tbtn]')!;
    this.touchBtn.addEventListener('click', () => this.toggle());
    this.root.querySelector('[data-nav=back]')!.addEventListener('click', () => this.back());
    this.root.querySelector('[data-nav=home]')!.addEventListener('click', () => this.go('home'));
    this.root.querySelector('[data-nav=close]')!.addEventListener('click', () => this.close());
    this.keyHandler = (e) => {
      if (!this.isOpen) return;
      const c = e.code;
      if (c === 'ArrowUp' || c === 'KeyW') this.move(-1);
      else if (c === 'ArrowDown' || c === 'KeyS') this.move(1);
      else if (c === 'ArrowLeft' || c === 'KeyA') this.move(this.screen === 'home' ? -1 : 0);
      else if (c === 'ArrowRight' || c === 'KeyD') this.move(this.screen === 'home' ? 1 : 0);
      else if (c === 'Enter' || c === 'Space' || c === 'KeyE') this.activate();
      else if (c === 'Backspace') this.back();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  /** Game state hook: notifications only show (and the touch button only appears) while playing. */
  setActive(on: boolean, touch: boolean): void {
    this.active = on;
    this.touchBtn.classList.toggle('hidden', !on || !touch);
    if (!on) {
      this.close();
      this.notifEl.classList.remove('show');
    }
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(screen: Screen = 'home'): void {
    if (this.isOpen || !this.active) return;
    this.isOpen = true;
    this.root.classList.add('open');
    this.root.querySelector('.relay')!.setAttribute('aria-hidden', 'false');
    this.padPrev = currentPad()?.buttons.map((b) => b.pressed) ?? [];
    this.hooks.sound('open');
    this.go(screen);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.call = null;
    this.root.classList.remove('open');
    this.root.querySelector('.relay')!.setAttribute('aria-hidden', 'true');
    this.onClose();
  }

  /** Esc / B: back one screen, or close from the home screen. */
  back(): void {
    if (!this.isOpen) return;
    if (this.screen === 'call') this.hangUp();
    else if (this.screen === 'thread') this.go('messages');
    else if (this.screen === 'home') this.close();
    else this.go('home');
  }

  /** Mission completed: queue its texts as incoming notifications. */
  notifyMission(missionId: string): void {
    for (const m of messagesFor(missionId)) this.notifQueue.push({ from: m.from, text: m.text });
  }

  unreadCount(): number {
    return unlockedMessages((id) => this.hooks.completed(id)).filter((m) => !this.read.has(m.id)).length;
  }

  update(dt: number): void {
    // notifications (only while playing, one at a time)
    if (this.active) {
      if (this.notifT > 0) {
        this.notifT -= dt;
        if (this.notifT <= 0.35) this.notifEl.classList.remove('show');
      } else if (this.notifQueue.length) {
        const n = this.notifQueue.shift()!;
        const c = CONTACTS[n.from];
        this.notifEl.innerHTML = `<div class="relay-av" style="--c:${c.color}">${c.name[0]}</div><div><b>${esc(c.name)}</b><span>${esc(n.text)}</span></div><em>${this.isOpen ? '' : 'T · read'}</em>`;
        this.notifEl.classList.add('show');
        this.notifT = 4.5;
        this.hooks.sound('text');
      }
    }
    if (!this.isOpen) return;
    const ck = this.hooks.clock();
    if (this.clockEl.textContent !== ck) {
      this.clockEl.textContent = ck;
      const hello = this.body.querySelector('[data-k=hello]');
      if (hello) hello.textContent = ck;
    }
    this.updateCall(dt);
    // gamepad navigation
    const pad = currentPad();
    if (pad) {
      const b = (i: number) => !!pad.buttons[i]?.pressed;
      const edge = (i: number) => b(i) && !this.padPrev[i];
      const ly = pad.axes[1] ?? 0;
      const lx = pad.axes[0] ?? 0;
      let dir = 0;
      if (edge(12)) dir = -1;
      else if (edge(13)) dir = 1;
      else if (this.screen === 'home' && edge(14)) dir = -1;
      else if (this.screen === 'home' && edge(15)) dir = 1;
      this.padRepeat -= dt;
      if (!dir && this.padRepeat <= 0 && (Math.abs(ly) > 0.6 || (this.screen === 'home' && Math.abs(lx) > 0.6))) {
        dir = Math.abs(ly) > 0.6 ? Math.sign(ly) : Math.sign(lx);
        this.padRepeat = 0.22;
      }
      if (Math.abs(ly) < 0.3 && Math.abs(lx) < 0.3) this.padRepeat = 0;
      if (dir) this.move(dir);
      if (edge(0)) this.activate();
      if (edge(1)) this.back();
      this.padPrev = pad.buttons.map((x) => x.pressed);
    }
  }

  // ---------------------------------------------------------------- navigation

  private focusables(): HTMLElement[] {
    return Array.from(this.body.querySelectorAll<HTMLElement>('[data-f]'));
  }

  private move(d: number): void {
    const f = this.focusables();
    if (!f.length || !d) return;
    this.sel = (this.sel + d + f.length) % f.length;
    this.paintSel();
    this.hooks.sound('tap');
  }

  private paintSel(): void {
    const f = this.focusables();
    f.forEach((e, i) => e.classList.toggle('sel', i === this.sel));
    f[this.sel]?.scrollIntoView({ block: 'nearest' });
  }

  private activate(): void {
    this.focusables()[this.sel]?.click();
  }

  private go(screen: Screen): void {
    this.screen = screen;
    this.sel = 0;
    this.render();
  }

  private render(): void {
    const s = this.screen;
    let html = '';
    if (s === 'home') {
      const unread = this.unreadCount();
      const apps: [string, string, string][] = [
        ['contacts', 'Contacts', ''],
        ['map', 'Map', ''],
        ['messages', 'Messages', unread ? `<em>${unread}</em>` : ''],
        ['jobs', 'Jobs', ''],
        ['settings', 'Settings', ''],
      ];
      html = `<div class="relay-hello"><b data-k="hello">${esc(this.hooks.clock())}</b><span>Harrow Point · night shift</span></div>
        <div class="relay-apps">${apps.map(([id, label, badge]) => `<button class="relay-app" data-f data-app="${id}"><span class="relay-ico ico-${id}">${ICONS[id]}${badge}</span><small>${label}</small></button>`).join('')}</div>
        ${this.widget()}`;
    } else if (s === 'contacts') {
      html = `<h3 class="relay-h">Contacts</h3><div class="relay-list">${(Object.keys(CONTACTS) as ContactId[])
        .map((id) => {
          const c = CONTACTS[id];
          return `<button class="relay-row" data-f data-call="${id}"><div class="relay-av" style="--c:${c.color}">${c.name[0]}</div><div><b>${esc(c.name)}</b><small>${esc(c.role)}</small></div><i class="relay-dial">☏</i></button>`;
        })
        .join('')}</div>`;
    } else if (s === 'messages') {
      const msgs = unlockedMessages((id) => this.hooks.completed(id));
      const threads = (Object.keys(CONTACTS) as ContactId[])
        .map((id) => ({ id, list: msgs.filter((m) => m.from === id) }))
        .filter((t) => t.list.length)
        .sort((a, b) => msgs.indexOf(b.list[b.list.length - 1]) - msgs.indexOf(a.list[a.list.length - 1]));
      html = `<h3 class="relay-h">Messages</h3><div class="relay-list">${threads
        .map((t) => {
          const c = CONTACTS[t.id];
          const last = t.list[t.list.length - 1];
          const unread = t.list.some((m) => !this.read.has(m.id));
          return `<button class="relay-row${unread ? ' unread' : ''}" data-f data-thread="${t.id}"><div class="relay-av" style="--c:${c.color}">${c.name[0]}</div><div><b>${esc(c.name)}</b><small>${esc(last.text)}</small></div></button>`;
        })
        .join('')}</div>`;
    } else if (s === 'thread') {
      const c = CONTACTS[this.thread];
      const list = unlockedMessages((id) => this.hooks.completed(id)).filter((m) => m.from === this.thread);
      for (const m of list) this.read.add(m.id);
      saveRead(this.read);
      html = `<h3 class="relay-h"><span class="relay-av sm" style="--c:${c.color}">${c.name[0]}</span>${esc(c.name)}</h3>
        <div class="relay-thread">${list.map((m) => `<p class="relay-bubble">${esc(m.text)}</p>`).join('')}</div>
        <button class="relay-btn" data-f data-call="${this.thread}">Call ${esc(c.name.split(' ')[0])}</button>`;
    } else if (s === 'jobs') {
      const jobs = this.hooks.jobs();
      html = `<h3 class="relay-h">Jobs</h3><div class="relay-list">${jobs
        .map((j) => {
          const state = j.completed ? `<span class="pill good">Done${j.bestTimeMs ? ' · ' + fmtTime(j.bestTimeMs) : ''}</span>` : j.unlocked ? '<span class="pill">New</span>' : '<span class="pill">Locked</span>';
          return `<button class="relay-row job" data-f data-job="${j.id}" ${j.unlocked ? '' : 'disabled'}><div><small>${esc(j.chapter)}</small><b>${esc(j.name)}</b><small>${esc(j.unlocked ? j.tagline : '???')}</small></div>${state}</button>`;
        })
        .join('')}</div><div class="relay-note" data-k="jobnote">${jobs.some((j) => j.completed) ? 'Pick a finished job to replay it.' : 'Finish jobs to unlock replays.'}</div>`;
    } else if (s === 'call') {
      const c = CONTACTS[this.call?.who ?? 'mara'];
      html = `<div class="relay-call"><div class="relay-av xl" style="--c:${c.color}">${c.name[0]}</div><b>${esc(c.name)}</b><small data-k="callstate">Calling…</small><p class="relay-line" data-k="callline"></p>
        <button class="relay-hang" data-f data-hang>End call</button></div>`;
    }
    this.body.innerHTML = html;
    this.body.dataset.screen = s;
    this.body.querySelectorAll<HTMLElement>('[data-app]').forEach((b) =>
      b.addEventListener('click', () => {
        const app = b.dataset.app!;
        this.hooks.sound('tap');
        if (app === 'map') {
          this.close();
          this.hooks.openMap();
        } else if (app === 'settings') {
          this.close();
          this.hooks.openSettings();
        } else this.go(app as Screen);
      }),
    );
    this.body.querySelectorAll<HTMLElement>('[data-call]').forEach((b) => b.addEventListener('click', () => this.startCall(b.dataset.call as ContactId)));
    this.body.querySelectorAll<HTMLElement>('[data-thread]').forEach((b) =>
      b.addEventListener('click', () => {
        this.thread = b.dataset.thread as ContactId;
        this.go('thread');
      }),
    );
    this.body.querySelectorAll<HTMLElement>('[data-job]').forEach((b) =>
      b.addEventListener('click', () => {
        const why = this.hooks.playJob(b.dataset.job!);
        if (why) {
          const note = this.body.querySelector('[data-k=jobnote]');
          if (note) note.textContent = why;
        } else this.close();
      }),
    );
    this.body.querySelector('[data-hang]')?.addEventListener('click', () => this.hangUp());
    this.paintSel();
  }

  /** Home-screen card: the next story job (or a quiet-night note). */
  private widget(): string {
    const next = this.hooks.jobs().find((j) => j.unlocked && !j.completed);
    return next
      ? `<div class="relay-widget"><small>Next job · ${esc(next.chapter)}</small><b>${esc(next.name)}</b>Call Mara when you are ready.</div>`
      : `<div class="relay-widget"><small>Board clear</small><b>No open jobs</b>Replay finished jobs from the Jobs app.</div>`;
  }

  // ---------------------------------------------------------------- calls

  private startCall(who: ContactId): void {
    this.call = { who, t: 0, result: null, line: -1, lineT: 0 };
    this.go('call');
    this.hooks.sound('ring');
  }

  private hangUp(): void {
    const c = this.call;
    this.call = null;
    // hanging up after the contact has spoken still counts (they heard you)
    if (c?.result && c.line >= 0) this.finishCall(c.result);
    else this.go('contacts');
  }

  private finishCall(r: CallResult): void {
    r.action?.();
    if (r.closeAfter) this.close();
    else if (this.isOpen) this.go('contacts');
  }

  private updateCall(dt: number): void {
    const c = this.call;
    if (!c || this.screen !== 'call') return;
    c.t += dt;
    const stateEl = this.body.querySelector('[data-k=callstate]');
    const lineEl = this.body.querySelector('[data-k=callline]');
    if (!c.result) {
      if (c.t < 1.3) return;
      c.result = this.hooks.call(c.who);
      c.line = 0;
      c.lineT = 0;
      if (stateEl) stateEl.textContent = 'Connected';
      if (lineEl) lineEl.textContent = c.result.lines[0] ?? '';
      return;
    }
    c.lineT += dt;
    const cur = c.result.lines[c.line] ?? '';
    if (c.lineT > Math.max(2.2, cur.length * 0.055)) {
      c.line++;
      c.lineT = 0;
      if (c.line >= c.result.lines.length) {
        const r = c.result;
        this.call = null;
        this.finishCall(r);
        return;
      }
      if (lineEl) lineEl.textContent = c.result.lines[c.line];
    }
    if (stateEl) {
      const s = `Connected · 0:${String(Math.floor(c.t)).padStart(2, '0')}`;
      if (stateEl.textContent !== s) stateEl.textContent = s;
    }
  }
}

function currentPad(): Gamepad | null {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
  const pads = Array.from(navigator.getGamepads());
  return pads.find((g) => g && g.connected && g.mapping === 'standard') ?? pads.find((g) => g && g.connected) ?? null;
}
