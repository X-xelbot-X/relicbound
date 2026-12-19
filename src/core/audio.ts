export type SfxName =
  | 'click'
  | 'buy'
  | 'deny'
  | 'swing'
  | 'hit'
  | 'kill'
  | 'teleport'
  | 'pickup'
  | 'dash'
  | 'ward'
  | 'wardBreak'
  | 'resonance'
  | 'growl'
  | 'windupSwing'
  | 'windupSlam'
  | 'windupCharge'
  | 'slam'
  | 'charge'
  | 'portal'
  | 'floorEnter'
  | 'death'
  | 'victory'
  | 'footstep';

export interface Spatial {
  /** -1 left .. 1 right. */
  pan?: number;
  /** 0..1 loudness multiplier. */
  vol?: number;
}

interface ToneOpts {
  freq: number;
  endFreq?: number;
  dur: number;
  type?: OscillatorType;
  gain: number;
  delay?: number;
  pan?: number;
  attack?: number;
}

interface NoiseOpts {
  dur: number;
  gain: number;
  filter?: BiquadFilterType;
  freq?: number;
  endFreq?: number;
  q?: number;
  delay?: number;
  pan?: number;
}

/**
 * Tiny synthesised sound engine. Every effect and the relic's hum are generated
 * with WebAudio at runtime — the game ships without any audio files.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private humGain: GainNode | null = null;
  private humOscA: OscillatorNode | null = null;
  private humOscB: OscillatorNode | null = null;
  private humPan: StereoPannerNode | null = null;
  private volume = 0.8;
  private muted = false;
  private started = false;

  /** Call from a user gesture (button click / key press). Safe to call repeatedly. */
  unlock(): void {
    try {
      if (!this.ctx) this.init();
      if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      /* audio is optional */
    }
  }

  private init(): void {
    const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    const AC = w.AudioContext ?? w.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(this.ctx.destination);

    // White noise buffer for whooshes, footsteps and slams.
    const len = Math.floor(this.ctx.sampleRate * 1.0);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;

    // Ambient dungeon drone (very quiet).
    const drone = this.ctx.createGain();
    drone.gain.value = 0.035;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 180;
    const o1 = this.ctx.createOscillator();
    o1.type = 'sine';
    o1.frequency.value = 41.2;
    const o2 = this.ctx.createOscillator();
    o2.type = 'triangle';
    o2.frequency.value = 61.8;
    o2.detune.value = 7;
    o1.connect(lp);
    o2.connect(lp);
    lp.connect(drone);
    drone.connect(this.master);
    o1.start();
    o2.start();

    // Relic hum chain.
    this.humGain = this.ctx.createGain();
    this.humGain.gain.value = 0;
    const humFilter = this.ctx.createBiquadFilter();
    humFilter.type = 'lowpass';
    humFilter.frequency.value = 620;
    this.humOscA = this.ctx.createOscillator();
    this.humOscA.type = 'sine';
    this.humOscA.frequency.value = 98;
    this.humOscB = this.ctx.createOscillator();
    this.humOscB.type = 'triangle';
    this.humOscB.frequency.value = 147;
    const gA = this.ctx.createGain();
    gA.gain.value = 0.7;
    const gB = this.ctx.createGain();
    gB.gain.value = 0.22;
    this.humOscA.connect(gA);
    this.humOscB.connect(gB);
    gA.connect(humFilter);
    gB.connect(humFilter);
    humFilter.connect(this.humGain);
    if (typeof this.ctx.createStereoPanner === 'function') {
      this.humPan = this.ctx.createStereoPanner();
      this.humGain.connect(this.humPan);
      this.humPan.connect(this.master);
    } else {
      this.humGain.connect(this.master);
    }
    this.humOscA.start();
    this.humOscB.start();
    this.started = true;
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    this.applyMaster();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.applyMaster();
  }

  get isMuted(): boolean {
    return this.muted;
  }

  private applyMaster(): void {
    if (!this.ctx || !this.master) return;
    const target = this.muted ? 0 : this.volume;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.03);
  }

  /**
   * Continuous relic hum. level 0..1 (closeness * pulse), pan -1..1.
   * Call every frame; smooth ramps happen inside WebAudio.
   */
  updateHum(level: number, pan: number): void {
    if (!this.ctx || !this.humGain || !this.humOscA || !this.humOscB) return;
    const now = this.ctx.currentTime;
    const l = Math.max(0, Math.min(1, level));
    // Closer relic → louder and slightly higher pitched. The floor keeps a faint
    // hum even at maximum distance so the player always has a thread to follow.
    const gain = (0.07 + 0.93 * Math.pow(l, 1.6)) * 0.19;
    this.humGain.gain.setTargetAtTime(gain, now, 0.08);
    this.humOscA.frequency.setTargetAtTime(90 + l * 46, now, 0.12);
    this.humOscB.frequency.setTargetAtTime(135 + l * 70, now, 0.12);
    if (this.humPan) this.humPan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), now, 0.05);
  }

  // -------------------------------------------------------------------------
  // Primitive voices
  // -------------------------------------------------------------------------

  private output(pan: number, gain: number): AudioNode | null {
    if (!this.ctx || !this.master) return null;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    if (typeof this.ctx.createStereoPanner === 'function' && pan !== 0) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p);
      p.connect(this.master);
    } else {
      g.connect(this.master);
    }
    return g;
  }

  private tone(o: ToneOpts): void {
    if (!this.ctx) return;
    const out = this.output(o.pan ?? 0, 1);
    if (!out) return;
    const t0 = this.ctx.currentTime + (o.delay ?? 0);
    const osc = this.ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(Math.max(20, o.freq), t0);
    if (o.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.endFreq), t0 + o.dur);
    }
    const g = this.ctx.createGain();
    const attack = o.attack ?? 0.008;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.gain), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(attack + 0.01, o.dur));
    osc.connect(g);
    g.connect(out);
    osc.start(t0);
    osc.stop(t0 + o.dur + 0.05);
  }

  private noise(o: NoiseOpts): void {
    if (!this.ctx || !this.noiseBuf) return;
    const out = this.output(o.pan ?? 0, 1);
    if (!out) return;
    const t0 = this.ctx.currentTime + (o.delay ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = o.filter ?? 'lowpass';
    filter.frequency.setValueAtTime(Math.max(20, o.freq ?? 800), t0);
    if (o.endFreq !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(20, o.endFreq), t0 + o.dur);
    }
    filter.Q.value = o.q ?? 0.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.gain), t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(0.02, o.dur));
    src.connect(filter);
    filter.connect(g);
    g.connect(out);
    src.start(t0);
    src.stop(t0 + o.dur + 0.05);
  }

  /** Play a named sound effect, optionally positioned relative to the camera. */
  play(name: SfxName, spatial?: Spatial): void {
    if (!this.ctx) return;
    const pan = spatial?.pan ?? 0;
    const vol = spatial?.vol ?? 1;
    if (vol <= 0.01) return;
    const t = (freq: number, endFreq: number, dur: number, type: OscillatorType, gain: number, delay = 0) =>
      this.tone({ freq, endFreq, dur, type, gain: gain * vol, delay, pan });
    const n = (dur: number, filter: BiquadFilterType, freq: number, endFreq: number, gain: number, delay = 0, q = 0.8) =>
      this.noise({ dur, filter, freq, endFreq, gain: gain * vol, delay, pan, q });

    switch (name) {
      case 'click':
        t(520, 680, 0.06, 'square', 0.06);
        break;
      case 'buy':
        t(587, 587, 0.1, 'triangle', 0.12);
        t(880, 880, 0.16, 'triangle', 0.12, 0.08);
        break;
      case 'deny':
        t(190, 120, 0.16, 'sawtooth', 0.09);
        break;
      case 'swing':
        n(0.16, 'bandpass', 1900, 600, 0.26, 0, 1.4);
        break;
      case 'hit':
        t(240, 85, 0.15, 'square', 0.2);
        n(0.11, 'lowpass', 1000, 300, 0.26);
        break;
      case 'kill':
        t(190, 48, 0.38, 'sawtooth', 0.2);
        n(0.32, 'lowpass', 700, 150, 0.3);
        break;
      case 'teleport':
        t(880, 1760, 0.14, 'sine', 0.11);
        t(1320, 2640, 0.16, 'triangle', 0.08, 0.05);
        t(660, 330, 0.22, 'sine', 0.08, 0.1);
        n(0.25, 'highpass', 2600, 5200, 0.07);
        break;
      case 'pickup':
        t(659, 659, 0.1, 'triangle', 0.14);
        t(880, 880, 0.1, 'triangle', 0.14, 0.07);
        t(1318, 1318, 0.22, 'triangle', 0.12, 0.14);
        break;
      case 'dash':
        n(0.17, 'bandpass', 700, 2600, 0.22, 0, 1.2);
        break;
      case 'ward':
        t(440, 880, 0.22, 'sine', 0.13);
        t(660, 660, 0.3, 'triangle', 0.08, 0.04);
        break;
      case 'wardBreak':
        t(330, 70, 0.32, 'square', 0.22);
        n(0.3, 'highpass', 1500, 700, 0.26);
        break;
      case 'resonance':
        t(392, 392, 0.5, 'sine', 0.12);
        t(587, 587, 0.6, 'sine', 0.09, 0.08);
        t(784, 1176, 0.5, 'triangle', 0.05, 0.16);
        n(0.5, 'bandpass', 1200, 3200, 0.05, 0, 2);
        break;
      case 'growl':
        t(72, 52, 0.5, 'sawtooth', 0.2);
        n(0.5, 'lowpass', 320, 180, 0.14);
        break;
      case 'windupSwing':
        n(0.34, 'bandpass', 550, 2400, 0.24, 0, 1.6);
        t(130, 260, 0.3, 'sawtooth', 0.06);
        break;
      case 'windupSlam':
        t(52, 92, 0.72, 'sawtooth', 0.22);
        n(0.7, 'lowpass', 220, 520, 0.18);
        break;
      case 'windupCharge':
        t(84, 330, 0.5, 'sawtooth', 0.17);
        n(0.5, 'bandpass', 400, 1600, 0.14, 0, 1.4);
        break;
      case 'slam':
        t(95, 32, 0.48, 'sine', 0.42);
        n(0.42, 'lowpass', 380, 90, 0.46);
        break;
      case 'charge':
        n(0.3, 'bandpass', 420, 1500, 0.26, 0, 1.1);
        break;
      case 'portal':
        t(440, 440, 0.4, 'sine', 0.1);
        t(554, 554, 0.4, 'sine', 0.1, 0.1);
        t(659, 659, 0.4, 'sine', 0.1, 0.2);
        t(880, 880, 0.6, 'triangle', 0.1, 0.3);
        break;
      case 'floorEnter':
        t(110, 55, 0.6, 'sine', 0.3);
        n(0.5, 'lowpass', 500, 120, 0.2);
        t(330, 440, 0.4, 'sine', 0.05, 0.15);
        break;
      case 'death':
        t(300, 60, 0.9, 'sawtooth', 0.26);
        t(150, 40, 1.1, 'square', 0.14, 0.1);
        n(0.8, 'lowpass', 800, 100, 0.3);
        break;
      case 'victory':
        t(523, 523, 0.22, 'triangle', 0.16);
        t(659, 659, 0.22, 'triangle', 0.16, 0.13);
        t(784, 784, 0.22, 'triangle', 0.16, 0.26);
        t(1046, 1046, 0.55, 'triangle', 0.18, 0.39);
        break;
      case 'footstep':
        n(0.07, 'lowpass', 420, 180, 0.1);
        break;
    }
  }

  /** True once the audio graph exists (used to decide whether updateHum matters). */
  get ready(): boolean {
    return this.started;
  }
}
