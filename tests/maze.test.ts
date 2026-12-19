import { describe, expect, it } from 'vitest';
import { Rng, randomSeed } from '../src/core/rng';
import { WALL, generateMaze, isWall, openNeighbours } from '../src/world/maze';
import { bfsDistances } from '../src/world/nav';

describe('Rng', () => {
  it('is deterministic for a given seed', () => {
    const a = new Rng(12345);
    const b = new Rng(12345);
    const seqA = Array.from({ length: 20 }, () => a.next());
    const seqB = Array.from({ length: 20 }, () => b.next());
    expect(seqA).toEqual(seqB);
    expect(new Set(seqA).size).toBeGreaterThan(10);
  });

  it('stays within requested ranges', () => {
    const rng = new Rng(7);
    for (let i = 0; i < 500; i++) {
      expect(rng.int(5)).toBeGreaterThanOrEqual(0);
      expect(rng.int(5)).toBeLessThan(5);
      const r = rng.range(-2, 3);
      expect(r).toBeGreaterThanOrEqual(-2);
      expect(r).toBeLessThan(3);
    }
  });

  it('randomSeed returns uint32', () => {
    const s = randomSeed();
    expect(Number.isInteger(s)).toBe(true);
    expect(s).toBeGreaterThanOrEqual(0);
    expect(s).toBeLessThanOrEqual(0xffffffff);
  });
});

describe('generateMaze', () => {
  it('is deterministic for a seed', () => {
    const a = generateMaze(25, 25, new Rng(99));
    const b = generateMaze(25, 25, new Rng(99));
    expect(Array.from(a.grid)).toEqual(Array.from(b.grid));
    expect(a.startX).toBe(b.startX);
    expect(a.startY).toBe(b.startY);
  });

  it('rejects even or tiny dimensions', () => {
    expect(() => generateMaze(24, 25, new Rng(1))).toThrow();
    expect(() => generateMaze(5, 5, new Rng(1))).toThrow();
  });

  it('keeps the outer border solid and carves rooms', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const m = generateMaze(25, 25, new Rng(seed));
      for (let x = 0; x < m.w; x++) {
        expect(m.grid[x]).toBe(WALL);
        expect(m.grid[(m.h - 1) * m.w + x]).toBe(WALL);
      }
      for (let y = 0; y < m.h; y++) {
        expect(m.grid[y * m.w]).toBe(WALL);
        expect(m.grid[y * m.w + m.w - 1]).toBe(WALL);
      }
      expect(m.rooms.length).toBeGreaterThanOrEqual(2);
      expect(isWall(m, m.startX, m.startY)).toBe(false);
    }
  });

  it('is fully connected, including start, for many seeds', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const m = generateMaze(25, 25, new Rng(seed));
      const dist = bfsDistances(m, m.startX, m.startY);
      let floors = 0;
      let reached = 0;
      for (let y = 0; y < m.h; y++) {
        for (let x = 0; x < m.w; x++) {
          if (m.grid[y * m.w + x] !== WALL) {
            floors++;
            if (dist[y * m.w + x] >= 0) reached++;
          }
        }
      }
      expect(reached).toBe(floors);
      expect(floors).toBeGreaterThan(80);
    }
  });

  it('creates loops (braiding + rooms) so the player can circle a monster', () => {
    let totalLoops = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const m = generateMaze(25, 25, new Rng(seed));
      for (let y = 1; y < m.h - 1; y++) {
        for (let x = 1; x < m.w - 1; x++) {
          if (m.grid[y * m.w + x] === 0 && openNeighbours(m, x, y) >= 3) totalLoops++;
        }
      }
    }
    expect(totalLoops).toBeGreaterThan(100);
  });
});
