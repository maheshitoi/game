/**
 * On-screen touch controls (mobile): virtual stick (move / steer), look-drag area,
 * and context buttons. Driving layout: GAS, BRAKE, DRIFT, NOS, EXIT. On foot: JUMP, RUN, ENTER.
 * Multi-touch safe: every control tracks its own pointer id.
 */
import type { TouchSource } from '../core/Input';

export class TouchControls implements TouchSource {
  stickX = 0;
  stickY = 0;
  lookX = 0;
  lookY = 0;
  throttle = false;
  brake = false;
  handbrake = false;
  nitro = false;
  jump = false;
  sprint = false;
  private pressedFlags = { enterExit: false, interact: false, pause: false, reset: false, skip: false };
  readonly root: HTMLElement;
  private knob: HTMLElement;
  private driveBtns: HTMLElement[] = [];
  private footBtns: HTMLElement[] = [];

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'touch hidden';
    this.root.innerHTML = `
      <div class="look"></div>
      <div class="stick"><i></i></div>
      <div class="top"><button class="tb" data-b="pause">II</button><button class="tb" data-b="reset">RESET</button></div>
      <div class="btns">
        <button class="tb" data-b="nitro" data-mode="drive">NOS</button>
        <button class="tb" data-b="handbrake" data-mode="drive">DRIFT</button>
        <button class="tb" data-b="throttle" data-mode="drive">GAS</button>
        <button class="tb" data-b="enterExit" data-mode="drive">EXIT</button>
        <button class="tb" data-b="interact" data-mode="drive">ACT</button>
        <button class="tb" data-b="brake" data-mode="drive">BRAKE</button>
        <button class="tb" data-b="interact" data-mode="foot">ACT</button>
        <button class="tb" data-b="sprint" data-mode="foot">RUN</button>
        <button class="tb" data-b="jump" data-mode="foot">JUMP</button>
        <button class="tb" data-b="enterExit" data-mode="foot">ENTER</button>
      </div>`;
    parent.appendChild(this.root);
    this.knob = this.root.querySelector('.stick i')!;
    this.bindStick(this.root.querySelector('.stick')!);
    this.bindLook(this.root.querySelector('.look')!);
    this.root.querySelectorAll<HTMLElement>('.tb').forEach((b) => {
      (b.dataset.mode === 'drive' ? this.driveBtns : b.dataset.mode === 'foot' ? this.footBtns : []).push(b);
      this.bindButton(b, b.dataset.b!);
    });
    // tapping anywhere during cutscenes skips
    this.root.querySelector('.look')!.addEventListener('pointerdown', () => (this.pressedFlags.skip = true));
  }

  setVisible(on: boolean): void {
    this.root.classList.toggle('hidden', !on);
    document.body.classList.toggle('has-touch', on);
  }

  setMode(mode: 'drive' | 'foot'): void {
    for (const b of this.driveBtns) b.style.display = mode === 'drive' ? '' : 'none';
    for (const b of this.footBtns) b.style.display = mode === 'foot' ? '' : 'none';
  }

  takePressed() {
    const p = { ...this.pressedFlags };
    this.pressedFlags = { enterExit: false, interact: false, pause: false, reset: false, skip: false };
    return p;
  }

  private bindButton(el: HTMLElement, name: string): void {
    const hold = ['throttle', 'brake', 'handbrake', 'nitro', 'jump', 'sprint'];
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.classList.add('on');
      if (hold.includes(name)) (this as unknown as Record<string, boolean>)[name] = true;
      else (this.pressedFlags as Record<string, boolean>)[name] = true;
    });
    const up = () => {
      el.classList.remove('on');
      if (hold.includes(name)) (this as unknown as Record<string, boolean>)[name] = false;
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
  }

  private bindStick(el: HTMLElement): void {
    let id = -1;
    const R = 60;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      let dx = e.clientX - (r.left + r.width / 2);
      let dy = e.clientY - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy);
      if (d > R) {
        dx = (dx / d) * R;
        dy = (dy / d) * R;
      }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.stickX = dx / R;
      this.stickY = -dy / R;
    };
    el.addEventListener('pointerdown', (e) => {
      if (id !== -1) return;
      id = e.pointerId;
      el.setPointerCapture(id);
      move(e);
    });
    el.addEventListener('pointermove', (e) => e.pointerId === id && move(e));
    const end = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = -1;
      this.stickX = this.stickY = 0;
      this.knob.style.transform = '';
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  private bindLook(el: HTMLElement): void {
    let id = -1;
    let lx = 0;
    let ly = 0;
    el.addEventListener('pointerdown', (e) => {
      if (id !== -1) return;
      id = e.pointerId;
      lx = e.clientX;
      ly = e.clientY;
      el.setPointerCapture(id);
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      this.lookX += (e.clientX - lx) * 1.6;
      this.lookY += (e.clientY - ly) * 1.6;
      lx = e.clientX;
      ly = e.clientY;
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId === id) id = -1;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
}
