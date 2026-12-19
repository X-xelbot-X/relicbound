import { describe, expect, it } from 'vitest';
import {
  buyUnlock,
  buyUpgrade,
  canBuyUnlock,
  canBuyUpgrade,
  currentUpgradeCost,
  getMods,
  getUpgradeDef,
  UNLOCK_INFO,
  UPGRADE_DEFS,
  upgradeCost,
} from '../src/meta/upgrades';
import {
  defaultSave,
  loadSave,
  memoryStorage,
  persistSave,
  sanitizeSave,
} from '../src/meta/save';
import { CONFIG } from '../src/config';

describe('upgrades shop', () => {
  it('every line has sane costs and reaches MAX', () => {
    for (const def of UPGRADE_DEFS) {
      let level = 0;
      while (upgradeCost(def, level) !== null) {
        expect(upgradeCost(def, level)!).toBeGreaterThan(0);
        level++;
      }
      expect(level).toBe(def.maxLevel);
    }
  });

  it('cannot buy without enough essence and changes nothing on failure', () => {
    const p = defaultSave();
    p.essence = 10;
    expect(canBuyUpgrade(p, 'fleet_feet')).toBe(false);
    expect(buyUpgrade(p, 'fleet_feet')).toBe(false);
    expect(p.essence).toBe(10);
    expect(p.upgrades.fleet_feet).toBe(0);
  });

  it('buying an upgrade deducts essence and raises the level until maxed', () => {
    const p = defaultSave();
    p.essence = 10_000;
    const def = getUpgradeDef('fleet_feet');
    for (let lvl = 0; lvl < def.maxLevel; lvl++) {
      const cost = currentUpgradeCost(p, 'fleet_feet')!;
      const before = p.essence;
      expect(buyUpgrade(p, 'fleet_feet')).toBe(true);
      expect(p.essence).toBe(before - cost);
      expect(p.upgrades.fleet_feet).toBe(lvl + 1);
    }
    expect(currentUpgradeCost(p, 'fleet_feet')).toBeNull();
    expect(canBuyUpgrade(p, 'fleet_feet')).toBe(false);
    expect(buyUpgrade(p, 'fleet_feet')).toBe(false);
  });

  it('unlocks cost the configured price and cannot be bought twice', () => {
    const p = defaultSave();
    p.essence = CONFIG.unlocks.resonance - 1;
    expect(canBuyUnlock(p, 'resonance')).toBe(false);
    expect(buyUnlock(p, 'resonance')).toBe(false);
    p.essence += 1;
    expect(buyUnlock(p, 'resonance')).toBe(true);
    expect(p.unlocks.resonance).toBe(true);
    expect(p.essence).toBe(0);
    p.essence = UNLOCK_INFO.ward.cost;
    expect(buyUnlock(p, 'ward')).toBe(true);
    expect(p.unlocks.ward).toBe(true);
    p.essence = 1000;
    expect(buyUnlock(p, 'ward')).toBe(false);
    expect(p.essence).toBe(1000);
  });

  it('mods start with only Dash (no Resonance, no Ward)', () => {
    const mods = getMods(defaultSave());
    expect(mods.hasResonance).toBe(false);
    expect(mods.hasWard).toBe(false);
    expect(mods.attackRange).toBe(CONFIG.attack.range);
    expect(mods.dashCooldown).toBeCloseTo(CONFIG.dash.cooldown);
    expect(mods.essenceMult).toBe(1);
  });

  it('mods improve with levels', () => {
    const base = getMods(defaultSave());
    const p = defaultSave();
    p.essence = 1_000_000;
    p.unlocks.resonance = true;
    p.unlocks.ward = true;
    for (const def of UPGRADE_DEFS) {
      for (let i = 0; i < def.maxLevel; i++) buyUpgrade(p, def.id);
    }
    const maxed = getMods(p);
    expect(maxed.hasResonance).toBe(true);
    expect(maxed.hasWard).toBe(true);
    expect(maxed.attackRange).toBeGreaterThan(base.attackRange);
    expect(maxed.attackHalfAngle).toBeGreaterThan(base.attackHalfAngle);
    expect(maxed.dashCooldown).toBeLessThan(base.dashCooldown);
    expect(maxed.dashIframes).toBeGreaterThan(base.dashIframes);
    expect(maxed.resonanceCooldown).toBeLessThan(base.resonanceCooldown);
    expect(maxed.resonanceDuration).toBeGreaterThan(base.resonanceDuration);
    expect(maxed.wardCooldown).toBeLessThan(base.wardCooldown);
    expect(maxed.wardDuration).toBeGreaterThan(base.wardDuration);
    expect(maxed.essenceMult).toBeGreaterThan(base.essenceMult);
  });
});

describe('save system', () => {
  it('returns defaults when storage is empty or missing', () => {
    const s = loadSave(memoryStorage());
    expect(s.essence).toBe(0);
    expect(s.stats.runs).toBe(0);
    expect(s.stats.bestTimeSec).toBeNull();
    expect(s.unlocks).toEqual({ resonance: false, ward: false });
    expect(loadSave(null).version).toBe(CONFIG.saveVersion);
  });

  it('round-trips through storage', () => {
    const store = memoryStorage();
    const save = defaultSave();
    save.essence = 123;
    save.upgrades.keen_edge = 2;
    save.unlocks.ward = true;
    save.stats.wins = 1;
    save.stats.bestTimeSec = 321.5;
    save.settings.volume = 0.35;
    expect(persistSave(save, store)).toBe(true);
    expect(loadSave(store)).toEqual(save);
  });

  it('survives corrupt JSON', () => {
    const store = memoryStorage();
    store.setItem(CONFIG.storageKey, '{not valid json');
    expect(loadSave(store)).toEqual(defaultSave());
  });

  it('sanitizes partial, hostile and out-of-range data', () => {
    const s = sanitizeSave({
      essence: -50,
      upgrades: { keen_edge: 999, fleet_feet: -3, unknown: 5 },
      unlocks: { resonance: 'yes', ward: 1 },
      stats: { runs: 2.9, wins: -1, bestTimeSec: -4, deepestEndless: 'x', totalHits: 7 },
      settings: { sensitivity: 100, touchSensitivity: 0, volume: 5, fov: 1, quality: 'ultra', controls: 'gamepad' },
    });
    expect(s.essence).toBe(0);
    expect(s.upgrades.keen_edge).toBe(getUpgradeDef('keen_edge').maxLevel);
    expect(s.upgrades.fleet_feet).toBe(0);
    expect(s.unlocks).toEqual({ resonance: false, ward: false });
    expect(s.stats.runs).toBe(2);
    expect(s.stats.wins).toBe(0);
    expect(s.stats.bestTimeSec).toBeNull();
    expect(s.stats.deepestEndless).toBe(0);
    expect(s.stats.totalHits).toBe(7);
    expect(s.settings.sensitivity).toBe(3);
    expect(s.settings.touchSensitivity).toBe(0.3);
    expect(s.settings.volume).toBe(1);
    expect(s.settings.fov).toBe(60);
    expect(s.settings.quality).toBe('auto');
    expect(s.settings.controls).toBe('auto');
  });

  it('persistSave reports failure when storage throws', () => {
    const broken = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => undefined,
    };
    expect(persistSave(defaultSave(), broken)).toBe(false);
  });
});
