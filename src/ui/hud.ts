import { CONFIG } from '../config';
import { clamp01 } from '../core/math';
import type { Run } from '../game/run';
import { UNLOCK_INFO } from '../meta/upgrades';

type AbilityKey = 'strike' | 'dash' | 'ward' | 'resonance';

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}`;
}

/** In-game HUD: floor label, relic status, boss health pips, timer, essence and ability bar. */
export class Hud {
  private readonly root: HTMLElement;
  private readonly floorEl: HTMLElement;
  private readonly relicEl: HTMLElement;
  private readonly relicTextEl: HTMLElement;
  private readonly bossNameEl: HTMLElement;
  private readonly bossPipsEl: HTMLElement;
  private readonly addsEl: HTMLElement;
  private readonly essenceEl: HTMLElement;
  private readonly essenceValEl: HTMLElement;
  private readonly timerEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly abilities: Record<AbilityKey, HTMLElement>;
  private readonly lockEls: Record<'strike' | 'ward' | 'resonance', HTMLElement>;
  private readonly cdEls: Record<AbilityKey, HTMLElement>;

  private bannerTimeout = 0;
  private lastPipKey = '';
  private lastFloor = '';
  private lastRelic = '';
  private lastEssence = -1;
  private lastTimer = '';
  private lastAdds = '';

  constructor(root: HTMLElement, onPause: () => void) {
    this.root = root;
    root.innerHTML = `
      <div class="hud-top">
        <div class="hud-left">
          <div class="hud-floor" data-el="floor">FLOOR 1 / 3</div>
          <div class="hud-relic" data-el="relic"><span class="relic-diamond">◆</span><span data-el="relic-text">Relic lost — follow the hum</span></div>
        </div>
        <div class="hud-boss">
          <div class="boss-name" data-el="boss-name">Guardian</div>
          <div class="boss-pips" data-el="boss-pips"></div>
          <div class="boss-adds" data-el="adds"></div>
        </div>
        <div class="hud-right">
          <div class="hud-essence" data-el="essence"><span class="ess-ico">◇</span><span data-el="essence-val">0</span></div>
          <div class="hud-timer" data-el="timer">00:00</div>
          <button class="hud-pause" type="button" aria-label="Pause" title="Pause (Esc)">II</button>
        </div>
      </div>
      <div class="hud-banner" data-el="banner" role="status" aria-live="polite"></div>
      <div class="hud-bottom" data-el="abilities">
        <div class="ab ab-strike" data-ab="strike">
          <span class="ab-icon">◆</span><span class="ab-name">Strike</span><span class="ab-key">LMB</span>
          <span class="ab-cd"></span><span class="ab-note"></span>
        </div>
        <div class="ab ab-dash" data-ab="dash">
          <span class="ab-icon">»</span><span class="ab-name">Dash</span><span class="ab-key">SPACE</span>
          <span class="ab-cd"></span><span class="ab-note"></span>
        </div>
        <div class="ab ab-ward" data-ab="ward">
          <span class="ab-icon">⛨</span><span class="ab-name">Ward</span><span class="ab-key">F / RMB</span>
          <span class="ab-cd"></span><span class="ab-note"></span>
        </div>
        <div class="ab ab-resonance" data-ab="resonance">
          <span class="ab-icon">◈</span><span class="ab-name">Resonance</span><span class="ab-key">Q</span>
          <span class="ab-cd"></span><span class="ab-note"></span>
        </div>
      </div>
    `;
    const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
    this.floorEl = q('[data-el="floor"]');
    this.relicEl = q('[data-el="relic"]');
    this.relicTextEl = q('[data-el="relic-text"]');
    this.bossNameEl = q('[data-el="boss-name"]');
    this.bossPipsEl = q('[data-el="boss-pips"]');
    this.addsEl = q('[data-el="adds"]');
    this.essenceEl = q('[data-el="essence"]');
    this.essenceValEl = q('[data-el="essence-val"]');
    this.timerEl = q('[data-el="timer"]');
    this.bannerEl = q('[data-el="banner"]');
    this.abilities = {
      strike: q('[data-ab="strike"]'),
      dash: q('[data-ab="dash"]'),
      ward: q('[data-ab="ward"]'),
      resonance: q('[data-ab="resonance"]'),
    };
    this.lockEls = {
      strike: this.abilities.strike.querySelector('.ab-note') as HTMLElement,
      ward: this.abilities.ward.querySelector('.ab-note') as HTMLElement,
      resonance: this.abilities.resonance.querySelector('.ab-note') as HTMLElement,
    };
    this.cdEls = {
      strike: this.abilities.strike.querySelector('.ab-cd') as HTMLElement,
      dash: this.abilities.dash.querySelector('.ab-cd') as HTMLElement,
      ward: this.abilities.ward.querySelector('.ab-cd') as HTMLElement,
      resonance: this.abilities.resonance.querySelector('.ab-cd') as HTMLElement,
    };
    q('.hud-pause').addEventListener('click', (e) => {
      e.stopPropagation();
      onPause();
    });
  }

  setVisible(v: boolean): void {
    this.root.classList.toggle('hidden', !v);
    if (!v) this.hideBanner();
  }

  /** Forget cached values (new floor or new run) without touching the active banner. */
  reset(): void {
    this.lastPipKey = '\u0000';
    this.lastFloor = '\u0000';
    this.lastRelic = '\u0000';
    this.lastEssence = -1;
    this.lastTimer = '\u0000';
    this.lastAdds = '\u0000';
  }

  showBanner(
    text: string,
    tone: 'info' | 'good' | 'bad' | 'danger' = 'info',
    duration: number = CONFIG.ui.bannerDuration,
  ): void {
    window.clearTimeout(this.bannerTimeout);
    this.bannerEl.textContent = text;
    this.bannerEl.className = `hud-banner show tone-${tone}`;
    // Restart the entrance animation.
    void this.bannerEl.offsetWidth;
    this.bannerEl.classList.add('pop');
    this.bannerTimeout = window.setTimeout(() => {
      this.bannerEl.classList.remove('show', 'pop');
    }, duration * 1000);
  }

  hideBanner(): void {
    window.clearTimeout(this.bannerTimeout);
    this.bannerEl.classList.remove('show', 'pop');
  }

  pulseEssence(): void {
    this.essenceEl.classList.remove('pulse');
    void this.essenceEl.offsetWidth;
    this.essenceEl.classList.add('pulse');
  }

  update(run: Run): void {
    const t = run.time;
    if (run.plan.title !== this.lastFloor) {
      this.lastFloor = run.plan.title;
      this.floorEl.textContent = run.plan.title;
    }
    if (Math.floor(run.runEssence) !== this.lastEssence) {
      this.lastEssence = Math.floor(run.runEssence);
      this.essenceValEl.textContent = `${this.lastEssence}`;
    }
    const timeStr = fmtTime(t);
    if (timeStr !== this.lastTimer) {
      this.lastTimer = timeStr;
      this.timerEl.textContent = timeStr;
    }

    // Relic status pill
    let relicKey: string;
    let relicText: string;
    if (run.player.hasRelic) {
      relicKey = 'held';
      relicText = 'Relic in hand — strike the guardian';
    } else if (run.relic.active) {
      relicKey = run.resonanceActive() ? 'lost pulse' : 'lost';
      relicText = run.resonanceActive() ? 'Relic lost — follow the pale arrow' : 'Relic lost — follow the hum and the glow';
    } else {
      relicKey = 'lost';
      relicText = 'Relic lost — follow the hum and the glow';
    }
    if (relicKey !== this.lastRelic) {
      this.lastRelic = relicKey;
      this.relicEl.className = `hud-relic relic-${relicKey.split(' ')[0]}`;
      this.relicTextEl.textContent = relicText;
    }

    // Boss pips
    const boss = run.boss();
    if (boss) {
      const pipKey = `${run.plan.floor}|${run.plan.bossName}|${boss.maxHp}|${boss.hp}|${boss.state}`;
      if (pipKey !== this.lastPipKey) {
        this.lastPipKey = pipKey;
        this.bossNameEl.textContent = run.plan.bossName;
        let html = '';
        for (let i = 0; i < boss.maxHp; i++) {
          html += `<span class="pip ${i < boss.hp ? 'on' : 'off'}"></span>`;
        }
        this.bossPipsEl.innerHTML = html;
        this.bossNameEl.classList.toggle('dead', boss.state === 'dead');
      }
      let addsText = '';
      if (run.plan.addCount > 0) {
        const alive = run.aliveAdds();
        addsText = alive > 0 ? `Husks remaining: ${alive}` : 'Husks cleared';
        if (run.portal) addsText = alive > 0 ? `Portal open · husks: ${alive}` : 'The portal is open';
      } else if (run.portal) {
        addsText = 'The portal is open';
      }
      if (addsText !== this.lastAdds) {
        this.lastAdds = addsText;
        this.addsEl.textContent = addsText;
      }
    }

    // Desktop ability bar
    const p = run.player;
    const setCd = (key: AbilityKey, remain: number, cooldown: number) => {
      const frac = cooldown > 0 ? clamp01(remain / cooldown) : 0;
      this.cdEls[key].style.setProperty('--cd', frac.toFixed(3));
    };
    const strike = this.abilities.strike;
    if (p.hasRelic) {
      strike.classList.remove('is-locked', 'is-empty');
      strike.classList.add('is-unlocked');
      this.lockEls.strike.textContent = '';
      strike.classList.toggle('is-ready', t >= p.attackReadyAt);
      setCd('strike', Math.max(0, p.attackReadyAt - t), CONFIG.attack.cooldown);
    } else {
      strike.classList.add('is-empty');
      strike.classList.remove('is-ready');
      this.lockEls.strike.textContent = 'No relic';
      setCd('strike', 0, 1);
    }

    const dash = this.abilities.dash;
    dash.classList.add('is-unlocked');
    dash.classList.toggle('is-ready', t >= p.dashReadyAt);
    setCd('dash', Math.max(0, p.dashReadyAt - t), run.mods.dashCooldown);

    const ward = this.abilities.ward;
    if (!run.mods.hasWard) {
      ward.classList.add('is-locked');
      ward.classList.remove('is-ready', 'is-active');
      this.lockEls.ward.textContent = `Locked · ${UNLOCK_INFO.ward.cost}◇`;
      setCd('ward', 0, 1);
    } else {
      ward.classList.remove('is-locked');
      ward.classList.add('is-unlocked');
      const active = run.wardActive();
      ward.classList.toggle('is-active', active);
      ward.classList.toggle('is-ready', !active && t >= p.wardReadyAt);
      this.lockEls.ward.textContent = active ? 'Active' : '';
      setCd('ward', Math.max(0, p.wardReadyAt - t), run.mods.wardCooldown);
    }

    const res = this.abilities.resonance;
    if (!run.mods.hasResonance) {
      res.classList.add('is-locked');
      res.classList.remove('is-ready', 'is-active');
      this.lockEls.resonance.textContent = `Locked · ${UNLOCK_INFO.resonance.cost}◇`;
      setCd('resonance', 0, 1);
    } else {
      res.classList.remove('is-locked');
      res.classList.add('is-unlocked');
      const active = run.resonanceActive();
      res.classList.toggle('is-active', active);
      res.classList.toggle('is-ready', !active && t >= p.resonanceReadyAt);
      this.lockEls.resonance.textContent = active ? 'Pulse active' : '';
      setCd('resonance', Math.max(0, p.resonanceReadyAt - t), run.mods.resonanceCooldown);
    }
  }
}
