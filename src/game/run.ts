import { CONFIG } from '../config';
import type { SfxName } from '../core/audio';
import { angleDelta, clamp, clamp01, dist, normAngle, TAU } from '../core/math';
import { Rng } from '../core/rng';
import type { Mods } from '../meta/upgrades';
import { generateMaze, freeCells, type Cell, type Maze } from '../world/maze';
import { bfsDistances, findPath, hasLOS } from '../world/nav';
import { moveCircle } from '../world/physics';
import {
  getFloorPlan,
  type EnemyKind,
  type EnemySpec,
  type FloorPlan,
  type GameMode,
} from './floors';
import { chooseRelicCell, resolvePlayerHit, resolveStrike, type StrikeTarget } from './rules';

export interface InputFrame {
  /** Strafe: -1 left .. 1 right. */
  moveX: number;
  /** Forward: -1 back .. 1 forward. */
  moveY: number;
  /** Yaw delta in radians for this frame (already scaled by sensitivity). */
  lookDX: number;
  attack: boolean;
  dash: boolean;
  ward: boolean;
  resonance: boolean;
}

export const EMPTY_INPUT: InputFrame = {
  moveX: 0,
  moveY: 0,
  lookDX: 0,
  attack: false,
  dash: false,
  ward: false,
  resonance: false,
};

export type RunStatus = 'playing' | 'dead' | 'victory';

export type BannerTone = 'info' | 'good' | 'bad' | 'danger';

export type RunEvent =
  | { type: 'sfx'; name: SfxName; pan?: number; vol?: number }
  | { type: 'banner'; text: string; tone: BannerTone; duration?: number }
  | { type: 'flash'; color: 'red' | 'gold' | 'cyan' | 'white' }
  | { type: 'essence'; amount: number }
  | { type: 'floorEntered'; floor: number }
  | { type: 'floorCleared'; floor: number }
  | { type: 'death' }
  | { type: 'victory' };

export type MonsterState = 'patrol' | 'chase' | 'windup' | 'charging' | 'recover' | 'stagger' | 'dead';
export type AttackType = 'swing' | 'slam' | 'charge';

export interface Monster {
  id: number;
  kind: EnemyKind;
  name: string;
  isBoss: boolean;
  spec: EnemySpec;
  hp: number;
  maxHp: number;
  radius: number;
  x: number;
  y: number;
  facing: number;
  state: MonsterState;
  stateUntil: number;
  attackType: AttackType | null;
  /** Direction locked in when the windup started. */
  attackDir: number;
  windupDur: number;
  path: Cell[] | null;
  pathIdx: number;
  repathAt: number;
  wanderCell: Cell | null;
  idleUntil: number;
  lastSeenX: number;
  lastSeenY: number;
  lastSeenAt: number;
  alerted: boolean;
  discovered: boolean;
  deathAt: number;
  hitFlashUntil: number;
  enraged: boolean;
  growlReadyAt: number;
  swingReadyAt: number;
  slamReadyAt: number;
  chargeReadyAt: number;
  chargeDirX: number;
  chargeDirY: number;
  chargeLeft: number;
}

export interface PlayerState {
  x: number;
  y: number;
  angle: number;
  hasRelic: boolean;
  dashUntil: number;
  dashDirX: number;
  dashDirY: number;
  invulnUntil: number;
  dashReadyAt: number;
  wardReadyAt: number;
  wardUntil: number;
  resonanceReadyAt: number;
  resonanceUntil: number;
  attackReadyAt: number;
  attackHitAt: number;
  attackAnimUntil: number;
  bobPhase: number;
  stepAccum: number;
  noiseAt: number;
}

export interface RelicState {
  x: number;
  y: number;
  /** True while the relic is lying somewhere in the maze. */
  active: boolean;
}

export interface PortalState {
  x: number;
  y: number;
  armedAt: number;
}

export interface RunOptions {
  mode: GameMode;
  seed: number;
  mods: Mods;
}

export interface RunSummary {
  mode: GameMode;
  floorReached: number;
  timeSec: number;
  essence: number;
  hits: number;
  kills: number;
  victory: boolean;
}

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** Radius of the monster sprite's "hit body" in cells is spec.radius; strike range adds these. */
function freshPlayer(): PlayerState {
  return {
    x: 0.5,
    y: 0.5,
    angle: 0,
    hasRelic: false,
    dashUntil: 0,
    dashDirX: 0,
    dashDirY: 0,
    invulnUntil: 0,
    dashReadyAt: 0,
    wardReadyAt: 0,
    wardUntil: 0,
    resonanceReadyAt: 0,
    resonanceUntil: 0,
    attackReadyAt: 0,
    attackHitAt: 0,
    attackAnimUntil: 0,
    bobPhase: 0,
    stepAccum: 0,
    noiseAt: 0,
  };
}

/**
 * One run of the game: simulation only (no DOM, no rendering, no audio calls).
 * Everything that happens is reported through `events`, which the app drains.
 */
export class Run {
  readonly mode: GameMode;
  readonly seed: number;
  readonly mods: Mods;

  time = 0;
  floor = 1;
  plan!: FloorPlan;
  maze!: Maze;
  floorSerial = 0;

  readonly player: PlayerState = freshPlayer();
  readonly relic: RelicState = { x: 0, y: 0, active: false };
  monsters: Monster[] = [];
  portal: PortalState | null = null;
  status: RunStatus = 'playing';

  events: RunEvent[] = [];
  runEssence = 0;
  hits = 0;
  kills = 0;

  private readonly rng: Rng;
  private freeCache: Cell[] = [];
  private humKey = -1;
  private humDist = 999;
  private humSpan: number = CONFIG.audio.humRange;
  private nextMonsterId = 1;

  constructor(opts: RunOptions) {
    this.mode = opts.mode;
    this.seed = opts.seed >>> 0;
    this.mods = opts.mods;
    this.rng = new Rng(this.seed);
    this.startFloor(1, true);
  }

  // -------------------------------------------------------------------------
  // Floor setup
  // -------------------------------------------------------------------------

  private startFloor(floor: number, initial: boolean): void {
    const t = this.time;
    this.floor = floor;
    this.plan = getFloorPlan(this.mode, floor);
    this.floorSerial++;
    this.maze = generateMaze(CONFIG.maze.width, CONFIG.maze.height, this.rng);
    this.freeCache = freeCells(this.maze);
    this.portal = null;
    this.monsters = [];
    this.events.push({ type: 'floorEntered', floor });

    const p = this.player;
    p.x = this.maze.startX + 0.5;
    p.y = this.maze.startY + 0.5;
    p.angle = this.pickFacing(this.maze.startX, this.maze.startY);
    p.hasRelic = false;
    p.dashUntil = 0;
    p.attackHitAt = 0;
    p.attackAnimUntil = 0;
    p.attackReadyAt = t;
    p.dashReadyAt = t;
    p.wardReadyAt = t;
    p.wardUntil = 0;
    p.invulnUntil = 0;
    p.resonanceReadyAt = t;
    p.resonanceUntil = t;
    p.stepAccum = 0;
    p.noiseAt = 0;

    const fromStart = bfsDistances(this.maze, this.maze.startX, this.maze.startY);
    const distAt = (arr: Int32Array, c: Cell) => arr[c.y * this.maze.w + c.x];

    // Relic far from the player.
    let relicCell = this.pickCell((c) => {
      const d = distAt(fromStart, c);
      return d >= 10 && d > 0;
    });
    if (!relicCell) {
      relicCell = this.farthestCell(fromStart);
    }
    this.relic.x = relicCell.x + 0.5;
    this.relic.y = relicCell.y + 0.5;
    this.relic.active = true;
    const fromRelic = bfsDistances(this.maze, relicCell.x, relicCell.y);

    // Boss far from start and not on top of the relic.
    const bossSpawn = this.plan.enemies.find((e) => e.isBoss) ?? this.plan.enemies[0];
    const bossCell =
      this.pickCell((c) => {
        const dp = distAt(fromStart, c);
        const dr = distAt(fromRelic, c);
        return dp >= 10 && dr >= 5 && !(c.x === relicCell!.x && c.y === relicCell!.y);
      }) ??
      this.pickCell((c) => {
        const dp = distAt(fromStart, c);
        return dp >= 8 && !(c.x === relicCell!.x && c.y === relicCell!.y);
      }) ??
      this.farthestCell(fromStart);
    this.monsters.push(this.makeMonster(bossSpawn.spec, bossSpawn.hp, bossSpawn.isBoss, bossCell));

    // Husks near the boss, away from the start and the relic.
    const fromBoss = bfsDistances(this.maze, bossCell.x, bossCell.y);
    for (const spawn of this.plan.enemies) {
      if (spawn.isBoss) continue;
      const cell =
        this.pickCell((c) => {
          const dp = distAt(fromStart, c);
          const db = distAt(fromBoss, c);
          const dr = distAt(fromRelic, c);
          const taken = this.monsters.some((m) => Math.floor(m.x) === c.x && Math.floor(m.y) === c.y);
          return !taken && dp >= 8 && db >= 2 && db <= 8 && dr >= 3;
        }) ??
        this.pickCell((c) => {
          const dp = distAt(fromStart, c);
          const taken = this.monsters.some((m) => Math.floor(m.x) === c.x && Math.floor(m.y) === c.y);
          return !taken && dp >= 7 && !(c.x === relicCell!.x && c.y === relicCell!.y);
        }) ??
        this.farthestCell(fromStart);
      this.monsters.push(this.makeMonster(spawn.spec, spawn.hp, spawn.isBoss, cell));
    }

    this.humKey = -1;
    this.updateHumDist();

    if (!initial) this.emitSfx('floorEnter');
    // Every floor announces itself, replacing any banner left over from the last one.
    this.banner(`${this.plan.title} — ${this.plan.subtitle}`, 'info', initial ? 4.2 : 3.4);
  }

  private makeMonster(spec: EnemySpec, hp: number, isBoss: boolean, cell: Cell): Monster {
    const name = isBoss ? this.plan.bossName : spec.name;
    return {
      id: this.nextMonsterId++,
      kind: spec.kind,
      name,
      isBoss,
      spec,
      hp,
      maxHp: hp,
      radius: spec.radius,
      x: cell.x + 0.5,
      y: cell.y + 0.5,
      facing: 0,
      state: 'patrol',
      stateUntil: 0,
      attackType: null,
      attackDir: 0,
      windupDur: 0,
      path: null,
      pathIdx: 0,
      repathAt: 0,
      wanderCell: null,
      idleUntil: 0,
      lastSeenX: cell.x + 0.5,
      lastSeenY: cell.y + 0.5,
      lastSeenAt: -999,
      alerted: false,
      discovered: false,
      deathAt: 0,
      hitFlashUntil: 0,
      enraged: false,
      growlReadyAt: 0,
      swingReadyAt: 0,
      slamReadyAt: 0,
      chargeReadyAt: 0,
      chargeDirX: 0,
      chargeDirY: 0,
      chargeLeft: 0,
    };
  }

  private pickFacing(cx: number, cy: number): number {
    for (const [dx, dy] of DIRS) {
      if (!this.isWallCell(cx + dx, cy + dy)) return Math.atan2(dy, dx);
    }
    return 0;
  }

  private isWallCell(x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= this.maze.w || y >= this.maze.h) return true;
    return this.maze.grid[y * this.maze.w + x] !== 0;
  }

  private pickCell(pred: (c: Cell) => boolean): Cell | null {
    const ok = this.freeCache.filter(pred);
    if (ok.length === 0) return null;
    return this.rng.pick(ok);
  }

  private farthestCell(distArr: Int32Array): Cell {
    let best: Cell = this.freeCache[0] ?? { x: 1, y: 1 };
    let bestD = -1;
    for (const c of this.freeCache) {
      const d = distArr[c.y * this.maze.w + c.x];
      if (d > bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  private cellAt(x: number, y: number): Cell {
    return { x: Math.floor(x), y: Math.floor(y) };
  }

  // -------------------------------------------------------------------------
  // Event helpers
  // -------------------------------------------------------------------------

  private banner(text: string, tone: BannerTone, duration: number = CONFIG.ui.bannerDuration): void {
    this.events.push({ type: 'banner', text, tone, duration });
  }

  private emitSfx(name: SfxName, x?: number, y?: number, maxDist = 16): void {
    if (x === undefined || y === undefined) {
      this.events.push({ type: 'sfx', name });
      return;
    }
    const dx = x - this.player.x;
    const dy = y - this.player.y;
    const d = Math.hypot(dx, dy);
    const rel = normAngle(Math.atan2(dy, dx) - this.player.angle);
    const pan = clamp(Math.sin(rel), -1, 1);
    const vol = clamp01(1.15 - d / maxDist);
    this.events.push({ type: 'sfx', name, pan, vol: Math.max(0.08, vol) });
  }

  private emitFlash(color: 'red' | 'gold' | 'cyan' | 'white'): void {
    this.events.push({ type: 'flash', color });
  }

  private gainEssence(base: number, floorScaled = false): void {
    const mult = this.mods.essenceMult * (floorScaled ? this.plan.essenceFloorMult : 1);
    const amount = Math.max(0, Math.round(base * mult));
    if (amount <= 0) return;
    this.runEssence += amount;
    this.events.push({ type: 'essence', amount });
  }

  // -------------------------------------------------------------------------
  // Main update
  // -------------------------------------------------------------------------

  update(dt: number, input: InputFrame): void {
    if (this.status !== 'playing') return;
    this.time += dt;
    const t = this.time;
    const p = this.player;

    // Look
    p.angle = normAngle(p.angle + input.lookDX);

    // Abilities
    if (input.dash && t >= p.dashReadyAt && t >= p.dashUntil) this.startDash(input, t);
    if (input.ward && this.mods.hasWard && t >= p.wardReadyAt && t >= p.wardUntil) {
      p.wardUntil = t + this.mods.wardDuration;
      p.wardReadyAt = t + this.mods.wardCooldown;
      this.emitSfx('ward');
      this.emitFlash('gold');
    }
    if (input.resonance && this.mods.hasResonance && t >= p.resonanceReadyAt) {
      p.resonanceUntil = t + this.mods.resonanceDuration;
      p.resonanceReadyAt = t + this.mods.resonanceCooldown;
      this.emitSfx('resonance');
      this.emitFlash('cyan');
    }

    // Movement
    if (t < p.dashUntil) {
      moveCircle(this.maze, p, p.dashDirX * CONFIG.dash.speed * dt, p.dashDirY * CONFIG.dash.speed * dt, CONFIG.player.radius);
      p.bobPhase += dt * 16;
    } else {
      let mx = clamp(input.moveX, -1, 1);
      let my = clamp(input.moveY, -1, 1);
      const mag = Math.hypot(mx, my);
      if (mag > 1) {
        mx /= mag;
        my /= mag;
      }
      if (mag > 0.05) {
        const cos = Math.cos(p.angle);
        const sin = Math.sin(p.angle);
        const wx = cos * my - sin * mx;
        const wy = sin * my + cos * mx;
        const speed = CONFIG.player.speed;
        // Moving backwards is slightly slower, strafing feels natural.
        const back = my < 0 ? 0.88 : 1;
        const beforeX = p.x;
        const beforeY = p.y;
        moveCircle(this.maze, p, wx * speed * back * dt, wy * speed * back * dt, CONFIG.player.radius);
        const moved = Math.hypot(p.x - beforeX, p.y - beforeY);
        p.stepAccum += moved;
        p.bobPhase += moved * 3.4;
        if (p.stepAccum > 1.05) {
          p.stepAccum = 0;
          this.emitSfx('footstep');
          this.hearNoise(p.x, p.y, 3.2);
        }
      }
    }

    // Relic pickup (automatic)
    if (this.relic.active && !p.hasRelic) {
      if (dist(p.x, p.y, this.relic.x, this.relic.y) <= CONFIG.player.pickupRadius) {
        p.hasRelic = true;
        this.relic.active = false;
        this.emitSfx('pickup');
        this.emitFlash('cyan');
        this.banner('Relic claimed — strike the guardian!', 'good', 2.6);
        this.hearNoise(p.x, p.y, 5);
        this.updateHumDist();
      }
    }

    // Held attack: swing as soon as the relic is ready.
    if (input.attack && p.hasRelic && t >= p.attackReadyAt && t >= p.dashUntil) {
      p.attackReadyAt = t + CONFIG.attack.cooldown;
      p.attackHitAt = t + CONFIG.attack.hitDelay;
      p.attackAnimUntil = t + CONFIG.attack.swingDuration;
      this.emitSfx('swing');
      this.hearNoise(p.x, p.y, 8);
    }
    if (p.attackHitAt > 0 && t >= p.attackHitAt) {
      p.attackHitAt = 0;
      this.performStrike();
      if (this.status !== 'playing') return;
    }

    // Monsters
    for (const m of this.monsters) {
      if (m.state !== 'dead') this.updateMonster(m, dt, t);
      if (this.status !== 'playing') return;
    }
    // Remove husks that finished their death fade; keep bosses for the HUD.
    this.monsters = this.monsters.filter((m) => m.state !== 'dead' || m.isBoss || t - m.deathAt < 2.4);

    // Portal
    if (this.portal && t >= this.portal.armedAt) {
      if (dist(p.x, p.y, this.portal.x, this.portal.y) <= CONFIG.portal.enterRadius) {
        this.enterPortal();
        return;
      }
    }

    // Hum distance cache
    const key = this.humKeyNow();
    if (key !== this.humKey) this.updateHumDist();
  }

  private startDash(input: InputFrame, t: number): void {
    const p = this.player;
    let my = clamp(input.moveY, -1, 1);
    let mx = clamp(input.moveX, -1, 1);
    let mag = Math.hypot(mx, my);
    if (mag < 0.15) {
      my = 1;
      mx = 0;
      mag = 1;
    }
    mx /= mag;
    my /= mag;
    const cos = Math.cos(p.angle);
    const sin = Math.sin(p.angle);
    p.dashDirX = cos * my - sin * mx;
    p.dashDirY = sin * my + cos * mx;
    p.dashUntil = t + CONFIG.dash.duration;
    p.invulnUntil = Math.max(p.invulnUntil, t + this.mods.dashIframes);
    p.dashReadyAt = t + this.mods.dashCooldown;
    p.attackHitAt = 0;
    this.emitSfx('dash');
    this.hearNoise(p.x, p.y, CONFIG.dash.noiseRadius);
  }

  // -------------------------------------------------------------------------
  // Combat: player strike
  // -------------------------------------------------------------------------

  private performStrike(): void {
    const t = this.time;
    const p = this.player;
    const origin = {
      x: p.x,
      y: p.y,
      angle: p.angle,
      range: this.mods.attackRange,
      halfAngle: this.mods.attackHalfAngle,
    };
    const targets: StrikeTarget[] = this.monsters
      .filter((m) => m.state !== 'dead')
      .map((m) => ({ id: m.id, x: m.x, y: m.y, radius: m.radius, hp: m.hp, alive: true }));
    const res = resolveStrike(origin, (lx, ly) => hasLOS(this.maze, p.x, p.y, lx, ly), targets);
    if (res.hits.length === 0) return;

    let anyKill = false;
    for (const id of res.hits) {
      const m = this.monsters.find((x) => x.id === id);
      if (!m || m.state === 'dead') continue;
      this.hits++;
      this.gainEssence(CONFIG.rewards.hit);
      m.hitFlashUntil = t + 0.16;
      m.alerted = true;
      m.lastSeenX = p.x;
      m.lastSeenY = p.y;
      m.lastSeenAt = t;
      m.wanderCell = null;
      m.idleUntil = 0;
      if (res.kills.includes(id)) {
        anyKill = true;
        this.killMonster(m);
      } else {
        m.hp -= 1;
        if (m.spec.enrageAt !== undefined && m.hp / m.maxHp <= m.spec.enrageAt) m.enraged = true;
        // Interrupt whatever the monster was doing and knock it back.
        m.state = 'stagger';
        m.stateUntil = t + CONFIG.attack.stagger;
        m.attackType = null;
        m.path = null;
        m.repathAt = 0;
        const dx = m.x - p.x;
        const dy = m.y - p.y;
        const d = Math.hypot(dx, dy) || 1;
        moveCircle(this.maze, m, (dx / d) * CONFIG.attack.knockback, (dy / d) * CONFIG.attack.knockback, m.radius);
      }
    }

    this.emitFlash('white');
    const firstHit = this.monsters.find((m) => res.hits.includes(m.id));
    if (firstHit) this.emitSfx(anyKill && res.kills.length === res.hits.length ? 'kill' : 'hit', firstHit.x, firstHit.y);

    if (res.teleport && p.hasRelic) {
      this.teleportRelic();
    }
  }

  private teleportRelic(): void {
    const p = this.player;
    const monsterCells = this.monsters.filter((m) => m.state !== 'dead').map((m) => this.cellAt(m.x, m.y));
    const cell = chooseRelicCell(this.maze, this.cellAt(p.x, p.y), monsterCells, this.rng);
    this.relic.x = cell.x + 0.5;
    this.relic.y = cell.y + 0.5;
    this.relic.active = true;
    p.hasRelic = false;
    this.humKey = -1;
    this.updateHumDist();
    this.emitSfx('teleport');
    this.emitFlash('cyan');
    this.banner('Relic fled! Listen for its hum.', 'bad', 2.8);
  }

  private killMonster(m: Monster): void {
    const t = this.time;
    m.hp = 0;
    m.state = 'dead';
    m.deathAt = t;
    m.attackType = null;
    m.path = null;
    this.kills++;
    this.gainEssence(m.isBoss ? CONFIG.rewards.bossKill : CONFIG.rewards.kill);
    if (m.isBoss) {
      this.portal = { x: m.x, y: m.y, armedAt: t + CONFIG.portal.armDelay };
      this.gainEssence(CONFIG.rewards.floor, true);
      this.events.push({ type: 'floorCleared', floor: this.floor });
      this.emitSfx('portal', m.x, m.y);
      this.emitFlash('gold');
      const last = this.mode === 'normal' && this.floor >= 3;
      this.banner(last ? 'The Vault Warden falls — enter the portal to claim the relic.' : 'Guardian slain — the portal opens.', 'good', 3.6);
    }
  }

  private enterPortal(): void {
    if (this.mode === 'normal' && this.floor >= 3) {
      this.status = 'victory';
      this.gainEssence(CONFIG.rewards.victory);
      this.events.push({ type: 'victory' });
      this.emitSfx('victory');
      return;
    }
    this.startFloor(this.floor + 1, false);
  }

  // -------------------------------------------------------------------------
  // Monsters
  // -------------------------------------------------------------------------

  /** Make noise: nearby idle monsters walk over to investigate. Path-based so walls muffle sound. */
  private hearNoise(x: number, y: number, radius: number): void {
    if (this.monsters.length === 0) return;
    const distArr = bfsDistances(this.maze, Math.floor(x), Math.floor(y));
    for (const m of this.monsters) {
      if (m.state === 'dead' || m.alerted) continue;
      if (m.state === 'windup' || m.state === 'charging' || m.state === 'stagger') continue;
      const d = distArr[Math.floor(m.y) * this.maze.w + Math.floor(m.x)];
      if (d < 0 || d > radius) continue;
      m.alerted = true;
      m.lastSeenX = x;
      m.lastSeenY = y;
      // Arriving without seeing the player will make it give up quickly.
      m.lastSeenAt = this.time - 1.6;
      m.path = null;
      m.repathAt = 0;
      m.wanderCell = null;
      m.idleUntil = 0;
      if (this.time >= m.growlReadyAt) {
        m.growlReadyAt = this.time + 2.2;
        this.emitSfx('growl', m.x, m.y, 18);
      }
    }
  }

  private updateMonster(m: Monster, dt: number, t: number): void {
    const p = this.player;
    const spec = m.spec;
    const dx = p.x - m.x;
    const dy = p.y - m.y;
    const d = Math.hypot(dx, dy);
    const sees = d <= spec.sight && hasLOS(this.maze, m.x, m.y, p.x, p.y);

    if (sees) {
      if (!m.discovered) {
        m.discovered = true;
        this.banner(`${m.name} has seen you!`, 'danger', 2.0);
      }
      m.lastSeenX = p.x;
      m.lastSeenY = p.y;
      m.lastSeenAt = t;
      if (!m.alerted) {
        m.alerted = true;
        m.wanderCell = null;
        m.idleUntil = 0;
        m.path = null;
        m.repathAt = 0;
        if (t >= m.growlReadyAt) {
          m.growlReadyAt = t + 1.8;
          this.emitSfx('growl', m.x, m.y, 18);
        }
      }
    }

    switch (m.state) {
      case 'dead':
        return;
      case 'stagger':
        if (t >= m.stateUntil) {
          m.state = 'chase';
          m.path = null;
          m.repathAt = 0;
        }
        return;
      case 'recover':
        if (t >= m.stateUntil) {
          m.state = m.alerted ? 'chase' : 'patrol';
          m.path = null;
          m.repathAt = 0;
        }
        return;
      case 'windup': {
        if (t < m.stateUntil) return;
        this.resolveWindup(m, d, t, sees);
        return;
      }
      case 'charging': {
        const ch = spec.charge;
        if (!ch) {
          m.state = 'recover';
          m.stateUntil = t + 0.4;
          return;
        }
        const step = ch.speed * dt;
        const moved = moveCircle(this.maze, m, m.chargeDirX * step, m.chargeDirY * step, m.radius);
        m.chargeLeft -= step;
        const hitD = dist(p.x, p.y, m.x, m.y);
        if (hitD < m.radius + CONFIG.player.radius + 0.3) {
          this.hitPlayer();
          if (this.status !== 'playing') return;
        }
        if (moved.hitX || moved.hitY || m.chargeLeft <= 0) {
          m.state = 'recover';
          m.stateUntil = t + 0.5;
          this.emitSfx('hit', m.x, m.y, 16);
        }
        return;
      }
      case 'patrol':
      case 'chase':
        break;
    }

    // --- Free movement & attack decisions ---
    const effSpeed = spec.speed * (1 + spec.speedPerMissingHp * (m.maxHp - m.hp)) * (m.enraged ? 1.1 : 1);
    if (m.alerted) {
      m.state = 'chase';
      m.wanderCell = null;
      m.idleUntil = 0;
      if (sees && this.tryStartAttack(m, d, t)) return;
      this.followPathTo(m, m.lastSeenX, m.lastSeenY, effSpeed, dt, t, false);
      if (m.path !== null && m.path.length === 0 && !sees) {
        // Reached the last known position without finding the player.
        m.alerted = false;
        m.path = null;
        m.idleUntil = t + 0.8;
        m.repathAt = 0;
        m.state = 'patrol';
      }
    } else {
      m.state = 'patrol';
      if (!m.wanderCell) {
        if (t >= m.idleUntil) {
          m.wanderCell = this.rng.pick(this.freeCache);
          m.repathAt = 0;
          m.path = null;
        }
        return;
      }
      this.followPathTo(m, m.wanderCell.x + 0.5, m.wanderCell.y + 0.5, effSpeed * 0.72, dt, t, true);
      if (m.path !== null && m.path.length === 0) {
        // Arrived at the waypoint: rest a moment, then pick another.
        m.wanderCell = null;
        m.idleUntil = t + this.rng.range(0.5, 1.5);
        m.path = null;
      }
    }
  }

  /**
   * Walk along a BFS path toward (tx, ty). Sets m.path = [] when standing on
   * the target cell so callers can detect arrival.
   */
  private followPathTo(m: Monster, tx: number, ty: number, speed: number, dt: number, t: number, patrol: boolean): void {
    const targetCell = this.cellAt(tx, ty);
    if (t >= m.repathAt || m.path === null) {
      const from = this.cellAt(m.x, m.y);
      if (from.x === targetCell.x && from.y === targetCell.y) {
        m.path = [];
        m.pathIdx = 0;
        m.repathAt = t + 0.25;
        return;
      }
      const path = findPath(this.maze, from, targetCell);
      m.path = path ?? [];
      m.pathIdx = 0;
      m.repathAt = t + (patrol ? 0.6 : 0.3);
      if (m.path.length === 0) return;
    }
    if (m.pathIdx >= m.path.length) {
      m.path = [];
      return;
    }
    const c = m.path[m.pathIdx];
    const wx = c.x + 0.5;
    const wy = c.y + 0.5;
    let dx = wx - m.x;
    let dy = wy - m.y;
    const d = Math.hypot(dx, dy);
    const step = speed * dt;
    if (d <= step + 0.01) {
      moveCircle(this.maze, m, dx, dy, m.radius);
      m.pathIdx++;
      m.facing = Math.atan2(dy, dx);
    } else {
      dx /= d;
      dy /= d;
      moveCircle(this.maze, m, dx * step, dy * step, m.radius);
      m.facing = Math.atan2(dy, dx);
    }
  }

  private tryStartAttack(m: Monster, d: number, t: number): boolean {
    const spec = m.spec;
    const p = this.player;
    const wm = m.enraged ? (spec.enrageWindupMult ?? 1) : 1;
    const dir = Math.atan2(p.y - m.y, p.x - m.x);

    const begin = (type: AttackType, dur: number) => {
      m.state = 'windup';
      m.attackType = type;
      m.windupDur = dur;
      m.stateUntil = t + dur;
      m.attackDir = dir;
      m.facing = dir;
      m.path = null;
    };

    if (spec.charge && t >= m.chargeReadyAt && d >= spec.charge.minDist && d <= spec.charge.maxDist) {
      const dur = spec.charge.windup * wm;
      begin('charge', dur);
      m.chargeReadyAt = t + dur + spec.charge.cooldown;
      this.emitSfx('windupCharge', m.x, m.y, 20);
      return true;
    }
    if (t >= m.swingReadyAt && d <= spec.swing.range * 0.85) {
      const dur = spec.swing.windup * wm;
      begin('swing', dur);
      m.swingReadyAt = t + dur + spec.swing.cooldown;
      this.emitSfx('windupSwing', m.x, m.y, 18);
      return true;
    }
    if (spec.slam && t >= m.slamReadyAt && d <= spec.slam.radius * 0.85) {
      const dur = spec.slam.windup * wm;
      begin('slam', dur);
      m.slamReadyAt = t + dur + spec.slam.cooldown;
      this.emitSfx('windupSlam', m.x, m.y, 20);
      return true;
    }
    return false;
  }

  private resolveWindup(m: Monster, d: number, t: number, sees: boolean): void {
    const spec = m.spec;
    const p = this.player;
    const type = m.attackType;
    m.attackType = null;

    if (type === 'charge' && spec.charge) {
      m.state = 'charging';
      m.chargeDirX = Math.cos(m.attackDir);
      m.chargeDirY = Math.sin(m.attackDir);
      m.chargeLeft = spec.charge.distance;
      this.emitSfx('charge', m.x, m.y, 20);
      return;
    }

    if (type === 'slam' && spec.slam) {
      this.emitSfx('slam', m.x, m.y, 22);
      if (d <= spec.slam.radius && hasLOS(this.maze, m.x, m.y, p.x, p.y)) {
        this.hitPlayer();
      }
    } else if (type === 'swing') {
      const toPlayer = Math.atan2(p.y - m.y, p.x - m.x);
      const inCone = Math.abs(angleDelta(m.attackDir, toPlayer)) <= 0.95;
      if (sees && inCone && d <= spec.swing.range + 0.25) {
        this.hitPlayer();
      } else {
        this.emitSfx('swing', m.x, m.y, 16);
      }
    }

    if (this.status !== 'playing') return;
    m.state = 'recover';
    m.stateUntil = t + 0.36;
  }

  private hitPlayer(): void {
    const t = this.time;
    const p = this.player;
    const outcome = resolvePlayerHit(t < p.invulnUntil, t < p.wardUntil);
    if (outcome === 'ignored') return;
    if (outcome === 'warded') {
      p.wardUntil = 0;
      p.invulnUntil = t + CONFIG.ward.breakIframes;
      this.emitSfx('wardBreak');
      this.emitFlash('gold');
      this.banner('The Ward shatters — run!', 'info', 2.2);
      return;
    }
    this.status = 'dead';
    this.events.push({ type: 'death' });
    this.emitSfx('death');
    this.emitFlash('red');
  }

  // -------------------------------------------------------------------------
  // Queries for HUD / renderer
  // -------------------------------------------------------------------------

  private humCellKey(): number {
    const pc = this.cellAt(this.player.x, this.player.y);
    const rc = this.cellAt(this.relic.x, this.relic.y);
    return (pc.y * this.maze.w + pc.x) * 100000 + (rc.y * this.maze.w + rc.x);
  }

  private humKeyNow(): number {
    return this.relic.active ? this.humCellKey() : -1;
  }

  private updateHumDist(): void {
    this.humKey = this.humKeyNow();
    if (!this.relic.active) {
      this.humDist = 999;
      this.humSpan = CONFIG.audio.humRange;
      return;
    }
    const pc = this.cellAt(this.player.x, this.player.y);
    const rc = this.cellAt(this.relic.x, this.relic.y);
    const dists = bfsDistances(this.maze, pc.x, pc.y);
    const d = dists[rc.y * this.maze.w + rc.x];
    this.humDist = d < 0 ? 999 : d;
    // The hum stays audible across the whole floor: its dynamic range spans the
    // farthest reachable cell (or the tuned range, whichever is larger).
    let far: number = CONFIG.audio.humRange;
    for (const c of this.freeCache) {
      const v = dists[c.y * this.maze.w + c.x];
      if (v > far) far = v;
    }
    this.humSpan = far;
  }

  /**
   * 0..1 closeness of the relic, with a slow "breathing" (exhale) pulse.
   * 0 when the relic is held or not yet placed. Never quite silent when lost:
   * the floor is always audible, only fainter far away.
   */
  humLevel(): number {
    if (!this.relic.active) return 0;
    const t = this.time;
    const span = Math.max(1, this.humSpan - 1);
    const closeness = clamp(1 - (this.humDist - 1) / span, 0.3, 1);
    const breath = 0.62 + 0.38 * (0.5 + 0.5 * Math.sin((t * TAU) / CONFIG.relic.pulsePeriod));
    const res = t < this.player.resonanceUntil ? 1.15 : 1;
    return clamp01(Math.pow(closeness, 1.25) * breath * res);
  }

  /** How close the relic is by path distance (cells), for HUD / debugging. */
  relicPathDistance(): number {
    return this.relic.active ? this.humDist : 0;
  }

  /** Stereo pan of the relic hum: -1 left .. 1 right. */
  humPan(): number {
    if (!this.relic.active) return 0;
    const rel = normAngle(Math.atan2(this.relic.y - this.player.y, this.relic.x - this.player.x) - this.player.angle);
    return clamp(Math.sin(rel), -1, 1);
  }

  slashProgress(): number {
    const remain = this.player.attackAnimUntil - this.time;
    if (remain <= 0) return 0;
    return clamp01(1 - remain / CONFIG.attack.swingDuration);
  }

  /** Arrows shown while the Resonance pulse is active. */
  resonanceArrows(): Array<{ angle: number; color: string }> {
    if (this.time >= this.player.resonanceUntil) return [];
    const p = this.player;
    const out: Array<{ angle: number; color: string }> = [];
    if (this.relic.active) {
      out.push({ angle: Math.atan2(this.relic.y - p.y, this.relic.x - p.x), color: '#8fefff' });
    }
    for (const m of this.monsters) {
      if (m.state === 'dead') continue;
      const d = dist(p.x, p.y, m.x, m.y);
      if (d <= CONFIG.resonance.monsterRange) {
        out.push({ angle: Math.atan2(m.y - p.y, m.x - p.x), color: '#ff6a55' });
      }
    }
    return out;
  }

  /** Progress 0..1 of a windup, or 0 when the monster is not winding up. */
  windupProgress(m: Monster): number {
    if (m.state !== 'windup' || m.windupDur <= 0) return 0;
    return clamp01(1 - (m.stateUntil - this.time) / m.windupDur);
  }

  wardActive(): boolean {
    return this.time < this.player.wardUntil;
  }

  resonanceActive(): boolean {
    return this.time < this.player.resonanceUntil;
  }

  boss(): Monster | undefined {
    return this.monsters.find((m) => m.isBoss);
  }

  aliveAdds(): number {
    return this.monsters.filter((m) => !m.isBoss && m.state !== 'dead').length;
  }

  summary(): RunSummary {
    return {
      mode: this.mode,
      floorReached: this.floor,
      timeSec: this.time,
      essence: this.runEssence,
      hits: this.hits,
      kills: this.kills,
      victory: this.status === 'victory',
    };
  }
}
