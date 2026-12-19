export type TouchAction = 'attack' | 'dash' | 'ward' | 'resonance';

export interface TouchSnapshot {
  /** Strafe -1..1 */
  moveX: number;
  /** Forward -1..1 */
  moveY: number;
  /** Horizontal look drag in pixels this frame (to be scaled by sensitivity). */
  lookPx: number;
  attack: boolean;
  dash: boolean;
  ward: boolean;
  resonance: boolean;
}

export interface TouchButtonModel {
  time: number;
  hasRelic: boolean;
  attackReadyAt: number;
  attackCooldown: number;
  dashReadyAt: number;
  dashCooldown: number;
  wardUnlocked: boolean;
  wardActive: boolean;
  wardReadyAt: number;
  wardCooldown: number;
  resonanceUnlocked: boolean;
  resonanceActive: boolean;
  resonanceReadyAt: number;
  resonanceCooldown: number;
  wardCost: number;
  resonanceCost: number;
}

type Role =
  | { kind: 'stick'; id: number; originX: number; originY: number; vx: number; vy: number }
  | { kind: 'look'; id: number; lastX: number; lastY: number }
  | { kind: 'action'; id: number; action: TouchAction };

const STICK_RADIUS = 56;
const BUTTON_PAD = 10;
/** How long movement continues after the thumb slides off the stick onto a button. */
const GRACE_SECONDS = 0.28;

/**
 * Touch layout: the LEFT thumb moves and performs every action (joystick plus
 * an arc of action buttons above it); the RIGHT thumb only looks around.
 * All pointers are handled by one element so a thumb can slide seamlessly
 * from the joystick onto a button.
 */
export class TouchControls {
  private readonly root: HTMLElement;
  private readonly stickEl: HTMLElement;
  private readonly knobEl: HTMLElement;
  private readonly buttons: Record<TouchAction, HTMLElement>;
  private readonly roles: Role[] = [];

  private stickRole: Extract<Role, { kind: 'stick' }> | null = null;
  private stickVX = 0;
  private stickVY = 0;
  private graceVX = 0;
  private graceVY = 0;
  private grace = 0;

  private lookPx = 0;
  private held = new Set<TouchAction>();
  private latched = { dash: false, ward: false, resonance: false };
  private lastButtonState: Partial<Record<TouchAction, string>> = {};

  constructor(root: HTMLElement) {
    this.root = root;
    root.innerHTML = `
      <div class="t-stick-hint" aria-hidden="true"><span></span></div>
      <div class="t-stick" aria-hidden="true"><div class="t-knob"></div></div>
      <div class="t-side-tag t-side-left" aria-hidden="true">MOVE · ACT</div>
      <div class="t-side-tag t-side-right" aria-hidden="true">LOOK</div>
      <div class="tbtn tbtn-attack" data-action="attack">
        <span class="tbtn-icon">◆</span>
        <span class="tbtn-label">STRIKE</span>
        <span class="tbtn-cd"></span>
      </div>
      <div class="tbtn tbtn-dash" data-action="dash">
        <span class="tbtn-icon">»</span>
        <span class="tbtn-label">DASH</span>
        <span class="tbtn-cd"></span>
      </div>
      <div class="tbtn tbtn-ward" data-action="ward">
        <span class="tbtn-icon">⛨</span>
        <span class="tbtn-label">WARD</span>
        <span class="tbtn-cd"></span>
        <span class="tbtn-lock"></span>
      </div>
      <div class="tbtn tbtn-resonance" data-action="resonance">
        <span class="tbtn-icon">◈</span>
        <span class="tbtn-label">PULSE</span>
        <span class="tbtn-cd"></span>
        <span class="tbtn-lock"></span>
      </div>
    `;
    this.stickEl = root.querySelector('.t-stick') as HTMLElement;
    this.knobEl = root.querySelector('.t-knob') as HTMLElement;
    const pick = (a: TouchAction) => root.querySelector(`[data-action="${a}"]`) as HTMLElement;
    this.buttons = {
      attack: pick('attack'),
      dash: pick('dash'),
      ward: pick('ward'),
      resonance: pick('resonance'),
    };
    const passive = { passive: false } as AddEventListenerOptions;
    root.addEventListener('pointerdown', (e) => this.onDown(e), passive);
    root.addEventListener('pointermove', (e) => this.onMove(e), passive);
    root.addEventListener('pointerup', (e) => this.onUp(e, false), passive);
    root.addEventListener('pointercancel', (e) => this.onUp(e, true), passive);
    root.addEventListener('lostpointercapture', (e) => this.onUp(e as unknown as PointerEvent, true));
    root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (!visible) this.reset();
  }

  /** Forget every active touch (pause, floor change, mode switch). */
  reset(): void {
    this.roles.length = 0;
    this.stickRole = null;
    this.stickVX = 0;
    this.stickVY = 0;
    this.graceVX = 0;
    this.graceVY = 0;
    this.grace = 0;
    this.lookPx = 0;
    this.held.clear();
    this.latched = { dash: false, ward: false, resonance: false };
    this.hideStick();
    for (const a of Object.keys(this.buttons) as TouchAction[]) {
      this.buttons[a].classList.remove('pressed');
    }
  }

  /** Read accumulated touch input for this frame and reset per-frame values. */
  consume(dt: number): TouchSnapshot {
    if (this.grace > 0) this.grace = Math.max(0, this.grace - dt);
    let moveX = 0;
    let moveY = 0;
    if (this.stickRole) {
      moveX = this.stickVX;
      moveY = this.stickVY;
    } else if (this.grace > 0) {
      const f = this.grace / GRACE_SECONDS;
      moveX = this.graceVX * f;
      moveY = this.graceVY * f;
    }
    const snap: TouchSnapshot = {
      moveX,
      moveY,
      lookPx: this.lookPx,
      attack: this.held.has('attack'),
      dash: this.latched.dash,
      ward: this.latched.ward,
      resonance: this.latched.resonance,
    };
    this.lookPx = 0;
    this.latched.dash = false;
    this.latched.ward = false;
    this.latched.resonance = false;
    return snap;
  }

  /** Update cooldown rings, lock badges and pressed/active styling. */
  updateVisuals(m: TouchButtonModel): void {
    const setCd = (action: TouchAction, remain: number, cooldown: number) => {
      const frac = cooldown > 0 ? Math.max(0, Math.min(1, remain / cooldown)) : 0;
      const val = frac.toFixed(3);
      if (this.lastButtonState[action] === val) return;
      this.lastButtonState[action] = val;
      this.buttons[action].style.setProperty('--cd', val);
    };

    // Strike
    this.buttons.attack.classList.toggle('is-ready', m.hasRelic);
    this.buttons.attack.classList.toggle('is-empty', !m.hasRelic);
    this.buttons.attack.classList.toggle('pressed', this.held.has('attack'));
    setCd('attack', Math.max(0, m.attackReadyAt - m.time), m.attackCooldown);

    // Dash
    this.buttons.dash.classList.toggle('is-ready', m.time >= m.dashReadyAt);
    setCd('dash', Math.max(0, m.dashReadyAt - m.time), m.dashCooldown);

    // Ward
    const ward = this.buttons.ward;
    ward.classList.toggle('is-locked', !m.wardUnlocked);
    ward.classList.toggle('is-active', m.wardUnlocked && m.wardActive);
    ward.classList.toggle('is-ready', m.wardUnlocked && !m.wardActive && m.time >= m.wardReadyAt);
    setCd('ward', m.wardUnlocked ? Math.max(0, m.wardReadyAt - m.time) : 0, m.wardCooldown);
    const wardLock = ward.querySelector('.tbtn-lock') as HTMLElement;
    wardLock.textContent = m.wardUnlocked ? '' : `LOCKED · ${m.wardCost}`;

    // Resonance
    const res = this.buttons.resonance;
    res.classList.toggle('is-locked', !m.resonanceUnlocked);
    res.classList.toggle('is-active', m.resonanceUnlocked && m.resonanceActive);
    res.classList.toggle('is-ready', m.resonanceUnlocked && !m.resonanceActive && m.time >= m.resonanceReadyAt);
    setCd('resonance', m.resonanceUnlocked ? Math.max(0, m.resonanceReadyAt - m.time) : 0, m.resonanceCooldown);
    const resLock = res.querySelector('.tbtn-lock') as HTMLElement;
    resLock.textContent = m.resonanceUnlocked ? '' : `LOCKED · ${m.resonanceCost}`;
  }

  // -------------------------------------------------------------------------
  // Pointer handling
  // -------------------------------------------------------------------------

  private onDown(e: PointerEvent): void {
    if (this.root.classList.contains('hidden')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try {
      this.root.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const x = e.clientX;
    const y = e.clientY;
    const left = x < window.innerWidth * 0.5;
    if (left) {
      const hit = this.hitButton(x, y);
      if (hit) {
        this.roles.push({ kind: 'action', id: e.pointerId, action: hit });
        this.press(hit);
        return;
      }
      if (this.stickRole) return; // one joystick at a time
      const role: Extract<Role, { kind: 'stick' }> = {
        kind: 'stick',
        id: e.pointerId,
        originX: x,
        originY: y,
        vx: 0,
        vy: 0,
      };
      this.roles.push(role);
      this.stickRole = role;
      this.stickVX = 0;
      this.stickVY = 0;
      this.grace = 0;
      this.showStick(x, y, 0, 0);
    } else {
      this.roles.push({ kind: 'look', id: e.pointerId, lastX: x, lastY: y });
    }
  }

  private onMove(e: PointerEvent): void {
    const role = this.roles.find((r) => r.id === e.pointerId);
    if (!role) return;
    e.preventDefault();
    const x = e.clientX;
    const y = e.clientY;
    if (role.kind === 'look') {
      let dx = x - role.lastX;
      // Guard against rare pointer jumps on some mobile browsers.
      if (Math.abs(dx) > 160) dx = Math.sign(dx) * 160;
      this.lookPx += dx;
      role.lastX = x;
      role.lastY = y;
      return;
    }
    if (role.kind === 'stick') {
      // Sliding the thumb off the joystick onto an action button switches to that button.
      const hit = this.hitButton(x, y);
      if (hit && !this.pressedByAnotherAction(e.pointerId)) {
        this.convertStickToAction(role, hit);
        return;
      }
      let dx = x - role.originX;
      let dy = y - role.originY;
      const mag = Math.hypot(dx, dy);
      let nx = 0;
      let ny = 0;
      if (mag > STICK_RADIUS * 0.12) {
        const clamped = Math.min(mag, STICK_RADIUS) / mag;
        nx = Math.cos(Math.atan2(dy, dx)) * Math.min(1, mag / STICK_RADIUS);
        ny = Math.sin(Math.atan2(dy, dx)) * Math.min(1, mag / STICK_RADIUS);
        const kx = dx * clamped;
        const ky = dy * clamped;
        this.knobEl.style.transform = `translate(${kx.toFixed(1)}px, ${ky.toFixed(1)}px)`;
      } else {
        this.knobEl.style.transform = 'translate(0px, 0px)';
      }
      role.vx = nx; // screen right
      role.vy = -ny; // screen up = forward
      this.stickVX = role.vx;
      this.stickVY = role.vy;
    }
  }

  private onUp(e: PointerEvent, cancelled: boolean): void {
    const idx = this.roles.findIndex((r) => r.id === e.pointerId);
    if (idx < 0) return;
    const role = this.roles[idx];
    this.roles.splice(idx, 1);
    if (role.kind === 'stick') {
      this.stickRole = null;
      this.hideStick();
      const anyActionHeld = this.roles.some((r) => r.kind === 'action');
      if (!cancelled && anyActionHeld) {
        // Thumb slid off the stick: keep walking briefly on the last vector.
        this.graceVX = this.stickVX;
        this.graceVY = this.stickVY;
        this.grace = GRACE_SECONDS;
      } else {
        this.grace = 0;
      }
      this.stickVX = 0;
      this.stickVY = 0;
    } else if (role.kind === 'action') {
      this.release(role.action, e.pointerId);
    }
  }

  private convertStickToAction(role: Extract<Role, { kind: 'stick' }>, action: TouchAction): void {
    // Keep the last movement vector alive for a short grace window.
    this.graceVX = role.vx;
    this.graceVY = role.vy;
    this.grace = GRACE_SECONDS;
    this.stickRole = null;
    this.stickVX = 0;
    this.stickVY = 0;
    this.hideStick();
    // The same pointer becomes an action pointer.
    const i = this.roles.indexOf(role);
    if (i >= 0) this.roles[i] = { kind: 'action', id: role.id, action };
    this.press(action);
  }

  private press(action: TouchAction): void {
    this.held.add(action);
    if (action === 'dash') this.latched.dash = true;
    if (action === 'ward') this.latched.ward = true;
    if (action === 'resonance') this.latched.resonance = true;
    this.buttons[action].classList.add('pressed');
  }

  private release(action: TouchAction, pointerId: number): void {
    const stillHeld = this.roles.some((r) => r.kind === 'action' && r.action === action && r.id !== pointerId);
    if (!stillHeld) {
      this.held.delete(action);
      this.buttons[action].classList.remove('pressed');
      // If nothing on the left is held any more, stop the grace walk too.
      if (!this.roles.some((r) => r.kind === 'action')) {
        this.grace = 0;
        this.graceVX = 0;
        this.graceVY = 0;
      }
    }
  }

  private pressedByAnotherAction(pointerId: number): boolean {
    return this.roles.some((r) => r.kind === 'action' && r.id === pointerId);
  }

  private hitButton(x: number, y: number): TouchAction | null {
    for (const action of Object.keys(this.buttons) as TouchAction[]) {
      const r = this.buttons[action].getBoundingClientRect();
      if (x >= r.left - BUTTON_PAD && x <= r.right + BUTTON_PAD && y >= r.top - BUTTON_PAD && y <= r.bottom + BUTTON_PAD) {
        return action;
      }
    }
    return null;
  }

  private showStick(x: number, y: number, kx: number, ky: number): void {
    this.stickEl.classList.add('active');
    this.stickEl.style.left = `${x}px`;
    this.stickEl.style.top = `${y}px`;
    this.knobEl.style.transform = `translate(${kx}px, ${ky}px)`;
  }

  private hideStick(): void {
    this.stickEl.classList.remove('active');
  }
}
