// Micro pass 1: turn the collision grid into atlas indices (see Tile in types.ts), spikes included.
// Spring pads are drawn as ordinary ground (the pad sprite comes from the trap sheet); crumbling
// platforms and mousetraps are left empty (-1) because the client draws them with their state.

import { Collision, Tile } from '../types';

/**
 * Terrain + platform layer.
 * Solid tiles use the 4-bit neighbour mask N=1, E=2, S=4, W=8 (outside the level counts as solid, so
 * borders blend in). Fully surrounded tiles with an air diagonal get an inner-corner tile.
 */
export function autotile(collision: readonly number[], columns: number, rows: number, mousetraps: ReadonlySet<number> = new Set()): number[] {
  const solid = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= columns || y >= rows) return true;
    const c = collision[y * columns + x];
    return c === Collision.Solid || c === Collision.Spring;
  };
  const platform = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < columns && y < rows && collision[y * columns + x] === Collision.Platform;

  const tiles = new Array<number>(columns * rows).fill(-1);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      const c = collision[i];
      if (c === Collision.Solid || c === Collision.Spring) {
        const mask =
          (solid(x, y - 1) ? 1 : 0) | (solid(x + 1, y) ? 2 : 0) | (solid(x, y + 1) ? 4 : 0) | (solid(x - 1, y) ? 8 : 0);
        let tile: number = Tile.SOLID_BASE + mask;
        if (mask === 15) {
          if (!solid(x + 1, y - 1)) tile = Tile.INNER_NE;
          else if (!solid(x - 1, y - 1)) tile = Tile.INNER_NW;
          else if (!solid(x + 1, y + 1)) tile = Tile.INNER_SE;
          else if (!solid(x - 1, y + 1)) tile = Tile.INNER_SW;
        }
        tiles[i] = tile;
      } else if (c === Collision.Platform) {
        const l = platform(x - 1, y);
        const r = platform(x + 1, y);
        tiles[i] = l && r ? Tile.PLATFORM_MID : r ? Tile.PLATFORM_LEFT : l ? Tile.PLATFORM_RIGHT : Tile.PLATFORM_SINGLE;
      } else if (c === Collision.Hazard && !mousetraps.has(i)) {
        // spikes stand on solid ground, otherwise they hang from the ceiling
        tiles[i] = solid(x, y + 1) ? Tile.SPIKES_UP : Tile.SPIKES_DOWN;
      }
    }
  }
  return tiles;
}
