/**
 * Offline-first save game. Stored in localStorage (or any Storage-like object for tests),
 * versioned with forward migrations, and validated on load so a corrupted or hand-edited
 * save can't crash the game or inject impossible values.
 */
import type { VehicleUpgrades } from '../../shared/vehicle/VehicleConfig';
import { levelFromXp, type Reward } from '../../shared/economy';

export const SAVE_VERSION = 2;
const KEY = 'overdrive.save';

export interface MissionRecord {
  completed: boolean;
  attempts: number;
  bestTimeMs: number | null;
}

export interface PendingSync {
  missionId: string;
  runId: string;
  durationMs: number;
}

export interface SaveData {
  version: number;
  createdAt: string;
  updatedAt: string;
  cash: number;
  reputation: number;
  xp: number;
  missions: Record<string, MissionRecord>;
  car: {
    id: string;
    health: number;
    paint: string;
    upgrades: VehicleUpgrades;
  };
  stats: { distanceKm: number; driftSeconds: number; escapes: number; busted: number; playSeconds: number };
  /** mission completions waiting to be sent to the server */
  pendingSync: PendingSync[];
  online: { username: string; token: string } | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function newSave(now = new Date()): SaveData {
  return {
    version: SAVE_VERSION,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    cash: 1500,
    reputation: 0,
    xp: 0,
    missions: {},
    car: { id: 'aurex_nightshade_r', health: 100, paint: 'midnight_violet', upgrades: { engine: 0, nitro: 0, tires: 0 } },
    stats: { distanceKm: 0, driftSeconds: 0, escapes: 0, busted: 0, playSeconds: 0 },
    pendingSync: [],
    online: null,
  };
}

const num = (v: unknown, def: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;

/** Upgrade any older save to the current version and clamp every field. */
export function migrate(raw: unknown): SaveData {
  const base = newSave();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const version = typeof r.version === 'number' ? r.version : 1;
  // v1 stored the car paint as a hex number under car.color
  const car = (r.car ?? {}) as Record<string, unknown>;
  if (version < 2 && typeof car.color === 'number') car.paint = base.car.paint;
  const up = (car.upgrades ?? {}) as Record<string, unknown>;
  const stats = (r.stats ?? {}) as Record<string, unknown>;
  const missions: Record<string, MissionRecord> = {};
  if (r.missions && typeof r.missions === 'object') {
    for (const [id, m] of Object.entries(r.missions as Record<string, Record<string, unknown>>)) {
      if (!m || typeof m !== 'object') continue;
      missions[id] = {
        completed: m.completed === true,
        attempts: num(m.attempts, 0, 0, 1e6),
        bestTimeMs: typeof m.bestTimeMs === 'number' && m.bestTimeMs > 0 ? m.bestTimeMs : null,
      };
    }
  }
  const pending = Array.isArray(r.pendingSync)
    ? (r.pendingSync as PendingSync[]).filter((p) => p && typeof p.missionId === 'string' && typeof p.runId === 'string' && typeof p.durationMs === 'number').slice(-50)
    : [];
  const online = r.online && typeof r.online === 'object' && typeof (r.online as { token?: unknown }).token === 'string'
    ? (r.online as { username: string; token: string })
    : null;
  return {
    version: SAVE_VERSION,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : base.createdAt,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : base.updatedAt,
    cash: Math.floor(num(r.cash, base.cash, 0, 1e9)),
    reputation: Math.floor(num(r.reputation, 0, 0, 1e7)),
    xp: Math.floor(num(r.xp, 0, 0, 1e8)),
    missions,
    car: {
      id: typeof car.id === 'string' ? car.id : base.car.id,
      health: num(car.health, 100, 0, 1000),
      paint: typeof car.paint === 'string' ? car.paint : base.car.paint,
      upgrades: {
        engine: Math.round(num(up.engine, 0, 0, 3)),
        nitro: Math.round(num(up.nitro, 0, 0, 2)),
        tires: Math.round(num(up.tires, 0, 0, 2)),
      },
    },
    stats: {
      distanceKm: num(stats.distanceKm, 0, 0, 1e7),
      driftSeconds: num(stats.driftSeconds, 0, 0, 1e8),
      escapes: Math.floor(num(stats.escapes, 0, 0, 1e7)),
      busted: Math.floor(num(stats.busted, 0, 0, 1e7)),
      playSeconds: num(stats.playSeconds, 0, 0, 1e9),
    },
    pendingSync: pending,
    online,
  };
}

export class SaveSystem {
  data: SaveData | null = null;

  constructor(private storage: StorageLike | null) {}

  hasSave(): boolean {
    try {
      return !!this.storage?.getItem(KEY);
    } catch {
      return false;
    }
  }

  load(): SaveData | null {
    try {
      const raw = this.storage?.getItem(KEY);
      if (!raw) return null;
      this.data = migrate(JSON.parse(raw));
      return this.data;
    } catch {
      return null;
    }
  }

  startNew(): SaveData {
    const keepOnline = this.data?.online ?? this.peekOnline();
    this.data = newSave();
    this.data.online = keepOnline;
    this.save();
    return this.data;
  }

  save(): boolean {
    if (!this.data) return false;
    this.data.updatedAt = new Date().toISOString();
    try {
      this.storage?.setItem(KEY, JSON.stringify(this.data));
      return true;
    } catch {
      return false;
    }
  }

  get level(): number {
    return levelFromXp(this.data?.xp ?? 0);
  }

  /** Apply an offline mission reward exactly once per run and record the result. */
  completeMission(missionId: string, runId: string, durationMs: number, reward: Reward): void {
    const d = this.data;
    if (!d) return;
    if (d.pendingSync.some((p) => p.runId === runId)) return; // already applied
    d.cash += reward.cash;
    d.reputation += reward.reputation;
    d.xp += reward.xp;
    const rec = d.missions[missionId] ?? { completed: false, attempts: 0, bestTimeMs: null };
    rec.completed = true;
    rec.bestTimeMs = rec.bestTimeMs === null ? durationMs : Math.min(rec.bestTimeMs, durationMs);
    d.missions[missionId] = rec;
    d.pendingSync.push({ missionId, runId, durationMs });
    if (d.pendingSync.length > 50) d.pendingSync.shift();
    this.save();
  }

  recordAttempt(missionId: string): void {
    const d = this.data;
    if (!d) return;
    const rec = d.missions[missionId] ?? { completed: false, attempts: 0, bestTimeMs: null };
    rec.attempts++;
    d.missions[missionId] = rec;
    this.save();
  }

  /** Spend cash if affordable. Returns false (and changes nothing) otherwise. */
  spend(amount: number): boolean {
    const d = this.data;
    if (!d || amount < 0 || d.cash < amount) return false;
    d.cash -= amount;
    this.save();
    return true;
  }

  private peekOnline(): SaveData['online'] {
    try {
      const raw = this.storage?.getItem(KEY);
      return raw ? migrate(JSON.parse(raw)).online : null;
    } catch {
      return null;
    }
  }
}
