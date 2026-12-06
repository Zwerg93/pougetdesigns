import { describe, expect, it } from 'vitest';
import { createRng } from '../seed';
import { buildModel, DIRS, solveWfc } from './wfc';
import { BAND_COUNT, CHUNKS, fitsHorizontally, fitsVertically } from './chunks';

describe('wfc solver', () => {
  it('respects adjacency on a toy model (stripes) and backtracks/fails cleanly', () => {
    // 3 colours, neighbours must differ horizontally, be equal vertically
    const model = buildModel([1, 1, 1], (a, b, dir) => (dir === 1 || dir === 3 ? a !== b : a === b));
    for (let s = 0; s < 50; s++) {
      const res = solveWfc(model, { width: 12, height: 5, rng: createRng(s) });
      expect(res).not.toBeNull();
      const cells = res!.cells;
      for (let y = 0; y < 5; y++) {
        for (let x = 0; x < 12; x++) {
          const c = cells[y * 12 + x];
          if (x > 0) expect(cells[y * 12 + x - 1]).not.toBe(c);
          if (y > 0) expect(cells[(y - 1) * 12 + x]).toBe(c);
        }
      }
    }
    // impossible: 2 colours, all neighbours must differ, but the ring is odd -> no solution
    const impossible = buildModel([1, 1], (a, b) => a !== b);
    const res = solveWfc(impossible, {
      width: 3,
      height: 1,
      rng: createRng(1),
      initial: (x, _y, p) => (x === 0 ? p === 0 : x === 2 ? p === 0 : true) && !(x === 1 && p === 0),
    });
    expect(res?.cells ?? null).toEqual([0, 1, 0]);
    expect(solveWfc(impossible, { width: 3, height: 1, rng: createRng(1), initial: (x, _y, p) => (x === 1 ? p === 0 : p === 0) })).toBeNull();
  });

  it('DIRS are N, E, S, W', () => {
    expect(DIRS.map((d) => [d.dx, d.dy])).toEqual([
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ]);
  });

  it('chunk library: every socket has a partner in its band', () => {
    for (const c of CHUNKS) {
      expect(CHUNKS.some((o) => fitsHorizontally(c, o)), `${c.id} east`).toBe(true);
      expect(CHUNKS.some((o) => fitsHorizontally(o, c)), `${c.id} west`).toBe(true);
      if (c.band > 0) expect(CHUNKS.some((o) => fitsVertically(o, c)), `${c.id} north`).toBe(true);
      if (c.band < BAND_COUNT - 1) expect(CHUNKS.some((o) => fitsVertically(c, o)), `${c.id} south`).toBe(true);
      // only pinned floor connections (hatches, drop shafts) open the bottom of a floor
      if (c.band === BAND_COUNT - 1 && !(c.pinOnly && c.tag === 'shaft')) expect(c.south, `${c.id} bottom row`).toBe('####');
    }
    expect(new Set(CHUNKS.map((c) => c.id)).size).toBe(CHUNKS.length);
  });
});
