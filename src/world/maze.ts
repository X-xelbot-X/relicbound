import { CONFIG } from '../config';
import type { Rng } from '../core/rng';

export const WALL = 1;
export const FLOOR = 0;

export interface Room {
  /** Top-left cell in world grid coordinates. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Grid {
  w: number;
  h: number;
  grid: Uint8Array;
}

export interface Maze extends Grid {
  rooms: Room[];
  startX: number;
  startY: number;
}

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export function inBounds(maze: { w: number; h: number }, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < maze.w && y < maze.h;
}

export function isWall(maze: Grid, x: number, y: number): boolean {
  if (!inBounds(maze, x, y)) return true;
  return maze.grid[y * maze.w + x] === WALL;
}

export function isFloor(maze: Grid, x: number, y: number): boolean {
  return !isWall(maze, x, y);
}

export function cellIndex(x: number, y: number, w: number): number {
  return y * w + x;
}

/** Number of open orthogonal neighbours of a cell. */
export function openNeighbours(maze: Grid, x: number, y: number): number {
  let n = 0;
  for (const [dx, dy] of DIRS) {
    if (!isWall(maze, x + dx, y + dy)) n++;
  }
  return n;
}

/**
 * Procedural dungeon:
 *  1. Recursive-backtracker perfect maze on a coarse cell grid.
 *  2. A few rectangular rooms carved in to create landmarks and open fights.
 *  3. "Braiding" — a share of dead ends is opened into loops so the player can
 *     kite the guardian around a ring instead of being cornered.
 *
 * The generator only ever turns walls into floor, so the whole floor stays
 * connected. Width and height must be odd and >= 7.
 */
export function generateMaze(w: number, h: number, rng: Rng, braid: number = CONFIG.maze.braid): Maze {
  if (w % 2 === 0 || h % 2 === 0 || w < 7 || h < 7) {
    throw new Error('Maze dimensions must be odd and at least 7x7');
  }
  const grid = new Uint8Array(w * h).fill(WALL);
  const cw = (w - 1) >> 1; // number of maze cells horizontally
  const ch = (h - 1) >> 1;
  const carve = (x: number, y: number) => {
    if (inBounds({ w, h }, x, y)) grid[y * w + x] = FLOOR;
  };

  // --- 1. Perfect maze (iterative recursive backtracker) ---
  const visited = new Uint8Array(cw * ch);
  const stackX: number[] = [];
  const stackY: number[] = [];
  let cx = 0;
  let cy = 0;
  visited[0] = 1;
  carve(1, 1);
  let remaining = cw * ch - 1;
  while (remaining > 0) {
    const options: Array<[number, number]> = [];
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx >= 0 && ny >= 0 && nx < cw && ny < ch && !visited[ny * cw + nx]) {
        options.push([nx, ny]);
      }
    }
    if (options.length === 0) {
      cx = stackX.pop() ?? 0;
      cy = stackY.pop() ?? 0;
      continue;
    }
    const [nx, ny] = rng.pick(options);
    // Carve the wall between the current and the next cell.
    carve(2 * cx + 1 + (nx - cx), 2 * cy + 1 + (ny - cy));
    carve(2 * nx + 1, 2 * ny + 1);
    visited[ny * cw + nx] = 1;
    remaining--;
    stackX.push(cx);
    stackY.push(cy);
    cx = nx;
    cy = ny;
  }

  // --- 2. Rooms ---
  const rooms: Room[] = [];
  const roomShapes: ReadonlyArray<readonly [number, number]> = [
    [3, 3],
    [3, 3],
    [3, 4],
    [4, 3],
  ];
  const targetRooms = Math.min(6, Math.max(2, Math.round((cw * ch) / 26)));
  for (let attempt = 0; attempt < 80 && rooms.length < targetRooms; attempt++) {
    const [rw, rh] = rng.pick(roomShapes);
    if (rw > cw - 1 || rh > ch - 1) continue;
    const rx = rng.int(cw - rw); // coarse cell index of room top-left
    const ry = rng.int(ch - rh);
    // World rectangle covering coarse cells rx..rx+rw-1, ry..ry+rh-1.
    const wx = 2 * rx + 1;
    const wy = 2 * ry + 1;
    const ww = 2 * (rw - 1) + 1;
    const wh = 2 * (rh - 1) + 1;
    const overlaps = rooms.some(
      (r) => wx < r.x + r.w + 2 && wx + ww + 2 > r.x && wy < r.y + r.h + 2 && wy + wh + 2 > r.y,
    );
    if (overlaps) continue;
    for (let y = wy; y < wy + wh; y++) {
      for (let x = wx; x < wx + ww; x++) carve(x, y);
    }
    rooms.push({ x: wx, y: wy, w: ww, h: wh });
  }

  // --- 3. Braid dead ends into loops ---
  const probe: Grid = { w, h, grid };
  const deadEnds: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (grid[y * w + x] === FLOOR && openNeighbours(probe, x, y) === 1) {
        deadEnds.push(y * w + x);
      }
    }
  }
  rng.shuffle(deadEnds);
  for (const idx of deadEnds) {
    const x = idx % w;
    const y = (idx / w) | 0;
    if (openNeighbours(probe, x, y) !== 1) continue;
    if (!rng.chance(braid)) continue;
    const closed: Array<[number, number]> = [];
    for (const [dx, dy] of DIRS) {
      const wx = x + dx;
      const wy = y + dy;
      const bx = x + dx * 2;
      const by = y + dy * 2;
      if (inBounds(probe, bx, by) && grid[wy * w + wx] === WALL && grid[by * w + bx] === FLOOR) {
        closed.push([wx, wy]);
      }
    }
    if (closed.length > 0) {
      const [ox, oy] = rng.pick(closed);
      grid[oy * w + ox] = FLOOR;
    }
  }

  // --- 4. Pick a start cell (prefer a regular corridor cell with exactly 2 exits) ---
  const candidates: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (grid[y * w + x] === FLOOR && openNeighbours(probe, x, y) === 2) {
        candidates.push(y * w + x);
      }
    }
  }
  let startIdx = w + 1;
  if (candidates.length > 0) {
    startIdx = rng.pick(candidates);
  } else {
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === FLOOR) {
        startIdx = i;
        break;
      }
    }
  }

  return {
    w,
    h,
    grid,
    rooms,
    startX: startIdx % w,
    startY: (startIdx / w) | 0,
  };
}

export interface Cell {
  x: number;
  y: number;
}

export function freeCells(maze: Grid): Cell[] {
  const out: Cell[] = [];
  for (let y = 1; y < maze.h - 1; y++) {
    for (let x = 1; x < maze.w - 1; x++) {
      if (maze.grid[y * maze.w + x] === FLOOR) out.push({ x, y });
    }
  }
  return out;
}
