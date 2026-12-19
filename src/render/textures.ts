import { hexToRgb } from '../core/color';
import type { EnemyKind, MonsterPalette } from '../game/floors';

/** Pixel data in little-endian ABGR, ready to be written into ImageData's Uint32 view. */
export type Texture = { w: number; h: number; data: Uint32Array };

const ABGR = (r: number, g: number, b: number, a = 255): number =>
  (((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/** 16 pre-darkened copies of a texture: levels[level][pixel], level 0 = black, 15 = full. */
export function buildLevels(tex: Texture, levelCount = 16): Uint32Array[] {
  const out: Uint32Array[] = [];
  const n = tex.data.length;
  for (let level = 0; level < levelCount; level++) {
    const f = level / (levelCount - 1);
    const arr = new Uint32Array(n);
    // Slight gamma so shadows fall off pleasantly.
    const ff = Math.pow(f, 1.15);
    for (let i = 0; i < n; i++) {
      const c = tex.data[i];
      const r = clampByte((c & 255) * ff);
      const g = clampByte(((c >>> 8) & 255) * ff);
      const b = clampByte(((c >>> 16) & 255) * ff);
      arr[i] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
    }
    out.push(arr);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Wall / floor / ceiling textures
// ---------------------------------------------------------------------------

function makeBrickTexture(variant: 0 | 1): Texture {
  const w = 64;
  const h = 64;
  const data = new Uint32Array(w * h);
  const brickH = 16;
  const brickW = 32;
  for (let y = 0; y < h; y++) {
    const row = Math.floor(y / brickH);
    const shift = (row % 2) * (brickW / 2);
    const ly = y % brickH;
    for (let x = 0; x < w; x++) {
      const sx = (x + shift) % w;
      const col = Math.floor(sx / brickW);
      const lx = sx % brickW;
      const cell = hash2(col, row, variant * 17 + 3);
      const n = hash2(x, y, 11 + variant) - 0.5;
      let r: number;
      let g: number;
      let b: number;
      if (lx < 2 || ly < 2) {
        // Mortar
        const m = 24 + n * 14;
        r = m;
        g = m;
        b = m + 8;
      } else {
        const base = 0.82 + cell * 0.34;
        r = 88 * base + n * 20;
        g = 90 * base + n * 20;
        b = 108 * base + n * 22;
        // Bevel: lit top-left, shadowed bottom-right
        if (ly === 2 || lx === 2) {
          r += 26;
          g += 26;
          b += 30;
        }
        if (ly === brickH - 1 || lx === brickW - 1) {
          r -= 28;
          g -= 28;
          b -= 30;
        }
        // Cracks on some bricks
        if (cell > 0.62) {
          const crack = (x * 3 + y * 5 + col * 7) % 23;
          if (crack === 0 || (crack === 1 && ly > 4)) {
            r *= 0.55;
            g *= 0.55;
            b *= 0.6;
          }
        }
      }
      if (variant === 1) {
        // Moss creeping down from the top of each block and in blotches.
        const blotch = hash2(x >> 2, y >> 2, 91) * 0.65 + hash2(x >> 1, y >> 1, 37) * 0.35;
        const hanging = ly < 5 ? 0.18 : 0;
        const moss = blotch + hanging;
        if (moss > 0.6) {
          const t = Math.min(1, (moss - 0.6) * 4.2);
          r = r * (1 - t) + (52 + n * 24) * t;
          g = g * (1 - t) + (116 + n * 30) * t;
          b = b * (1 - t) + (62 + n * 18) * t;
        }
      }
      data[y * w + x] = ABGR(r, g, b);
    }
  }
  return { w, h, data };
}

function makeFloorTexture(): Texture {
  const w = 32;
  const h = 32;
  const data = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const lx = x % 16;
      const ly = y % 16;
      const slab = (x >> 4) + (y >> 4) * 2;
      const n = hash2(x, y, 5) - 0.5;
      let r: number;
      let g: number;
      let b: number;
      if (lx === 0 || ly === 0) {
        r = 22 + n * 10;
        g = 22 + n * 10;
        b = 28 + n * 10;
      } else {
        const cell = hash2(slab, 3, 77);
        const base = 0.86 + cell * 0.26;
        r = 66 * base + n * 16;
        g = 62 * base + n * 16;
        b = 72 * base + n * 18;
        if (lx === 1 || ly === 1) {
          r += 16;
          g += 16;
          b += 16;
        }
        if (lx === 15 || ly === 15) {
          r -= 18;
          g -= 18;
          b -= 18;
        }
        if (hash2(x >> 1, y >> 1, 13 + slab) > 0.9) {
          r += 24;
          g += 22;
          b += 24;
        }
      }
      data[y * w + x] = ABGR(r, g, b);
    }
  }
  return { w, h, data };
}

function makeCeilTexture(): Texture {
  const w = 32;
  const h = 32;
  const data = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const lx = x % 8;
      const ly = y % 8;
      const cell = (x >> 3) + (y >> 3) * 4;
      const n = hash2(x, y, 23) - 0.5;
      let r: number;
      let g: number;
      let b: number;
      if (lx === 0 || ly === 0) {
        r = 14 + n * 8;
        g = 14 + n * 8;
        b = 22 + n * 8;
      } else {
        const base = 0.8 + hash2(cell, 9, 41) * 0.36;
        r = 42 * base + n * 12;
        g = 42 * base + n * 12;
        b = 58 * base + n * 14;
      }
      data[y * w + x] = ABGR(r, g, b);
    }
  }
  return { w, h, data };
}

export interface WorldTextures {
  walls: Uint32Array[][];
  floor: Uint32Array[];
  ceil: Uint32Array[];
}

let cachedWorld: WorldTextures | null = null;

/** Procedural block-out textures, built once and cached. */
export function getWorldTextures(): WorldTextures {
  if (cachedWorld) return cachedWorld;
  cachedWorld = {
    walls: [buildLevels(makeBrickTexture(0)), buildLevels(makeBrickTexture(1))],
    floor: buildLevels(makeFloorTexture()),
    ceil: buildLevels(makeCeilTexture()),
  };
  return cachedWorld;
}

// ---------------------------------------------------------------------------
// Sprites (drawn once onto small offscreen canvases)
// ---------------------------------------------------------------------------

function cnv(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function ellipse(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  color: string,
): void {
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  g.fill();
}

function glowEye(g: CanvasRenderingContext2D, color: string, x: number, y: number, w: number, h: number): void {
  g.save();
  g.shadowColor = color;
  g.shadowBlur = 9;
  g.fillStyle = color;
  g.fillRect(x, y, w, h);
  g.restore();
}

function makeStalker(p: MonsterPalette): HTMLCanvasElement {
  const c = cnv(64, 80);
  const g = c.getContext('2d')!;
  // Long arms and claws
  g.fillStyle = p.dark;
  g.beginPath();
  g.moveTo(21, 34);
  g.lineTo(4, 62);
  g.lineTo(10, 69);
  g.lineTo(25, 45);
  g.closePath();
  g.fill();
  g.beginPath();
  g.moveTo(43, 34);
  g.lineTo(60, 62);
  g.lineTo(54, 69);
  g.lineTo(39, 45);
  g.closePath();
  g.fill();
  g.fillStyle = p.accent;
  g.fillRect(2, 62, 3, 10);
  g.fillRect(7, 67, 3, 9);
  g.fillRect(59, 62, 3, 10);
  g.fillRect(54, 67, 3, 9);
  // Legs
  g.fillStyle = p.dark;
  g.fillRect(24, 62, 7, 16);
  g.fillRect(34, 62, 7, 16);
  ellipse(g, 27, 77, 6, 3, p.dark);
  ellipse(g, 38, 77, 6, 3, p.dark);
  // Torso
  ellipse(g, 32, 48, 15, 20, p.body);
  ellipse(g, 32, 52, 9, 13, p.dark);
  g.fillStyle = p.accent;
  g.fillRect(26, 43, 12, 2);
  g.fillRect(27, 49, 10, 2);
  g.fillRect(28, 55, 8, 2);
  // Shoulders
  ellipse(g, 20, 36, 7, 8, p.body);
  ellipse(g, 44, 36, 7, 8, p.body);
  // Hooded head
  ellipse(g, 32, 24, 11, 12, p.body);
  ellipse(g, 32, 27, 7, 7, p.dark);
  glowEye(g, p.eye, 26, 23, 5, 3);
  glowEye(g, p.eye, 33, 23, 5, 3);
  return c;
}

function makeBrute(p: MonsterPalette): HTMLCanvasElement {
  const c = cnv(64, 80);
  const g = c.getContext('2d')!;
  // Legs
  g.fillStyle = p.dark;
  g.fillRect(19, 64, 12, 14);
  g.fillRect(33, 64, 12, 14);
  ellipse(g, 23, 77, 9, 3, p.dark);
  ellipse(g, 41, 77, 9, 3, p.dark);
  // Fists
  ellipse(g, 8, 58, 9, 10, p.body);
  ellipse(g, 56, 58, 9, 10, p.body);
  ellipse(g, 8, 63, 7, 6, p.dark);
  ellipse(g, 56, 63, 7, 6, p.dark);
  // Shoulders
  ellipse(g, 12, 34, 9, 9, p.body);
  ellipse(g, 52, 34, 9, 9, p.body);
  // Body
  ellipse(g, 32, 46, 21, 22, p.body);
  ellipse(g, 32, 52, 13, 14, p.dark);
  // Glowing magma cracks
  g.save();
  g.shadowColor = p.glow;
  g.shadowBlur = 8;
  g.strokeStyle = p.accent;
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(23, 34);
  g.lineTo(30, 43);
  g.lineTo(25, 51);
  g.lineTo(33, 60);
  g.stroke();
  g.beginPath();
  g.moveTo(41, 37);
  g.lineTo(36, 46);
  g.lineTo(42, 55);
  g.stroke();
  g.restore();
  // Head
  ellipse(g, 32, 22, 9, 8, p.body);
  ellipse(g, 32, 24, 6, 5, p.dark);
  glowEye(g, p.eye, 27, 21, 4, 3);
  glowEye(g, p.eye, 33, 21, 4, 3);
  return c;
}

function makeHusk(p: MonsterPalette): HTMLCanvasElement {
  const c = cnv(64, 80);
  const g = c.getContext('2d')!;
  // Legs
  g.fillStyle = p.dark;
  g.fillRect(26, 65, 5, 12);
  g.fillRect(33, 65, 5, 12);
  // Arms
  g.beginPath();
  g.moveTo(22, 47);
  g.lineTo(9, 59);
  g.lineTo(14, 64);
  g.lineTo(25, 54);
  g.closePath();
  g.fill();
  g.beginPath();
  g.moveTo(42, 47);
  g.lineTo(55, 59);
  g.lineTo(50, 64);
  g.lineTo(39, 54);
  g.closePath();
  g.fill();
  g.fillStyle = p.accent;
  g.fillRect(7, 58, 2, 7);
  g.fillRect(12, 62, 2, 6);
  g.fillRect(50, 62, 2, 6);
  g.fillRect(55, 58, 2, 7);
  // Body
  ellipse(g, 32, 54, 12, 15, p.body);
  ellipse(g, 32, 57, 7, 9, p.dark);
  // Head
  ellipse(g, 32, 34, 10, 9, p.body);
  // Horns
  g.fillStyle = p.accent;
  g.beginPath();
  g.moveTo(24, 29);
  g.lineTo(18, 15);
  g.lineTo(28, 26);
  g.closePath();
  g.fill();
  g.beginPath();
  g.moveTo(40, 29);
  g.lineTo(46, 15);
  g.lineTo(36, 26);
  g.closePath();
  g.fill();
  glowEye(g, p.eye, 26, 33, 4, 3);
  glowEye(g, p.eye, 34, 33, 4, 3);
  return c;
}

function makeWarden(p: MonsterPalette): HTMLCanvasElement {
  const c = cnv(64, 80);
  const g = c.getContext('2d')!;
  // Cape
  g.fillStyle = p.dark;
  g.beginPath();
  g.moveTo(17, 28);
  g.lineTo(47, 28);
  g.lineTo(54, 75);
  g.lineTo(32, 67);
  g.lineTo(10, 75);
  g.closePath();
  g.fill();
  // Halberd
  g.fillStyle = p.accent;
  g.fillRect(55, 9, 3, 68);
  g.beginPath();
  g.moveTo(56.5, 0);
  g.lineTo(49, 15);
  g.lineTo(64, 15);
  g.closePath();
  g.fill();
  // Torso armor
  ellipse(g, 32, 46, 14, 19, p.body);
  ellipse(g, 32, 52, 8, 12, p.dark);
  // Pauldrons
  ellipse(g, 17, 30, 8, 7, p.body);
  ellipse(g, 47, 30, 8, 7, p.body);
  ellipse(g, 13, 26, 4, 3, p.accent);
  ellipse(g, 51, 26, 4, 3, p.accent);
  // Head + crown
  ellipse(g, 32, 19, 8, 8, p.body);
  g.fillStyle = p.accent;
  g.fillRect(25, 9, 3, 8);
  g.fillRect(30.5, 4, 3, 13);
  g.fillRect(36, 9, 3, 8);
  glowEye(g, p.eye, 27, 19, 4, 2);
  glowEye(g, p.eye, 33, 19, 4, 2);
  // Belt
  g.fillStyle = p.accent;
  g.fillRect(23, 60, 18, 3);
  // Chest core
  g.save();
  g.shadowColor = p.glow;
  g.shadowBlur = 10;
  g.fillStyle = p.glow;
  g.beginPath();
  g.moveTo(32, 39);
  g.lineTo(37, 46);
  g.lineTo(32, 53);
  g.lineTo(27, 46);
  g.closePath();
  g.fill();
  g.restore();
  return c;
}

export function makeMonsterSprite(kind: EnemyKind, p: MonsterPalette): HTMLCanvasElement {
  switch (kind) {
    case 'stalker':
      return makeStalker(p);
    case 'brute':
      return makeBrute(p);
    case 'husk':
      return makeHusk(p);
    case 'warden':
      return makeWarden(p);
  }
}

export function makeRelicSprite(): HTMLCanvasElement {
  const c = cnv(96, 96);
  const g = c.getContext('2d')!;
  const halo = g.createRadialGradient(48, 48, 2, 48, 48, 46);
  halo.addColorStop(0, 'rgba(200,252,255,0.95)');
  halo.addColorStop(0.22, 'rgba(96,224,255,0.5)');
  halo.addColorStop(0.55, 'rgba(44,128,255,0.16)');
  halo.addColorStop(1, 'rgba(20,60,160,0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, 96, 96);
  g.save();
  g.translate(48, 48);
  g.beginPath();
  g.moveTo(0, -24);
  g.lineTo(15, -4);
  g.lineTo(9, 22);
  g.lineTo(-9, 22);
  g.lineTo(-15, -4);
  g.closePath();
  const cg = g.createLinearGradient(-15, -24, 15, 22);
  cg.addColorStop(0, '#ffffff');
  cg.addColorStop(0.35, '#9ff3ff');
  cg.addColorStop(0.7, '#3fb6ff');
  cg.addColorStop(1, '#2a58c8');
  g.fillStyle = cg;
  g.fill();
  g.lineWidth = 1.5;
  g.strokeStyle = 'rgba(255,255,255,0.85)';
  g.stroke();
  g.beginPath();
  g.moveTo(0, -24);
  g.lineTo(-3, -2);
  g.lineTo(0, 22);
  g.lineTo(4, -2);
  g.lineTo(0, -24);
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(255,255,255,0.55)';
  g.stroke();
  g.restore();
  return c;
}

export function makeHaloSprite(colorHex: string): HTMLCanvasElement {
  const { r, g, b } = hexToRgb(colorHex);
  const c = cnv(64, 64);
  const g2 = c.getContext('2d')!;
  const grad = g2.createRadialGradient(32, 32, 1, 32, 32, 31);
  grad.addColorStop(0, `rgba(${r},${g},${b},0.85)`);
  grad.addColorStop(0.35, `rgba(${r},${g},${b},0.36)`);
  grad.addColorStop(0.7, `rgba(${r},${g},${b},0.1)`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  g2.fillStyle = grad;
  g2.fillRect(0, 0, 64, 64);
  return c;
}

export function makePortalSprite(): HTMLCanvasElement {
  const c = cnv(64, 96);
  const g = c.getContext('2d')!;
  const base = g.createRadialGradient(32, 52, 2, 32, 52, 46);
  base.addColorStop(0, 'rgba(190,255,235,0.85)');
  base.addColorStop(0.3, 'rgba(70,220,180,0.42)');
  base.addColorStop(0.65, 'rgba(30,120,170,0.14)');
  base.addColorStop(1, 'rgba(10,40,80,0)');
  g.fillStyle = base;
  g.fillRect(0, 0, 64, 96);
  g.save();
  g.shadowColor = '#5dffd8';
  g.shadowBlur = 10;
  g.strokeStyle = 'rgba(140,255,225,0.9)';
  g.lineWidth = 2.5;
  g.beginPath();
  g.ellipse(32, 52, 22, 38, 0, 0, Math.PI * 2);
  g.stroke();
  g.strokeStyle = 'rgba(110,205,255,0.85)';
  g.lineWidth = 2;
  g.beginPath();
  g.ellipse(32, 52, 14, 28, 0, 0, Math.PI * 2);
  g.stroke();
  g.restore();
  // Swirl arcs
  g.lineWidth = 2;
  g.strokeStyle = 'rgba(210,255,245,0.75)';
  g.beginPath();
  g.ellipse(32, 52, 8, 18, 0.5, 0.2, Math.PI * 1.25);
  g.stroke();
  g.strokeStyle = 'rgba(150,235,255,0.6)';
  g.beginPath();
  g.ellipse(32, 52, 17, 32, -0.4, Math.PI * 0.9, Math.PI * 1.8);
  g.stroke();
  // Motes
  g.fillStyle = 'rgba(215,255,245,0.9)';
  for (const [x, y, s] of [
    [20, 30, 2],
    [43, 42, 2],
    [27, 68, 2],
    [38, 24, 2],
    [31, 50, 2],
  ]) {
    g.fillRect(x, y, s, s);
  }
  return c;
}

export interface FloorSprites {
  monsters: Partial<Record<EnemyKind, HTMLCanvasElement>>;
  relic: HTMLCanvasElement;
  relicHalo: HTMLCanvasElement;
  portal: HTMLCanvasElement;
  windupHalo: HTMLCanvasElement;
}

export function buildFloorSprites(palettes: Partial<Record<EnemyKind, MonsterPalette>>): FloorSprites {
  const monsters: Partial<Record<EnemyKind, HTMLCanvasElement>> = {};
  (Object.keys(palettes) as EnemyKind[]).forEach((kind) => {
    const palette = palettes[kind];
    if (palette) monsters[kind] = makeMonsterSprite(kind, palette);
  });
  return {
    monsters,
    relic: makeRelicSprite(),
    relicHalo: makeHaloSprite('#6fdcff'),
    portal: makePortalSprite(),
    // Bright amber so attack telegraphs stand apart from every monster aura
    // (red stalker, orange brute, purple warden, teal husk).
    windupHalo: makeHaloSprite('#ffc53d'),
  };
}
