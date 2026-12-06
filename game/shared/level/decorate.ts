// Micro pass 2: decoration as a tiny constraint solver over candidate cells.
//
// Candidates come from local rules (ground deco needs solid ground below and air above it, ceiling deco
// hangs below solid tiles, wall deco needs open air around it). Each candidate is then assigned a
// variant (or nothing) left to right, respecting constraints against already decided neighbours:
//  - no two identical ground/ceiling variants next to each other,
//  - tall ground variants (the last two of the set, e.g. bushes) never directly next to each other,
//  - wall decorations keep a Chebyshev distance of at least 3 from each other,
//  - nothing in door tiles or directly at spawn points.

import { Collision, Point, Tile } from '../types';
import type { Rng } from '../seed';

export interface DecorationLayers {
  background: number[];
  decoration: number[];
}

export interface DecorateOptions {
  columns: number;
  rows: number;
  collision: readonly number[];
  /** Tiles that must stay free (doors, spawns). */
  reserved: readonly Point[];
  rng: Rng;
  /** 0..1, more decoration in later levels is not wanted, but themes may differ – keep it simple. */
  density?: number;
}

export function decorate(opts: DecorateOptions): DecorationLayers {
  const { columns, rows, collision, rng } = opts;
  const density = opts.density ?? 1;
  const size = columns * rows;
  const background = new Array<number>(size).fill(-1);
  const decoration = new Array<number>(size).fill(-1);
  const reserved = new Uint8Array(size);
  for (const p of opts.reserved) if (p.x >= 0 && p.y >= 0 && p.x < columns && p.y < rows) reserved[p.y * columns + p.x] = 1;

  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= columns || y >= rows ? Collision.Solid : collision[y * columns + x];
  const isAir = (x: number, y: number): boolean => at(x, y) === Collision.Air;

  const groundCount = Tile.DECO_GROUND_COUNT;
  const tall = (v: number): boolean => v >= groundCount - 2;

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      if (reserved[i] || !isAir(x, y)) continue;

      // ground decoration: standing on solid ground
      if (at(x, y + 1) === Collision.Solid && rng.chance(0.38 * density)) {
        const left = x > 0 ? decoration[i - 1] - Tile.DECO_GROUND_BASE : -1;
        const leftIsGround = left >= 0 && left < groundCount;
        const options: number[] = [];
        for (let v = 0; v < groundCount; v++) {
          if (leftIsGround && (v === left || (tall(v) && tall(left)))) continue;
          options.push(v);
        }
        decoration[i] = Tile.DECO_GROUND_BASE + rng.pick(options);
        continue;
      }

      // ceiling decoration: hanging below solid, needs at least one more air tile below
      if (at(x, y - 1) === Collision.Solid && isAir(x, y + 1) && rng.chance(0.3 * density)) {
        const left = x > 0 ? decoration[i - 1] - Tile.DECO_CEILING_BASE : -1;
        const options: number[] = [];
        for (let v = 0; v < Tile.DECO_CEILING_COUNT; v++) if (v !== left) options.push(v);
        decoration[i] = Tile.DECO_CEILING_BASE + rng.pick(options);
      }
    }
  }

  // background wall decoration: open air (3x3 without solids), spaced out
  for (let y = 1; y < rows - 1; y++) {
    for (let x = 1; x < columns - 1; x++) {
      const i = y * columns + x;
      if (reserved[i] || !isAir(x, y)) continue;
      let open = true;
      for (let dy = -1; dy <= 1 && open; dy++) for (let dx = -1; dx <= 1; dx++) if (at(x + dx, y + dy) === Collision.Solid) open = false;
      if (!open) continue;
      let crowded = false;
      for (let dy = -2; dy <= 2 && !crowded; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < columns && ny < rows && background[ny * columns + nx] >= 0) crowded = true;
        }
      }
      if (crowded) continue;
      if (rng.chance(0.045 * density)) background[i] = Tile.DECO_WALL_BASE + rng.int(0, Tile.DECO_WALL_COUNT - 1);
    }
  }

  return { background, decoration };
}
