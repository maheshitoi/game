import { describe, it, expect } from 'vitest';
import { SaveSystem, migrate, SAVE_VERSION, type StorageLike } from '../src/core/SaveSystem';
import { levelFromXp, xpForLevel, repairCost } from '../shared/economy';
import { adaptQuality, loadSettings, DEFAULT_SETTINGS } from '../src/core/Settings';

class MemStorage implements StorageLike {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

describe('SaveSystem', () => {
  it('creates, saves and reloads a game', () => {
    const st = new MemStorage();
    const a = new SaveSystem(st);
    expect(a.hasSave()).toBe(false);
    a.startNew();
    a.data!.cash = 9999;
    a.save();
    const b = new SaveSystem(st);
    expect(b.load()?.cash).toBe(9999);
    expect(b.data?.version).toBe(SAVE_VERSION);
  });

  it('applies a mission reward exactly once per run id', () => {
    const s = new SaveSystem(new MemStorage());
    s.startNew();
    const cash0 = s.data!.cash;
    const reward = { cash: 2500, reputation: 150, xp: 400 };
    s.completeMission('midnight_escape', 'run-1', 300000, reward);
    s.completeMission('midnight_escape', 'run-1', 300000, reward);
    expect(s.data!.cash).toBe(cash0 + 2500);
    expect(s.data!.missions.midnight_escape).toMatchObject({ completed: true, bestTimeMs: 300000 });
    s.completeMission('midnight_escape', 'run-2', 250000, reward);
    expect(s.data!.missions.midnight_escape.bestTimeMs).toBe(250000);
    expect(s.data!.pendingSync.map((p) => p.runId)).toEqual(['run-1', 'run-2']);
  });

  it('spend refuses when broke and never goes negative', () => {
    const s = new SaveSystem(new MemStorage());
    s.startNew();
    expect(s.spend(s.data!.cash + 1)).toBe(false);
    expect(s.spend(-50)).toBe(false);
    expect(s.spend(100)).toBe(true);
    expect(s.data!.cash).toBeGreaterThanOrEqual(0);
  });

  it('survives corrupt or hostile save data', () => {
    const st = new MemStorage();
    st.setItem('overdrive.save', '{not json');
    expect(new SaveSystem(st).load()).toBeNull();
    const m = migrate({ cash: 1e20, xp: -5, reputation: 'lots', car: { upgrades: { engine: 99 } }, missions: { x: null }, pendingSync: [{ bad: 1 }] });
    expect(m.cash).toBe(1e9);
    expect(m.xp).toBe(0);
    expect(m.reputation).toBe(0);
    expect(m.car.upgrades.engine).toBe(3);
    expect(m.missions).toEqual({});
    expect(m.pendingSync).toEqual([]);
  });

  it('migrates a v1 save', () => {
    const m = migrate({ version: 1, cash: 500, car: { color: 0xff0000, health: 50 } });
    expect(m.version).toBe(SAVE_VERSION);
    expect(m.cash).toBe(500);
    expect(m.car.paint).toBe('midnight_violet');
    expect(m.car.health).toBe(50);
  });

  it('works with no storage at all (private mode)', () => {
    const s = new SaveSystem(null);
    expect(s.hasSave()).toBe(false);
    expect(s.startNew().cash).toBeGreaterThan(0);
  });
});

describe('economy & settings', () => {
  it('level curve matches the GDD formula', () => {
    expect(levelFromXp(0)).toBe(1);
    expect(levelFromXp(99)).toBe(1);
    expect(levelFromXp(100)).toBe(2);
    expect(levelFromXp(400)).toBe(3);
    for (let l = 1; l < 20; l++) expect(levelFromXp(xpForLevel(l))).toBe(l);
  });

  it('repair cost scales with damage', () => {
    expect(repairCost(100, 100)).toBe(0);
    expect(repairCost(50, 100)).toBe(600);
  });

  it('adaptive quality steps down when slow and up when fast', () => {
    expect(adaptQuality('high', 30)).toBe('medium');
    expect(adaptQuality('medium', 30)).toBe('low');
    expect(adaptQuality('low', 8)).toBe('medium');
    expect(adaptQuality('medium', 16)).toBe('medium');
  });

  it('settings load falls back to defaults on bad data', () => {
    const st = new MemStorage() as unknown as Storage;
    expect(loadSettings(st)).toEqual(DEFAULT_SETTINGS);
    (st as unknown as MemStorage).setItem('overdrive.settings.v1', '{"invertY":true}');
    expect(loadSettings(st).invertY).toBe(true);
  });
});
