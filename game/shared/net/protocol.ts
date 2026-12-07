/**
 * Wire protocol for the 2-player driving test (JSON over WebSocket).
 * The server is authoritative: clients only send inputs; the server simulates and
 * broadcasts snapshots. Every client message is validated by parseClientMsg().
 */
import type { VehicleSnapshot } from '../vehicle/VehiclePhysics';

export const MP_DEFAULT_PORT = 8090;
export const MP_MAX_PLAYERS = 2;
export const MP_TICK_HZ = 60;
export const MP_SNAPSHOT_EVERY = 3; // 20 Hz
export const MP_RECONNECT_GRACE_MS = 15000;
export const MP_MAX_MSGS_PER_SEC = 120;

export type ClientMsg =
  | { t: 'hello'; name: string; token?: string }
  | { t: 'input'; seq: number; th: number; br: number; st: number; hb: boolean; ni: boolean }
  | { t: 'ping'; c: number }
  | { t: 'reset' };

export interface NetCar {
  id: number;
  name: string;
  color: number;
  connected: boolean;
  s: VehicleSnapshot;
}

export type ServerMsg =
  | { t: 'welcome'; id: number; token: string; tick: number; reconnected: boolean }
  | { t: 'snap'; tick: number; ack: number; cars: NetCar[] }
  | { t: 'pong'; c: number }
  | { t: 'full' }
  | { t: 'error'; msg: string };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Parse and sanitise a raw client message. Returns null for anything malformed. */
export function parseClientMsg(raw: unknown): ClientMsg | null {
  if (typeof raw !== 'string' || raw.length > 512) return null;
  let o: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (o.t) {
    case 'hello': {
      const name = typeof o.name === 'string' ? o.name.replace(/[^\w \-]/g, '').trim().slice(0, 16) : '';
      const token = typeof o.token === 'string' && /^[a-f0-9]{32}$/.test(o.token) ? o.token : undefined;
      return { t: 'hello', name: name || 'Driver', token };
    }
    case 'input':
      if (!isNum(o.seq) || !isNum(o.th) || !isNum(o.br) || !isNum(o.st)) return null;
      return { t: 'input', seq: Math.floor(o.seq), th: clamp(o.th, 0, 1), br: clamp(o.br, 0, 1), st: clamp(o.st, -1, 1), hb: o.hb === true, ni: o.ni === true };
    case 'ping':
      return isNum(o.c) ? { t: 'ping', c: o.c } : null;
    case 'reset':
      return { t: 'reset' };
    default:
      return null;
  }
}
