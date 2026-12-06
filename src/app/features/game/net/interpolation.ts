import type { AnimationName } from '@game/shared';

/** Render remote players this far in the past so that there are two snapshots to interpolate between. */
export const INTERPOLATION_DELAY_MS = 100;
const MAX_BUFFERED = 30;

export interface RemoteSample {
  level: number;
  x: number;
  y: number;
  facing: 'left' | 'right';
  anim: AnimationName;
}

interface Entry {
  t: number;
  s: RemoteSample;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Time-stamped snapshot buffer for one remote player. */
export class SnapshotBuffer {
  private entries: Entry[] = [];

  get size(): number {
    return this.entries.length;
  }

  push(t: number, s: RemoteSample): void {
    const last = this.entries[this.entries.length - 1];
    if (last && t < last.t) return; // out of order
    this.entries.push({ t, s: { ...s } });
    if (this.entries.length > MAX_BUFFERED) this.entries.splice(0, this.entries.length - MAX_BUFFERED);
  }

  /** Interpolated state at renderTime (usually now - INTERPOLATION_DELAY_MS). */
  sample(renderTime: number): RemoteSample | null {
    const e = this.entries;
    if (e.length === 0) return null;
    if (renderTime <= e[0].t) return { ...e[0].s };
    const last = e[e.length - 1];
    if (renderTime >= last.t) return { ...last.s };
    let i = 0;
    while (i < e.length - 2 && e[i + 1].t <= renderTime) i++;
    // drop entries we no longer need
    if (i > 0) {
      e.splice(0, i);
      i = 0;
    }
    const a = e[i];
    const b = e[i + 1];
    // A level change cannot be interpolated – snap to the newer state.
    if (a.s.level !== b.s.level) return { ...b.s };
    const span = b.t - a.t;
    const f = span > 0 ? (renderTime - a.t) / span : 1;
    // Big jumps (respawn, teleport) are not interpolated either.
    if (Math.abs(b.s.x - a.s.x) > 120 || Math.abs(b.s.y - a.s.y) > 120) return { ...b.s };
    return {
      level: b.s.level,
      x: lerp(a.s.x, b.s.x, f),
      y: lerp(a.s.y, b.s.y, f),
      facing: f < 0.5 ? a.s.facing : b.s.facing,
      anim: f < 0.5 ? a.s.anim : b.s.anim,
    };
  }
}
