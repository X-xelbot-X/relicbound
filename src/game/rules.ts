import { CONFIG } from '../config';
import { angleDelta } from '../core/math';
import type { Rng } from '../core/rng';
import { freeCells, type Cell, type Grid } from '../world/maze';
import { bfsDistances } from '../world/nav';

export interface StrikeOrigin {
  x: number;
  y: number;
  angle: number;
  range: number;
  halfAngle: number;
}

export interface StrikeTarget {
  id: number;
  x: number;
  y: number;
  radius: number;
  /** Remaining hit points BEFORE this strike. */
  hp: number;
  alive: boolean;
}

export interface StrikeResult {
  hits: number[];
  kills: number[];
  /**
   * The core rule: a non-lethal hit on ANY monster makes the relic vanish and
   * reappear elsewhere. Killing blows (hp reaches 0) leave it in your hand.
   */
  teleport: boolean;
}

/**
 * Resolve one relic strike. Pure — the caller applies hp changes / deaths.
 * `los(x, y)` reports whether the target point is in line of sight.
 */
export function resolveStrike(
  origin: StrikeOrigin,
  los: (x: number, y: number) => boolean,
  targets: readonly StrikeTarget[],
): StrikeResult {
  const hits: number[] = [];
  const kills: number[] = [];
  let teleport = false;
  for (const t of targets) {
    if (!t.alive) continue;
    const dx = t.x - origin.x;
    const dy = t.y - origin.y;
    const d = Math.hypot(dx, dy);
    if (d > origin.range + t.radius) continue;
    const toTarget = Math.atan2(dy, dx);
    const slack = Math.atan2(t.radius, Math.max(d, 0.001));
    if (Math.abs(angleDelta(origin.angle, toTarget)) > origin.halfAngle + slack) continue;
    if (!los(t.x, t.y)) continue;
    hits.push(t.id);
    if (t.hp <= 1) {
      kills.push(t.id);
    } else {
      // The monster survives this hit → the relic is torn away.
      teleport = true;
    }
  }
  return { hits, kills, teleport };
}

export type PlayerHitOutcome = 'ignored' | 'warded' | 'dead';

/**
 * One touch from any monster is lethal. While dash invulnerability is active
 * the hit is ignored; an active Ward absorbs one hit and shatters.
 */
export function resolvePlayerHit(invulnerable: boolean, wardActive: boolean): PlayerHitOutcome {
  if (invulnerable) return 'ignored';
  if (wardActive) return 'warded';
  return 'dead';
}

/**
 * Pick a reachable free cell for the relic to reappear in after a non-lethal
 * hit. It must be far from the player (path distance) and not next to any
 * living monster. Thresholds relax gracefully if the maze is cramped.
 */
export function chooseRelicCell(
  maze: Grid,
  playerCell: Cell,
  monsterCells: readonly Cell[],
  rng: Rng,
  minPlayerDist: number = CONFIG.relic.minPlayerPathDist,
  minMonsterDist: number = CONFIG.relic.minMonsterPathDist,
): Cell {
  const { w } = maze;
  const cells = freeCells(maze);
  const at = (arr: Int32Array, c: Cell) => arr[c.y * w + c.x];

  let fromPlayer = bfsDistances(maze, playerCell.x, playerCell.y);
  if (at(fromPlayer, playerCell) < 0) {
    // The player's cell is not walkable (should not happen in normal play, but
    // teleports and edge cases exist): anchor the search at the nearest floor cell
    // so the fallback can never hand back the player's own cell.
    let nearest: Cell | null = null;
    let nearestD = Infinity;
    for (const c of cells) {
      const d = Math.hypot(c.x - playerCell.x, c.y - playerCell.y);
      if (d < nearestD) {
        nearestD = d;
        nearest = c;
      }
    }
    if (nearest) fromPlayer = bfsDistances(maze, nearest.x, nearest.y);
  }
  const fromMonsters = monsterCells.map((m) => bfsDistances(maze, m.x, m.y));

  const gather = (minP: number, minM: number): Cell[] =>
    cells.filter((c) => {
      if (c.x === playerCell.x && c.y === playerCell.y) return false;
      const dp = at(fromPlayer, c);
      if (dp < 0 || dp < minP) return false;
      for (const dm of fromMonsters) {
        const d = at(dm, c);
        if (d >= 0 && d < minM) return false;
      }
      return true;
    });

  const attempts: Array<[number, number]> = [
    [minPlayerDist, minMonsterDist],
    [Math.max(5, minPlayerDist - 3), Math.max(3, minMonsterDist - 1)],
    [3, 2],
    [1, 0],
  ];
  for (const [p, m] of attempts) {
    const candidates = gather(p, m);
    if (candidates.length > 0) return rng.pick(candidates);
  }

  // Degenerate fallback: the reachable cell farthest from the player (never the
  // player's own cell while any other walkable cell exists).
  let best: Cell | null = null;
  let bestScore = -Infinity;
  for (const c of cells) {
    if (c.x === playerCell.x && c.y === playerCell.y) continue;
    const d = at(fromPlayer, c);
    // Reachable cells always win; among unreachable ones prefer physical distance.
    const score = d >= 0 ? d : 0.001 * Math.hypot(c.x - playerCell.x, c.y - playerCell.y);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best ?? playerCell;
}

/** Shortest path distance in cells between two cells, or -1. */
export function pathDistance(maze: Grid, from: Cell, to: Cell): number {
  return bfsDistances(maze, from.x, from.y)[to.y * maze.w + to.x];
}
