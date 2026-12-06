// Helpers for the specs (not exported from index.ts).
import { Collision, LevelData } from './types';

/** Build a LevelData from ASCII rows: '#' solid, '=' platform, 'T' spring, '~' crumbling platform, '^' hazard, everything else air. */
export function levelFromAscii(rows: string[]): LevelData {
  const columns = rows[0].length;
  const collision: number[] = [];
  const value: Record<string, number> = {
    '#': Collision.Solid,
    '=': Collision.Platform,
    T: Collision.Spring,
    '~': Collision.Crumble,
    '^': Collision.Hazard,
  };
  for (const r of rows) for (const ch of r) collision.push(value[ch] ?? Collision.Air);
  const empty = new Array<number>(collision.length).fill(-1);
  return {
    seed: 'TEST',
    index: 0,
    difficulty: 'normal',
    themeId: 'meadow',
    columns,
    rows: rows.length,
    collision,
    background: empty,
    tiles: empty,
    decoration: empty,
    doors: [],
    coins: [],
    spawnLeft: { x: 1, y: 1 },
    spawnRight: { x: 1, y: 1 },
    attempts: 1,
  };
}
