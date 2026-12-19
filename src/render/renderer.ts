import { angleDelta, clamp, clamp01, normAngle } from '../core/math';
import type { Grid } from '../world/maze';
import { getWorldTextures, type FloorSprites } from './textures';

export type QualityTier = 'low' | 'mid' | 'high';

const TIER_WIDTHS: Record<QualityTier, number> = { low: 300, mid: 400, high: 520 };
const LEVELS = 16;

export interface RenderEntity {
  x: number;
  y: number;
  sprite: HTMLCanvasElement;
  /** World-space height of the sprite in cells (1 = wall height). Width follows canvas aspect. */
  size: number;
  /** Height of the sprite's bottom edge above the floor, in cells. */
  base: number;
  additive?: boolean;
  alpha?: number;
}

export interface ArrowHint {
  /** World-space angle from the player toward the target. */
  angle: number;
  color: string;
}

export interface RenderScene {
  grid: Grid;
  playerX: number;
  playerY: number;
  playerAngle: number;
  fovDeg: number;
  time: number;
  entities: RenderEntity[];
  /** 0..1 strike animation progress; <= 0 when not swinging. */
  slash: number;
  arrows: ArrowHint[];
  /** 0..1 while the Relic Ward is up. */
  ward: number;
}

interface ProjectedSprite {
  e: RenderEntity;
  transformX: number;
  transformY: number;
}

/**
 * Software raycasting renderer. Draws the 3D world into a small pixel buffer
 * (walls, floor and ceiling per-pixel) and then scales it up onto the visible
 * canvas with sprites, glow layers and HUD-ish overlays.
 */
export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly low: HTMLCanvasElement;
  private lowCtx: CanvasRenderingContext2D;
  private imageData!: ImageData;
  private buf32!: Uint32Array;
  private zBuffer!: Float32Array;

  private tier: QualityTier = 'mid';
  private cssW = 1280;
  private cssH = 720;
  private dpr = 1;
  private W = 0;
  private H = 0;

  private readonly tex = getWorldTextures();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('2D canvas is not supported');
    this.ctx = ctx;
    this.low = document.createElement('canvas');
    this.lowCtx = this.low.getContext('2d')!;
  }

  /** Sprites are passed per entity every frame; kept for callers that pre-build a floor's set. */
  setSprites(_sprites: FloorSprites): void {
    /* no cached state needed */
  }

  setQuality(tier: QualityTier): void {
    if (tier === this.tier) return;
    this.tier = tier;
    this.rebuildBuffer();
  }

  get quality(): QualityTier {
    return this.tier;
  }

  /** Change display canvas backing store size; safe to call on every resize. */
  resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.dpr = Math.min(2, Math.max(0.75, dpr || 1));
    const bw = Math.max(2, Math.round(this.cssW * this.dpr));
    const bh = Math.max(2, Math.round(this.cssH * this.dpr));
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
    this.rebuildBuffer();
  }

  private rebuildBuffer(): void {
    const W = TIER_WIDTHS[this.tier];
    const aspect = this.cssW / this.cssH;
    const H = clamp(Math.round(W / aspect), 120, 480);
    if (W === this.W && H === this.H) return;
    this.W = W;
    this.H = H;
    this.low.width = W;
    this.low.height = H;
    this.lowCtx = this.low.getContext('2d')!;
    this.lowCtx.imageSmoothingEnabled = false;
    this.imageData = this.lowCtx.createImageData(W, H);
    this.buf32 = new Uint32Array(this.imageData.data.buffer);
    this.zBuffer = new Float32Array(W);
  }

  render(scene: RenderScene): void {
    if (this.W === 0 || this.H === 0) return;
    const { W, H } = this;
    const px = scene.playerX;
    const py = scene.playerY;
    const angle = scene.playerAngle;
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const planeLen = Math.tan(((scene.fovDeg * Math.PI) / 180) * 0.5);
    const planeX = -dirY * planeLen;
    const planeY = dirX * planeLen;
    const t = scene.time;
    const flick = 0.9 + 0.1 * Math.sin(t * 9.1) + 0.045 * Math.sin(t * 23.7 + 1.3);
    const grid = scene.grid;
    const gw = grid.w;
    const gh = grid.h;
    const cells = grid.grid;
    const buf = this.buf32;
    const zBuf = this.zBuffer;

    // Horizon/edge filler: very dark blue-black.
    buf.fill(0xff120a0a);

    // ---------------- Floor & ceiling (perspective floor casting) ----------------
    const halfH = H >> 1;
    const rdx0 = dirX - planeX;
    const rdy0 = dirY - planeY;
    const rdx1 = dirX + planeX;
    const rdy1 = dirY + planeY;
    const floorLevels = this.tex.floor;
    const ceilLevels = this.tex.ceil;
    for (let p = 1; p <= halfH; p++) {
      const yFloor = halfH + p;
      if (yFloor >= H) break;
      const yCeil = H - 1 - yFloor;
      const rowDist = (0.5 * H) / p;
      const stepX = (rowDist * (rdx1 - rdx0)) / W;
      const stepY = (rowDist * (rdy1 - rdy0)) / W;
      let fx = px + rowDist * rdx0;
      let fy = py + rowDist * rdy0;
      const lf = (flick / (1 + rowDist * rowDist * 0.075)) * (LEVELS - 1);
      const lvlF = clamp(lf | 0, 1, LEVELS - 1);
      const lvlC = Math.max(1, lvlF - 3);
      const fLut = floorLevels[lvlF];
      const cLut = ceilLevels[lvlC];
      const baseF = yFloor * W;
      const baseC = yCeil * W;
      for (let x = 0; x < W; x++) {
        const tx = (fx * 32) & 31;
        const ty = (fy * 32) & 31;
        const idx = (ty << 5) | tx;
        buf[baseF + x] = fLut[idx];
        if (yCeil >= 0) buf[baseC + x] = cLut[idx];
        fx += stepX;
        fy += stepY;
      }
    }

    // ---------------- Walls (DDA raycasting) ----------------
    const wallLevels = this.tex.walls;
    for (let x = 0; x < W; x++) {
      const cameraX = (2 * x) / W - 1;
      const rayDirX = dirX + planeX * cameraX;
      const rayDirY = dirY + planeY * cameraX;
      let mapX = Math.floor(px);
      let mapY = Math.floor(py);
      const deltaX = rayDirX === 0 ? 1e30 : Math.abs(1 / rayDirX);
      const deltaY = rayDirY === 0 ? 1e30 : Math.abs(1 / rayDirY);
      const stepX = rayDirX < 0 ? -1 : 1;
      const stepY = rayDirY < 0 ? -1 : 1;
      let sideDistX = rayDirX < 0 ? (px - mapX) * deltaX : (mapX + 1 - px) * deltaX;
      let sideDistY = rayDirY < 0 ? (py - mapY) * deltaY : (mapY + 1 - py) * deltaY;
      let side = 0;
      let hit = false;
      for (let guard = 0; guard < 96; guard++) {
        if (sideDistX < sideDistY) {
          sideDistX += deltaX;
          mapX += stepX;
          side = 0;
        } else {
          sideDistY += deltaY;
          mapY += stepY;
          side = 1;
        }
        if (mapX < 0 || mapY < 0 || mapX >= gw || mapY >= gh) break;
        if (cells[mapY * gw + mapX] !== 0) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        zBuf[x] = 1e9;
        continue;
      }
      let perp = side === 0 ? sideDistX - deltaX : sideDistY - deltaY;
      if (perp < 0.0001) perp = 0.0001;
      zBuf[x] = perp;

      const lineHeight = H / perp;
      const rawStart = halfH - lineHeight * 0.5;
      const drawStart = Math.max(0, Math.ceil(rawStart - 0.5));
      const drawEnd = Math.min(H - 1, Math.floor(rawStart + lineHeight - 0.5));
      if (drawStart > drawEnd) continue;

      let wallX = side === 0 ? py + perp * rayDirY : px + perp * rayDirX;
      wallX -= Math.floor(wallX);
      let texX = (wallX * 64) | 0;
      if (side === 0 && rayDirX > 0) texX = 63 - texX;
      if (side === 1 && rayDirY < 0) texX = 63 - texX;

      // Some cells get the mossy wall variant for visual variety.
      const variant = (mapX * 7 + mapY * 13) % 6 === 0 ? 1 : 0;
      let light = flick / (1 + perp * perp * 0.07);
      if (side === 1) light *= 0.72;
      const lvl = clamp((light * (LEVELS - 1)) | 0, 1, LEVELS - 1);
      const lut = wallLevels[variant][lvl];

      const texStep = 64 / lineHeight;
      let texPos = (drawStart - rawStart) * texStep;
      for (let y = drawStart; y <= drawEnd; y++) {
        const texY = (texPos | 0) & 63;
        buf[y * W + x] = lut[(texY << 6) | texX];
        texPos += texStep;
      }
    }

    this.lowCtx.putImageData(this.imageData, 0, 0);

    // ---------------- Sprites (billboards with z-buffer clipping) ----------------
    const sprCtx = this.lowCtx;
    const invDet = 1 / (planeX * dirY - dirX * planeY);
    const projected: ProjectedSprite[] = [];
    for (const e of scene.entities) {
      const sx = e.x - px;
      const sy = e.y - py;
      const transformY = invDet * (-planeY * sx + planeX * sy);
      if (transformY <= 0.12) continue;
      const transformX = invDet * (dirY * sx - dirX * sy);
      projected.push({ e, transformX, transformY });
    }
    // Glow layers first (behind solids), then solids from far to near.
    projected.sort((a, b) => {
      const aa = a.e.additive ? 1 : 0;
      const bb = b.e.additive ? 1 : 0;
      if (aa !== bb) return bb - aa;
      return b.transformY - a.transformY;
    });

    for (const ps of projected) {
      const { e, transformX, transformY } = ps;
      const spr = e.sprite;
      const pxPerUnit = H / transformY;
      const spriteH = e.size * pxPerUnit;
      const spriteW = spriteH * (spr.width / spr.height);
      const centerX = (W * 0.5) * (1 + transformX / transformY);
      const left = centerX - spriteW * 0.5;
      const top = H * 0.5 - (e.base + e.size - 0.5) * pxPerUnit;
      const bottom = H * 0.5 - (e.base - 0.5) * pxPerUnit;
      const startX = Math.max(0, Math.floor(left));
      const endX = Math.min(W - 1, Math.ceil(left + spriteW) - 1);
      if (startX > endX || bottom < 0 || top > H) continue;

      const light = flick / (1 + transformY * transformY * 0.07);
      const fog = clamp01(light * 1.4);
      const alpha = e.additive ? (e.alpha ?? 1) * (0.55 + 0.45 * fog) : clamp(0.28 + 0.72 * fog, 0.28, 1) * (e.alpha ?? 1);
      if (alpha <= 0.01) continue;

      sprCtx.globalAlpha = clamp01(alpha);
      sprCtx.globalCompositeOperation = e.additive ? 'lighter' : 'source-over';

      const drawRun = (x0: number, x1: number) => {
        let sx0 = ((x0 - left) / spriteW) * spr.width;
        let sx1 = ((x1 + 1 - left) / spriteW) * spr.width;
        sx0 = clamp(sx0, 0, spr.width);
        sx1 = clamp(sx1, 0, spr.width);
        if (sx1 - sx0 < 0.02) return;
        const destH = bottom - top;
        sprCtx.drawImage(spr, sx0, 0, sx1 - sx0, spr.height, x0, top, x1 - x0 + 1, destH);
      };

      // Both solid and additive (glow) layers respect the wall depth buffer,
      // so a relic's halo never shines through solid stone.
      let runStart = -1;
      for (let x = startX; x <= endX + 1; x++) {
        const visible = x <= endX && transformY < zBuf[x];
        if (visible) {
          if (runStart < 0) runStart = x;
        } else if (runStart >= 0) {
          drawRun(runStart, x - 1);
          runStart = -1;
        }
      }
      sprCtx.globalAlpha = 1;
      sprCtx.globalCompositeOperation = 'source-over';
    }

    // ---------------- Blit to display + overlays ----------------
    const dw = this.canvas.width;
    const dh = this.canvas.height;
    const dctx = this.ctx;
    dctx.globalAlpha = 1;
    dctx.globalCompositeOperation = 'source-over';
    dctx.imageSmoothingEnabled = false;
    dctx.drawImage(this.low, 0, 0, dw, dh);

    // Active ward: a warm thin border.
    if (scene.ward > 0) {
      dctx.save();
      dctx.strokeStyle = `rgba(255,214,110,${0.65 * scene.ward})`;
      dctx.lineWidth = Math.max(3, dh * 0.014);
      dctx.shadowColor = '#ffd36b';
      dctx.shadowBlur = dh * 0.03;
      const inset = Math.max(4, dh * 0.025);
      dctx.strokeRect(inset, inset, dw - inset * 2, dh - inset * 2);
      dctx.restore();
    }

    // Strike swing arc.
    if (scene.slash > 0) {
      const p = clamp01(scene.slash);
      const a = Math.sin(Math.min(1, p * 1.15) * Math.PI);
      const cx = dw * 0.72;
      const cy = dh * 1.04;
      const r = dh * 0.36;
      dctx.save();
      dctx.lineCap = 'round';
      dctx.shadowColor = '#8fe9ff';
      dctx.shadowBlur = dh * 0.04;
      dctx.strokeStyle = `rgba(196,246,255,${0.9 * a})`;
      dctx.lineWidth = Math.max(4, dh * 0.024);
      const start = -2.55 + p * 1.05;
      dctx.beginPath();
      dctx.arc(cx, cy, r, start, start + 1.1);
      dctx.stroke();
      dctx.strokeStyle = `rgba(120,200,255,${0.45 * a})`;
      dctx.lineWidth = Math.max(2, dh * 0.01);
      dctx.beginPath();
      dctx.arc(cx, cy, r * 0.8, start + 0.12, start + 0.92);
      dctx.stroke();
      dctx.restore();
    }

    // Resonance pulse arrows along the edges.
    if (scene.arrows.length > 0) {
      const halfFov = ((scene.fovDeg * Math.PI) / 180) * 0.5;
      const pulse = 0.72 + 0.28 * Math.sin(t * 6.5);
      for (const arrow of scene.arrows) {
        const rel = angleDelta(scene.playerAngle, arrow.angle);
        const onScreen = Math.abs(rel) <= halfFov * 0.9;
        let ax: number;
        let ay: number;
        let rot: number;
        if (onScreen) {
          ax = dw * 0.5 + (rel / halfFov) * dw * 0.42;
          ay = dh * 0.165;
          rot = normAngle(rel) * 0.85;
        } else {
          const side = rel > 0 ? 1 : -1;
          ax = dw * 0.5 + side * dw * 0.43;
          ay = dh * 0.46;
          rot = (side * Math.PI) / 2;
        }
        const s = Math.max(9, dh * 0.032) * pulse;
        dctx.save();
        dctx.translate(ax, ay);
        dctx.rotate(rot);
        dctx.globalAlpha = 0.85 * pulse;
        dctx.strokeStyle = arrow.color;
        dctx.shadowColor = arrow.color;
        dctx.shadowBlur = dh * 0.025;
        dctx.lineWidth = Math.max(2, dh * 0.009);
        dctx.lineCap = 'round';
        dctx.lineJoin = 'round';
        dctx.beginPath();
        dctx.moveTo(-s, -s * 0.55);
        dctx.lineTo(0, s * 0.45);
        dctx.lineTo(s, -s * 0.55);
        dctx.stroke();
        dctx.restore();
      }
    }
  }
}
