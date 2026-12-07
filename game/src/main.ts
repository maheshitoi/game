/** Entry point: checks WebGL, initialises physics, builds the game and hides the boot screen. */
import { initPhysics } from '../shared/physics';
import { Game } from './core/Game';

async function boot(): Promise<void> {
  const bootEl = document.getElementById('boot')!;
  const bar = bootEl.querySelector<HTMLElement>('.boot-bar i')!;
  const sub = bootEl.querySelector<HTMLElement>('.boot-sub')!;
  const progress = (p: number) => (bar.style.width = `${Math.round(p * 100)}%`);
  const probe = document.createElement('canvas');
  if (!probe.getContext('webgl2') && !probe.getContext('webgl')) {
    sub.textContent = 'WebGL is not available on this device/browser.';
    return;
  }
  try {
    progress(0.05);
    await initPhysics();
    const game = new Game(document.getElementById('game') as HTMLCanvasElement, document.getElementById('ui')!);
    await game.init((p) => progress(0.1 + p * 0.9));
    bootEl.classList.add('hidden');
    (window as unknown as { overdrive: Game }).overdrive = game;
  } catch (e) {
    console.error(e);
    sub.textContent = `Failed to start: ${(e as Error).message}`;
  }
}

void boot();
