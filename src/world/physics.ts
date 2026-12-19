import type { Grid } from './maze';

/** Circle vs. grid collision. Walls are unit squares. */
export function collides(maze: Grid, x: number, y: number, radius: number): boolean {
  const minX = Math.floor(x - radius);
  const maxX = Math.floor(x + radius);
  const minY = Math.floor(y - radius);
  const maxY = Math.floor(y + radius);
  for (let cy = minY; cy <= maxY; cy++) {
    for (let cx = minX; cx <= maxX; cx++) {
      if (cx < 0 || cy < 0 || cx >= maze.w || cy >= maze.h) return true;
      if (maze.grid[cy * maze.w + cx] === 0) continue;
      const nearestX = Math.max(cx, Math.min(x, cx + 1));
      const nearestY = Math.max(cy, Math.min(y, cy + 1));
      const dx = x - nearestX;
      const dy = y - nearestY;
      if (dx * dx + dy * dy < radius * radius) return true;
    }
  }
  return false;
}

export interface MoveResult {
  hitX: boolean;
  hitY: boolean;
}

/**
 * Axis-separated circle movement with wall sliding. Mutates `pos`.
 * Long steps are split so fast dashes/charges cannot tunnel through walls.
 */
export function moveCircle(
  maze: Grid,
  pos: { x: number; y: number },
  dx: number,
  dy: number,
  radius: number,
): MoveResult {
  const result: MoveResult = { hitX: false, hitY: false };
  if (dx === 0 && dy === 0) return result;
  const maxStep = Math.max(0.05, radius * 0.9);
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / maxStep));
  const sx = dx / steps;
  const sy = dy / steps;
  for (let i = 0; i < steps; i++) {
    if (sx !== 0) {
      if (!collides(maze, pos.x + sx, pos.y, radius)) pos.x += sx;
      else result.hitX = true;
    }
    if (sy !== 0) {
      if (!collides(maze, pos.x, pos.y + sy, radius)) pos.y += sy;
      else result.hitY = true;
    }
  }
  return result;
}

/** True if a circle at (x, y) can stand there without clipping a wall. */
export function canStand(maze: Grid, x: number, y: number, radius: number): boolean {
  return !collides(maze, x, y, radius);
}
