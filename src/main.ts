import './styles.css';
import { CONFIG } from './config';
import { AudioEngine } from './core/audio';
import { InputManager } from './core/input';
import { clamp, clamp01 } from './core/math';
import { randomSeed } from './core/rng';
import type { EnemyKind, GameMode, MonsterPalette } from './game/floors';
import { EMPTY_INPUT, Run, type RunSummary } from './game/run';
import { loadSave, persistSave, sanitizeSave, type SaveData, type Settings } from './meta/save';
import {
  UNLOCK_IDS,
  UNLOCK_INFO,
  UPGRADE_DEFS,
  buyUnlock,
  buyUpgrade,
  canBuyUnlock,
  canBuyUpgrade,
  currentUpgradeCost,
  getMods,
  type UnlockId,
  type UpgradeId,
} from './meta/upgrades';
import { Renderer, type QualityTier, type RenderEntity } from './render/renderer';
import { buildFloorSprites, makeHaloSprite, type FloorSprites } from './render/textures';
import { Hud } from './ui/hud';
import { TouchControls } from './ui/touch';

type Screen = 'menu' | 'howto' | 'shop' | 'records' | 'settings' | 'playing' | 'paused' | 'ended';

interface ResultInfo {
  summary: RunSummary;
  newBestTime: boolean;
  newDepth: boolean;
  firstWin: boolean;
}

const TIERS: readonly QualityTier[] = ['low', 'mid', 'high'];
const ATTRACT_SEED = 0x51ce2026;

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}`;
}

function fmtSetting(key: keyof Settings, v: number): string {
  switch (key) {
    case 'sensitivity':
    case 'touchSensitivity':
      return `${v.toFixed(2)}×`;
    case 'volume':
      return `${Math.round(v * 100)}%`;
    case 'fov':
      return `${Math.round(v)}°`;
    default:
      return `${v}`;
  }
}

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

class App {
  private save: SaveData;
  private readonly canvas: HTMLCanvasElement;
  private readonly screensEl: HTMLElement;
  private readonly hudRoot: HTMLElement;
  private readonly touchRoot: HTMLElement;
  private readonly vignetteEl: HTMLElement;
  private readonly rotateEl: HTMLDivElement;

  private readonly audio = new AudioEngine();
  private readonly renderer: Renderer;
  private readonly touch: TouchControls;
  private readonly input: InputManager;

  private screen: Screen = 'menu';
  private run: Run | null = null;
  private hud: Hud | null = null;
  private sprites: FloorSprites | null = null;
  private lastSerial = -1;
  private lastMode: GameMode = 'normal';
  private lastResult: ResultInfo | null = null;
  private endAtWall: number | null = null;

  private attract!: Run;
  private attractSprites!: FloorSprites;
  private attractT = 0;

  private inputMode: 'mouse' | 'touch';
  private muted = false;
  private resetArmed = false;
  private flashTimer = 0;
  private lastTs = 0;

  private readonly haloCache = new Map<string, HTMLCanvasElement>();

  // Adaptive quality sampling
  private baseTier: QualityTier;
  private frameAcc = 0;
  private frameCount = 0;
  private autoTimer = 0;
  private goodWindows = 0;

  constructor() {
    this.save = loadSave();

    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const fine = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;
    const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    this.inputMode = coarse || (hasTouch && !fine) ? 'touch' : 'mouse';
    this.baseTier = this.inputMode === 'touch' ? 'low' : 'mid';

    this.canvas = $<HTMLCanvasElement>('view');
    this.screensEl = $('screens');
    this.hudRoot = $('hud');
    this.touchRoot = $('touch');
    this.vignetteEl = $('vignette');

    this.renderer = new Renderer(this.canvas);
    this.applyQualitySetting();
    this.audio.setVolume(this.save.settings.volume);

    this.touch = new TouchControls(this.touchRoot);
    this.input = new InputManager(this.canvas, this.touch, {
      isTouchActive: () => this.touchActive,
      mouseSensitivity: () => this.save.settings.sensitivity,
      touchSensitivity: () => this.save.settings.touchSensitivity,
      onPause: () => this.pause(),
      onMute: () => this.toggleMute(),
      onTouchDetected: () => {
        if (this.inputMode === 'touch') return;
        this.inputMode = 'touch';
        this.onInputModeChanged();
      },
      onMouseDetected: () => {
        if (this.inputMode === 'mouse') return;
        if (this.save.settings.controls !== 'auto') return;
        this.inputMode = 'mouse';
        this.onInputModeChanged();
      },
      onPointerLockLost: () => {
        if (this.screen === 'playing' && !this.touchActive) this.pause();
      },
      onWindowBlur: () => {
        if (this.screen === 'playing') this.pause();
      },
    });

    this.rotateEl = document.createElement('div');
    this.rotateEl.id = 'rotate';
    this.rotateEl.innerHTML = `
      <div class="rotate-ico"></div>
      <div class="rotate-title">Rotate your device</div>
      <div class="rotate-sub">Relicbound is played in landscape</div>
    `;
    $('app').appendChild(this.rotateEl);

    this.attract = this.makeAttract();
    this.bindEvents();

    this.renderScreens();
    this.syncTouchChrome();
    requestAnimationFrame(this.frame);
  }

  // -------------------------------------------------------------------------
  // Input mode helpers
  // -------------------------------------------------------------------------

  private get touchActive(): boolean {
    const c = this.save.settings.controls;
    if (c === 'touch') return true;
    if (c === 'keyboard') return false;
    return this.inputMode === 'touch';
  }

  private onInputModeChanged(): void {
    if (this.touchActive) this.input.exitLock();
    this.input.releaseAll();
    this.syncTouchChrome();
  }

  /** Body class + touch pad visibility + rotate overlay. Safe to call often. */
  private syncTouchChrome(): void {
    const touch = this.touchActive;
    document.body.classList.toggle('is-touch', touch);
    const padOn = touch && this.screen === 'playing';
    if (padOn !== !this.touchRoot.classList.contains('hidden')) {
      this.touch.setVisible(padOn);
    }
    this.updateRotateOverlay();
  }

  private updateRotateOverlay(): void {
    const show = this.touchActive && this.screen === 'playing' && window.innerHeight > window.innerWidth;
    this.rotateEl.classList.toggle('show', show);
  }

  // -------------------------------------------------------------------------
  // Persistence & settings
  // -------------------------------------------------------------------------

  private persist(): void {
    persistSave(this.save);
  }

  private applyQualitySetting(): void {
    const q = this.save.settings.quality;
    this.renderer.setQuality(q === 'auto' ? this.baseTier : q);
  }

  private setSetting(key: keyof Settings, value: number | string): void {
    (this.save.settings as unknown as Record<string, number | string>)[key] = value;
    if (key === 'volume') this.audio.setVolume(this.save.settings.volume);
    if (key === 'quality') {
      this.baseTier = this.touchActive ? 'low' : 'mid';
      this.applyQualitySetting();
    }
    if (key === 'controls') {
      if (this.touchActive) this.input.exitLock();
      this.input.releaseAll();
      this.baseTier = this.touchActive ? 'low' : 'mid';
      this.applyQualitySetting();
      this.syncTouchChrome();
      if (this.screen === 'playing' && !this.touchActive) this.input.requestLock();
    }
    this.persist();
  }

  private toggleMute(): void {
    this.muted = !this.muted;
    this.audio.setMuted(this.muted);
    if (this.screen === 'settings') this.renderScreens();
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.defaultPrevented) return; // already handled by the input manager (e.g. Escape → pause)
    const target = e.target as HTMLElement | null;
    const inField = !!target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA');
    if (e.code === 'Escape' && this.screen === 'paused') {
      e.preventDefault();
      this.resume();
      return;
    }
    if (inField || e.repeat) return;
    const onButton = !!target && target.tagName === 'BUTTON';
    if (this.screen === 'ended' && e.code === 'Enter') {
      e.preventDefault();
      this.startRun(this.lastMode);
    } else if (this.screen === 'menu' && e.code === 'Enter' && !onButton) {
      e.preventDefault();
      this.startRun('normal');
    }
  };

  private bindEvents(): void {
    // Any first gesture unlocks WebAudio.
    const unlockAudio = () => this.audio.unlock();
    window.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
    window.addEventListener('keydown', unlockAudio, { capture: true, passive: true });
    window.addEventListener('keydown', this.onKeyDown);

    window.addEventListener('resize', () => this.updateRotateOverlay());
    window.addEventListener('orientationchange', () => this.updateRotateOverlay());

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.screen === 'playing') this.pause();
    });

    // No zoom, scroll, long-press menu or double-tap zoom while playing.
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    document.addEventListener('dblclick', (e) => e.preventDefault());
    document.addEventListener(
      'contextmenu',
      (e) => {
        if (this.screen === 'playing' || this.touchActive) e.preventDefault();
      },
      { capture: true },
    );
    document.addEventListener(
      'touchmove',
      (e) => {
        if (this.screen === 'playing') e.preventDefault();
      },
      { passive: false },
    );

    this.canvas.addEventListener('click', () => {
      if (this.screen === 'playing' && !this.touchActive && !this.input.isLocked) this.input.requestLock();
    });

    this.screensEl.addEventListener('click', (e) => this.onScreenClick(e));
    this.screensEl.addEventListener('input', (e) => this.onScreenInput(e));
    this.screensEl.addEventListener('change', (e) => this.onScreenChange(e));
  }

  // -------------------------------------------------------------------------
  // Screen events
  // -------------------------------------------------------------------------

  private onScreenClick(e: MouseEvent): void {
    const el = (e.target as HTMLElement | null)?.closest('[data-action]') as HTMLButtonElement | null;
    if (!el || el.disabled) return;
    const action = el.dataset.action ?? '';
    const id = el.dataset.id ?? '';

    switch (action) {
      case 'play-normal':
        this.audio.play('click');
        this.startRun('normal');
        break;
      case 'play-endless':
        if (this.save.stats.wins <= 0) {
          this.audio.play('deny');
          return;
        }
        this.audio.play('click');
        this.startRun('endless');
        break;
      case 'retry':
        this.audio.play('click');
        this.startRun(this.lastMode);
        break;
      case 'open-shop':
        this.audio.play('click');
        this.resetArmed = false;
        this.goto('shop');
        break;
      case 'open-howto':
        this.audio.play('click');
        this.goto('howto');
        break;
      case 'open-records':
        this.audio.play('click');
        this.resetArmed = false;
        this.goto('records');
        break;
      case 'open-settings':
        this.audio.play('click');
        this.goto('settings');
        break;
      case 'back':
      case 'menu':
        this.audio.play('click');
        this.goToMenu();
        break;
      case 'upgrade': {
        if (buyUpgrade(this.save, id as UpgradeId)) {
          this.audio.play('buy');
          this.persist();
          this.renderScreens();
        } else {
          this.audio.play('deny');
        }
        break;
      }
      case 'unlock': {
        if (buyUnlock(this.save, id as UnlockId)) {
          this.audio.play('buy');
          this.persist();
          this.renderScreens();
        } else {
          this.audio.play('deny');
        }
        break;
      }
      case 'toggle-mute':
        this.toggleMute();
        break;
      case 'reset-save':
        if (!this.resetArmed) {
          this.resetArmed = true;
          this.audio.play('click');
          this.renderScreens();
        } else {
          this.resetArmed = false;
          this.save = sanitizeSave({ settings: this.save.settings });
          this.persist();
          this.audio.play('teleport');
          this.renderScreens();
        }
        break;
      case 'resume':
        this.audio.play('click');
        this.resume();
        break;
      case 'abandon':
        this.audio.play('click');
        this.finishRun();
        break;
      default:
        break;
    }
  }

  private onScreenInput(e: Event): void {
    const el = e.target as HTMLInputElement | null;
    if (!el || el.tagName !== 'INPUT' || !el.dataset.setting) return;
    const key = el.dataset.setting as keyof Settings;
    const value = Number(el.value);
    if (!Number.isFinite(value)) return;
    this.setSetting(key, value);
    const out = this.screensEl.querySelector(`output[data-for="${key}"]`);
    if (out) out.textContent = fmtSetting(key, value);
  }

  private onScreenChange(e: Event): void {
    const el = e.target as HTMLSelectElement | null;
    if (!el || el.tagName !== 'SELECT' || !el.dataset.setting) return;
    const key = el.dataset.setting as keyof Settings;
    this.audio.play('click');
    this.setSetting(key, el.value);
  }

  private goto(screen: Screen): void {
    this.screen = screen;
    this.renderScreens();
  }

  private goToMenu(): void {
    this.run = null;
    this.lastResult = null;
    this.endAtWall = null;
    this.hud?.setVisible(false);
    this.hud = null;
    this.input.enabled = false;
    this.input.exitLock();
    this.touch.setVisible(false);
    this.audio.updateHum(0, 0);
    this.attract = this.makeAttract();
    this.screen = 'menu';
    this.renderScreens();
  }

  // -------------------------------------------------------------------------
  // Run lifecycle
  // -------------------------------------------------------------------------

  private requestFullscreen(): void {
    try {
      if (document.fullscreenElement) return;
      const el = document.documentElement;
      if (typeof el.requestFullscreen !== 'function') return;
      const res = el.requestFullscreen() as unknown;
      if (res && typeof (res as Promise<void>).catch === 'function') {
        (res as Promise<void>).catch(() => undefined);
      }
    } catch {
      /* fullscreen is optional */
    }
  }

  private startRun(mode: GameMode): void {
    this.audio.unlock();
    if (this.touchActive) this.requestFullscreen();

    this.run = new Run({ mode, seed: randomSeed(), mods: getMods(this.save) });
    this.lastMode = mode;
    this.save.stats.runs += 1;
    this.persist();

    this.endAtWall = null;
    this.lastSerial = -1;
    this.sprites = null;
    this.frameAcc = 0;
    this.frameCount = 0;
    this.autoTimer = 0;
    this.goodWindows = 0;

    this.hud?.setVisible(false);
    this.hud = new Hud(this.hudRoot, () => this.pause());
    this.hud.setVisible(true);

    this.screen = 'playing';
    this.input.releaseAll();
    this.input.enabled = true;
    this.syncTouchChrome();
    this.renderScreens();

    this.syncFloorAssets();
    this.drainEvents();
    this.hud.update(this.run);
    this.updateTouchVisuals();
    this.audio.updateHum(0, 0);
    if (!this.touchActive) this.input.requestLock();
    this.lastTs = performance.now();
  }

  private pause(): void {
    if (this.screen !== 'playing' || !this.run) return;
    if (this.run.status !== 'playing') return;
    this.screen = 'paused';
    this.input.enabled = false;
    this.input.releaseAll();
    this.input.exitLock();
    this.touch.setVisible(false);
    this.audio.updateHum(0, 0);
    this.renderScreens();
  }

  private resume(): void {
    if (this.screen !== 'paused' || !this.run) return;
    this.screen = 'playing';
    this.input.releaseAll();
    this.input.enabled = true;
    this.syncTouchChrome();
    this.renderScreens();
    if (!this.touchActive) this.input.requestLock();
    this.audio.unlock();
    this.lastTs = performance.now();
  }

  /** Finalise the run: bank essence, update records, show the results screen. */
  private finishRun(): void {
    const run = this.run;
    if (!run) return;
    const summary = run.summary();
    this.input.enabled = false;
    this.input.releaseAll();
    this.input.exitLock();
    this.touch.setVisible(false);
    this.audio.updateHum(0, 0);

    const save = this.save;
    const prevBest = save.stats.bestTimeSec;
    const prevDepth = save.stats.deepestEndless;
    save.essence += summary.essence;
    save.stats.totalHits += summary.hits;
    save.stats.totalKills += summary.kills;
    save.stats.totalEssence += summary.essence;

    let newBestTime = false;
    let newDepth = false;
    let firstWin = false;
    if (summary.victory) {
      save.stats.wins += 1;
      firstWin = save.stats.wins === 1;
      if (summary.mode === 'normal' && (prevBest === null || summary.timeSec < prevBest)) {
        save.stats.bestTimeSec = Math.round(summary.timeSec * 10) / 10;
        newBestTime = true;
      }
    }
    if (summary.mode === 'endless' && summary.floorReached > prevDepth) {
      save.stats.deepestEndless = summary.floorReached;
      newDepth = true;
    }
    this.persist();

    this.lastResult = { summary, newBestTime, newDepth, firstWin };
    this.endAtWall = null;
    this.screen = 'ended';
    this.renderScreens();
  }

  private makeAttract(): Run {
    const run = new Run({ mode: 'normal', seed: ATTRACT_SEED, mods: getMods(this.save) });
    run.events.length = 0;
    const palettes: Partial<Record<EnemyKind, MonsterPalette>> = {};
    for (const e of run.plan.enemies) palettes[e.kind] = e.spec.palette;
    this.attractSprites = buildFloorSprites(palettes);
    this.attractT = 0;
    return run;
  }

  // -------------------------------------------------------------------------
  // Floor assets / events / touch visuals
  // -------------------------------------------------------------------------

  private syncFloorAssets(): void {
    const run = this.run;
    if (!run || this.lastSerial === run.floorSerial) return;
    this.lastSerial = run.floorSerial;
    const palettes: Partial<Record<EnemyKind, MonsterPalette>> = {};
    for (const e of run.plan.enemies) palettes[e.kind] = e.spec.palette;
    this.sprites = buildFloorSprites(palettes);
    this.renderer.setSprites(this.sprites);
    if (this.hud) this.hud.reset();
    this.touch.reset();
  }

  private drainEvents(): void {
    const run = this.run;
    if (!run) return;
    const evs = run.events;
    run.events = [];
    for (const ev of evs) {
      switch (ev.type) {
        case 'sfx':
          this.audio.play(ev.name, { pan: ev.pan, vol: ev.vol });
          break;
        case 'banner':
          this.hud?.showBanner(ev.text, ev.tone, ev.duration);
          break;
        case 'flash':
          this.flash(ev.color);
          break;
        case 'essence':
          this.hud?.pulseEssence();
          break;
        default:
          break;
      }
    }
  }

  private flash(color: 'red' | 'gold' | 'cyan' | 'white'): void {
    const el = this.vignetteEl;
    el.classList.remove('flash-red', 'flash-gold', 'flash-cyan', 'flash-white');
    void el.offsetWidth;
    el.classList.add(`flash-${color}`);
    window.clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => el.classList.remove(`flash-${color}`), 460);
  }

  private updateTouchVisuals(): void {
    const run = this.run;
    if (!run || !this.touchActive) return;
    const p = run.player;
    this.touch.updateVisuals({
      time: run.time,
      hasRelic: p.hasRelic,
      attackReadyAt: p.attackReadyAt,
      attackCooldown: CONFIG.attack.cooldown,
      dashReadyAt: p.dashReadyAt,
      dashCooldown: run.mods.dashCooldown,
      wardUnlocked: run.mods.hasWard,
      wardActive: run.wardActive(),
      wardReadyAt: p.wardReadyAt,
      wardCooldown: run.mods.wardCooldown,
      resonanceUnlocked: run.mods.hasResonance,
      resonanceActive: run.resonanceActive(),
      resonanceReadyAt: p.resonanceReadyAt,
      resonanceCooldown: run.mods.resonanceCooldown,
      wardCost: UNLOCK_INFO.ward.cost,
      resonanceCost: UNLOCK_INFO.resonance.cost,
    });
  }

  // -------------------------------------------------------------------------
  // Adaptive quality
  // -------------------------------------------------------------------------

  private trackQuality(rawDt: number): void {
    if (this.save.settings.quality !== 'auto') return;
    if (rawDt <= 0 || rawDt > 0.5) return;
    this.frameAcc += rawDt;
    this.frameCount++;
    this.autoTimer += rawDt;
    if (this.autoTimer < 2) return;
    const avg = this.frameAcc / this.frameCount;
    this.autoTimer = 0;
    this.frameAcc = 0;
    this.frameCount = 0;
    const idx = TIERS.indexOf(this.renderer.quality);
    if (avg > 1 / 38) {
      this.goodWindows = 0;
      if (idx > 0) {
        this.renderer.setQuality(TIERS[idx - 1]);
        this.autoTimer = -1.5; // let the change settle before measuring again
      }
    } else if (avg < 1 / 56) {
      this.goodWindows++;
      if (this.goodWindows >= 3 && idx < TIERS.length - 1) {
        this.goodWindows = 0;
        this.renderer.setQuality(TIERS[idx + 1]);
        this.autoTimer = -1.5;
      }
    } else {
      this.goodWindows = 0;
    }
  }

  // -------------------------------------------------------------------------
  // Main loop
  // -------------------------------------------------------------------------

  private readonly frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    const rawDt = this.lastTs > 0 ? (now - this.lastTs) / 1000 : 0.016;
    this.lastTs = now;
    const dt = clamp(rawDt, 0.0001, 0.05);

    if (this.screen === 'playing' && this.run) {
      const run = this.run;
      const inputFrame = this.input.consumeFrame(dt);
      run.update(dt, inputFrame);
      this.syncFloorAssets();
      this.drainEvents();
      this.hud?.update(run);
      this.updateTouchVisuals();
      this.audio.updateHum(run.humLevel(), run.humPan());

      if (run.status !== 'playing') {
        if (this.endAtWall === null) {
          this.endAtWall = performance.now() + (run.status === 'dead' ? 1650 : 1350);
          this.input.enabled = false;
          this.input.releaseAll();
          this.input.exitLock();
          this.touch.setVisible(false);
          this.audio.updateHum(0, 0);
        } else if (performance.now() >= this.endAtWall) {
          this.finishRun();
        }
      } else {
        this.trackQuality(rawDt);
      }
    }

    this.renderWorld(dt);
  };

  private halo(color: string): HTMLCanvasElement {
    let c = this.haloCache.get(color);
    if (!c) {
      c = makeHaloSprite(color);
      this.haloCache.set(color, c);
    }
    return c;
  }

  private buildEntities(run: Run, sprites: FloorSprites, time: number, telegraphs: boolean): RenderEntity[] {
    const out: RenderEntity[] = [];

    // Relic: breathing halo + floating crystal.
    if (run.relic.active) {
      const breath = 0.5 + 0.5 * Math.sin((time * Math.PI * 2) / CONFIG.relic.pulsePeriod);
      const hs = 1.7 + 0.45 * breath;
      out.push({
        x: run.relic.x,
        y: run.relic.y,
        sprite: sprites.relicHalo,
        size: hs,
        base: 0.5 - hs / 2,
        additive: true,
        alpha: 0.5 + 0.32 * breath,
      });
      out.push({
        x: run.relic.x,
        y: run.relic.y,
        sprite: sprites.relic,
        size: 0.7,
        base: 0.2 + 0.05 * Math.sin(time * 2.1),
        additive: true,
        alpha: 1,
      });
    }

    // Portal left by the fallen boss.
    if (run.portal) {
      const p = run.portal;
      const ready = time >= p.armedAt;
      const appear = clamp01(1 - (p.armedAt - time) / CONFIG.portal.armDelay);
      const pulse = 0.5 + 0.5 * Math.sin(time * 4.4);
      const size = 1.5 + (ready ? 0.08 * pulse : 0.3 * appear);
      out.push({
        x: p.x,
        y: p.y,
        sprite: sprites.portal,
        size,
        base: 0.5 - size / 2,
        additive: true,
        alpha: ready ? 0.95 : 0.25 + 0.45 * appear,
      });
    }

    for (const m of run.monsters) {
      const spr = sprites.monsters[m.kind];
      if (!spr) continue;

      if (m.state === 'dead') {
        if (m.isBoss) continue; // the portal takes its place
        const age = time - m.deathAt;
        if (age >= 2.4) continue;
        const k = clamp01(age / 2.4);
        out.push({
          x: m.x,
          y: m.y,
          sprite: spr,
          size: 0.88 * (1 - 0.3 * k),
          base: -0.38 * k,
          alpha: (1 - k) * (1 - k),
        });
        continue;
      }

      const boss = m.isBoss;
      const pulse = 0.5 + 0.5 * Math.sin(time * 5.2 + m.id);

      // Aura keeps monsters readable in the dark and flares when enraged.
      const auraSize = (boss ? 2.05 : 1.35) + (m.enraged ? 0.4 * pulse : 0);
      out.push({
        x: m.x,
        y: m.y,
        sprite: this.halo(m.spec.palette.glow),
        size: auraSize,
        base: 0.42 - auraSize / 2,
        additive: true,
        alpha: m.enraged ? 0.42 + 0.28 * pulse : boss ? 0.3 : 0.2,
      });

      // Attack telegraph: an orange flare that swells through the windup.
      if (telegraphs && m.state === 'windup' && m.attackType) {
        const prog = run.windupProgress(m);
        const fast = 0.65 + 0.35 * Math.sin(time * 34);
        let ts: number;
        let alpha: number;
        if (m.attackType === 'slam' && m.spec.slam) {
          ts = m.spec.slam.radius * 2 * (0.55 + 0.45 * prog);
          alpha = (0.3 + 0.6 * prog) * (0.78 + 0.22 * fast);
        } else if (m.attackType === 'charge') {
          ts = 2.0 + 0.8 * prog;
          alpha = (0.32 + 0.55 * prog) * (0.75 + 0.25 * fast);
        } else {
          ts = 1.5 + 0.45 * prog;
          alpha = (0.28 + 0.55 * prog) * (0.75 + 0.25 * fast);
        }
        out.push({
          x: m.x,
          y: m.y,
          sprite: sprites.windupHalo,
          size: ts,
          base: 0.42 - ts / 2,
          additive: true,
          alpha,
        });
      }

      // White flash when struck.
      const flash = clamp01((m.hitFlashUntil - time) / 0.16);
      if (flash > 0) {
        const fs = boss ? 1.7 : 1.25;
        out.push({
          x: m.x,
          y: m.y,
          sprite: this.halo('#ffffff'),
          size: fs,
          base: 0.45 - fs / 2,
          additive: true,
          alpha: 0.75 * flash,
        });
      }

      const size = (boss ? 1.16 : 0.88) + 0.02 * Math.sin(time * 2.4 + m.id);
      out.push({ x: m.x, y: m.y, sprite: spr, size, base: 0 });
    }

    return out;
  }

  private renderWorld(dt: number): void {
    this.renderer.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    const fovDeg = this.save.settings.fov;

    if (this.run && this.screen !== 'menu') {
      const run = this.run;
      if (!this.sprites) return;
      const remain = run.player.wardUntil - run.time;
      const ward = run.wardActive() ? clamp01(0.35 + remain / 0.2) : 0;
      this.renderer.render({
        grid: run.maze,
        playerX: run.player.x,
        playerY: run.player.y,
        playerAngle: run.player.angle,
        fovDeg,
        time: run.time,
        entities: this.buildEntities(run, this.sprites, run.time, true),
        slash: run.slashProgress(),
        arrows: run.resonanceArrows(),
        ward,
      });
      return;
    }

    // Attract mode behind the menus: the camera sways in the first hall while
    // guardians wander in the dark.
    this.attractT += dt;
    const a = this.attract;
    let reset = a.status !== 'playing' || a.floorSerial !== 1;
    if (!reset) {
      a.update(dt, EMPTY_INPUT);
      a.events.length = 0;
      for (const m of a.monsters) {
        if (m.state !== 'dead' && Math.hypot(m.x - a.player.x, m.y - a.player.y) < 3.0) {
          reset = true;
          break;
        }
      }
    }
    if (reset) {
      this.attract = this.makeAttract();
    }
    const run = this.attract;
    const angle = run.player.angle + Math.sin(this.attractT * 0.16) * 0.95;
    this.renderer.render({
      grid: run.maze,
      playerX: run.player.x,
      playerY: run.player.y,
      playerAngle: angle,
      fovDeg,
      time: this.attractT,
      entities: this.buildEntities(run, this.attractSprites, this.attractT, false),
      slash: 0,
      arrows: [],
      ward: 0,
    });
  }

  // -------------------------------------------------------------------------
  // Screen markup
  // -------------------------------------------------------------------------

  private renderScreens(): void {
    document.body.dataset.screen = this.screen;
    let html = '';
    switch (this.screen) {
      case 'menu':
        html = this.menuHtml();
        break;
      case 'howto':
        html = this.howtoHtml();
        break;
      case 'shop':
        html = this.shopHtml();
        break;
      case 'records':
        html = this.recordsHtml();
        break;
      case 'settings':
        html = this.settingsHtml();
        break;
      case 'paused':
        html = this.pauseHtml();
        break;
      case 'ended':
        html = this.endedHtml();
        break;
      default:
        html = '';
        break;
    }
    this.screensEl.innerHTML = html;
  }

  private menuHtml(): string {
    const s = this.save;
    const wins = s.stats.wins;
    const endlessOpen = wins > 0;
    let affordable = 0;
    for (const def of UPGRADE_DEFS) if (canBuyUpgrade(s, def.id)) affordable++;
    for (const id of UNLOCK_IDS) if (canBuyUnlock(s, id)) affordable++;

    const touch = this.touchActive;
    const controlsLine = touch
      ? 'Touch · left thumb moves &amp; acts · right thumb looks'
      : 'WASD move · Mouse look · LMB strike · Space dash · Q resonance · F / RMB ward · Esc pause';

    let note: string;
    if (!endlessOpen) note = 'Clear all three floors once to unlock Endless Descent.';
    else if (s.stats.deepestEndless > 0) note = `Endless unlocked · deepest descent: depth ${s.stats.deepestEndless}`;
    else note = 'Endless Descent unlocked — how deep can you go?';

    return `
      <div class="screen screen-menu">
        <div class="screen-inner menu-inner">
          <div class="menu-head">
            <div class="menu-kicker">A first-person roguelike</div>
            <h1 class="logo">Relicbound</h1>
            <div class="tagline">The relic never stays in your hands</div>
          </div>
          <div class="wallet">◇ <b>${s.essence}</b> essence</div>
          <div class="menu-actions">
            <button class="btn btn-primary btn-big" type="button" data-action="play-normal">Enter the Vault</button>
            <button class="btn btn-big ${endlessOpen ? 'btn-gold' : 'is-locked'}" type="button" data-action="play-endless" ${
              endlessOpen ? '' : 'disabled'
            }>${endlessOpen ? 'Endless Descent' : 'Endless Descent · Locked'}</button>
            <div class="menu-row">
              <button class="btn" type="button" data-action="open-shop">Upgrades${
                affordable > 0 ? ` <span class="badge">${affordable}</span>` : ''
              }</button>
              <button class="btn" type="button" data-action="open-records">Records</button>
            </div>
            <div class="menu-row">
              <button class="btn btn-ghost" type="button" data-action="open-howto">How to Play</button>
              <button class="btn btn-ghost" type="button" data-action="open-settings">Settings</button>
            </div>
          </div>
          <div class="menu-note">${note}</div>
          <div class="menu-controls">${controlsLine}</div>
        </div>
      </div>
    `;
  }

  private howtoHtml(): string {
    const resCost = UNLOCK_INFO.resonance.cost;
    const wardCost = UNLOCK_INFO.ward.cost;
    return `
      <div class="screen screen-howto">
        <div class="screen-inner">
          <header class="screen-head">
            <div>
              <div class="kicker">Survival guide</div>
              <h2>How to Play</h2>
            </div>
          </header>
          <div class="howto-grid">
            <div class="card howto-card">
              <h3><span><span class="ico">◆</span>The relic is your only weapon</span></h3>
              <p>You cannot strike bare-handed. Walk over the relic to claim it. When it lies in the maze it hums louder the closer you are — in path distance, panned left or right — and breathes an “exhale” every few seconds.</p>
              <p>There is no map and no compass. Follow the sound and the pale glow.</p>
            </div>
            <div class="card howto-card">
              <h3><span><span class="ico">✦</span>One clean blow — or it flees</span></h3>
              <p>Strike a guardian and <strong>fail to kill it</strong>, and the relic vanishes from your hand and reappears far away, near the monsters. You must find it again.</p>
              <p>Only a <strong>killing blow</strong> keeps the relic in your hand. Chip with care.</p>
            </div>
            <div class="card howto-card">
              <h3><span><span class="ico">☠</span>One touch kills you</span></h3>
              <p>Any guardian attack kills you instantly. There is no health bar and no healing — only your feet, your Dash and your Ward.</p>
              <p>Every attack locks its direction when the orange flare starts. Watch the flare, listen for the cue, and step out or dash through.</p>
            </div>
            <div class="card howto-card">
              <h3><span><span class="ico">❖</span>The Vault: three floors</span></h3>
              <ul class="list">
                <li><strong>Floor 1 — Hollow Stalker</strong>: 3 hits. A swift claw.</li>
                <li><strong>Floor 2 — Cinder Brute</strong>: 5 hits. Swings, a ground slam and a charge; enrages at half strength.</li>
                <li><strong>Floor 3 — The Vault Warden</strong>: 6 hits, with two Husks (1 hit each). The Warden charges, slams and swings.</li>
                <li>Slaying the boss opens a portal. Husks are optional — each is worth bonus essence.</li>
                <li><strong>Endless Descent</strong> unlocks after your first victory: the three floors repeat, faster and harder, with a deeper record every time.</li>
              </ul>
            </div>
            <div class="card howto-card">
              <h3><span><span class="ico">⚡</span>Abilities</span></h3>
              <ul class="list">
                <li><strong>Strike</strong> — a short cone in front of you. Needs the relic.</li>
                <li><strong>Dash</strong> — available from the start. A burst of speed with brief invulnerability.</li>
                <li><strong>Resonance</strong> — unlock for ${resCost} essence. For a few seconds pale cyan arrows point to the relic and red arrows to nearby guardians.</li>
                <li><strong>Relic Ward</strong> — unlock for ${wardCost} essence. A very short window that shatters the next lethal blow; long cooldown.</li>
              </ul>
            </div>
            <div class="card howto-card">
              <h3><span><span class="ico">⇄</span>Controls</span></h3>
              <div class="key-row"><span>Move · strafe</span><kbd>W A S D</kbd></div>
              <div class="key-row"><span>Look</span><kbd>Mouse · ← →</kbd></div>
              <div class="key-row"><span>Strike</span><kbd>Left click</kbd></div>
              <div class="key-row"><span>Dash</span><kbd>Space</kbd></div>
              <div class="key-row"><span>Resonance</span><kbd>Q</kbd></div>
              <div class="key-row"><span>Ward</span><kbd>F · Right click</kbd></div>
              <div class="key-row"><span>Pause</span><kbd>Esc</kbd></div>
              <p><strong>Touch:</strong> your left thumb moves with a floating joystick and slides onto the arc of buttons above it to Strike, Dash, Ward or pulse Resonance. Your right thumb only looks around.</p>
              <p>Essence from hits, kills and floors is kept even if you fall. Spend it on permanent upgrades between runs.</p>
            </div>
          </div>
          <div class="screen-foot">
            <button class="btn" type="button" data-action="back">Back</button>
          </div>
        </div>
      </div>
    `;
  }

  private shopHtml(): string {
    const s = this.save;
    const unlockCards = UNLOCK_IDS.map((id) => {
      const info = UNLOCK_INFO[id];
      const owned = s.unlocks[id];
      const can = canBuyUnlock(s, id);
      const ico = id === 'resonance' ? '◈' : '⛨';
      let btn: string;
      btn = owned
        ? ''
        : `<button class="btn btn-small ${can ? 'btn-gold' : ''}" type="button" data-action="unlock" data-id="${id}" ${
            can ? '' : 'disabled'
          }>Unlock · ${info.cost}◇</button>`;
      return `
        <div class="card card-unlock">
          <h3><span><span class="ico">${ico}</span>${info.name}</span>${owned ? '<span class="tag tag-on">Active</span>' : '<span class="tag tag-gold">Ability</span>'}</h3>
          <p>${info.blurb}</p>
          <div class="card-foot">
            <span class="cost">${owned ? 'Ready in every run' : `Cost ${info.cost}◇`}</span>
            ${btn}
          </div>
        </div>
      `;
    }).join('');

    const upgradeCards = UPGRADE_DEFS.map((def) => {
      const lvl = s.upgrades[def.id] ?? 0;
      const cost = currentUpgradeCost(s, def.id);
      const can = canBuyUpgrade(s, def.id);
      const maxed = cost === null;
      let pips = '';
      for (let i = 0; i < def.maxLevel; i++) pips += `<span class="${i < lvl ? 'on' : ''}"></span>`;
      const btn = maxed
        ? '<span class="tag tag-gold">Maxed</span>'
        : `<button class="btn btn-small ${can ? 'btn-gold' : ''}" type="button" data-action="upgrade" data-id="${def.id}" ${
            can ? '' : 'disabled'
          }>${lvl === 0 ? 'Buy' : 'Upgrade'} · ${cost}◇</button>`;
      return `
        <div class="card">
          <h3><span>${def.name}</span><span class="pips" aria-label="Level ${lvl} of ${def.maxLevel}">${pips}</span></h3>
          <p>${def.blurb}</p>
          <div class="meta">${def.perLevel} · Level ${lvl} / ${def.maxLevel}</div>
          <div class="card-foot">
            <span class="cost">${maxed ? 'Fully upgraded' : `Next: ${cost}◇`}</span>
            ${btn}
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="screen screen-shop">
        <div class="screen-inner">
          <header class="screen-head">
            <div>
              <div class="kicker">The Vault</div>
              <h2>Upgrades &amp; Unlocks</h2>
            </div>
            <div class="wallet">◇ <b>${s.essence}</b> essence</div>
          </header>
          <h3 class="section-title">Abilities</h3>
          <div class="grid-cards">${unlockCards}</div>
          <h3 class="section-title">Permanent upgrades</h3>
          <div class="grid-cards">${upgradeCards}</div>
          <div class="screen-foot">
            <button class="btn" type="button" data-action="back">Back</button>
            <span class="foot-note">Essence is kept between runs. Upgrades apply to Vault and Endless runs alike.</span>
          </div>
        </div>
      </div>
    `;
  }

  private recordsHtml(): string {
    const s = this.save.stats;
    const best = s.bestTimeSec === null ? '—' : fmtTime(s.bestTimeSec);
    return `
      <div class="screen screen-records">
        <div class="screen-inner">
          <header class="screen-head">
            <div>
              <div class="kicker">Chronicle</div>
              <h2>Records</h2>
            </div>
            <div class="wallet">◇ <b>${this.save.essence}</b> essence</div>
          </header>
          <div class="stat-grid">
            <div class="stat"><span class="stat-label">Vault clears</span><span class="stat-value cyan">${s.wins}</span><span class="stat-sub">Normal victories</span></div>
            <div class="stat"><span class="stat-label">Fastest clear</span><span class="stat-value">${best}</span><span class="stat-sub">Best Vault time</span></div>
            <div class="stat"><span class="stat-label">Deepest descent</span><span class="stat-value gold">${s.deepestEndless || '—'}</span><span class="stat-sub">Endless record</span></div>
            <div class="stat"><span class="stat-label">Runs</span><span class="stat-value">${s.runs}</span><span class="stat-sub">Vault and Endless</span></div>
            <div class="stat"><span class="stat-label">Total kills</span><span class="stat-value">${s.totalKills}</span><span class="stat-sub">Guardians slain</span></div>
            <div class="stat"><span class="stat-label">Hits landed</span><span class="stat-value">${s.totalHits}</span><span class="stat-sub">Strikes that connected</span></div>
            <div class="stat"><span class="stat-label">Essence earned</span><span class="stat-value gold">${s.totalEssence}</span><span class="stat-sub">Lifetime total</span></div>
            <div class="stat"><span class="stat-label">Endless</span><span class="stat-value ${s.wins > 0 ? 'cyan' : ''}">${s.wins > 0 ? 'Unlocked' : 'Locked'}</span><span class="stat-sub">${s.wins > 0 ? 'Three-floor cycles' : 'Clear the Vault once'}</span></div>
          </div>
          <div class="screen-foot">
            <button class="btn" type="button" data-action="back">Back</button>
            <button class="btn btn-small btn-danger" type="button" data-action="reset-save">${
              this.resetArmed ? 'Tap again to erase everything' : 'Erase all progress'
            }</button>
          </div>
          <span class="foot-note">${this.resetArmed ? 'This wipes essence, upgrades, unlocks and records. Settings are kept.' : ''}</span>
        </div>
      </div>
    `;
  }

  private settingsHtml(): string {
    const st = this.save.settings;
    const slider = (key: keyof Settings, label: string, hint: string, min: number, max: number, step: number, value: number) => `
      <div class="set-row">
        <div class="set-label"><b>${label}</b><small>${hint}</small></div>
        <input class="set-slider" type="range" min="${min}" max="${max}" step="${step}" value="${value}" data-setting="${key}" aria-label="${label}" />
        <output data-for="${key}">${fmtSetting(key, value)}</output>
      </div>
    `;
    const select = (key: keyof Settings, label: string, hint: string, options: Array<[string, string]>) => `
      <div class="set-row">
        <div class="set-label"><b>${label}</b><small>${hint}</small></div>
        <div class="select-wrap">
          <select data-setting="${key}" aria-label="${label}">
            ${options.map(([v, t]) => `<option value="${v}" ${st[key] === v ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </div>
      </div>
    `;
    return `
      <div class="screen screen-settings">
        <div class="screen-inner">
          <header class="screen-head">
            <div>
              <div class="kicker">Options</div>
              <h2>Settings</h2>
            </div>
          </header>
          <div class="settings-list">
            ${slider('sensitivity', 'Mouse sensitivity', 'How far the camera turns for mouse movement.', 0.3, 3, 0.05, st.sensitivity)}
            ${slider('touchSensitivity', 'Touch sensitivity', 'Look speed of the right thumb.', 0.3, 3, 0.05, st.touchSensitivity)}
            ${slider('volume', 'Volume', 'All sound is synthesised live — effects, ambience and the relic hum.', 0, 1, 0.05, st.volume)}
            ${slider('fov', 'Field of view', 'Horizontal view angle.', 60, 95, 1, st.fov)}
            ${select('quality', 'Graphics quality', 'Lower quality uses a smaller internal resolution. Auto adapts while you play.', [
              ['auto', 'Auto (adaptive)'],
              ['low', 'Low — fastest'],
              ['mid', 'Medium'],
              ['high', 'High — sharpest'],
            ])}
            ${select('controls', 'Controls', 'Auto switches to touch as soon as you tap the screen.', [
              ['auto', 'Auto detect'],
              ['keyboard', 'Keyboard & mouse'],
              ['touch', 'Touch'],
            ])}
          </div>
          <div class="screen-foot">
            <button class="btn" type="button" data-action="back">Back</button>
            <button class="btn btn-small btn-ghost" type="button" data-action="toggle-mute">${
              this.muted ? 'Sound muted — tap to unmute' : 'Sound on — tap to mute'
            }</button>
          </div>
          <span class="foot-note">Press M during a run to mute. On touch, the left thumb moves and acts while the right thumb looks.</span>
        </div>
      </div>
    `;
  }

  private pauseHtml(): string {
    const run = this.run;
    if (!run) return '';
    const touchHint = this.touchActive
      ? 'Tap Resume to continue. Your thumbs return to the left pad and right look area.'
      : 'Click Resume to return to the maze. Your mouse will be captured again.';
    return `
      <div class="screen screen-pause">
        <div class="pause-card">
          <div class="kicker">Paused</div>
          <h2>${run.plan.title}</h2>
          <p class="pause-sub">${run.plan.subtitle}</p>
          <p class="pause-sub">${touchHint}</p>
          <div class="pause-actions">
            <button class="btn btn-primary" type="button" data-action="resume">Resume</button>
            <button class="btn btn-ghost" type="button" data-action="abandon">Abandon Run</button>
          </div>
          <p class="pause-note">Abandoning ends the run but keeps every point of essence you have gathered.</p>
        </div>
      </div>
    `;
  }

  private endedHtml(): string {
    const r = this.lastResult;
    if (!r) return '';
    const s = r.summary;
    const endless = s.mode === 'endless';
    let title: string;
    let sub: string;
    if (s.victory) {
      title = 'The Vault Is Yours';
      sub = 'The Vault Warden has fallen and the relic rests in your hand — for now.';
    } else if (endless) {
      title = 'The Descent Ends';
      sub = `The guardians claimed you at depth ${s.floorReached}. The vault remembers how far you came.`;
    } else {
      title = 'The Vault Claims You';
      sub = `One touch was enough on ${endless ? 'depth' : 'floor'} ${s.floorReached}. The relic hums on without you — for now.`;
    }
    const depthLabel = endless ? 'Depth reached' : 'Floor reached';
    const depthValue = endless ? `${s.floorReached}` : `${s.floorReached} / 3`;

    let extra = '';
    if (r.firstWin) {
      extra += '<div class="unlock-banner">Endless Descent unlocked — the floors now repeat, harder and deeper</div>';
    }
    const badges: string[] = [];
    if (r.newBestTime) badges.push('<span class="tag tag-gold">New fastest clear</span>');
    if (r.newDepth) badges.push('<span class="tag tag-gold">New endless record</span>');

    let buttons = '';
    if (r.firstWin) {
      buttons += '<button class="btn btn-gold" type="button" data-action="play-endless">Try Endless Descent</button>';
    }
    buttons += `<button class="btn btn-primary" type="button" data-action="retry">${endless ? 'Descend Again' : 'Enter the Vault Again'}</button>`;
    buttons += '<button class="btn" type="button" data-action="menu">Return to Menu</button>';

    return `
      <div class="screen screen-ended">
        <div class="ended-inner">
          <div class="kicker">${endless ? 'Endless Descent' : 'The Vault'}</div>
          <h2 class="result-title ${s.victory ? 'good' : 'bad'}">${title}</h2>
          <p class="result-sub">${sub}</p>
          <div class="result-essence">◇ +${s.essence} essence</div>
          <div class="stat-grid">
            <div class="stat"><span class="stat-label">${depthLabel}</span><span class="stat-value ${endless ? 'gold' : 'cyan'}">${depthValue}</span></div>
            <div class="stat"><span class="stat-label">Time</span><span class="stat-value">${fmtTime(s.timeSec)}</span></div>
            <div class="stat"><span class="stat-label">Kills</span><span class="stat-value">${s.kills}</span></div>
            <div class="stat"><span class="stat-label">Hits</span><span class="stat-value">${s.hits}</span></div>
          </div>
          ${badges.length > 0 ? `<div class="ended-actions">${badges.join('')}</div>` : ''}
          ${extra}
          <div class="ended-actions">${buttons}</div>
          <p class="ended-note">Your essence has been banked. Spend it on upgrades from the menu before the next run.</p>
        </div>
      </div>
    `;
  }
}

function boot(): void {
  new App();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
