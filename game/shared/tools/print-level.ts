// Debug: print a generated level as ASCII.
//
//   npx esbuild game/shared/tools/print-level.ts --bundle --platform=node --log-level=warning | node - <SEED> [index|from-to]
//
// (Node's built-in type stripping cannot run the core directly because types.ts uses a const enum.)
//
// Legend: # solid  = platform  . air  D door  o coin  S spawnLeft  s spawnRight  * A* path (spawnLeft -> right door)

import { Collision, LevelData } from '../types';
import { generateLevel } from '../level/generate';

export function levelToAscii(level: LevelData, showPath = true): string {
  const { columns, rows } = level;
  const grid: string[][] = [];
  for (let y = 0; y < rows; y++) {
    const row: string[] = [];
    for (let x = 0; x < columns; x++) {
      const c = level.collision[y * columns + x];
      row.push(c === Collision.Solid ? '#' : c === Collision.Platform ? '=' : '.');
    }
    grid.push(row);
  }
  if (showPath) for (const p of level.debugPath ?? []) grid[p.y][p.x] = '*';
  for (const d of level.doors) {
    grid[d.ty][d.tx] = 'D';
    grid[d.ty - 1][d.tx] = 'D';
  }
  for (const c of level.coins) grid[c.ty][c.tx] = 'o';
  grid[level.spawnLeft.y][level.spawnLeft.x] = 'S';
  grid[level.spawnRight.y][level.spawnRight.x] = 's';
  return grid.map((r) => r.join('')).join('\n');
}

declare const process: { argv: string[] } | undefined;

const args = typeof process !== 'undefined' ? process.argv.slice(2) : [];
if (args.length > 0 || (typeof process !== 'undefined' && process.argv[1]?.includes('print-level'))) {
  const seed = args[0] ?? 'MIAU-7F3A';
  const range = (args[1] ?? '0-3').split('-').map(Number);
  const from = range[0];
  const to = range.length > 1 ? range[1] : range[0];
  const themes = ['meadow', 'cave', 'snow', 'night'];
  for (let i = from; i <= to; i++) {
    const t0 = performance.now();
    const level = generateLevel(seed, i, themes);
    const ms = performance.now() - t0;
    console.log(
      `\n${seed} #${i}  ${level.columns}x${level.rows}  theme=${level.themeId}  coins=${level.coins.length}  attempts=${level.attempts}  ${ms.toFixed(1)} ms`,
    );
    console.log(levelToAscii(level));
  }
}
