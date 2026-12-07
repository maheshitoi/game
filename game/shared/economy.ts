/**
 * Economy tables used for OFFLINE play. When online, the backend's tables are authoritative
 * (see docs/API.md) and the client only displays what the server returns.
 */
export interface Reward {
  cash: number;
  reputation: number;
  xp: number;
}

export const MISSION_REWARDS: Record<string, Reward> = {
  midnight_escape: { cash: 2500, reputation: 150, xp: 400 },
  heat_signature: { cash: 3500, reputation: 200, xp: 550 },
  saints_toll: { cash: 4000, reputation: 250, xp: 650 },
  static_line: { cash: 5000, reputation: 300, xp: 800 },
};

/** GDD §8: level = floor(sqrt(xp / 100)) + 1 */
export function levelFromXp(xp: number): number {
  return Math.floor(Math.sqrt(Math.max(0, xp) / 100)) + 1;
}

/** XP needed to reach a given level (inverse of levelFromXp). */
export function xpForLevel(level: number): number {
  return Math.max(0, (level - 1) ** 2 * 100);
}

export interface UpgradeOffer {
  kind: 'engine' | 'nitro' | 'tires';
  label: string;
  /** price per stage, index = stage being bought (1-based stage -> index stage-1) */
  prices: number[];
  /** minimum reputation per stage */
  minRep: number[];
}

export const UPGRADE_OFFERS: UpgradeOffer[] = [
  { kind: 'engine', label: 'Engine tune', prices: [1500, 3500, 7000], minRep: [0, 150, 400] },
  { kind: 'nitro', label: 'Nitro tank', prices: [1200, 3000], minRep: [0, 150] },
  { kind: 'tires', label: 'Street tyres', prices: [1000, 2500], minRep: [0, 150] },
];

export const REPAIR_COST_PER_HP = 12;
export const PAINT_COST = 400;

export const PAINT_COLORS: { id: string; label: string; hex: number }[] = [
  { id: 'midnight_violet', label: 'Midnight Violet', hex: 0x3b1f6b },
  { id: 'ember_red', label: 'Ember Red', hex: 0x9e1b1b },
  { id: 'glacier_white', label: 'Glacier White', hex: 0xd8dde3 },
  { id: 'harbor_teal', label: 'Harbor Teal', hex: 0x0f6b6b },
  { id: 'carbon_black', label: 'Carbon Black', hex: 0x111216 },
  { id: 'solar_yellow', label: 'Solar Yellow', hex: 0xd9a413 },
];

export function repairCost(health: number, maxHealth: number): number {
  return Math.ceil(Math.max(0, maxHealth - health) * REPAIR_COST_PER_HP);
}
