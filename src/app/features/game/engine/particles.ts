export type ParticleKind = 'sparkle' | 'pixel' | 'coin';

export interface Particle {
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Age and lifetime in simulation steps. */
  age: number;
  life: number;
  color: string;
}

const COIN_COLORS = ['#fde68a', '#fbbf24', '#f59e0b', '#ffffff'];

/** Very small particle system, updated once per simulation step. */
export class ParticleSystem {
  readonly list: Particle[] = [];

  private add(p: Omit<Particle, 'age'>): void {
    if (this.list.length > 300) this.list.shift();
    this.list.push({ ...p, age: 0 });
  }

  /** Coin pickup: the coin pops up, a sparkle, and a few pixels flying around. */
  coinBurst(x: number, y: number): void {
    this.add({ kind: 'coin', x, y, vx: 0, vy: -1.2, life: 22, color: '' });
    this.add({ kind: 'sparkle', x, y, vx: 0, vy: 0, life: 20, color: '' });
    for (let i = 0; i < 10; i++) {
      const a = (Math.PI * 2 * i) / 10 + Math.random() * 0.4;
      const s = 0.8 + Math.random() * 1.4;
      this.add({
        kind: 'pixel',
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s - 0.8,
        life: 24 + Math.floor(Math.random() * 14),
        color: COIN_COLORS[i % COIN_COLORS.length],
      });
    }
  }

  /** Ambient twinkle on a coin. */
  twinkle(x: number, y: number): void {
    this.add({ kind: 'sparkle', x, y, vx: 0, vy: 0, life: 16, color: '' });
  }

  /** Little dust puff (landing / door). */
  dust(x: number, y: number, color = '#e2e8f0'): void {
    for (let i = 0; i < 6; i++) {
      this.add({
        kind: 'pixel',
        x: x + (Math.random() - 0.5) * 8,
        y,
        vx: (Math.random() - 0.5) * 1.2,
        vy: -Math.random() * 0.8,
        life: 14 + Math.floor(Math.random() * 8),
        color,
      });
    }
  }

  /** Red burst when the player touches spikes. */
  hit(x: number, y: number): void {
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 0.6 + Math.random() * 1.6;
      this.add({ kind: 'pixel', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 1, life: 20 + Math.floor(Math.random() * 12), color: i % 2 ? '#f87171' : '#fecaca' });
    }
  }

  update(): void {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      p.age++;
      if (p.age >= p.life) {
        this.list.splice(i, 1);
        continue;
      }
      p.x += p.vx;
      p.y += p.vy;
      if (p.kind === 'pixel') p.vy += 0.08;
      if (p.kind === 'coin') p.vy *= 0.9;
    }
  }

  clear(): void {
    this.list.length = 0;
  }
}
