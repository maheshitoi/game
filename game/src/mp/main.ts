/**
 * Multiplayer driving test client. Renders the shared arena, sends inputs to the
 * authoritative netserver and renders every car from snapshots interpolated ~100 ms
 * in the past. Client-side prediction is intentionally not implemented in this test
 * environment (Milestone 10); the local car therefore shows round-trip input latency.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { initPhysics } from '../../shared/physics';
import { NIGHTSHADE_R } from '../../shared/vehicle/VehicleConfig';
import type { WheelState } from '../../shared/vehicle/VehiclePhysics';
import { ARENA_BOXES, ARENA_HALF } from '../../shared/net/arena';
import { MP_DEFAULT_PORT, type ServerMsg, type NetCar, type ClientMsg } from '../../shared/net/protocol';
import { CarVisual } from '../vehicle/CarVisual';
import { loadCarAssets } from '../vehicle/CarAssets';
import { Input } from '../core/Input';
import { TouchControls } from '../ui/TouchControls';

const INTERP_DELAY_MS = 100;

interface RemoteCar {
  visual: CarVisual;
  buffer: { t: number; car: NetCar }[];
  label: HTMLElement;
}

async function main(): Promise<void> {
  await Promise.all([initPhysics(), loadCarAssets()]);
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const ui = document.getElementById('ui')!;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1020);
  scene.fog = new THREE.Fog(0x0b1020, 80, 300);
  const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 800);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.5;
  scene.add(new THREE.HemisphereLight(0x8090c0, 0x202028, 1.4));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(40, 80, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -120, right: 120, top: 120, bottom: -120 });
  scene.add(sun);

  // arena visuals
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(ARENA_HALF * 2 + 40, ARENA_HALF * 2 + 40), new THREE.MeshStandardMaterial({ color: 0x2b2e35, roughness: 0.9 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const grid = new THREE.GridHelper(ARENA_HALF * 2, 22, 0x3a4050, 0x3a4050);
  grid.position.y = 0.02;
  scene.add(grid);
  const mats = { wall: new THREE.MeshStandardMaterial({ color: 0x9aa0a8 }), ramp: new THREE.MeshStandardMaterial({ color: 0xd9a413 }), block: new THREE.MeshStandardMaterial({ color: 0x3b4a66 }) };
  for (const b of ARENA_BOXES) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2, b.hy * 2, b.hz * 2), mats[b.kind]);
    m.position.set(b.x, b.y, b.z);
    if (b.pitch) m.rotation.x = b.pitch;
    if (b.rotY) m.rotation.y = b.rotY;
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
  }

  // HUD
  const hud = document.createElement('div');
  hud.className = 'hud';
  hud.innerHTML = `
    <div class="objective"><div class="mission">MULTIPLAYER TEST · 2 PLAYERS</div><div class="text" data-k="status">Connecting…</div><div class="timer" data-k="net"></div></div>
    <div class="status"><div class="wallet" data-k="players">0 / 2</div><small class="meter-label">Server-authoritative · 60 Hz sim · 20 Hz snapshots</small></div>
    <div class="speedo"><div class="kmh" data-k="kmh">0</div><div class="unit">KM/H</div></div>
    <div class="prompt interactive" style="bottom:16px;left:16px;transform:none"><a href="./" style="color:inherit">◂ Back to game</a></div>`;
  ui.appendChild(hud);
  const k = (n: string) => hud.querySelector<HTMLElement>(`[data-k=${n}]`)!;

  const input = new Input(canvas);
  const isTouch = matchMedia('(pointer: coarse)').matches;
  if (isTouch) {
    const touch = new TouchControls(ui);
    touch.setVisible(true);
    touch.setMode('drive');
    input.touch = touch;
  }

  const cars = new Map<number, RemoteCar>();
  let myId = -1;
  let ws: WebSocket | null = null;
  let seq = 0;
  let rtt = 0;
  let backoff = 500;
  let sessionFull = false;
  let clockOffset = 0; // local time when snapshot tick 0 would have arrived (ms)
  const host = new URLSearchParams(location.search).get('server') ?? `ws://${location.hostname || 'localhost'}:${MP_DEFAULT_PORT}`;
  const name = (new URLSearchParams(location.search).get('name') ?? `Driver${Math.floor(Math.random() * 90 + 10)}`).slice(0, 16);

  const sendMsg = (m: ClientMsg) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));

  const connect = () => {
    k('status').textContent = `Connecting to ${host}…`;
    ws = new WebSocket(host);
    ws.onopen = () => {
      backoff = 500;
      sendMsg({ t: 'hello', name, token: sessionStorage.getItem('od.mp.token') ?? undefined });
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data as string) as ServerMsg;
      const now = performance.now();
      if (msg.t === 'welcome') {
        myId = msg.id;
        sessionStorage.setItem('od.mp.token', msg.token);
        k('status').textContent = msg.reconnected ? `Reconnected as player ${msg.id}` : `Joined as player ${msg.id} – drive!`;
      } else if (msg.t === 'full') {
        sessionFull = true;
        k('status').textContent = 'Session full (2 players max). Reload to try again.';
      } else if (msg.t === 'pong') {
        rtt = now - msg.c;
      } else if (msg.t === 'snap') {
        const t = (msg.tick / 60) * 1000;
        if (!clockOffset || Math.abs(now - t - clockOffset) > 250) clockOffset = now - t;
        else clockOffset += (now - t - clockOffset) * 0.05;
        const seen = new Set<number>();
        for (const c of msg.cars) {
          seen.add(c.id);
          let rc = cars.get(c.id);
          if (!rc) {
            const visual = new CarVisual({ style: 'supercar', color: c.color, config: NIGHTSHADE_R });
            scene.add(visual.root);
            const label = document.createElement('div');
            label.className = 'prompt';
            label.style.cssText = 'bottom:auto;font-size:13px;padding:3px 8px';
            hud.appendChild(label);
            rc = { visual, buffer: [], label };
            cars.set(c.id, rc);
          }
          rc.label.textContent = `${c.name}${c.id === myId ? ' (you)' : ''}${c.connected ? '' : ' · reconnecting'}`;
          rc.buffer.push({ t, car: c });
          if (rc.buffer.length > 30) rc.buffer.shift();
        }
        for (const [id, rc] of cars) {
          if (!seen.has(id)) {
            scene.remove(rc.visual.root);
            rc.label.remove();
            cars.delete(id);
          }
        }
        k('players').textContent = `${msg.cars.length} / 2`;
      }
    };
    ws.onclose = () => {
      if (sessionFull) return;
      k('status').textContent = `Disconnected – retrying in ${(backoff / 1000).toFixed(1)} s (is \`npm run netserver\` running?)`;
      setTimeout(connect, backoff);
      backoff = Math.min(8000, backoff * 2);
    };
  };
  connect();

  setInterval(() => sendMsg({ t: 'ping', c: performance.now() }), 1000);
  let sendAcc = 0;

  const resize = () => {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();

  const camPos = new THREE.Vector3(0, 10, -80);
  const pA = new THREE.Vector3();
  const pB = new THREE.Vector3();
  const qA = new THREE.Quaternion();
  const qB = new THREE.Quaternion();
  let last = performance.now();
  const wheelsFor = (steer: number): WheelState[] => {
    const t = NIGHTSHADE_R.trackWidth / 2;
    const b = NIGHTSHADE_R.wheelbase / 2;
    return [[t, b, true], [-t, b, true], [t, -b, false], [-t, -b, false]].map(([x, z, f]) => ({
      local: { x: x as number, y: NIGHTSHADE_R.wheelMountY, z: z as number }, grounded: true, compression: 0.08,
      suspensionLength: NIGHTSHADE_R.suspensionRest - 0.08, spin: 0, steer: f ? steer : 0, slip: 0, contact: null, isFront: f as boolean, isDriven: !f,
    }));
  };

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const s = input.update(dt);
    sendAcc += dt;
    if (sendAcc >= 1 / 60) {
      sendAcc = 0;
      sendMsg({ t: 'input', seq: seq++, th: s.throttle, br: s.brake, st: s.steer, hb: s.handbrake, ni: s.nitro });
    }
    if (s.resetPressed) sendMsg({ t: 'reset' });
    if (s.pausePressed) location.href = './';

    const renderT = now - clockOffset - INTERP_DELAY_MS;
    for (const [id, rc] of cars) {
      const buf = rc.buffer;
      if (!buf.length) continue;
      let a = buf[0];
      let b = buf[buf.length - 1];
      for (let i = 0; i < buf.length - 1; i++) {
        if (buf[i].t <= renderT && buf[i + 1].t >= renderT) {
          a = buf[i];
          b = buf[i + 1];
          break;
        }
      }
      const span = b.t - a.t;
      const alpha = span > 0 ? Math.min(1, Math.max(0, (renderT - a.t) / span)) : 1;
      pA.fromArray(a.car.s.p);
      pB.fromArray(b.car.s.p);
      qA.fromArray(a.car.s.q);
      qB.fromArray(b.car.s.q);
      rc.visual.root.position.lerpVectors(pA, pB, alpha);
      rc.visual.root.quaternion.slerpQuaternions(qA, qB, alpha);
      const snap = b.car.s;
      rc.visual.update(dt, wheelsFor(snap.steer), false, snap.health / NIGHTSHADE_R.maxHealth, false, snap.gear === -1);
      const sp = rc.visual.root.position.clone().add(new THREE.Vector3(0, 1.6, 0)).project(camera);
      rc.label.style.left = `${(sp.x * 0.5 + 0.5) * innerWidth}px`;
      rc.label.style.top = `${(-sp.y * 0.5 + 0.5) * innerHeight}px`;
      rc.label.style.display = sp.z < 1 ? '' : 'none';
      if (id === myId) {
        const v = snap.v;
        k('kmh').textContent = Math.round(Math.hypot(v[0], v[2]) * 3.6).toString();
        const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(rc.visual.root.quaternion);
        fwd.y = 0;
        fwd.normalize();
        const target = rc.visual.root.position.clone().addScaledVector(fwd, -7).add(new THREE.Vector3(0, 3, 0));
        camPos.lerp(target, 1 - Math.exp(-dt * 6));
        camera.position.copy(camPos);
        camera.lookAt(rc.visual.root.position.clone().add(new THREE.Vector3(0, 1, 0)));
      }
    }
    k('net').textContent = myId > 0 ? `RTT ${rtt.toFixed(0)} ms · interp ${INTERP_DELAY_MS} ms` : '';
    renderer.render(scene, camera);
  };
  requestAnimationFrame(frame);
}

void main();
