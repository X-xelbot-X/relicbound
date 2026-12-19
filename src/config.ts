/**
 * Central balance and tuning constants. Everything the player can feel is here.
 */
export const CONFIG = {
  title: 'Relicbound',
  storageKey: 'relicbound.save.v1',
  saveVersion: 1,

  maze: {
    width: 25,
    height: 25,
    roomCount: 5,
    braid: 0.38,
  },

  player: {
    radius: 0.24,
    speed: 3.3,
    keyTurnSpeed: 2.7,
    pickupRadius: 0.6,
  },

  attack: {
    /** Base reach in cells. Keen Edge upgrades extend it. */
    range: 1.55,
    /** Half-angle of the strike cone in radians (~31 degrees). */
    halfAngle: 0.56,
    cooldown: 0.5,
    hitDelay: 0.06,
    swingDuration: 0.24,
    knockback: 0.42,
    stagger: 0.65,
  },

  dash: {
    speed: 12.5,
    duration: 0.17,
    iframes: 0.32,
    cooldown: 1.8,
    noiseRadius: 6,
  },

  ward: {
    duration: 0.7,
    cooldown: 15,
    breakIframes: 0.6,
  },

  resonance: {
    duration: 5,
    cooldown: 12,
    monsterRange: 9,
  },

  relic: {
    minPlayerPathDist: 9,
    minMonsterPathDist: 4,
    size: 0.62,
    /** Seconds between relic "exhale" waves in the hum. */
    pulsePeriod: 3.2,
  },

  portal: {
    armDelay: 0.8,
    enterRadius: 0.55,
  },

  essence: {
    hit: 4,
    kill: 6,
    floor: 10,
    victory: 40,
    endlessFloorGrowth: 0.25,
  },

  rewards: {
    hit: 4,
    kill: 6,
    bossKill: 12,
    floor: 10,
    victory: 40,
  },

  unlocks: {
    resonance: 40,
    ward: 90,
  },

  audio: {
    humRange: 15,
  },

  ui: {
    bannerDuration: 3.2,
  },
} as const;
