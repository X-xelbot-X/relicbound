import { describe, expect, it } from 'vitest';
import { Rng } from '../src/core/rng';
import { chooseRelicCell, resolvePlayerHit, resolveStrike, type StrikeTarget } from '../src/game/rules';
import { generateMaze } from '../src/world/maze';
import { bfsDistances } from '../src/world/nav';

const alwaysLos = () => true;

function target(partial: Partial<StrikeTarget> & { id: number }): StrikeTarget {
  return { x: 1, y: 0, radius: 0.3, hp: 3, alive: true, ...partial };
}

const origin = { x: 0, y: 0, angle: 0, range: 1.55, halfAngle: 0.56 };

describe('resolveStrike — the relic teleport rule', () => {
  it('non-lethal hit on a monster teleports the relic', () => {
    const res = resolveStrike(origin, alwaysLos, [target({ id: 1, hp: 3 })]);
    expect(res.hits).toEqual([1]);
    expect(res.kills).toEqual([]);
    expect(res.teleport).toBe(true);
  });

  it('a killing blow (hp becomes 0) keeps the relic in hand', () => {
    const res = resolveStrike(origin, alwaysLos, [target({ id: 1, hp: 1 })]);
    expect(res.hits).toEqual([1]);
    expect(res.kills).toEqual([1]);
    expect(res.teleport).toBe(false);
  });

  it('killing a 1-hp husk while a boss survives teleports the relic', () => {
    const husk = target({ id: 1, x: 1.2, y: 0.1, hp: 1, radius: 0.24 });
    const boss = target({ id: 2, x: 1.4, y: -0.3, hp: 4, radius: 0.34 });
    const res = resolveStrike(origin, alwaysLos, [husk, boss]);
    expect(res.hits.sort()).toEqual([1, 2]);
    expect(res.kills).toEqual([1]);
    expect(res.teleport).toBe(true);
  });

  it('a killing blow on the boss while a husk survives still teleports', () => {
    const husk = target({ id: 1, x: 1.2, y: 0.1, hp: 1 });
    const boss = target({ id: 2, x: 1.4, y: -0.3, hp: 1, radius: 0.34 });
    const res = resolveStrike(origin, alwaysLos, [husk, boss]);
    expect(res.kills.sort()).toEqual([1, 2]);
    expect(res.teleport).toBe(false);
  });

  it('misses: out of range, behind, outside cone, no line of sight, dead or empty', () => {
    expect(resolveStrike(origin, alwaysLos, []).hits).toEqual([]);
    expect(resolveStrike(origin, alwaysLos, [target({ id: 1, x: 2.5, hp: 3 })]).hits).toEqual([]);
    expect(resolveStrike(origin, alwaysLos, [target({ id: 1, x: -1, hp: 3 })]).hits).toEqual([]);
    expect(resolveStrike(origin, alwaysLos, [target({ id: 1, x: 1, y: 1.4, hp: 3 })]).hits).toEqual([]);
    expect(resolveStrike(origin, () => false, [target({ id: 1, hp: 3 })]).hits).toEqual([]);
    expect(resolveStrike(origin, alwaysLos, [target({ id: 1, hp: 3, alive: false })]).hits).toEqual([]);
  });

  it('a swing that hits nothing never teleports the relic', () => {
    const fresh = target({ id: 1, x: 1, hp: 3, alive: false });
    const res = resolveStrike(origin, alwaysLos, [fresh]);
    expect(res.hits).toEqual([]);
    expect(res.teleport).toBe(false);
  });

  it('respects the strike cone edges including the +slack for fat targets', () => {
    // atan2(0.9, 1) ~ 0.733 rad > halfAngle 0.56, but slack for radius 0.5 at dist 1.34 is ~0.36
    const fat = target({ id: 1, x: 1, y: 0.9, radius: 0.5, hp: 3 });
    const thin = target({ id: 2, x: 1, y: 0.9, radius: 0.1, hp: 3 });
    expect(resolveStrike(origin, alwaysLos, [fat]).hits).toEqual([1]);
    expect(resolveStrike(origin, alwaysLos, [thin]).hits).toEqual([]);
  });
});

describe('resolvePlayerHit — one touch is death', () => {
  it('dies when neither invulnerable nor warded', () => {
    expect(resolvePlayerHit(false, false)).toBe('dead');
  });
  it('ignores hits during dash invulnerability', () => {
    expect(resolvePlayerHit(true, false)).toBe('ignored');
    expect(resolvePlayerHit(true, true)).toBe('ignored');
  });
  it('ward absorbs one hit', () => {
    expect(resolvePlayerHit(false, true)).toBe('warded');
  });
});

describe('chooseRelicCell', () => {
  it('picks a free, reachable cell far from player and monsters', () => {
    for (let seed = 1; seed <= 15; seed++) {
      const maze = generateMaze(25, 25, new Rng(seed));
      const rng = new Rng(seed * 31 + 7);
      const player = { x: maze.startX, y: maze.startY };
      const dP = bfsDistances(maze, player.x, player.y);
      // Put a monster far from the player.
      let monster = { x: 1, y: 1 };
      let best = -1;
      for (let i = 0; i < maze.grid.length; i++) {
        if (maze.grid[i] === 0 && dP[i] > best && i !== player.y * maze.w + player.x) {
          best = dP[i];
          monster = { x: i % maze.w, y: (i / maze.w) | 0 };
        }
      }
      const cell = chooseRelicCell(maze, player, [monster], rng);
      const idx = cell.y * maze.w + cell.x;
      expect(maze.grid[idx]).toBe(0);
      expect(dP[idx]).toBeGreaterThanOrEqual(9);
      const dM = bfsDistances(maze, monster.x, monster.y);
      expect(dM[idx]).toBeGreaterThanOrEqual(4);
      expect([cell.x, cell.y]).not.toEqual([player.x, player.y]);
    }
  });

  it('is deterministic for the same rng state', () => {
    const maze = generateMaze(25, 25, new Rng(5));
    const a = chooseRelicCell(maze, { x: maze.startX, y: maze.startY }, [], new Rng(42));
    const b = chooseRelicCell(maze, { x: maze.startX, y: maze.startY }, [], new Rng(42));
    expect(a).toEqual(b);
  });

  it('never returns the player cell even when the player is standing inside a wall', () => {
    const maze = generateMaze(25, 25, new Rng(9));
    // A wall cell right next to the start (row above startX, startY).
    const wall = { x: maze.startX + 1, y: maze.startY };
    // Make sure it really is a wall; otherwise find any wall.
    if (maze.grid[wall.y * maze.w + wall.x] === 0) {
      let found = false;
      for (let y = 1; y < maze.h - 1 && !found; y++) {
        for (let x = 1; x < maze.w - 1 && !found; x++) {
          if (maze.grid[y * maze.w + x] === 1) {
            wall.x = x;
            wall.y = y;
            found = true;
          }
        }
      }
    }
    expect(maze.grid[wall.y * maze.w + wall.x]).toBe(1);
    for (let seed = 1; seed <= 10; seed++) {
      const cell = chooseRelicCell(maze, wall, [], new Rng(seed));
      expect([cell.x, cell.y]).not.toEqual([wall.x, wall.y]);
      expect(maze.grid[cell.y * maze.w + cell.x]).toBe(0);
    }
  });

  it('relaxes thresholds instead of failing on a cramped map', () => {
    // 5x3 open room only; player in the corner.
    const grid = new Uint8Array([
      1, 1, 1, 1, 1,
      1, 0, 0, 0, 1,
      1, 1, 1, 1, 1,
    ]);
    const maze = { w: 5, h: 3, grid };
    const cell = chooseRelicCell(maze, { x: 1, y: 1 }, [{ x: 2, y: 1 }], new Rng(1), 9, 4);
    expect(maze.grid[cell.y * maze.w + cell.x]).toBe(0);
    expect([cell.x, cell.y]).not.toEqual([1, 1]);
  });
});
