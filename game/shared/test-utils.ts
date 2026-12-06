// Helpers for the specs (not exported from index.ts).
import { Collision, LevelData } from './types';

/** Build a LevelData from ASCII rows: '#' solid, '=' platform, everything else air. */
export function levelFromAscii(rows: string[]): LevelData {
  const columns = rows[0].length;
  const collision: number[] = [];
  for (const r of rows) for (const ch of r) collision.push(ch === '#' ? Collision.Solid : ch === '=' ? Collision.Platform : Collision.Air);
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
