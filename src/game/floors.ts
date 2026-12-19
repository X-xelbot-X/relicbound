import { rotateHue } from '../core/color';

export type EnemyKind = 'stalker' | 'brute' | 'husk' | 'warden';
export type GameMode = 'normal' | 'endless';

export interface MonsterPalette {
  body: string;
  dark: string;
  accent: string;
  eye: string;
  glow: string;
}

export interface SwingSpec {
  windup: number;
  range: number;
  cooldown: number;
}

export interface SlamSpec {
  windup: number;
  radius: number;
  cooldown: number;
}

export interface ChargeSpec {
  windup: number;
  speed: number;
  /** How far the charge travels once released. */
  distance: number;
  cooldown: number;
  /** Only starts a charge when the player is between these distances. */
  minDist: number;
  maxDist: number;
}

export interface EnemySpec {
  kind: EnemyKind;
  name: string;
  hp: number;
  speed: number;
  radius: number;
  isBoss: boolean;
  swing: SwingSpec;
  slam?: SlamSpec;
  charge?: ChargeSpec;
  /** Fractional speed bonus for every hit point already lost. */
  speedPerMissingHp: number;
  /** When hp/maxHp drops to this fraction or below, windups shorten. */
  enrageAt?: number;
  enrageWindupMult?: number;
  sight: number;
  hearing: number;
  palette: MonsterPalette;
}

const STALKER: EnemySpec = {
  kind: 'stalker',
  name: 'Hollow Stalker',
  hp: 3,
  speed: 2.05,
  radius: 0.3,
  isBoss: true,
  swing: { windup: 0.46, range: 1.5, cooldown: 1.05 },
  speedPerMissingHp: 0.1,
  sight: 11,
  hearing: 4,
  palette: {
    body: '#59606e',
    dark: '#30343e',
    accent: '#93a2b8',
    eye: '#ff4a3d',
    glow: '#ff3b2f',
  },
};

const BRUTE: EnemySpec = {
  kind: 'brute',
  name: 'Cinder Brute',
  hp: 5,
  speed: 1.7,
  radius: 0.36,
  isBoss: true,
  swing: { windup: 0.56, range: 1.55, cooldown: 1.35 },
  slam: { windup: 0.82, radius: 2.05, cooldown: 2.4 },
  charge: { windup: 0.62, speed: 9, distance: 6, cooldown: 3.2, minDist: 3, maxDist: 8.5 },
  speedPerMissingHp: 0.08,
  enrageAt: 0.5,
  enrageWindupMult: 0.85,
  sight: 12,
  hearing: 4,
  palette: {
    body: '#b4552a',
    dark: '#5e2a16',
    accent: '#ffb44a',
    eye: '#ffe066',
    glow: '#ff7a2a',
  },
};

const HUSK: EnemySpec = {
  kind: 'husk',
  name: 'Husk',
  hp: 1,
  speed: 2.35,
  radius: 0.24,
  isBoss: false,
  swing: { windup: 0.36, range: 1.3, cooldown: 0.85 },
  speedPerMissingHp: 0,
  sight: 10,
  hearing: 5,
  palette: {
    body: '#7b4bb0',
    dark: '#3f2463',
    accent: '#c79bff',
    eye: '#fff3a6',
    glow: '#b36bff',
  },
};

const WARDEN: EnemySpec = {
  kind: 'warden',
  name: 'The Vault Warden',
  hp: 6,
  speed: 1.95,
  radius: 0.34,
  isBoss: true,
  swing: { windup: 0.42, range: 1.5, cooldown: 0.95 },
  slam: { windup: 0.7, radius: 2.1, cooldown: 2.1 },
  charge: { windup: 0.5, speed: 10, distance: 7, cooldown: 2.6, minDist: 3, maxDist: 9.5 },
  speedPerMissingHp: 0.09,
  enrageAt: 0.34,
  enrageWindupMult: 0.8,
  sight: 12,
  hearing: 5,
  palette: {
    body: '#2b8f8a',
    dark: '#123f4a',
    accent: '#ffd36b',
    eye: '#fff1b8',
    glow: '#4fe3d0',
  },
};

export const BASE_SPECS: Record<EnemyKind, EnemySpec> = {
  stalker: STALKER,
  brute: BRUTE,
  husk: HUSK,
  warden: WARDEN,
};

export function getBaseSpec(kind: EnemyKind): EnemySpec {
  return BASE_SPECS[kind];
}

export function scalePalette(p: MonsterPalette, tier: number): MonsterPalette {
  if (tier <= 0) return p;
  const deg = tier * 52;
  return {
    body: rotateHue(p.body, deg),
    dark: rotateHue(p.dark, deg),
    accent: rotateHue(p.accent, deg),
    eye: p.eye,
    glow: rotateHue(p.glow, deg),
  };
}

export function roman(n: number): string {
  const table: Array<[number, string]> = [
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let out = '';
  let v = Math.max(1, Math.min(39, Math.floor(n)));
  for (const [value, sym] of table) {
    while (v >= value) {
      out += sym;
      v -= value;
    }
  }
  return out;
}

export interface EnemySpawn {
  kind: EnemyKind;
  isBoss: boolean;
  spec: EnemySpec;
  hp: number;
  /** False for the two husks on floor 3 / endless add floors. */
  nameSuffix?: string;
}

export interface FloorPlan {
  mode: GameMode;
  /** 1-based floor number within the run (endless keeps counting up). */
  floor: number;
  /** Endless cycle number, 0 for the first three floors. */
  cycle: number;
  /** Palette / difficulty tier, equals cycle. */
  tier: number;
  title: string;
  subtitle: string;
  bossName: string;
  enemies: EnemySpawn[];
  addCount: number;
  essenceFloorMult: number;
}

/** Apply endless-cycle scaling to a base spec. Cycle 0 is the normal game. */
export function scaleSpec(kind: EnemyKind, cycle: number, hpBonus = 0): EnemySpec {
  const base = BASE_SPECS[kind];
  if (cycle <= 0 && hpBonus === 0) return base;
  const speedMult = 1 + 0.07 * cycle;
  const windupMult = Math.max(0.6, 1 - 0.07 * cycle);
  const scaleW = (w: number) => Math.max(0.22, w * windupMult);
  return {
    ...base,
    hp: base.hp + hpBonus,
    speed: base.speed * speedMult,
    swing: { ...base.swing, windup: scaleW(base.swing.windup) },
    slam: base.slam ? { ...base.slam, windup: scaleW(base.slam.windup) } : undefined,
    charge: base.charge
      ? { ...base.charge, windup: scaleW(base.charge.windup), speed: base.charge.speed * (1 + 0.04 * cycle) }
      : undefined,
    palette: scalePalette(base.palette, cycle),
  };
}

const ROMAN_FLOORS = 3;

/**
 * Composition of every floor:
 *  - Floor 1: the Hollow Stalker (boss, 3 hits).
 *  - Floor 2: the Cinder Brute (harder boss, 5 hits).
 *  - Floor 3: two Husks (1 hit each) plus The Vault Warden (boss, 6 hits).
 * Endless repeats this three-floor cycle with scaling stats and extra husks.
 */
export function getFloorPlan(mode: GameMode, floor: number): FloorPlan {
  const safeFloor = Math.max(1, Math.floor(floor));
  const cycle = mode === 'endless' ? Math.floor((safeFloor - 1) / ROMAN_FLOORS) : 0;
  const position = ((safeFloor - 1) % ROMAN_FLOORS) + 1;
  const tier = cycle;
  const suffix = tier > 0 ? ` ${roman(tier + 1)}` : '';
  const enemies: EnemySpawn[] = [];
  let bossKind: EnemyKind;
  let bossBaseHp: number;
  let bossName: string;
  let subtitle: string;
  let addCount = 0;

  if (position === 1) {
    bossKind = 'stalker';
    bossBaseHp = 3;
    bossName = `Hollow Stalker${suffix}`;
    subtitle = tier > 0 ? 'Deeper halls, sharper hunger.' : 'Something thin and hungry circles the vault.';
  } else if (position === 2) {
    bossKind = 'brute';
    bossBaseHp = 5;
    bossName = `Cinder Brute${suffix}`;
    subtitle = tier > 0 ? 'The stone remembers every blow.' : 'Heavy footsteps. Heavy fists. Keep moving.';
  } else {
    bossKind = 'warden';
    bossBaseHp = 6;
    bossName = `The Vault Warden${suffix}`;
    subtitle =
      tier > 0
        ? 'Its court has grown.'
        : 'The Warden keeps the vault — and its husks keep the Warden.';
    addCount = 2 + Math.min(3, cycle);
  }

  const bossSpec = scaleSpec(bossKind, cycle, cycle);
  const bossHp = bossBaseHp + cycle;
  enemies.push({ kind: bossKind, isBoss: true, spec: bossSpec, hp: bossHp, nameSuffix: suffix });

  for (let i = 0; i < addCount; i++) {
    const spec = scaleSpec('husk', cycle, 0);
    enemies.push({ kind: 'husk', isBoss: false, spec, hp: 1 });
  }

  const title = mode === 'endless' ? `DEPTH ${safeFloor}${suffix ? ' · ' + suffix.trim() : ''}` : `FLOOR ${position} / ${ROMAN_FLOORS}`;
  return {
    mode,
    floor: safeFloor,
    cycle,
    tier,
    title,
    subtitle,
    bossName,
    enemies,
    addCount,
    essenceFloorMult: 1 + 0.25 * cycle,
  };
}
