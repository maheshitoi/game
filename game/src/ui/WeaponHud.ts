/**
 * Weapon HUD: crosshair (gap follows spread), weapon/ammo panel (bottom right, where the
 * speedometer sits while driving), a radial weapon wheel shown while switching, hit markers,
 * a damage vignette, an incoming-fire warning, and minimal touch buttons (FIRE / AIM / SWAP / RELOAD).
 *
 * It mounts inside the main HUD root, so it hides with the HUD in menus and cutscenes.
 * Styles are injected once (original look: thin cyan/magenta strokes matching the game's HUD palette).
 */
import { WEAPONS, WEAPON_ORDER, type WeaponId } from '../combat/weapons';

const CSS = `
.wh { position:absolute; inset:0; pointer-events:none; font-family: var(--font-display); }
.wh.off { display:none; }
.wh-cross { position:absolute; left:50%; top:50%; width:0; height:0; opacity:0; transition: opacity .12s; }
.wh-cross.on { opacity:1; }
.wh-cross i { position:absolute; background:#fff; box-shadow:0 0 2px #000, 0 0 1px #000; }
.wh-cross i.t, .wh-cross i.b { width:2px; height:8px; left:-1px; }
.wh-cross i.l, .wh-cross i.r { height:2px; width:8px; top:-1px; }
.wh-cross b { position:absolute; left:-2px; top:-2px; width:4px; height:4px; border-radius:50%; background: var(--accent2, #36e0ff); box-shadow:0 0 2px #000; }
.wh-cross.melee i { display:none; }
.wh-cross.target i { background: var(--bad, #ff4d5e); }
.wh-hit { position:absolute; left:50%; top:50%; width:26px; height:26px; margin:-13px 0 0 -13px; opacity:0; }
.wh-hit::before, .wh-hit::after { content:''; position:absolute; left:50%; top:0; width:2px; height:100%; margin-left:-1px; background:#fff; box-shadow:0 0 3px #000; }
.wh-hit::before { transform: rotate(45deg); } .wh-hit::after { transform: rotate(-45deg); }
.wh-hit.on { animation: wh-hit .22s ease-out; }
.wh-hit.down::before, .wh-hit.down::after { background: var(--accent, #ff3fb4); }
@keyframes wh-hit { from { opacity:1; transform: scale(1.3); } to { opacity:0; transform: scale(1); } }
.wh-panel { position:absolute; right: calc(24px + var(--safe-r, 0px)); bottom: calc(22px + var(--safe-b, 0px)); text-align:right; min-width: 210px; }
.wh-panel .nm { font-size: 22px; font-weight: 700; letter-spacing: .06em; text-shadow: 0 2px 10px rgba(0,0,0,.8); }
.wh-panel .kd { font-size: 11px; letter-spacing: .3em; color: var(--muted, #8d94a6); text-transform: uppercase; }
.wh-panel .am { font-size: 44px; font-weight: 700; line-height: .95; text-shadow: 0 2px 12px rgba(0,0,0,.8); }
.wh-panel .am small { font-size: 18px; color: var(--muted, #8d94a6); margin-left: 6px; }
.wh-panel .am.low { color: var(--warn, #ffb547); }
.wh-panel .am.empty { color: var(--bad, #ff4d5e); }
.wh-panel .rl { height: 4px; background: rgba(255,255,255,.1); border-radius: 2px; overflow:hidden; margin-top: 6px; visibility:hidden; }
.wh-panel .rl.on { visibility: visible; }
.wh-panel .rl i { display:block; height:100%; width:0; background: var(--accent2, #36e0ff); }
.wh-panel .slots { display:flex; justify-content:flex-end; gap:5px; margin-top:6px; }
.wh-panel .slots span { width: 26px; height: 4px; background: rgba(255,255,255,.15); border-radius: 2px; }
.wh-panel .slots span.on { background: var(--accent, #ff3fb4); }
.wh-wheel { position:absolute; left:50%; top:50%; width: 300px; height: 300px; margin: -150px 0 0 -150px; border-radius:50%; opacity:0; transition: opacity .15s, transform .15s; transform: scale(.92);
  background: radial-gradient(circle, rgba(8,10,18,.0) 0 34%, rgba(8,10,18,.72) 35% 70%, rgba(8,10,18,0) 71%); }
.wh-wheel.on { opacity: 1; transform: scale(1); }
.wh-wheel .sl { position:absolute; width: 96px; margin-left:-48px; margin-top:-26px; text-align:center; color: var(--muted, #8d94a6); }
.wh-wheel .sl b { display:block; font-size: 17px; letter-spacing:.04em; color: var(--text, #eef1f7); }
.wh-wheel .sl small { font-size: 12px; }
.wh-wheel .sl .ico { font-size: 22px; line-height: 1; }
.wh-wheel .sl.on b { color: var(--accent, #ff3fb4); }
.wh-wheel .sl.on .ico { color: var(--accent, #ff3fb4); text-shadow: 0 0 12px rgba(255,63,180,.7); }
.wh-wheel .ctr { position:absolute; left:50%; top:50%; transform: translate(-50%,-50%); font-size: 11px; letter-spacing: .25em; color: var(--muted, #8d94a6); }
.wh-vig { position:absolute; inset:0; opacity:0; background: radial-gradient(ellipse at center, rgba(0,0,0,0) 55%, rgba(200,20,40,.55) 100%); transition: opacity .35s; }
.wh-warn { position:absolute; width: 0; height: 0; opacity: 0; }
.wh-warn.on { opacity: 1; }
.wh-warn i { position:absolute; left:-11px; top:-30px; width:22px; height:22px; border-radius:50%; background: rgba(255,43,58,.85); color:#fff; font: 700 16px/22px var(--font-display); text-align:center; box-shadow: 0 0 10px rgba(255,43,58,.8); animation: wh-pulse .35s infinite alternate; }
@keyframes wh-pulse { to { transform: scale(1.2); } }
.wh-touch { position:absolute; right: calc(16px + var(--safe-r, 0px)); bottom: calc(150px + var(--safe-b, 0px)); display:none; flex-direction: column; gap: 10px; align-items:flex-end; pointer-events:none; }
.wh-touch.on { display:flex; }
.wh-touch button { pointer-events:auto; width: 66px; height: 66px; border-radius: 50%; border: 2px solid rgba(255,255,255,.25); background: rgba(10,12,20,.55); color: #fff; font: 700 13px var(--font-display); letter-spacing: .08em; touch-action:none; }
.wh-touch button.fire { width: 80px; height: 80px; border-color: rgba(255,77,94,.7); }
.wh-touch button.act { background: rgba(255,63,180,.35); }
.wh-touch .row2 { display:flex; gap: 10px; }
.has-touch .wh-touch { bottom: calc(250px + var(--safe-b, 0px)); }
.has-touch .wh-touch button { width: 58px; height: 58px; font-size: 12px; }
.has-touch .wh-touch button.fire { width: 70px; height: 70px; }
.has-touch .wh-panel { right: 50%; transform: translateX(50%); bottom: calc(8px + var(--safe-b, 0px)); text-align: center; min-width: 160px; }
.has-touch .wh-panel .am { font-size: 32px; }
.has-touch .wh-panel .slots { justify-content: center; }
`;

const ICON: Record<WeaponId, string> = { fists: '✊', pistol: '▸', smg: '≡' };

export interface WeaponHudState {
  weapon: WeaponId;
  mag: number;
  reserve: number;
  reloadK: number; // 0..1 progress, -1 = not reloading
  aiming: boolean;
  spreadPx: number;
  onTarget: boolean;
}

export class WeaponHud {
  readonly root: HTMLElement;
  private el: Record<string, HTMLElement> = {};
  private wheelTimer = 0;
  private vig = 0;
  private last = '';
  private gap = -1;
  private crossOp = '';
  private vigOp = '';
  /** touch buttons (read by WeaponSystem) */
  readonly touch = { fire: false, aim: false, swap: false, reload: false };

  constructor(parent: HTMLElement) {
    if (!document.getElementById('wh-style')) {
      const s = document.createElement('style');
      s.id = 'wh-style';
      s.textContent = CSS;
      document.head.appendChild(s);
    }
    const slots = WEAPON_ORDER.map((id, i) => {
      const a = -Math.PI / 2 + (i / WEAPON_ORDER.length) * Math.PI * 2;
      const x = 150 + Math.cos(a) * 104;
      const y = 150 + Math.sin(a) * 104;
      return `<div class="sl" data-slot="${id}" style="left:${x}px;top:${y}px"><div class="ico">${ICON[id]}</div><b>${WEAPONS[id].name}</b><small>${i + 1} · ${WEAPONS[id].kind}</small></div>`;
    }).join('');
    const div = document.createElement('div');
    div.className = 'wh off';
    div.innerHTML = `
      <div class="wh-vig" data-k="vig"></div>
      <div class="wh-cross" data-k="cross"><i class="t"></i><i class="b"></i><i class="l"></i><i class="r"></i><b></b></div>
      <div class="wh-hit" data-k="hit"></div>
      <div class="wh-wheel" data-k="wheel">${slots}<div class="ctr">WEAPON</div></div>
      <div class="wh-panel" data-k="panel"><div class="kd" data-k="kind"></div><div class="nm" data-k="name"></div><div class="am" data-k="ammo"></div><div class="rl" data-k="rl"><i data-k="rlbar"></i></div><div class="slots" data-k="slots">${WEAPON_ORDER.map((id) => `<span data-s="${id}"></span>`).join('')}</div></div>
      <div class="wh-touch" data-k="touch">
        <div class="row2"><button data-t="reload">RELOAD</button><button data-t="swap">SWAP</button></div>
        <div class="row2"><button data-t="aim">AIM</button><button class="fire" data-t="fire">FIRE</button></div>
      </div>`;
    this.root = div;
    parent.appendChild(div);
    div.querySelectorAll<HTMLElement>('[data-k]').forEach((e) => (this.el[e.dataset.k!] = e));
    // touch: FIRE is held, AIM toggles, SWAP / RELOAD are taps
    div.querySelectorAll<HTMLButtonElement>('[data-t]').forEach((b) => {
      const t = b.dataset.t as keyof WeaponHud['touch'];
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (t === 'aim') {
          this.touch.aim = !this.touch.aim;
          b.classList.toggle('act', this.touch.aim);
        } else this.touch[t] = true;
      });
      const up = () => {
        if (t === 'fire') this.touch.fire = false;
      };
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('pointerleave', up);
    });
  }

  /** Visible on foot only (also hidden with the main HUD). */
  setVisible(on: boolean, touch: boolean): void {
    this.root.classList.toggle('off', !on);
    this.el.touch.classList.toggle('on', on && touch);
    if (!on) {
      this.touch.fire = false;
    }
  }

  /** Taps consumed by the weapon system. */
  takeTouchPresses(): { swap: boolean; reload: boolean } {
    const r = { swap: this.touch.swap, reload: this.touch.reload };
    this.touch.swap = this.touch.reload = false;
    return r;
  }

  showWheel(): void {
    this.wheelTimer = 1.1;
  }

  hitMarker(down: boolean): void {
    const h = this.el.hit;
    h.classList.remove('on', 'down');
    void h.offsetWidth; // restart the animation
    h.classList.add('on');
    h.classList.toggle('down', down);
  }

  damage(amount: number): void {
    this.vig = Math.min(1, this.vig + amount / 25);
  }

  /** Incoming-fire warning at a screen position (px), or null to hide. */
  warn(screen: { x: number; y: number } | null): void {
    const w = this.el.warn ?? this.makeWarn();
    w.classList.toggle('on', !!screen);
    if (screen) {
      w.style.left = `${screen.x}px`;
      w.style.top = `${screen.y}px`;
    }
  }

  private makeWarn(): HTMLElement {
    const w = document.createElement('div');
    w.className = 'wh-warn';
    w.innerHTML = '<i>!</i>';
    this.root.appendChild(w);
    this.el.warn = w;
    return w;
  }

  update(dt: number, s: WeaponHudState): void {
    const d = WEAPONS[s.weapon];
    const key = `${s.weapon}|${s.mag}|${s.reserve}`;
    if (key !== this.last) {
      this.last = key;
      this.el.name.textContent = d.name;
      this.el.kind.textContent = d.kind;
      const am = this.el.ammo;
      if (d.melee) {
        am.innerHTML = '—';
        am.className = 'am';
      } else {
        am.innerHTML = `${s.mag}<small>/ ${s.reserve}</small>`;
        am.className = `am${s.mag === 0 ? ' empty' : s.mag <= Math.ceil(d.magSize * 0.25) ? ' low' : ''}`;
      }
      this.el.slots.querySelectorAll<HTMLElement>('[data-s]').forEach((e) => e.classList.toggle('on', e.dataset.s === s.weapon));
      this.el.wheel.querySelectorAll<HTMLElement>('[data-slot]').forEach((e) => e.classList.toggle('on', e.dataset.slot === s.weapon));
    }
    this.el.rl.classList.toggle('on', s.reloadK >= 0);
    if (s.reloadK >= 0) this.el.rlbar.style.width = `${(s.reloadK * 100).toFixed(0)}%`;
    // crosshair
    const c = this.el.cross;
    c.classList.toggle('on', s.aiming || !d.melee);
    c.classList.toggle('melee', d.melee);
    c.classList.toggle('target', s.onTarget);
    // DOM writes only on change (keeps style recalcs off the iGPU frame budget)
    const g = Math.round(4 + s.spreadPx);
    if (g !== this.gap) {
      this.gap = g;
      const [t, b, l, r] = Array.from(c.querySelectorAll('i')) as HTMLElement[];
      t.style.top = `${-g - 8}px`;
      b.style.top = `${g}px`;
      l.style.left = `${-g - 8}px`;
      r.style.left = `${g}px`;
    }
    // wheel (the crosshair hides while it is open)
    this.wheelTimer = Math.max(0, this.wheelTimer - dt);
    const op = this.wheelTimer > 0 ? '0' : s.aiming ? '1' : d.melee ? '0' : '0.55';
    if (op !== this.crossOp) c.style.opacity = this.crossOp = op;
    this.el.wheel.classList.toggle('on', this.wheelTimer > 0);
    // damage vignette
    this.vig = Math.max(0, this.vig - dt * 0.8);
    const vo = this.vig.toFixed(2);
    if (vo !== this.vigOp) this.el.vig.style.opacity = this.vigOp = vo;
  }
}
