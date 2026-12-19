import { CONFIG } from '../config';
import {
  UNLOCK_IDS,
  UPGRADE_IDS,
  emptyProgress,
  emptyUpgrades,
  getUpgradeDef,
  type ProgressState,
} from './upgrades';

export interface Settings {
  /** Mouse look multiplier, 0.3 .. 3. */
  sensitivity: number;
  /** Touch look multiplier, 0.3 .. 3. */
  touchSensitivity: number;
  /** Master volume, 0 .. 1. */
  volume: number;
  /** Horizontal field of view in degrees, 60 .. 95. */
  fov: number;
  quality: 'auto' | 'low' | 'mid' | 'high';
  controls: 'auto' | 'keyboard' | 'touch';
}

export interface Stats {
  runs: number;
  wins: number;
  /** Fastest completed normal run, seconds. */
  bestTimeSec: number | null;
  /** Deepest floor reached in Endless. */
  deepestEndless: number;
  totalHits: number;
  totalKills: number;
  /** Lifetime essence earned. */
  totalEssence: number;
}

export interface SaveData extends ProgressState {
  version: number;
  stats: Stats;
  settings: Settings;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): unknown;
  removeItem(key: string): unknown;
}

export function defaultSettings(): Settings {
  return {
    sensitivity: 1,
    touchSensitivity: 1,
    volume: 0.8,
    fov: 70,
    quality: 'auto',
    controls: 'auto',
  };
}

export function defaultStats(): Stats {
  return {
    runs: 0,
    wins: 0,
    bestTimeSec: null,
    deepestEndless: 0,
    totalHits: 0,
    totalKills: 0,
    totalEssence: 0,
  };
}

export function defaultSave(): SaveData {
  return {
    version: CONFIG.saveVersion,
    ...emptyProgress(),
    stats: defaultStats(),
    settings: defaultSettings(),
  };
}

function num(v: unknown, fallback: number, lo: number, hi: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

function nonNegInt(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : fallback;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Coerce arbitrary parsed JSON (or partial data) into a valid SaveData. */
export function sanitizeSave(raw: unknown): SaveData {
  const base = defaultSave();
  const r = obj(raw);
  const progress = obj({ upgrades: r.upgrades, unlocks: r.unlocks });
  const upgrades = emptyUpgrades();
  const ru = obj(progress.upgrades);
  for (const id of UPGRADE_IDS) {
    upgrades[id] = Math.min(getUpgradeDef(id).maxLevel, nonNegInt(ru[id], 0));
  }
  const unlocks = { resonance: false, ward: false };
  const rl = obj(progress.unlocks);
  for (const id of UNLOCK_IDS) unlocks[id] = rl[id] === true;

  const rs = obj(r.stats);
  const stats: Stats = {
    runs: nonNegInt(rs.runs),
    wins: nonNegInt(rs.wins),
    bestTimeSec:
      typeof rs.bestTimeSec === 'number' && Number.isFinite(rs.bestTimeSec) && rs.bestTimeSec > 0
        ? rs.bestTimeSec
        : null,
    deepestEndless: nonNegInt(rs.deepestEndless),
    totalHits: nonNegInt(rs.totalHits),
    totalKills: nonNegInt(rs.totalKills),
    totalEssence: nonNegInt(rs.totalEssence),
  };

  const rset = obj(r.settings);
  const q = rset.quality;
  const c = rset.controls;
  const settings: Settings = {
    sensitivity: num(rset.sensitivity, base.settings.sensitivity, 0.3, 3),
    touchSensitivity: num(rset.touchSensitivity, base.settings.touchSensitivity, 0.3, 3),
    volume: num(rset.volume, base.settings.volume, 0, 1),
    fov: num(rset.fov, base.settings.fov, 60, 95),
    quality: q === 'low' || q === 'mid' || q === 'high' || q === 'auto' ? q : 'auto',
    controls: c === 'keyboard' || c === 'touch' || c === 'auto' ? c : 'auto',
  };

  return {
    version: CONFIG.saveVersion,
    essence: nonNegInt(r.essence),
    upgrades,
    unlocks,
    stats,
    settings,
  };
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* access can throw in sandboxed iframes */
  }
  return null;
}

/** Load from storage, falling back to a fresh save on any problem. */
export function loadSave(storage?: StorageLike | null): SaveData {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return defaultSave();
  try {
    const raw = store.getItem(CONFIG.storageKey);
    if (!raw) return defaultSave();
    return sanitizeSave(JSON.parse(raw));
  } catch {
    return defaultSave();
  }
}

export function persistSave(save: SaveData, storage?: StorageLike | null): boolean {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return false;
  try {
    store.setItem(CONFIG.storageKey, JSON.stringify(save));
    return true;
  } catch {
    return false;
  }
}

/** In-memory fallback storage (private mode, tests). */
export function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}
