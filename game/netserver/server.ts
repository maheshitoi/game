/**
 * Authoritative multiplayer test server (2 players).
 *
 *  - Simulates both cars with the same VehiclePhysics as the client, at 60 Hz.
 *  - Broadcasts snapshots at 20 Hz; clients interpolate.
 *  - Clients send only inputs, which are validated, clamped and rate limited.
 *  - Reconnection: a client that drops keeps its car for 15 s and can reclaim it with its token.
 *  - Stale input (no packet for 500 ms) decays to neutral so lag can't leave a car stuck on throttle.
 */
import { WebSocketServer, type WebSocket } from 'ws';
import { randomBytes } from 'node:crypto';
import { initPhysics, createWorld, FIXED_DT } from '../shared/physics';
import { VehiclePhysics, NEUTRAL_INPUT, HOLD_INPUT, type VehicleInput } from '../shared/vehicle/VehiclePhysics';
import { NIGHTSHADE_R } from '../shared/vehicle/VehicleConfig';
import { buildArenaColliders, ARENA_SPAWNS } from '../shared/net/arena';
import {
  parseClientMsg, MP_MAX_PLAYERS, MP_SNAPSHOT_EVERY, MP_RECONNECT_GRACE_MS, MP_MAX_MSGS_PER_SEC,
  type ServerMsg, type NetCar,
} from '../shared/net/protocol';

interface Slot {
  id: number;
  token: string;
  name: string;
  color: number;
  car: VehiclePhysics;
  input: VehicleInput;
  lastInputAt: number;
  lastSeq: number;
  ws: WebSocket | null;
  disconnectedAt: number;
  msgWindowStart: number;
  msgCount: number;
  violations: number;
}

const COLORS = [0x3b1f6b, 0x0f6b6b];

export interface RunningServer {
  port: number;
  close(): Promise<void>;
  /** for tests */
  slots(): { id: number; name: string; connected: boolean; pos: { x: number; y: number; z: number } }[];
}

export async function startServer(port: number, log: (msg: string) => void = () => undefined): Promise<RunningServer> {
  await initPhysics();
  const world = createWorld();
  buildArenaColliders(world);
  const slots: Slot[] = [];
  let tick = 0;
  let nextId = 1;

  const wss = new WebSocketServer({ port, maxPayload: 1024 });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
  const actualPort = (wss.address() as { port: number }).port;
  log(`netserver listening on ws://localhost:${actualPort}`);

  const send = (ws: WebSocket | null, msg: ServerMsg) => {
    if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  wss.on('connection', (ws, req) => {
    let slot: Slot | null = null;
    log(`connection from ${req.socket.remoteAddress}`);
    ws.on('message', (data) => {
      const now = Date.now();
      if (slot) {
        if (now - slot.msgWindowStart > 1000) {
          slot.msgWindowStart = now;
          slot.msgCount = 0;
        }
        if (++slot.msgCount > MP_MAX_MSGS_PER_SEC) {
          if (slot.msgCount === MP_MAX_MSGS_PER_SEC + 1 && ++slot.violations >= 3) {
            send(ws, { t: 'error', msg: 'rate limit exceeded' });
            ws.close(1008, 'rate limit');
          }
          return;
        }
      }
      const msg = parseClientMsg(data.toString());
      if (!msg) return;
      if (msg.t === 'hello') {
        if (slot) return;
        const existing = msg.token ? slots.find((s) => s.token === msg.token && !s.ws) : undefined;
        if (existing) {
          slot = existing;
          slot.ws = ws;
          slot.disconnectedAt = 0;
          send(ws, { t: 'welcome', id: slot.id, token: slot.token, tick, reconnected: true });
          log(`player ${slot.id} reconnected`);
          return;
        }
        if (slots.length >= MP_MAX_PLAYERS) {
          send(ws, { t: 'full' });
          ws.close(1013, 'full');
          return;
        }
        const usedIdx = new Set(slots.map((s) => (s.id - 1) % ARENA_SPAWNS.length));
        const idx = [0, 1].find((i) => !usedIdx.has(i)) ?? 0;
        const sp = ARENA_SPAWNS[idx];
        slot = {
          id: nextId++, token: randomBytes(16).toString('hex'), name: msg.name, color: COLORS[idx],
          car: new VehiclePhysics(world, NIGHTSHADE_R, sp, sp.yaw), input: { ...NEUTRAL_INPUT },
          lastInputAt: now, lastSeq: -1, ws, disconnectedAt: 0, msgWindowStart: now, msgCount: 0, violations: 0,
        };
        slots.push(slot);
        send(ws, { t: 'welcome', id: slot.id, token: slot.token, tick, reconnected: false });
        log(`player ${slot.id} (${slot.name}) joined`);
        return;
      }
      if (!slot) return;
      if (msg.t === 'input') {
        if (msg.seq <= slot.lastSeq) return; // drop out-of-order / replayed packets
        slot.lastSeq = msg.seq;
        slot.lastInputAt = now;
        slot.input = { throttle: msg.th, brake: msg.br, steer: msg.st, handbrake: msg.hb, nitro: msg.ni };
      } else if (msg.t === 'ping') {
        send(ws, { t: 'pong', c: msg.c });
      } else if (msg.t === 'reset') {
        const p = slot.car.position;
        if (slot.car.speed < 6) slot.car.reset({ x: p.x, y: Math.max(1.2, p.y + 1), z: p.z }, 0);
      }
    });
    ws.on('close', () => {
      if (slot) {
        slot.ws = null;
        slot.disconnectedAt = Date.now();
        slot.input = { ...NEUTRAL_INPUT };
        log(`player ${slot.id} disconnected (grace ${MP_RECONNECT_GRACE_MS} ms)`);
      }
    });
  });

  // Fixed-rate simulation with catch-up.
  let last = performance.now();
  let acc = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    acc += Math.min(0.25, (now - last) / 1000);
    last = now;
    const wall = Date.now();
    while (acc >= FIXED_DT) {
      acc -= FIXED_DT;
      for (let i = slots.length - 1; i >= 0; i--) {
        const s = slots[i];
        if (!s.ws && s.disconnectedAt && wall - s.disconnectedAt > MP_RECONNECT_GRACE_MS) {
          s.car.dispose();
          slots.splice(i, 1);
          log(`player ${s.id} removed`);
          continue;
        }
        const stale = wall - s.lastInputAt > 500;
        s.car.step(stale ? HOLD_INPUT : s.input, FIXED_DT);
        if (s.car.position.y < -10) s.car.reset({ x: 0, y: 2, z: -60 }, 0);
      }
      world.step();
      tick++;
      if (tick % MP_SNAPSHOT_EVERY === 0) {
        const cars: NetCar[] = slots.map((s) => ({ id: s.id, name: s.name, color: s.color, connected: !!s.ws, s: s.car.snapshot() }));
        for (const s of slots) send(s.ws, { t: 'snap', tick, ack: s.lastSeq, cars });
      }
    }
  }, 1000 / 120);

  return {
    port: actualPort,
    slots: () => slots.map((s) => ({ id: s.id, name: s.name, connected: !!s.ws, pos: s.car.position })),
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(timer);
        for (const c of wss.clients) c.terminate();
        wss.close(() => resolve());
      }),
  };
}
