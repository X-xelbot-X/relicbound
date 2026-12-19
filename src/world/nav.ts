import { isWall, type Cell, type Grid } from './maze';

const DX = [1, -1, 0, 0];
const DY = [0, 0, 1, -1];

/**
 * Breadth-first search over floor cells. Returns path distances in cells
 * (-1 = unreachable). Also used for "flow field" pathing by monsters and for
 * fair relic placement / hum distance.
 */
export function bfsDistances(maze: Grid, sx: number, sy: number): Int32Array {
  const { w, h } = maze;
  const distArr = new Int32Array(w * h).fill(-1);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h || isWall(maze, sx, sy)) return distArr;
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  const start = sy * w + sx;
  distArr[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % w;
    const cy = (cur / w) | 0;
    const d = distArr[cur] + 1;
    for (let k = 0; k < 4; k++) {
      const nx = cx + DX[k];
      const ny = cy + DY[k];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (distArr[ni] !== -1 || maze.grid[ni] !== 0) continue;
      distArr[ni] = d;
      queue[tail++] = ni;
    }
  }
  return distArr;
}

/** Shortest path from `from` to `to` as a list of cells, excluding `from`, including `to`. */
export function findPath(maze: Grid, from: Cell, to: Cell): Cell[] | null {
  if (from.x === to.x && from.y === to.y) return [];
  const { w } = maze;
  const distArr = bfsDistances(maze, to.x, to.y);
  const startDist = distArr[from.y * w + from.x];
  if (startDist < 0) return null;
  const path: Cell[] = [];
  let cx = from.x;
  let cy = from.y;
  let remaining = startDist;
  let guard = remaining + 2;
  while (remaining > 0 && guard-- > 0) {
    let moved = false;
    for (let k = 0; k < 4; k++) {
      const nx = cx + DX[k];
      const ny = cy + DY[k];
      if (nx < 0 || ny < 0 || nx >= w || ny >= maze.h) continue;
      if (distArr[ny * w + nx] === remaining - 1) {
        cx = nx;
        cy = ny;
        path.push({ x: cx, y: cy });
        remaining--;
        moved = true;
        break;
      }
    }
    if (!moved) return null;
  }
  return path;
}

/** True when a straight line between two world points crosses no wall cells. */
export function hasLOS(maze: Grid, x0: number, y0: number, x1: number, y1: number): boolean {
  const { w, h, grid } = maze;
  let cx = Math.floor(x0);
  let cy = Math.floor(y0);
  const tx = Math.floor(x1);
  const ty = Math.floor(y1);
  if (cx === tx && cy === ty) return true;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  let tMaxX = dx > 0 ? (cx + 1 - x0) / dx : dx < 0 ? (x0 - cx) / -dx : Infinity;
  let tMaxY = dy > 0 ? (cy + 1 - y0) / dy : dy < 0 ? (y0 - cy) / -dy : Infinity;
  for (let i = 0; i < w + h + 4; i++) {
    if (tMaxX < tMaxY) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      cy += stepY;
      tMaxY += tDeltaY;
    }
    if (cx === tx && cy === ty) return true;
    if (cx < 0 || cy < 0 || cx >= w || cy >= h) return false;
    if (grid[cy * w + cx] !== 0) return false;
  }
  return false;
}
