import { describe, expect, it } from 'vitest';
import { bfsDistances, findPath, hasLOS } from '../src/world/nav';
import type { Grid } from '../src/world/maze';

/**
 * 7x7 test map:
 *  #######
 *  #.....#
 *  #.###.#
 *  #.#.#.#
 *  #.#...#
 *  #.....#
 *  #######
 * (1,1) to (5,1) is a straight open corridor.
 * (3,3) is a pocket reachable only via the bottom corridor:
 * (3,3)->(3,4)->(3,5)->(2,5)->(1,5)->(1,4)->(1,3)->(1,2)->(1,1) = 8 steps.
 * (1,1) to (4,4) goes around the right side: 8 steps.
 */
function testGrid(): Grid {
  const rows = [
    '#######',
    '#.....#',
    '#.###.#',
    '#.#.#.#',
    '#.#...#',
    '#.....#',
    '#######',
  ];
  const w = 7;
  const h = 7;
  const grid = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) grid[y * w + x] = rows[y][x] === '#' ? 1 : 0;
  }
  return { w, h, grid };
}

describe('bfsDistances', () => {
  it('computes shortest path lengths around walls', () => {
    const g = testGrid();
    const d = bfsDistances(g, 3, 3);
    expect(d[3 * g.w + 3]).toBe(0);
    // (4,3) is one step from (3,3), even though the straight line is short.
    expect(d[4 * g.w + 4]).toBeGreaterThanOrEqual(2);
    // Distance to (1,1) must go around the wall column: 8 steps.
    expect(d[1 * g.w + 1]).toBe(8);
  });

  it('returns -1 for unreachable cells and walls', () => {
    const g = testGrid();
    const d = bfsDistances(g, 1, 1);
    expect(d[0]).toBe(-1); // wall
    expect(d[3 * g.w + 3]).toBeGreaterThanOrEqual(0);
    const sealed: Grid = { w: 3, h: 3, grid: new Uint8Array([1, 1, 1, 1, 0, 1, 1, 1, 1]) };
    expect(bfsDistances(sealed, 1, 1)[4]).toBe(0);
    expect(bfsDistances(sealed, 0, 0)[4]).toBe(-1);
  });
});

describe('findPath', () => {
  it('returns adjacent steps from start to target, all on floor', () => {
    const g = testGrid();
    const path = findPath(g, { x: 1, y: 1 }, { x: 4, y: 4 });
    expect(path).not.toBeNull();
    const p = path!;
    expect(p.length).toBe(8);
    let px = 1;
    let py = 1;
    for (const c of p) {
      expect(Math.abs(c.x - px) + Math.abs(c.y - py)).toBe(1);
      expect(g.grid[c.y * g.w + c.x]).toBe(0);
      px = c.x;
      py = c.y;
    }
    expect(p[p.length - 1]).toEqual({ x: 4, y: 4 });
  });

  it('returns an empty path when already there', () => {
    expect(findPath(testGrid(), { x: 1, y: 1 }, { x: 1, y: 1 })).toEqual([]);
  });

  it('returns null when no path exists', () => {
    const g: Grid = { w: 5, h: 3, grid: new Uint8Array([1, 1, 1, 1, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1, 1]) };
    expect(findPath(g, { x: 1, y: 1 }, { x: 3, y: 1 })).toBeNull();
  });
});

describe('hasLOS', () => {
  it('sees along an open corridor', () => {
    const g = testGrid();
    expect(hasLOS(g, 1.5, 1.5, 5.5, 1.5)).toBe(true);
  });

  it('is blocked by walls', () => {
    const g = testGrid();
    expect(hasLOS(g, 3.5, 3.5, 3.5, 1.5)).toBe(false);
    expect(hasLOS(g, 2.5, 1.5, 4.5, 3.5)).toBe(false);
    expect(hasLOS(g, 5.5, 1.5, 1.5, 5.5)).toBe(false);
  });

  it('sees within the same cell and along an open corridor', () => {
    const g = testGrid();
    expect(hasLOS(g, 3.2, 3.2, 3.8, 3.8)).toBe(true);
    expect(hasLOS(g, 5.5, 4.5, 5.5, 2.5)).toBe(true);
    expect(hasLOS(g, 1.5, 1.5, 1.5, 5.5)).toBe(true);
  });
});
