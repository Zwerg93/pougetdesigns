// Generic Wave Function Collapse solver (simple tiled model) with
//  - weighted Shannon-entropy cell selection (lowest entropy first, rng noise breaks ties),
//  - arc-consistency propagation over the 4-neighbourhood,
//  - chronological backtracking (wave snapshots) with a budget; the caller restarts on failure.
// It knows nothing about chunks or levels; generate.ts builds the model from chunks.ts.

import type { Rng } from '../seed';

/** Direction indices. dx/dy are in grid cells, y grows downwards. */
export const DIRS = [
  { dx: 0, dy: -1 }, // 0 north
  { dx: 1, dy: 0 }, // 1 east
  { dx: 0, dy: 1 }, // 2 south
  { dx: -1, dy: 0 }, // 3 west
] as const;

export interface WfcModel {
  patternCount: number;
  /** Must be > 0 for every pattern that may be chosen. */
  weights: readonly number[];
  /** allowed[dir][a * patternCount + b] = 1 if pattern b may sit next to a in direction dir. */
  allowed: readonly Uint8Array[];
}

export interface WfcOptions {
  width: number;
  height: number;
  rng: Rng;
  /** Initial domain: return false to exclude pattern p from cell (x, y). */
  initial?: (x: number, y: number, p: number) => boolean;
  /** How many backtracking steps are allowed before giving up (default 64). */
  maxBacktracks?: number;
  /** Per-cell weights (row-major, one array of patternCount per cell); replaces model.weights for that cell. */
  cellWeights?: readonly (readonly number[])[];
}

export interface WfcResult {
  /** Chosen pattern per cell, row-major (width * height). */
  cells: number[];
  backtracks: number;
}

/** Build the adjacency tables from a pairwise predicate. fits(a, b, dir): b is the neighbour of a in dir. */
export function buildModel(
  weights: readonly number[],
  fits: (a: number, b: number, dir: number) => boolean,
): WfcModel {
  const n = weights.length;
  const allowed: Uint8Array[] = [];
  for (let d = 0; d < 4; d++) {
    const table = new Uint8Array(n * n);
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) table[a * n + b] = fits(a, b, d) ? 1 : 0;
    allowed.push(table);
  }
  return { patternCount: n, weights, allowed };
}

/** Run WFC. Returns null if the budget is exhausted (the caller should restart with fresh randomness). */
export function solveWfc(model: WfcModel, options: WfcOptions): WfcResult | null {
  const { width, height, rng } = options;
  const n = model.patternCount;
  const cellCount = width * height;
  const maxBacktracks = options.maxBacktracks ?? 64;
  const cellWeights = options.cellWeights;
  const weightsOf = (c: number): readonly number[] => (cellWeights ? cellWeights[c] : model.weights);

  let wave: Uint8Array = new Uint8Array(cellCount * n);
  let counts: Int32Array = new Int32Array(cellCount);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = y * width + x;
      const weights = weightsOf(c);
      for (let p = 0; p < n; p++) {
        const ok = weights[p] > 0 && (!options.initial || options.initial(x, y, p));
        wave[c * n + p] = ok ? 1 : 0;
        if (ok) counts[c]++;
      }
      if (counts[c] === 0) return null;
    }
  }

  const queue: number[] = [];

  /** Remove every pattern of the neighbours that lost all support. Returns false on contradiction. */
  const propagate = (): boolean => {
    while (queue.length > 0) {
      const c = queue.pop()!;
      const cx = c % width;
      const cy = (c - cx) / width;
      for (let d = 0; d < 4; d++) {
        const nx = cx + DIRS[d].dx;
        const ny = cy + DIRS[d].dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const nc = ny * width + nx;
        const table = model.allowed[d];
        let changed = false;
        for (let b = 0; b < n; b++) {
          if (!wave[nc * n + b]) continue;
          let supported = false;
          for (let a = 0; a < n; a++) {
            if (wave[c * n + a] && table[a * n + b]) {
              supported = true;
              break;
            }
          }
          if (!supported) {
            wave[nc * n + b] = 0;
            counts[nc]--;
            changed = true;
          }
        }
        if (counts[nc] === 0) return false;
        if (changed) queue.push(nc);
      }
    }
    return true;
  };

  for (let c = 0; c < cellCount; c++) queue.push(c);
  if (!propagate()) return null;

  interface Decision {
    wave: Uint8Array;
    counts: Int32Array;
    cell: number;
    pattern: number;
  }
  const stack: Decision[] = [];
  let backtracks = 0;

  /** Undo the most recent decision and forbid it. Returns false when the budget is exhausted. */
  const backtrack = (): boolean => {
    while (stack.length > 0) {
      if (++backtracks > maxBacktracks) return false;
      const d = stack.pop()!;
      wave = d.wave;
      counts = d.counts;
      wave[d.cell * n + d.pattern] = 0;
      counts[d.cell]--;
      if (counts[d.cell] === 0) continue;
      queue.length = 0;
      queue.push(d.cell);
      if (propagate()) return true;
    }
    return false;
  };

  for (;;) {
    // 1. observe: undecided cell with the lowest weighted entropy
    let best = -1;
    let bestEntropy = Infinity;
    for (let c = 0; c < cellCount; c++) {
      if (counts[c] <= 1) continue;
      const weights = weightsOf(c);
      let sum = 0;
      let sumLog = 0;
      for (let p = 0; p < n; p++) {
        if (!wave[c * n + p]) continue;
        const w = weights[p];
        sum += w;
        sumLog += w * Math.log(w);
      }
      const entropy = Math.log(sum) - sumLog / sum + rng.next() * 1e-6;
      if (entropy < bestEntropy) {
        bestEntropy = entropy;
        best = c;
      }
    }
    if (best < 0) break; // every cell decided

    // 2. collapse with weighted random choice
    const weights = weightsOf(best);
    let total = 0;
    for (let p = 0; p < n; p++) if (wave[best * n + p]) total += weights[p];
    let r = rng.next() * total;
    let chosen = -1;
    for (let p = 0; p < n; p++) {
      if (!wave[best * n + p]) continue;
      chosen = p;
      r -= weights[p];
      if (r < 0) break;
    }

    stack.push({ wave: wave.slice(), counts: counts.slice(), cell: best, pattern: chosen });
    for (let p = 0; p < n; p++) {
      if (p !== chosen && wave[best * n + p]) {
        wave[best * n + p] = 0;
        counts[best]--;
      }
    }

    // 3. propagate, backtrack on contradiction
    queue.length = 0;
    queue.push(best);
    if (!propagate() && !backtrack()) return null;
  }

  const cells: number[] = new Array(cellCount);
  for (let c = 0; c < cellCount; c++) {
    let chosen = -1;
    for (let p = 0; p < n; p++) {
      if (wave[c * n + p]) {
        chosen = p;
        break;
      }
    }
    cells[c] = chosen;
  }
  return { cells, backtracks };
}
