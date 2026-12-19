import { CONFIG } from '../config';
import type { InputFrame } from '../game/run';
import type { TouchControls } from '../ui/touch';

export interface InputCallbacks {
  isTouchActive: () => boolean;
  mouseSensitivity: () => number;
  touchSensitivity: () => number;
  onPause: () => void;
  onMute: () => void;
  onTouchDetected: () => void;
  onMouseDetected: () => void;
  onPointerLockLost: () => void;
  onWindowBlur: () => void;
}

const MOUSE_LOOK_RAD_PER_PX = 0.0022;
const TOUCH_LOOK_RAD_PER_PX = 0.0052;
const PREVENT_CODES = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

function isFormTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

/**
 * Keyboard + mouse + touch aggregation. Mouse look uses Pointer Lock and is
 * only active while the canvas holds the lock; touch look comes from the right
 * half of the screen (see TouchControls).
 */
export class InputManager {
  enabled = false;

  private readonly canvas: HTMLCanvasElement;
  private readonly touch: TouchControls;
  private readonly cb: InputCallbacks;

  private keys = new Set<string>();
  private mouseLook = 0;
  private mouseAttack = false;
  private latched = { dash: false, ward: false, resonance: false };
  private locked = false;
  /** Fallback when Pointer Lock is unavailable: hold LMB and drag to look. */
  private dragLook = false;

  constructor(canvas: HTMLCanvasElement, touch: TouchControls, cb: InputCallbacks) {
    this.canvas = canvas;
    this.touch = touch;
    this.cb = cb;
    this.attach();
  }

  private attach(): void {
    window.addEventListener('keydown', (e) => {
      if (isFormTarget(e.target)) return;
      if (e.code === 'KeyM') {
        this.cb.onMute();
        return;
      }
      if (e.code === 'Escape') {
        if (this.enabled) {
          // Mark the event as handled so the app's own Escape handler (which
          // resumes from the pause screen) does not also react to the same press.
          e.preventDefault();
          this.cb.onPause();
        }
        return;
      }
      if (!this.enabled) return;
      if (PREVENT_CODES.has(e.code)) e.preventDefault();
      this.keys.add(e.code);
      if (e.repeat) return;
      if (e.code === 'Space') this.latched.dash = true;
      if (e.code === 'KeyQ') this.latched.resonance = true;
      if (e.code === 'KeyF') this.latched.ward = true;
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      const wasActive = this.enabled;
      this.releaseAll();
      if (wasActive) this.cb.onWindowBlur();
    });

    document.addEventListener('pointerlockchange', () => {
      const now = document.pointerLockElement === this.canvas;
      const was = this.locked;
      this.locked = now;
      if (!now) {
        this.mouseAttack = false;
        this.dragLook = false;
        this.mouseLook = 0;
      }
      if (was && !now && this.enabled) this.cb.onPointerLockLost();
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.enabled || this.cb.isTouchActive()) return;
      if (!this.locked && !this.dragLook) return;
      let dx = e.movementX || 0;
      // Some browsers emit huge spikes right after locking; ignore those.
      if (Math.abs(dx) > 240) dx = Math.sign(dx) * 240;
      this.mouseLook += dx * MOUSE_LOOK_RAD_PER_PX * this.cb.mouseSensitivity();
    });

    window.addEventListener('mousedown', (e) => {
      if ((e as MouseEvent & { pointerType?: string }).pointerType === 'touch') return;
      this.cb.onMouseDetected();
      if (!this.enabled || this.cb.isTouchActive()) return;
      if (!this.locked) {
        // Pointer lock is missing or was declined: holding LMB still turns the
        // camera with the drag and also swings the relic.
        if (e.button === 0) {
          this.dragLook = true;
          this.mouseAttack = true;
        }
        return;
      }
      if (e.button === 0) this.mouseAttack = true;
      if (e.button === 2) this.latched.ward = true;
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this.mouseAttack = false;
        this.dragLook = false;
      }
    });

    window.addEventListener('contextmenu', (e) => {
      if (this.enabled) e.preventDefault();
    });

    // First real touch switches hybrid devices into the touch layout.
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'touch') this.cb.onTouchDetected();
      },
      { capture: true, passive: true },
    );
  }

  get isLocked(): boolean {
    return this.locked;
  }

  get hasPointerLockSupport(): boolean {
    return typeof this.canvas.requestPointerLock === 'function';
  }

  /** Request pointer lock (must be called from a user gesture). No-op in touch mode. */
  requestLock(): void {
    if (this.cb.isTouchActive() || !this.hasPointerLockSupport) return;
    try {
      const res = this.canvas.requestPointerLock() as unknown;
      if (res && typeof (res as Promise<void>).catch === 'function') {
        (res as Promise<void>).catch(() => undefined);
      }
    } catch {
      /* the player can click the canvas to capture the mouse */
    }
  }

  exitLock(): void {
    if (document.pointerLockElement === this.canvas) {
      try {
        document.exitPointerLock();
      } catch {
        /* ignore */
      }
    }
  }

  releaseAll(): void {
    this.keys.clear();
    this.mouseAttack = false;
    this.dragLook = false;
    this.mouseLook = 0;
    this.latched = { dash: false, ward: false, resonance: false };
    this.touch.reset();
  }

  /** Build this frame's input snapshot and clear per-frame accumulators. */
  consumeFrame(dt: number): InputFrame {
    if (!this.enabled) {
      return { moveX: 0, moveY: 0, lookDX: 0, attack: false, dash: false, ward: false, resonance: false };
    }
    const touchOn = this.cb.isTouchActive();
    const t = touchOn ? this.touch.consume(dt) : null;

    let moveX = t ? t.moveX : 0;
    let moveY = t ? t.moveY : 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveY += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveY -= 1;
    if (this.keys.has('KeyD')) moveX += 1;
    if (this.keys.has('KeyA')) moveX -= 1;

    let lookDX = 0;
    if ((this.locked || this.dragLook) && !touchOn) lookDX += this.mouseLook;
    if (this.keys.has('ArrowLeft')) lookDX -= CONFIG.player.keyTurnSpeed * dt;
    if (this.keys.has('ArrowRight')) lookDX += CONFIG.player.keyTurnSpeed * dt;
    if (t) lookDX += t.lookPx * TOUCH_LOOK_RAD_PER_PX * this.cb.touchSensitivity();

    const attack = (t?.attack ?? false) || (this.mouseAttack && !touchOn);
    const dash = this.latched.dash || (t?.dash ?? false);
    const ward = this.latched.ward || (t?.ward ?? false);
    const resonance = this.latched.resonance || (t?.resonance ?? false);

    this.mouseLook = 0;
    this.latched.dash = false;
    this.latched.ward = false;
    this.latched.resonance = false;

    return { moveX, moveY, lookDX, attack, dash, ward, resonance };
  }
}
