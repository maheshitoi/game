/**
 * Menu screens: main menu, pause, settings, controls, online profile, garage, mission result.
 * Pure DOM; actions are delegated to the game through the MenuActions interface.
 */
import type { Settings, QualitySetting } from '../core/Settings';
import type { SaveData } from '../core/SaveSystem';
import { RADIO_TRACKS } from '../audio/assets';
import { PAINT_COLORS, UPGRADE_OFFERS, repairCost, levelFromXp, type Reward } from '../../shared/economy';

export interface StoryEntry {
  id: string;
  name: string;
  chapter: string;
  tagline: string;
  unlocked: boolean;
  completed: boolean;
  bestTimeMs: number | null;
}

export interface StoryInfo {
  /** the next story mission to play, or null when the story so far is complete */
  next: StoryEntry | null;
  missions: StoryEntry[];
}

export interface MenuActions {
  newGame(): void;
  /** start a specific (unlocked) story mission */
  playMission(id: string): void;
  /** start the next story mission straight from the result screen */
  nextMission(): void;
  continueGame(): void;
  freeRoam(): void;
  resume(): void;
  restartCheckpoint(): void;
  quitToMenu(): void;
  openMultiplayer(): void;
  applySettings(s: Settings): void;
  login(username: string, password: string, register: boolean): Promise<string | null>;
  logout(): void;
  repairCar(): void;
  paintCar(id: string): void;
  buyUpgrade(kind: 'engine' | 'nitro' | 'tires'): void;
  closeGarage(): void;
  uiSound(): void;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export class Menus {
  readonly root: HTMLElement;
  private current: HTMLElement | null = null;
  /** true while any menu/panel is open */
  open = false;

  constructor(parent: HTMLElement, private actions: MenuActions) {
    this.root = document.createElement('div');
    parent.appendChild(this.root);
  }

  private countdown: number | null = null;

  close(): void {
    if (this.countdown !== null) clearInterval(this.countdown);
    this.countdown = null;
    this.current?.remove();
    this.current = null;
    this.open = false;
  }

  private mount(html: string, center = false): HTMLElement {
    this.close();
    const el = document.createElement('div');
    el.className = `screen${center ? ' center' : ''}`;
    el.innerHTML = html;
    this.root.appendChild(el);
    this.current = el;
    this.open = true;
    el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => this.actions.uiSound()));
    const first = el.querySelector<HTMLButtonElement>('button:not(:disabled)');
    first?.focus({ preventScroll: true });
    return el;
  }

  private on(el: HTMLElement, sel: string, fn: () => void): void {
    el.querySelector(sel)?.addEventListener('click', fn);
  }

  showMain(save: SaveData | null, online: string | null, serverUp: boolean, story: StoryInfo): void {
    const next = story.next;
    const doneCount = story.missions.filter((m) => m.completed).length;
    const progress = `${doneCount}/${story.missions.length} missions`;
    const el = this.mount(`
      <div class="menu">
        <h1 class="title">PROJECT<br><span>OVERDRIVE</span></h1>
        <div class="subtitle">THE LAST RUN · Harrow Point</div>
        <button class="btn primary" data-a="continue" ${save ? '' : 'disabled'}>Continue story<small>${save ? (next ? `Next: ${esc(next.chapter)} – ${esc(next.name)} · ` : 'Story complete – replay from Missions · ') + `$${save.cash.toLocaleString('en-US')} · Level ${levelFromXp(save.xp)} · ${progress}` : 'No save found'}</small></button>
        <button class="btn" data-a="new">New Game<small>Start THE LAST RUN from Chapter 1 – Midnight Escape</small></button>
        <button class="btn" data-a="missions" ${save ? '' : 'disabled'}>Missions<small>Replay any mission you have unlocked</small></button>
        <button class="btn" data-a="roam" ${save ? '' : 'disabled'}>Free Roam<small>Drive Harrow Point without a mission</small></button>
        <button class="btn" data-a="online">Online Profile<small>${online ? `Signed in as ${esc(online)}` : serverUp ? 'Sign in to sync progress' : 'Server offline – single player still works'}</small></button>
        <button class="btn" data-a="mp">Multiplayer Test<small>2-player driving arena (separate test build)</small></button>
        <button class="btn" data-a="settings">Settings</button>
        <button class="btn" data-a="controls">Controls</button>
        <div class="menu-foot">Original IP · v0.2 slice · <a href="#" data-a="credits">Credits</a></div>
      </div>`);
    this.on(el, '[data-a=continue]', () => this.actions.continueGame());
    this.on(el, '[data-a=new]', () => {
      if (save && !confirm('Start a new game? Your current offline save will be replaced.')) return;
      this.actions.newGame();
    });
    this.on(el, '[data-a=roam]', () => this.actions.freeRoam());
    this.on(el, '[data-a=missions]', () => this.showMissions(story, () => this.showMain(save, online, serverUp, story)));
    this.on(el, '[data-a=credits]', () => this.showCredits(() => this.showMain(save, online, serverUp, story)));
    this.on(el, '[data-a=online]', () => this.showOnline(online, () => this.showMain(save, online, serverUp, story)));
    this.on(el, '[data-a=mp]', () => this.actions.openMultiplayer());
    this.on(el, '[data-a=settings]', () => this.showSettings(null, () => this.showMain(save, online, serverUp, story)));
    this.on(el, '[data-a=controls]', () => this.showControls(() => this.showMain(save, online, serverUp, story)));
  }

  showMissions(story: StoryInfo, back: () => void): void {
    const fmt = (ms: number | null) => (ms ? `best ${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}` : '');
    const el = this.mount(`
      <div class="panel">
        <h2>Missions</h2>
        ${story.missions.map((m) => `
          <button class="btn mission-btn" data-id="${esc(m.id)}" ${m.unlocked ? '' : 'disabled'}>${esc(m.name)}
            <small>${esc(m.chapter)} · ${m.unlocked ? esc(m.tagline) : 'Locked – finish the previous mission'}${m.completed ? ` · ✓ complete ${fmt(m.bestTimeMs)}` : ''}</small></button>`).join('')}
        <div class="actions"><button class="btn" data-a="back">Back</button></div>
      </div>`, true);
    el.querySelectorAll<HTMLButtonElement>('[data-id]').forEach((b) => b.addEventListener('click', () => this.actions.playMission(b.dataset.id!)));
    this.on(el, '[data-a=back]', back);
  }

  showCredits(back: () => void): void {
    const el = this.mount(`
      <div class="panel">
        <h2>Credits</h2>
        <p>PROJECT OVERDRIVE is an original game. Story, characters, brands and code are original.</p>
        <h3>Third-party art</h3>
        <p class="muted" data-credits>Loading…</p>
        <h3>Code libraries</h3>
        <p class="muted">three.js (MIT) · Rapier (Apache-2.0) · ws (MIT) · NestJS (MIT)</p>
        <div class="actions"><button class="btn primary" data-a="back">Back</button></div>
      </div>`, true);
    this.on(el, '[data-a=back]', back);
    const target = el.querySelector<HTMLElement>('[data-credits]')!;
    fetch(`${import.meta.env.BASE_URL}assets/CREDITS.txt`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => (target.innerHTML = t.split('\n').filter(Boolean).map(esc).join('<br>')))
      .catch(() => (target.textContent = 'See assets/CREDITS.txt'));
  }

  showPause(inMission: boolean): void {
    const el = this.mount(`
      <div class="menu">
        <h1 class="title">PAUSED</h1>
        <div class="subtitle">Harrow Point</div>
        <button class="btn primary" data-a="resume">Resume</button>
        ${inMission ? '<button class="btn" data-a="retry">Restart from checkpoint</button>' : ''}
        <button class="btn" data-a="settings">Settings</button>
        <button class="btn" data-a="controls">Controls</button>
        <button class="btn" data-a="quit">Save &amp; quit to menu</button>
      </div>`);
    this.on(el, '[data-a=resume]', () => this.actions.resume());
    this.on(el, '[data-a=retry]', () => this.actions.restartCheckpoint());
    this.on(el, '[data-a=settings]', () => this.showSettings(null, () => this.showPause(inMission)));
    this.on(el, '[data-a=controls]', () => this.showControls(() => this.showPause(inMission)));
    this.on(el, '[data-a=quit]', () => this.actions.quitToMenu());
  }

  private settingsRef: Settings | null = null;
  setSettings(s: Settings): void {
    this.settingsRef = s;
  }

  showSettings(_unused: null, back: () => void): void {
    const s = { ...this.settingsRef! };
    const q = (v: QualitySetting) => (s.quality === v ? 'selected' : '');
    const el = this.mount(`
      <div class="panel">
        <h2>Settings</h2>
        <h3>Graphics</h3>
        <div class="row"><span>Quality<br><span class="muted">Auto adapts to measured frame time</span></span>
          <select data-k="quality"><option value="auto" ${q('auto')}>Auto</option><option value="low" ${q('low')}>Low</option><option value="medium" ${q('medium')}>Medium</option><option value="high" ${q('high')}>High</option></select></div>
        <div class="row"><span>Show FPS</span><input type="checkbox" data-k="showFps" ${s.showFps ? 'checked' : ''}></div>
        <h3>Audio</h3>
        <div class="row"><span>Master</span><input type="range" min="0" max="1" step="0.05" data-k="masterVolume" value="${s.masterVolume}"></div>
        <div class="row"><span>Music</span><input type="range" min="0" max="1" step="0.05" data-k="musicVolume" value="${s.musicVolume}"></div>
        <div class="row"><span>Effects</span><input type="range" min="0" max="1" step="0.05" data-k="sfxVolume" value="${s.sfxVolume}"></div>
        <div class="row"><span>Radio station<br><span class="muted">In-car music while driving</span></span><select data-k="radioStation">${[['shuffle', 'Shuffle'], ...RADIO_TRACKS.map((t) => [t.id, t.title]), ['off', 'Off']].map(([v, l]) => `<option value="${v}" ${s.radioStation === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        <h3>Gameplay</h3>
        <div class="row"><span>Traction control<br><span class="muted">Off = power oversteer</span></span><input type="checkbox" data-k="tractionControl" ${s.tractionControl ? 'checked' : ''}></div>
        <div class="row"><span>Camera sensitivity</span><input type="range" min="0.3" max="2.5" step="0.1" data-k="cameraSensitivity" value="${s.cameraSensitivity}"></div>
        <div class="row"><span>Invert camera Y</span><input type="checkbox" data-k="invertY" ${s.invertY ? 'checked' : ''}></div>
        <div class="row"><span>Subtitles</span><input type="checkbox" data-k="subtitles" ${s.subtitles ? 'checked' : ''}></div>
        <div class="row"><span>Touch controls</span><select data-k="touchControls"><option value="auto" ${s.touchControls === 'auto' ? 'selected' : ''}>Auto</option><option value="on" ${s.touchControls === 'on' ? 'selected' : ''}>On</option><option value="off" ${s.touchControls === 'off' ? 'selected' : ''}>Off</option></select></div>
        <div class="actions"><button class="btn primary" data-a="back">Done</button></div>
      </div>`, true);
    el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-k]').forEach((input) => {
      input.addEventListener('input', () => {
        const k = input.dataset.k as keyof Settings;
        const v = input instanceof HTMLInputElement && input.type === 'checkbox' ? input.checked : input instanceof HTMLInputElement && input.type === 'range' ? Number(input.value) : input.value;
        (s as unknown as Record<string, unknown>)[k] = v;
        this.settingsRef = { ...s };
        this.actions.applySettings({ ...s });
      });
    });
    this.on(el, '[data-a=back]', back);
  }

  showControls(back: () => void): void {
    const k = (t: string) => `<span class="kbd">${t}</span>`;
    const el = this.mount(`
      <div class="panel">
        <h2>Controls</h2>
        <h3>Keyboard &amp; mouse</h3>
        <div class="controls-grid">
          <span>${k('W')}${k('A')}${k('S')}${k('D')}</span><span>Move · drive (S brakes, then reverses)</span>
          <span>${k('Mouse')}</span><span>Camera (click the game to capture the mouse)</span>
          <span>${k('Space')}</span><span>Jump · handbrake (drift)</span>
          <span>${k('Shift')}</span><span>Sprint · nitro</span>
          <span>${k('F')}</span><span>Enter / exit / steal vehicle</span>
          <span>${k('E')}</span><span>Interact (garage at The Cellar)</span>
          <span>${k('LMB')} ${k('RMB')}</span><span>Fire · aim (on foot)</span>
          <span>${k('Wheel')} ${k('Q')} ${k('1')}–${k('3')}</span><span>Cycle weapon · next weapon · pick weapon</span>
          <span>${k('R')}</span><span>Reload</span>
          <span>${k('Backspace')}</span><span>Recover car</span>
          <span>${k('H')} ${k('C')}</span><span>Horn · car camera (chase / hood / cockpit)</span>
          <span>${k('T')} ${k('M')}</span><span>Phone · map</span>
          <span>${k('Esc')}</span><span>Pause · skip cutscene · close phone / map</span>
        </div>
        <h3>Controller</h3>
        <div class="controls-grid">
          <span>LS / RS · R3</span><span>Move · steer / camera · car camera view</span>
          <span>RT / LT</span><span>Throttle / brake · reverse (on foot: fire / aim)</span>
          <span>A · B</span><span>Jump · handbrake / sprint · nitro</span>
          <span>Y · X</span><span>Enter / exit / steal · reload</span>
          <span>D-pad ◀ ▶ · ▼ · ▲</span><span>Cycle weapon · interact · phone</span>
          <span>LB · RB</span><span>Horn · recover car</span>
          <span>Back · Start</span><span>Map · pause</span>
        </div>
        <h3>Touch</h3>
        <p class="muted" style="font-size:13px">Left stick moves and steers. Drag the right half of the screen to look. Buttons change between driving and on foot.</p>
        <div class="actions"><button class="btn primary" data-a="back">Back</button></div>
      </div>`, true);
    this.on(el, '[data-a=back]', back);
  }

  showOnline(username: string | null, back: () => void): void {
    const el = this.mount(`
      <div class="panel">
        <h2>Online profile</h2>
        ${username ? `
          <div class="row"><span>Signed in as</span><b>${esc(username)}</b></div>
          <p class="muted" style="font-size:13px">Mission completions are sent to the server, which checks them and awards online rewards. Offline progress on this device is kept separately.</p>
          <div class="actions"><button class="btn" data-a="logout">Sign out</button><button class="btn primary" data-a="back">Back</button></div>`
        : `
          <div class="row"><span>Username</span><input type="text" data-k="u" maxlength="20" autocomplete="username"></div>
          <div class="row"><span>Password</span><input type="password" data-k="p" maxlength="72" autocomplete="current-password"></div>
          <div class="form-msg" data-k="msg"></div>
          <div class="actions"><button class="btn primary" data-a="login">Sign in</button><button class="btn" data-a="register">Create account</button><button class="btn" data-a="back">Back</button></div>`}
      </div>`, true);
    this.on(el, '[data-a=back]', back);
    this.on(el, '[data-a=logout]', () => {
      this.actions.logout();
      this.showOnline(null, back);
    });
    const submit = async (register: boolean) => {
      const u = (el.querySelector('[data-k=u]') as HTMLInputElement).value.trim();
      const p = (el.querySelector('[data-k=p]') as HTMLInputElement).value;
      const msg = el.querySelector('[data-k=msg]') as HTMLElement;
      msg.textContent = 'Connecting…';
      const err = await this.actions.login(u, p, register);
      if (err) msg.textContent = err;
      else this.showOnline(u, back);
    };
    this.on(el, '[data-a=login]', () => void submit(false));
    this.on(el, '[data-a=register]', () => void submit(true));
  }

  showGarage(save: SaveData, maxHealth: number): void {
    const car = save.car;
    const cost = repairCost(car.health, maxHealth);
    const upRows = UPGRADE_OFFERS.map((o) => {
      const stage = car.upgrades[o.kind];
      const maxed = stage >= o.prices.length;
      const price = maxed ? 0 : o.prices[stage];
      const rep = maxed ? 0 : o.minRep[stage];
      const locked = !maxed && save.reputation < rep;
      const label = maxed ? 'Maxed' : locked ? `Needs ${rep} REP` : `Stage ${stage + 1} · $${price.toLocaleString('en-US')}`;
      return `<div class="row"><span>${o.label} <span class="pill">${stage}/${o.prices.length}</span></span><button class="btn" data-up="${o.kind}" ${maxed || locked || save.cash < price ? 'disabled' : ''} style="font-size:14px;padding:7px 12px">${label}</button></div>`;
    }).join('');
    const el = this.mount(`
      <div class="panel">
        <h2>The Cellar · Garage</h2>
        <div class="row"><span>Aurex Nightshade R</span><span class="pill ${car.health > 60 ? 'good' : 'bad'}">Condition ${Math.round((car.health / maxHealth) * 100)}%</span></div>
        <div class="row"><span>Cash</span><b>$${save.cash.toLocaleString('en-US')}</b></div>
        <h3>Service</h3>
        <div class="row"><span>Repair body &amp; engine</span><button class="btn" data-a="repair" ${cost === 0 || save.cash < cost ? 'disabled' : ''} style="font-size:14px;padding:7px 12px">${cost === 0 ? 'No damage' : `Repair · $${cost}`}</button></div>
        <h3>Performance</h3>
        ${upRows}
        <h3>Paint · $400</h3>
        <div class="swatches">${PAINT_COLORS.map((c) => `<button class="swatch ${c.id === car.paint ? 'on' : ''}" title="${c.label}" data-paint="${c.id}" style="background:#${c.hex.toString(16).padStart(6, '0')}" ${c.id === car.paint || save.cash < 400 ? 'disabled' : ''}></button>`).join('')}</div>
        <div class="actions"><button class="btn primary" data-a="close">Leave garage</button></div>
      </div>`, true);
    this.on(el, '[data-a=repair]', () => this.actions.repairCar());
    this.on(el, '[data-a=close]', () => this.actions.closeGarage());
    el.querySelectorAll<HTMLElement>('[data-up]').forEach((b) => b.addEventListener('click', () => this.actions.buyUpgrade(b.dataset.up as 'engine' | 'nitro' | 'tires')));
    el.querySelectorAll<HTMLElement>('[data-paint]').forEach((b) => b.addEventListener('click', () => this.actions.paintCar(b.dataset.paint!)));
  }

  showResult(opts: { success: boolean; title: string; detail: string; reward?: Reward; timeMs?: number; online?: string; canRetry: boolean; next?: { name: string; chapter: string; tagline: string } | null }): void {
    const next = opts.success ? opts.next : null;
    const r = opts.reward;
    const t = opts.timeMs !== undefined ? `${Math.floor(opts.timeMs / 60000)}:${String(Math.floor((opts.timeMs % 60000) / 1000)).padStart(2, '0')}` : '';
    const el = this.mount(`
      <div class="panel result">
        <div class="big ${opts.success ? 'good' : 'bad'}">${esc(opts.title)}</div>
        <p>${esc(opts.detail)}</p>
        ${r ? `<div class="row"><span>Cash</span><b style="color:var(--good)">+$${r.cash.toLocaleString('en-US')}</b></div>
        <div class="row"><span>Reputation</span><b>+${r.reputation}</b></div>
        <div class="row"><span>Experience</span><b>+${r.xp} XP</b></div>` : ''}
        ${t ? `<div class="row"><span>Time</span><b>${t}</b></div>` : ''}
        ${opts.online ? `<div class="row"><span>Online</span><span class="muted">${esc(opts.online)}</span></div>` : ''}
        ${next ? `<div class="next-mission"><span class="muted">Up next · ${esc(next.chapter)}</span><b>${esc(next.name)}</b><span class="muted">${esc(next.tagline)}</span></div>` : ''}
        <div class="actions">
          ${opts.canRetry ? '<button class="btn primary" data-a="retry">Retry checkpoint</button>' : ''}
          ${next ? '<button class="btn primary" data-a="next">Next mission <span data-count>(15)</span></button>' : ''}
          <button class="btn ${opts.canRetry || next ? '' : 'primary'}" data-a="roam">Free roam</button>
          <button class="btn" data-a="quit">Main menu</button>
        </div>
      </div>`, true);
    this.on(el, '[data-a=retry]', () => this.actions.restartCheckpoint());
    this.on(el, '[data-a=next]', () => this.actions.nextMission());
    this.on(el, '[data-a=roam]', () => this.actions.freeRoam());
    this.on(el, '[data-a=quit]', () => this.actions.quitToMenu());
    if (next) {
      // the story keeps going: auto-start the next mission unless the player chooses otherwise
      let left = 15;
      const label = el.querySelector<HTMLElement>('[data-count]');
      this.countdown = window.setInterval(() => {
        left--;
        if (label) label.textContent = `(${left})`;
        if (left <= 0) this.actions.nextMission();
      }, 1000);
      el.addEventListener('pointerdown', () => {
        if (this.countdown !== null) clearInterval(this.countdown);
        this.countdown = null;
        if (label) label.textContent = '';
      }, { capture: true, once: true });
    }
  }

  updateOnlineNote(text: string): void {
    const el = this.current?.querySelector('.result');
    if (!el) return;
    let row = el.querySelector('[data-online]');
    if (!row) {
      row = document.createElement('div');
      row.className = 'row';
      row.setAttribute('data-online', '');
      el.querySelector('.actions')?.before(row);
    }
    row.innerHTML = `<span>Online</span><span class="muted">${esc(text)}</span>`;
  }
}
