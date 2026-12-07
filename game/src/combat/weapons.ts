/**
 * Weapon definitions and pure weapon-state logic (no Three.js, no Rapier): ammo, fire rate,
 * reload, spread bloom, damage falloff, slot cycling and the police return-fire model.
 * Everything here is deterministic given its inputs, so it is unit-tested in tests/combat.test.ts.
 *
 * All weapon names are original and fictional.
 */

export type WeaponId = 'fists' | 'pistol' | 'smg';

export interface WeaponDef {
  id: WeaponId;
  /** HUD name (fictional) */
  name: string;
  /** short HUD subtitle */
  kind: string;
  melee: boolean;
  /** seconds between shots / punches */
  cooldown: number;
  /** hold the trigger to keep firing */
  automatic: boolean;
  magSize: number;
  /** reserve rounds the player starts with */
  startReserve: number;
  maxReserve: number;
  reloadTime: number;
  /** damage to a vehicle's health per hit (VehicleConfig.maxHealth is ~100) */
  carDamage: number;
  /** effective range in metres (melee reach for fists) */
  range: number;
  /** spread half-angle in radians when aiming, standing still, first shot */
  baseSpread: number;
  /** extra spread added per shot (recovers over time) */
  bloomPerShot: number;
  maxBloom: number;
  /** spread multiplier when firing from the hip (not aiming) */
  hipMul: number;
  /** spread recovery per second */
  bloomRecovery: number;
  /** camera kick in radians (pitch) per shot */
  recoil: number;
  /** gunshot noise radius: pedestrians inside it panic */
  noiseRadius: number;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  fists: {
    id: 'fists', name: 'Bare Knuckles', kind: 'Melee', melee: true, cooldown: 0.45, automatic: false,
    magSize: 0, startReserve: 0, maxReserve: 0, reloadTime: 0, carDamage: 1, range: 1.7,
    baseSpread: 0, bloomPerShot: 0, maxBloom: 0, hipMul: 1, bloomRecovery: 0, recoil: 0, noiseRadius: 0,
  },
  pistol: {
    id: 'pistol', name: 'Kestrel 9', kind: 'Sidearm', melee: false, cooldown: 0.22, automatic: false,
    magSize: 12, startReserve: 48, maxReserve: 120, reloadTime: 1.25, carDamage: 4, range: 120,
    baseSpread: 0.004, bloomPerShot: 0.012, maxBloom: 0.05, hipMul: 3, bloomRecovery: 0.04, recoil: 0.025, noiseRadius: 38,
  },
  smg: {
    id: 'smg', name: 'Hornet MP', kind: 'Compact SMG', melee: false, cooldown: 0.075, automatic: true,
    magSize: 30, startReserve: 90, maxReserve: 240, reloadTime: 1.8, carDamage: 2.5, range: 90,
    baseSpread: 0.012, bloomPerShot: 0.006, maxBloom: 0.07, hipMul: 2.2, bloomRecovery: 0.05, recoil: 0.012, noiseRadius: 45,
  },
};

export const WEAPON_ORDER: WeaponId[] = ['fists', 'pistol', 'smg'];

export interface AmmoState {
  mag: number;
  reserve: number;
}

/** Runtime state for the player's arsenal. */
export class Arsenal {
  current: WeaponId = 'fists';
  readonly ammo: Record<WeaponId, AmmoState>;
  /** seconds until the next shot is allowed */
  cooldown = 0;
  /** seconds left in the current reload (0 = not reloading) */
  reloadLeft = 0;
  /** current spread bloom (radians) */
  bloom = 0;
  /** trigger was down last tick (semi-auto needs a fresh press) */
  private triggerWasDown = false;
  /** a semi-auto press made during the cooldown is buffered briefly so clicks are never lost */
  private queued = 0;

  constructor() {
    this.ammo = {
      fists: { mag: 0, reserve: 0 },
      pistol: { mag: WEAPONS.pistol.magSize, reserve: WEAPONS.pistol.startReserve },
      smg: { mag: WEAPONS.smg.magSize, reserve: WEAPONS.smg.startReserve },
    };
  }

  get def(): WeaponDef {
    return WEAPONS[this.current];
  }

  get reloading(): boolean {
    return this.reloadLeft > 0;
  }

  /** Is the current weapon a gun (armed = police treat you as a threat)? */
  get armed(): boolean {
    return !this.def.melee;
  }

  /** Select a weapon; cancels a reload in progress. Returns true when it changed. */
  select(id: WeaponId): boolean {
    if (id === this.current) return false;
    this.current = id;
    this.reloadLeft = 0;
    this.cooldown = Math.max(this.cooldown, 0.25); // draw time
    this.bloom = 0;
    return true;
  }

  /** Cycle +1 / -1 through WEAPON_ORDER. */
  cycle(dir: 1 | -1): WeaponId {
    const i = WEAPON_ORDER.indexOf(this.current);
    const n = WEAPON_ORDER.length;
    const next = WEAPON_ORDER[(((i + dir) % n) + n) % n];
    this.select(next);
    return next;
  }

  /** Start a reload if possible. Returns true when a reload started. */
  startReload(): boolean {
    const d = this.def;
    const a = this.ammo[this.current];
    if (d.melee || this.reloading || a.mag >= d.magSize || a.reserve <= 0) return false;
    this.reloadLeft = d.reloadTime;
    return true;
  }

  /** Add reserve ammo (pickups / refills), clamped to the weapon's max. */
  addAmmo(id: WeaponId, rounds: number): void {
    const d = WEAPONS[id];
    const a = this.ammo[id];
    a.reserve = Math.min(d.maxReserve, a.reserve + Math.max(0, Math.floor(rounds)));
  }

  /**
   * Advance timers and decide whether a shot fires this tick.
   * @returns 'fire' | 'empty' (dry click) | 'reloaded' | null
   */
  tick(dt: number, trigger: boolean): 'fire' | 'empty' | 'reloaded' | null {
    const d = this.def;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.bloom = Math.max(0, this.bloom - d.bloomRecovery * dt);
    const fresh = trigger && !this.triggerWasDown;
    this.triggerWasDown = trigger;
    if (fresh) this.queued = 0.3;
    else this.queued = Math.max(0, this.queued - dt);
    if (this.reloadLeft > 0) {
      this.reloadLeft -= dt;
      if (this.reloadLeft <= 0) {
        this.reloadLeft = 0;
        const a = this.ammo[this.current];
        const take = Math.min(d.magSize - a.mag, a.reserve);
        a.mag += take;
        a.reserve -= take;
        return 'reloaded';
      }
      return null;
    }
    const wants = d.automatic ? trigger : this.queued > 0;
    if (!wants || this.cooldown > 0) return null;
    this.queued = 0;
    if (d.melee) {
      this.cooldown = d.cooldown;
      return 'fire';
    }
    const a = this.ammo[this.current];
    if (a.mag <= 0) {
      this.cooldown = 0.3;
      // auto-reload on an empty trigger pull
      if (!this.startReload()) return 'empty';
      return null;
    }
    a.mag--;
    this.cooldown = d.cooldown;
    this.bloom = Math.min(d.maxBloom, this.bloom + d.bloomPerShot);
    return 'fire';
  }

  /** Spread half-angle for the next shot. */
  spread(aiming: boolean, moveSpeed: number): number {
    const d = this.def;
    const move = Math.min(1, moveSpeed / 5) * 0.025;
    return (d.baseSpread + this.bloom + move) * (aiming ? 1 : d.hipMul);
  }
}

/** Damage to a vehicle with distance falloff (full to 30 % of range, then down to 40 %). */
export function carDamageAt(def: WeaponDef, distance: number): number {
  if (distance > def.range) return 0;
  const k = distance <= def.range * 0.3 ? 1 : 1 - 0.6 * ((distance - def.range * 0.3) / (def.range * 0.7));
  return def.carDamage * k;
}

// ---------------------------------------------------------------------------- crime / heat

/** Heat level a shot raises (0 = none): hitting police 3, firing near people/police 2. */
export function shotHeat(hitOfficer: boolean, hitPoliceCar: boolean, peopleNearby: boolean, policeSees: boolean): number {
  if (hitOfficer || hitPoliceCar) return 3;
  if (peopleNearby || policeSees) return 2;
  return 0;
}

// ---------------------------------------------------------------------------- police return fire

export const POLICE_ENGAGE_RANGE = 25;
/** officer telegraph (aim) time before each shot, seconds */
export const POLICE_TELEGRAPH = 0.7;
export const POLICE_SHOT_GAP = 1.1;
export const POLICE_DAMAGE = 9;

/**
 * Probability that an officer's shot hits the player.
 * Falls with distance and with player movement (sprinting targets are harder to hit),
 * and is capped well below 1 so a fight is survivable.
 */
export function policeHitChance(distance: number, playerSpeed: number, heat: number): number {
  if (distance > POLICE_ENGAGE_RANGE * 1.4) return 0;
  const base = 0.62 - (distance / POLICE_ENGAGE_RANGE) * 0.3;
  const moving = Math.min(1, playerSpeed / 7) * 0.22;
  const heatBonus = Math.max(0, heat - 2) * 0.06;
  return Math.max(0.08, Math.min(0.7, base - moving + heatBonus));
}
