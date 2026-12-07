/**
 * Input abstraction: keyboard + mouse, standard-mapping gamepads and on-screen touch
 * controls all write into one InputState. Gameplay code never reads devices directly.
 *
 * Final bindings (integration pass 2026-12-07). Every action has its own key / button; the only
 * shared inputs are the context pairs that can never be live at the same time (on foot / driving):
 * move|drive, jump|handbrake, sprint|nitro, and on a pad RT fire|throttle, LT aim|brake.
 *
 * Keyboard: WASD/arrows move/drive, Space jump/handbrake, Shift sprint/nitro, F enter/exit/steal,
 *           E interact, LMB fire, RMB aim, wheel / Q cycle weapon, 1-3 weapon slot, R reload,
 *           Backspace recover car, H horn, C car camera view, T phone, M map, Esc/P pause,
 *           mouse = camera.
 * Gamepad:  LS move/steer, RS camera, R3 car camera view, RT throttle/fire, LT brake/aim,
 *           A jump/handbrake, B sprint/nitro, Y enter/exit, X reload, D-pad down interact,
 *           D-pad left/right weapon cycle, D-pad up phone, LB horn, RB recover car, Back map,
 *           Start pause.
 */
export interface InputState {
  moveX: number; // -1 left .. 1 right
  moveY: number; // -1 back .. 1 forward
  lookX: number; // camera delta (pixels-ish) this frame
  lookY: number;
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
  nitro: boolean;
  sprint: boolean;
  jump: boolean;
  horn: boolean;
  enterExitPressed: boolean;
  interactPressed: boolean;
  pausePressed: boolean;
  resetPressed: boolean;
  cameraPressed: boolean;
  skipPressed: boolean;
  /** [phone-map hook] M / gamepad Back: toggle the full-screen map */
  mapPressed?: boolean;
  /** [phone-map hook] T / gamepad D-pad up: toggle the phone */
  phonePressed?: boolean;
  // [combat hook] on-foot weapons (optional so other InputState producers stay valid)
  /** right mouse / LT held */
  aim?: boolean;
  /** left mouse / RT held */
  fire?: boolean;
  /** mouse wheel down / Q / D-pad right */
  weaponNextPressed?: boolean;
  /** mouse wheel up / D-pad left */
  weaponPrevPressed?: boolean;
  /** 1..3 pressed this frame (0 = none) */
  weaponSlot?: number;
  /** R / gamepad X */
  reloadPressed?: boolean;
}

export type InputDevice = 'keyboard' | 'gamepad' | 'touch';

/** Values written by the on-screen touch controls. */
export interface TouchSource {
  stickX: number;
  stickY: number;
  lookX: number;
  lookY: number;
  throttle: boolean;
  brake: boolean;
  handbrake: boolean;
  nitro: boolean;
  jump: boolean;
  sprint: boolean;
  takePressed(): { enterExit: boolean; interact: boolean; pause: boolean; reset: boolean; skip: boolean };
}

const DEADZONE = 0.18;
const dz = (v: number) => (Math.abs(v) < DEADZONE ? 0 : (v - Math.sign(v) * DEADZONE) / (1 - DEADZONE));

export class Input {
  readonly state: InputState = emptyState();
  lastDevice: InputDevice = 'keyboard';
  touch: TouchSource | null = null;
  pointerLocked = false;

  private keys = new Set<string>();
  private pressed = new Set<string>();
  private mouseDX = 0;
  private mouseDY = 0;
  private padPrev: boolean[] = [];
  private smoothSteer = 0;
  private mouseL = false; // [combat hook]
  private mouseR = false; // [combat hook]
  private wheel = 0; // [combat hook] accumulated wheel steps

  constructor(private canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
      this.lastDevice = 'keyboard';
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener('mousemove', (e) => {
      if (this.pointerLocked) {
        this.mouseDX += e.movementX;
        this.mouseDY += e.movementY;
      }
    });
    // [combat hook] mouse buttons (fire / aim) and wheel (weapon cycle)
    canvas.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.mouseL = true;
      if (e.button === 2) this.mouseR = true;
      this.lastDevice = 'keyboard';
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseL = false;
      if (e.button === 2) this.mouseR = false;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('wheel', (e) => {
      if (this.pointerLocked || e.target === canvas) this.wheel += Math.sign(e.deltaY);
    }, { passive: true });
    window.addEventListener('blur', () => (this.mouseL = this.mouseR = false));
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
    });
  }

  requestPointerLock(): void {
    if (this.lastDevice === 'touch') return;
    try {
      const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      p?.catch?.(() => undefined);
    } catch {
      /* not supported */
    }
  }

  releasePointerLock(): void {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Poll all devices; call once per rendered frame. */
  update(dt: number): InputState {
    const s = this.state;
    const k = (code: string) => this.keys.has(code);
    const p = (code: string) => this.pressed.has(code);

    // ---- keyboard ----
    let moveX = (k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0);
    let moveY = (k('KeyW') || k('ArrowUp') ? 1 : 0) - (k('KeyS') || k('ArrowDown') ? 1 : 0);
    let throttle = k('KeyW') || k('ArrowUp') ? 1 : 0;
    let brake = k('KeyS') || k('ArrowDown') ? 1 : 0;
    // keyboard steering is digital: smooth it so the car doesn't snap
    const steerTarget = moveX;
    const rate = steerTarget === 0 ? 6 : 4;
    this.smoothSteer += Math.max(-rate * dt, Math.min(rate * dt, steerTarget - this.smoothSteer));
    let steer = this.smoothSteer;
    let handbrake = k('Space');
    let jump = k('Space');
    let nitro = k('ShiftLeft') || k('ShiftRight');
    let sprint = nitro;
    let horn = k('KeyH');
    let enterExit = p('KeyF');
    let interact = p('KeyE');
    let pause = p('Escape') || p('KeyP');
    let reset = p('Backspace'); // recover car (R is reload)
    let camera = p('KeyC');
    let skip = p('Space') || p('Enter') || p('Escape');
    let mapToggle = p('KeyM'); // [phone-map hook]
    let phoneToggle = p('KeyT'); // [phone-map hook] (Up arrow is already forward/throttle)
    // [combat hook] weapons: mouse L/R, wheel / Q cycle, 1-3 slots, R reload
    let aim = this.mouseR;
    let fire = this.mouseL;
    let wNext = this.wheel > 0 || p('KeyQ');
    let wPrev = this.wheel < 0;
    const wSlot = p('Digit1') ? 1 : p('Digit2') ? 2 : p('Digit3') ? 3 : 0;
    let reload = p('KeyR');
    this.wheel = 0;
    let lookX = this.mouseDX;
    let lookY = this.mouseDY;
    this.mouseDX = this.mouseDY = 0;
    this.pressed.clear();

    // ---- gamepad (first connected, standard mapping) ----
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.from(pads).find((g) => g && g.connected && g.mapping === 'standard') ?? Array.from(pads).find((g) => g && g.connected);
    if (pad) {
      const b = (i: number) => !!pad.buttons[i]?.pressed;
      const v = (i: number) => pad.buttons[i]?.value ?? 0;
      const edge = (i: number) => b(i) && !this.padPrev[i];
      const lx = dz(pad.axes[0] ?? 0);
      const ly = dz(pad.axes[1] ?? 0);
      const rx = dz(pad.axes[2] ?? 0);
      const ry = dz(pad.axes[3] ?? 0);
      const active = Math.abs(lx) + Math.abs(ly) + Math.abs(rx) + Math.abs(ry) > 0 || pad.buttons.some((x) => x.pressed);
      if (active) {
        this.lastDevice = 'gamepad';
        moveX = Math.abs(lx) > Math.abs(moveX) ? lx : moveX;
        moveY = Math.abs(ly) > Math.abs(moveY) ? -ly : moveY;
        steer = Math.abs(lx) > 0 ? lx : steer;
        throttle = Math.max(throttle, v(7));
        brake = Math.max(brake, v(6));
        handbrake ||= b(0);
        jump ||= b(0);
        nitro ||= b(1);
        sprint ||= b(1);
        horn ||= b(4); // LB
        reset ||= edge(5); // RB: recover car
        enterExit ||= edge(3); // Y
        interact ||= edge(13); // D-pad down (X is reload)
        pause ||= edge(9);
        mapToggle ||= edge(8); // Back
        camera ||= edge(11); // R3
        skip ||= edge(0) || edge(9);
        lookX += rx * 900 * dt;
        lookY += ry * 700 * dt;
      }
      phoneToggle ||= edge(12); // [phone-map hook] D-pad up
      // [combat hook] on foot: LT aim / RT fire (brake / throttle in a car), D-pad left/right cycle, X reload
      if (active) {
        aim ||= v(6) > 0.4;
        fire ||= v(7) > 0.4;
        wPrev ||= edge(14);
        wNext ||= edge(15);
        reload ||= edge(2);
      }
      this.padPrev = pad.buttons.map((x) => x.pressed);
    }

    // ---- touch ----
    const t = this.touch;
    if (t) {
      const pr = t.takePressed();
      const touching = t.stickX !== 0 || t.stickY !== 0 || t.throttle || t.brake || t.lookX !== 0 || t.lookY !== 0;
      if (touching || pr.enterExit || pr.interact) this.lastDevice = 'touch';
      if (t.stickX !== 0 || t.stickY !== 0) {
        moveX = t.stickX;
        moveY = t.stickY;
        steer = t.stickX;
      }
      if (t.throttle) throttle = 1;
      if (t.brake) brake = 1;
      handbrake ||= t.handbrake;
      jump ||= t.jump;
      nitro ||= t.nitro;
      sprint ||= t.sprint || Math.hypot(t.stickX, t.stickY) > 0.92;
      enterExit ||= pr.enterExit;
      interact ||= pr.interact;
      pause ||= pr.pause;
      reset ||= pr.reset;
      skip ||= pr.skip;
      lookX += t.lookX;
      lookY += t.lookY;
      t.lookX = t.lookY = 0;
    }

    s.moveX = clamp1(moveX);
    s.moveY = clamp1(moveY);
    s.steer = clamp1(steer);
    s.throttle = Math.min(1, throttle);
    s.brake = Math.min(1, brake);
    s.handbrake = handbrake;
    s.jump = jump;
    s.nitro = nitro;
    s.sprint = sprint;
    s.horn = horn;
    s.enterExitPressed = enterExit;
    s.interactPressed = interact;
    s.pausePressed = pause;
    s.resetPressed = reset;
    s.cameraPressed = camera;
    s.skipPressed = skip;
    s.mapPressed = mapToggle; // [phone-map hook]
    s.phonePressed = phoneToggle; // [phone-map hook]
    s.aim = aim; // [combat hook]
    s.fire = fire;
    s.weaponNextPressed = wNext;
    s.weaponPrevPressed = wPrev;
    s.weaponSlot = wSlot;
    s.reloadPressed = reload;
    s.lookX = lookX;
    s.lookY = lookY;
    return s;
  }
}

function clamp1(v: number): number {
  return Math.max(-1, Math.min(1, v));
}

export function emptyState(): InputState {
  return {
    moveX: 0, moveY: 0, lookX: 0, lookY: 0, throttle: 0, brake: 0, steer: 0,
    handbrake: false, nitro: false, sprint: false, jump: false, horn: false,
    enterExitPressed: false, interactPressed: false, pausePressed: false,
    resetPressed: false, cameraPressed: false, skipPressed: false,
  };
}
