import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import type { GameMode } from '../src/game/floors';
import { EMPTY_INPUT, Run, type InputFrame, type Monster } from '../src/game/run';
import { pathDistance } from '../src/game/rules';
import { emptyProgress, getMods } from '../src/meta/upgrades';
import type { Cell } from '../src/world/maze';
import { bfsDistances } from '../src/world/nav';

const DT = 1 / 60;
const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function makeRun(mode: GameMode = 'normal', opts: { ward?: boolean; resonance?: boolean; seed?: number } = {}): Run {
  const prog = emptyProgress();
  prog.unlocks.ward = !!opts.ward;
  prog.unlocks.resonance = !!opts.resonance;
  return new Run({ mode, seed: opts.seed ?? 1234567, mods: getMods(prog) });
}

function step(run: Run, seconds: number, input: Partial<InputFrame> = {}): void {
  const frames = Math.max(1, Math.ceil(seconds / DT));
  for (let i = 0; i < frames; i++) {
    run.update(DT, { ...EMPTY_INPUT, ...input });
    if (run.status !== 'playing') break;
  }
}

function cellOf(x: number, y: number): Cell {
  return { x: Math.floor(x), y: Math.floor(y) };
}

/** Put the player `range` cells away from a monster, in an open direction, facing it. */
function placeFacing(run: Run, m: Monster, range: number): void {
  const cell = cellOf(m.x, m.y);
  for (const [dx, dy] of DIRS) {
    const nx = cell.x + dx;
    const ny = cell.y + dy;
    if (nx <= 0 || ny <= 0 || nx >= run.maze.w - 1 || ny >= run.maze.h - 1) continue;
    if (run.maze.grid[ny * run.maze.w + nx] !== 0) continue;
    const tx = nx + 0.5 - m.x;
    const ty = ny + 0.5 - m.y;
    const d = Math.hypot(tx, ty) || 1;
    run.player.x = m.x + (tx / d) * range;
    run.player.y = m.y + (ty / d) * range;
    run.player.angle = Math.atan2(m.y - run.player.y, m.x - run.player.x);
    return;
  }
  throw new Error('monster has no open neighbour');
}

/** Grant the relic without walking to it. */
function giveRelic(run: Run): void {
  run.player.hasRelic = true;
  run.relic.active = false;
}

/** Kill the current boss outright by setting it to 1 HP and landing a strike. */
function strikeBoss(run: Run, boss: Monster): void {
  giveRelic(run);
  boss.hp = 1;
  placeFacing(run, boss, 1.1);
  step(run, 0.12, { attack: true });
  expect(boss.state).toBe('dead');
}

function neutralizeAdds(run: Run): void {
  for (const m of run.monsters) {
    if (!m.isBoss) {
      m.hp = 0;
      m.state = 'dead';
      m.deathAt = run.time;
    }
  }
}

/** Kill the boss, then walk into the portal and wait out the arming delay. */
function clearFloor(run: Run): void {
  const boss = run.boss();
  expect(boss).toBeDefined();
  strikeBoss(run, boss!);
  expect(run.portal).not.toBeNull();
  neutralizeAdds(run);
  run.player.x = run.portal!.x;
  run.player.y = run.portal!.y;
  step(run, CONFIG.portal.armDelay + 0.4);
}

describe('Run: floor setup', () => {
  it('starts on floor 1 with the relic far away and the Hollow Stalker (3 HP) present', () => {
    const run = makeRun();
    expect(run.plan.floor).toBe(1);
    expect(run.player.hasRelic).toBe(false);
    expect(run.relic.active).toBe(true);
    const boss = run.boss()!;
    expect(boss.kind).toBe('stalker');
    expect(boss.isBoss).toBe(true);
    expect(boss.maxHp).toBe(3);
    expect(run.monsters).toHaveLength(1);
    const pCell = cellOf(run.player.x, run.player.y);
    const rCell = cellOf(run.relic.x, run.relic.y);
    expect(pathDistance(run.maze, pCell, rCell)).toBeGreaterThanOrEqual(10);
    const bossCell = cellOf(boss.x, boss.y);
    expect(bfsDistances(run.maze, pCell.x, pCell.y)[bossCell.y * run.maze.w + bossCell.x]).toBeGreaterThanOrEqual(10);
    expect(pathDistance(run.maze, rCell, bossCell)).toBeGreaterThanOrEqual(5);
  });

  it('emits a floor-1 banner and hum is silent until the relic is lost', () => {
    const run = makeRun();
    expect(run.events.some((e) => e.type === 'banner')).toBe(true);
    expect(run.events.some((e) => e.type === 'floorEntered' && e.floor === 1)).toBe(true);
    giveRelic(run);
    expect(run.humLevel()).toBe(0);
  });

  it('floor 3 of a normal run has two husks and the Vault Warden (6 HP)', () => {
    const run = makeRun();
    clearFloor(run);
    expect(run.floor).toBe(2);
    expect(run.boss()!.kind).toBe('brute');
    expect(run.boss()!.maxHp).toBe(5);
    clearFloor(run);
    expect(run.floor).toBe(3);
    expect(run.boss()!.kind).toBe('warden');
    expect(run.boss()!.maxHp).toBe(6);
    const husks = run.monsters.filter((m) => m.kind === 'husk');
    expect(husks).toHaveLength(2);
    expect(husks.every((h) => h.hp === 1 && !h.isBoss)).toBe(true);
  });
});

describe('Run: the relic rule', () => {
  it('is claimed automatically by walking over it', () => {
    const run = makeRun();
    run.player.x = run.relic.x;
    run.player.y = run.relic.y;
    run.update(DT, EMPTY_INPUT);
    expect(run.player.hasRelic).toBe(true);
    expect(run.relic.active).toBe(false);
    expect(run.events.some((e) => e.type === 'sfx' && e.name === 'pickup')).toBe(true);
  });

  it('the lost relic always hums, and hums louder when its path distance shrinks', () => {
    const run = makeRun();
    const farDist = run.relicPathDistance();
    expect(farDist).toBeGreaterThanOrEqual(10);
    // Find an open cell right next to the relic.
    let prev: Cell | null = null;
    for (const [dx, dy] of DIRS) {
      const nx = Math.floor(run.relic.x) + dx;
      const ny = Math.floor(run.relic.y) + dy;
      if (nx > 0 && ny > 0 && nx < run.maze.w - 1 && ny < run.maze.h - 1 && run.maze.grid[ny * run.maze.w + nx] === 0) {
        prev = { x: nx, y: ny };
        break;
      }
    }
    expect(prev).not.toBeNull();
    const farLevel = run.humLevel();
    expect(farLevel).toBeGreaterThan(0.05);
    // Adjacent cell: the hum is near maximum at some point in the pulse.
    run.player.x = prev!.x + 0.5;
    run.player.y = prev!.y + 0.5;
    run.update(DT, EMPTY_INPUT);
    expect(run.relicPathDistance()).toBe(1);
    let peak = 0;
    for (let i = 0; i < 60 * 4; i++) {
      run.update(DT, EMPTY_INPUT);
      peak = Math.max(peak, run.humLevel());
    }
    expect(peak).toBeGreaterThan(0.8);
    expect(peak).toBeGreaterThan(farLevel * 2);
  });

  it('striking without the relic does nothing', () => {
    const run = makeRun();
    const before = run.monsters.map((m) => ({ ...m }));
    step(run, 0.2, { attack: true });
    expect(run.monsters[0].hp).toBe(before[0].hp);
    expect(run.hits).toBe(0);
  });

  it('a non-lethal hit teleports the relic far away and the player loses it', () => {
    const run = makeRun();
    const boss = run.boss()!;
    giveRelic(run);
    placeFacing(run, boss, 1.1);
    step(run, 0.1, { attack: true });
    expect(boss.hp).toBe(2);
    expect(run.player.hasRelic).toBe(false);
    expect(run.relic.active).toBe(true);
    const pCell = cellOf(run.player.x, run.player.y);
    const rCell = cellOf(run.relic.x, run.relic.y);
    expect(pathDistance(run.maze, pCell, rCell)).toBeGreaterThanOrEqual(CONFIG.relic.minPlayerPathDist);
    expect(run.hits).toBe(1);
    expect(run.events.some((e) => e.type === 'sfx' && e.name === 'teleport')).toBe(true);
    // It is no longer where it was, and it hums again.
    expect(run.humLevel()).toBeGreaterThan(0);
  });

  it('a killing blow keeps the relic in hand', () => {
    const run = makeRun();
    const boss = run.boss()!;
    giveRelic(run);
    boss.hp = 1;
    placeFacing(run, boss, 1.1);
    step(run, 0.1, { attack: true });
    expect(boss.state).toBe('dead');
    expect(run.player.hasRelic).toBe(true);
    expect(run.relic.active).toBe(false);
  });

  it('a non-lethal hit on a husk also tears the relic away', () => {
    const run = makeRun();
    clearFloor(run);
    clearFloor(run);
    const husk = run.monsters.find((m) => m.kind === 'husk')!;
    // Temporarily make the husk survive one hit (2 HP) to test the rule in isolation.
    husk.hp = 2;
    giveRelic(run);
    placeFacing(run, husk, 1.0);
    step(run, 0.1, { attack: true });
    expect(husk.state).not.toBe('dead');
    expect(husk.hp).toBe(1);
    expect(run.player.hasRelic).toBe(false);
    expect(run.relic.active).toBe(true);
  });
});

describe('Run: one-hit death', () => {
  it('a monster attack kills the player, who cannot strike back without the relic', () => {
    const run = makeRun();
    const boss = run.boss()!;
    placeFacing(run, boss, 1.1);
    step(run, 6);
    expect(run.status).toBe('dead');
    expect(run.events.some((e) => e.type === 'death')).toBe(true);
    expect(run.summary().victory).toBe(false);
  });

  it('Dash invulnerability carries the player through a locked-in attack', () => {
    const run = makeRun();
    const boss = run.boss()!;
    placeFacing(run, boss, 1.15);
    let dashed = false;
    let resolved = false;
    for (let i = 0; i < 60 * 6 && run.status === 'playing' && !resolved; i++) {
      const wasWindup = boss.state === 'windup';
      const imminent = wasWindup && boss.stateUntil - run.time <= 0.08;
      run.update(DT, { ...EMPTY_INPUT, dash: imminent && !dashed });
      if (imminent) dashed = true;
      // The first swing has resolved (windup → recover); stop before the next attack.
      if (wasWindup && boss.state !== 'windup') resolved = true;
    }
    expect(dashed).toBe(true);
    expect(resolved).toBe(true);
    // The dash carried the player straight through the boss while the locked-in swing landed.
    expect(run.status).toBe('playing');
  });

  it('an unlocked Ward absorbs one lethal blow and shatters', () => {
    const run = makeRun('normal', { ward: true });
    const boss = run.boss()!;
    placeFacing(run, boss, 1.15);
    let warded = false;
    let sawWardBanner = false;
    for (let i = 0; i < 60 * 6; i++) {
      const imminent = boss.state === 'windup' && boss.stateUntil - run.time <= 0.06;
      if (imminent && !warded) warded = true;
      run.events = [];
      run.update(DT, { ...EMPTY_INPUT, ward: imminent && warded && !run.wardActive() && run.time >= run.player.wardReadyAt });
      for (const e of run.events) {
        if (e.type === 'banner' && /Ward shatters/.test(e.text)) sawWardBanner = true;
      }
      if (sawWardBanner) break;
    }
    expect(warded).toBe(true);
    expect(sawWardBanner).toBe(true);
    expect(run.status).toBe('playing');
    expect(run.wardActive()).toBe(false);
    step(run, 0.05);
    expect(run.status).toBe('playing');
  });
});

describe('Run: floors, portal and victory', () => {
  it('killing the boss opens the portal; husks are optional and the floor does not end early', () => {
    const run = makeRun();
    clearFloor(run);
    clearFloor(run);
    const boss = run.boss()!;
    strikeBoss(run, boss);
    expect(run.portal).not.toBeNull();
    expect(run.floor).toBe(3);
    expect(run.aliveAdds()).toBe(2);
    expect(run.events.some((e) => e.type === 'floorCleared' && e.floor === 3)).toBe(true);
  });

  it('clearing floor 3 opens the portal and entering it wins a normal run', () => {
    const run = makeRun();
    clearFloor(run);
    clearFloor(run);
    const boss = run.boss()!;
    strikeBoss(run, boss);
    neutralizeAdds(run);
    expect(run.status).toBe('playing');
    run.player.x = run.portal!.x;
    run.player.y = run.portal!.y;
    step(run, CONFIG.portal.armDelay + 0.4);
    expect(run.status).toBe('victory');
    expect(run.events.some((e) => e.type === 'victory')).toBe(true);
    const sum = run.summary();
    expect(sum.victory).toBe(true);
    expect(sum.floorReached).toBe(3);
    expect(sum.essence).toBeGreaterThanOrEqual(CONFIG.rewards.victory);
  });

  it('entering the portal before it is armed does nothing', () => {
    const run = makeRun();
    const boss = run.boss()!;
    strikeBoss(run, boss);
    run.player.x = run.portal!.x;
    run.player.y = run.portal!.y;
    run.update(DT, EMPTY_INPUT);
    expect(run.floor).toBe(1);
    expect(run.status).toBe('playing');
  });
});

describe('Run: endless mode', () => {
  it('loops the three-floor cycle with a tougher, renamed boss on depth 4', () => {
    const run = makeRun('endless');
    clearFloor(run);
    expect(run.floor).toBe(2);
    clearFloor(run);
    expect(run.floor).toBe(3);
    clearFloor(run);
    expect(run.status).toBe('playing');
    expect(run.floor).toBe(4);
    expect(run.plan.cycle).toBe(1);
    expect(run.plan.tier).toBe(1);
    const boss = run.boss()!;
    expect(boss.kind).toBe('stalker');
    expect(boss.maxHp).toBe(4); // base 3 + 1 for the cycle
    expect(boss.name).toMatch(/II/);
    expect(run.plan.essenceFloorMult).toBeGreaterThan(1);
  });

  it('reaches depth 6 (third floor of cycle II) with more husks and a stronger Warden', () => {
    const run = makeRun('endless');
    for (let f = 1; f <= 5; f++) {
      clearFloor(run);
      expect(run.status).toBe('playing');
      expect(run.floor).toBe(f + 1);
    }
    expect(run.floor).toBe(6);
    expect(run.plan.cycle).toBe(1);
    const boss = run.boss()!;
    expect(boss.kind).toBe('warden');
    expect(boss.maxHp).toBe(7); // base 6 + 1
    const husks = run.monsters.filter((m) => m.kind === 'husk');
    expect(husks).toHaveLength(3); // 2 + min(3, cycle)
    expect(husks[0].spec.speed).toBeGreaterThan(2.35);
    expect(boss.spec.speed).toBeGreaterThan(1.95);
    expect(boss.spec.charge!.windup).toBeLessThan(0.5);
  });

  it('endless never reaches victory through the portal; it just keeps descending', () => {
    const run = makeRun('endless');
    for (let i = 0; i < 3; i++) clearFloor(run);
    expect(run.status).toBe('playing');
    expect(run.floor).toBe(4);
    expect(run.summary().victory).toBe(false);
  });
});

describe('Run: abilities', () => {
  it('Resonance adds arrows toward the lost relic and nearby monsters while active', () => {
    const run = makeRun('normal', { resonance: true });
    expect(run.resonanceArrows()).toHaveLength(0);
    run.update(DT, { ...EMPTY_INPUT, resonance: true });
    expect(run.resonanceActive()).toBe(true);
    const arrows = run.resonanceArrows();
    expect(arrows.some((a) => a.color === '#8fefff')).toBe(true);
    expect(run.player.resonanceReadyAt).toBeGreaterThan(run.time);
    // Ends after the pulse duration.
    step(run, run.mods.resonanceDuration + 0.2);
    expect(run.resonanceArrows()).toHaveLength(0);
  });

  it('Resonance is inert until unlocked', () => {
    const run = makeRun();
    run.update(DT, { ...EMPTY_INPUT, resonance: true });
    expect(run.resonanceActive()).toBe(false);
    expect(run.resonanceArrows()).toHaveLength(0);
  });

  it('Dash moves the player and goes on cooldown; Ward is inert until unlocked', () => {
    const run = makeRun();
    const x0 = run.player.x;
    const y0 = run.player.y;
    run.update(DT, { ...EMPTY_INPUT, dash: true, ward: true });
    step(run, 0.2);
    expect(Math.hypot(run.player.x - x0, run.player.y - y0)).toBeGreaterThan(0.8);
    expect(run.player.dashReadyAt).toBeGreaterThan(run.time);
    expect(run.wardActive()).toBe(false);
  });

  it('a non-lethal hit interrupts an attack windup and knocks the monster back', () => {
    const run = makeRun();
    const boss = run.boss()!;
    placeFacing(run, boss, 1.15);
    // Wait for the boss to begin a windup, then strike it.
    let windupSeen = false;
    for (let i = 0; i < 60 * 6 && !windupSeen; i++) {
      run.update(DT, EMPTY_INPUT);
      if (boss.state === 'windup') windupSeen = true;
    }
    expect(windupSeen).toBe(true);
    giveRelic(run);
    // Re-face the boss in case the knockback/stagger moved things.
    run.player.angle = Math.atan2(boss.y - run.player.y, boss.x - run.player.x);
    step(run, 0.09, { attack: true });
    expect(boss.hp).toBe(2);
    expect(boss.state).toBe('stagger');
    expect(boss.attackType).toBeNull();
    // Staggered for a moment: the interrupted attack never lands on the stationary player.
    step(run, 0.2);
    expect(boss.hp).toBe(2);
    expect(run.status).toBe('playing');
  });
});
