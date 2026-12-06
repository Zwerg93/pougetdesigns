/**
 * Tiny synthesised sound effects via WebAudio (no assets).
 * The AudioContext is only created after a user gesture (unlock()).
 */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;

  constructor(public enabled = true) {}

  /** Call from a click/key handler. */
  unlock(): void {
    if (!this.enabled) return;
    try {
      if (!this.ctx) {
        const Ctor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        this.ctx = new Ctor();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.18;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) this.unlock();
  }

  private tone(freq: number, start: number, dur: number, type: OscillatorType, volume = 1, endFreq?: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t0 = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t0 + dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private ready(): boolean {
    return this.enabled && !!this.ctx && this.ctx.state === 'running';
  }

  coin(): void {
    if (!this.ready()) return;
    this.tone(988, 0, 0.07, 'square', 0.6); // B5
    this.tone(1319, 0.07, 0.22, 'square', 0.6); // E6
  }

  /** Quieter blip when another player takes a coin nearby. */
  remoteCoin(): void {
    if (!this.ready()) return;
    this.tone(1319, 0, 0.08, 'triangle', 0.25);
  }

  jump(): void {
    if (!this.ready()) return;
    this.tone(330, 0, 0.09, 'square', 0.18, 520);
  }

  /** Hit by spikes. */
  hurt(): void {
    if (!this.ready()) return;
    this.tone(392, 0, 0.18, 'sawtooth', 0.35, 110);
  }

  /** Spring pad launch: rising "boing". */
  spring(): void {
    if (!this.ready()) return;
    this.tone(180, 0, 0.22, 'triangle', 0.5, 720);
    this.tone(360, 0.05, 0.18, 'sine', 0.25, 1080);
  }

  /** A crumbling platform gives way. */
  crumble(): void {
    if (!this.ready()) return;
    this.tone(140, 0, 0.16, 'sawtooth', 0.2, 60);
  }

  /** A falling pot starts to drop / shatters. */
  potFall(): void {
    if (!this.ready()) return;
    this.tone(880, 0, 0.3, 'sine', 0.15, 220);
  }

  potBreak(): void {
    if (!this.ready()) return;
    this.tone(1200, 0, 0.06, 'square', 0.2, 500);
    this.tone(700, 0.04, 0.1, 'sawtooth', 0.2, 200);
  }

  /** Landed on an enemy. */
  stomp(): void {
    if (!this.ready()) return;
    this.tone(660, 0, 0.08, 'square', 0.35, 220);
    this.tone(880, 0.06, 0.1, 'triangle', 0.3, 1320);
  }

  door(): void {
    if (!this.ready()) return;
    this.tone(220, 0, 0.25, 'triangle', 0.7, 660);
    this.tone(440, 0.12, 0.25, 'triangle', 0.4, 880);
  }

  allCoins(): void {
    if (!this.ready()) return;
    [784, 988, 1175, 1568].forEach((f, i) => this.tone(f, i * 0.08, 0.16, 'square', 0.45));
  }

  close(): void {
    try {
      void this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.ctx = null;
    this.master = null;
  }
}
