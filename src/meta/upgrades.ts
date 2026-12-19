import { CONFIG } from '../config';

export type UpgradeId =
  | 'keen_edge'
  | 'fleet_feet'
  | 'phantom_step'
  | 'attunement'
  | 'ward_focus'
  | 'vault_affinity';

export type UnlockId = 'resonance' | 'ward';

export interface UpgradeDef {
  id: UpgradeId;
  name: string;
  blurb: string;
  maxLevel: number;
  baseCost: number;
  costStep: number;
  perLevel: string;
}

export const UPGRADE_DEFS: readonly UpgradeDef[] = [
  {
    id: 'keen_edge',
    name: 'Keen Edge',
    blurb: 'The relic bites deeper.',
    maxLevel: 4,
    baseCost: 30,
    costStep: 15,
    perLevel: '+0.12 strike reach, +3° cone',
  },
  {
    id: 'fleet_feet',
    name: 'Fleet Feet',
    blurb: 'Dash recovers sooner.',
    maxLevel: 3,
    baseCost: 25,
    costStep: 15,
    perLevel: '−12% Dash cooldown',
  },
  {
    id: 'phantom_step',
    name: 'Phantom Step',
    blurb: 'Longer untouchable window while dashing.',
    maxLevel: 3,
    baseCost: 30,
    costStep: 20,
    perLevel: '+0.06 s Dash invulnerability',
  },
  {
    id: 'attunement',
    name: 'Attunement',
    blurb: 'The relic answers your call faster and for longer.',
    maxLevel: 3,
    baseCost: 30,
    costStep: 15,
    perLevel: '−10% Resonance cooldown, +0.8 s pulse',
  },
  {
    id: 'ward_focus',
    name: 'Ward Focus',
    blurb: 'The ward recharges quicker and holds longer.',
    maxLevel: 3,
    baseCost: 35,
    costStep: 20,
    perLevel: '−10% Ward cooldown, +0.08 s window',
  },
  {
    id: 'vault_affinity',
    name: 'Vault Affinity',
    blurb: 'The vault gives up more of its essence.',
    maxLevel: 4,
    baseCost: 30,
    costStep: 20,
    perLevel: '+15% Essence from every source',
  },
];

export const UPGRADE_IDS: readonly UpgradeId[] = UPGRADE_DEFS.map((d) => d.id);

export const UNLOCK_INFO: Record<UnlockId, { name: string; blurb: string; cost: number }> = {
  resonance: {
    name: 'Resonance',
    blurb: 'Send a pulse that paints a pale arrow toward the relic for a few seconds. Cooldown 12 s.',
    cost: CONFIG.unlocks.resonance,
  },
  ward: {
    name: 'Relic Ward',
    blurb: 'Raise a thin ward that shatters the next lethal blow. The window is short; the cooldown is long.',
    cost: CONFIG.unlocks.ward,
  },
};

export const UNLOCK_IDS: readonly UnlockId[] = ['resonance', 'ward'];

export interface ProgressState {
  essence: number;
  upgrades: Record<UpgradeId, number>;
  unlocks: Record<UnlockId, boolean>;
}

export function emptyUpgrades(): Record<UpgradeId, number> {
  const out = {} as Record<UpgradeId, number>;
  for (const id of UPGRADE_IDS) out[id] = 0;
  return out;
}

export function emptyProgress(): ProgressState {
  return {
    essence: 0,
    upgrades: emptyUpgrades(),
    unlocks: { resonance: false, ward: false },
  };
}

export function getUpgradeDef(id: UpgradeId): UpgradeDef {
  const def = UPGRADE_DEFS.find((d) => d.id === id);
  if (!def) throw new Error(`Unknown upgrade ${id}`);
  return def;
}

/** Cost of the next level, or null when the line is maxed out. */
export function upgradeCost(def: UpgradeDef, currentLevel: number): number | null {
  if (currentLevel >= def.maxLevel) return null;
  return def.baseCost + def.costStep * currentLevel;
}

export function currentUpgradeCost(p: ProgressState, id: UpgradeId): number | null {
  const def = getUpgradeDef(id);
  return upgradeCost(def, p.upgrades[id] ?? 0);
}

export function canBuyUpgrade(p: ProgressState, id: UpgradeId): boolean {
  const cost = currentUpgradeCost(p, id);
  return cost !== null && p.essence >= cost;
}

/** Attempts to buy one level. Mutates `p` only on success. */
export function buyUpgrade(p: ProgressState, id: UpgradeId): boolean {
  const cost = currentUpgradeCost(p, id);
  if (cost === null || p.essence < cost) return false;
  p.essence -= cost;
  p.upgrades[id] = (p.upgrades[id] ?? 0) + 1;
  return true;
}

export function canBuyUnlock(p: ProgressState, id: UnlockId): boolean {
  return !p.unlocks[id] && p.essence >= UNLOCK_INFO[id].cost;
}

/** Attempts to unlock an ability. Mutates `p` only on success. */
export function buyUnlock(p: ProgressState, id: UnlockId): boolean {
  if (!canBuyUnlock(p, id)) return false;
  p.essence -= UNLOCK_INFO[id].cost;
  p.unlocks[id] = true;
  return true;
}

export interface Mods {
  hasResonance: boolean;
  hasWard: boolean;
  attackRange: number;
  attackHalfAngle: number;
  dashCooldown: number;
  dashIframes: number;
  resonanceCooldown: number;
  resonanceDuration: number;
  wardCooldown: number;
  wardDuration: number;
  essenceMult: number;
}

/** Effective numbers for a run, derived from the permanent progress. */
export function getMods(p: Pick<ProgressState, 'upgrades' | 'unlocks'>): Mods {
  const lvl = (id: UpgradeId) => p.upgrades[id] ?? 0;
  return {
    hasResonance: !!p.unlocks.resonance,
    hasWard: !!p.unlocks.ward,
    attackRange: CONFIG.attack.range + 0.12 * lvl('keen_edge'),
    attackHalfAngle: CONFIG.attack.halfAngle + (3 * Math.PI) / 180 * lvl('keen_edge'),
    dashCooldown: CONFIG.dash.cooldown * Math.pow(0.88, lvl('fleet_feet')),
    dashIframes: CONFIG.dash.iframes + 0.06 * lvl('phantom_step'),
    resonanceCooldown: CONFIG.resonance.cooldown * Math.pow(0.9, lvl('attunement')),
    resonanceDuration: CONFIG.resonance.duration + 0.8 * lvl('attunement'),
    wardCooldown: CONFIG.ward.cooldown * Math.pow(0.9, lvl('ward_focus')),
    wardDuration: CONFIG.ward.duration + 0.08 * lvl('ward_focus'),
    essenceMult: 1 + 0.15 * lvl('vault_affinity'),
  };
}

/** Essence after Vault Affinity multiplier (rounded to a whole number). */
export function essenceGain(base: number, mods: Pick<Mods, 'essenceMult'>): number {
  return Math.max(0, Math.round(base * mods.essenceMult));
}
