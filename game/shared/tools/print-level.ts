// Debug: print a generated level as ASCII.
//
//   npx esbuild game/shared/tools/print-level.ts --bundle --platform=node --log-level=warning | node - <SEED> [index|from-to] [easy|normal|hard]
//
// (Node's built-in type stripping cannot run the core directly because types.ts uses a const enum.)
//
// Legend: # solid  = platform  . air  ^ spikes (floor)  v spikes (ceiling)  D door  o coin
//         T spring  ~ crumbling platform  M mousetrap  P pot
//         S spawnLeft  s spawnRight  * A* path nodes (spawnLeft -> right door)

import { Collision, Difficulty, DIFFICULTIES, LevelData } from '../types';
import { generateLevel } from '../level/generate';

export function levelToAscii(level: LevelData, showPath = true): string {
  const { columns, rows } = level;
  const grid: string[][] = [];
  for (let y = 0; y < rows; y++) {
    const row: string[] = [];
    for (let x = 0; x < columns; x++) {
      const c = level.collision[y * columns + x];
      const solidBelow = y + 1 >= rows || level.collision[(y + 1) * columns + x] === Collision.Solid;
      row.push(
        c === Collision.Solid
          ? '#'
          : c === Collision.Platform
            ? '='
            : c === Collision.Spring
              ? 'T'
              : c === Collision.Crumble
                ? '~'
                : c === Collision.Hazard
                  ? solidBelow ? '^' : 'v'
                  : '.',
      );
    }
    grid.push(row);
  }
  if (showPath) for (const p of level.debugPath ?? []) grid[p.y][p.x] = '*';
  for (const d of level.doors) {
    grid[d.ty][d.tx] = 'D';
    grid[d.ty - 1][d.tx] = 'D';
  }
  for (const c of level.coins) grid[c.ty][c.tx] = 'o';
  for (const t of level.traps ?? []) {
    if (t.kind === 'mousetrap') grid[t.ty][t.tx] = 'M';
    if (t.kind === 'pot') grid[t.ty][t.tx] = 'P';
  }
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
  const difficulty = (DIFFICULTIES.includes(args[2] as Difficulty) ? args[2] : 'normal') as Difficulty;
  const themes = ['meadow', 'cave', 'snow', 'night'];
  for (let i = from; i <= to; i++) {
    const t0 = performance.now();
    const level = generateLevel(seed, i, themes, difficulty);
    const ms = performance.now() - t0;
    console.log(
      `\n${seed} #${i} [${level.difficulty}]  ${level.columns}x${level.rows}  spikes=${level.collision.filter((c) => c === Collision.Hazard).length}  theme=${level.themeId}  coins=${level.coins.length}  attempts=${level.attempts}  ${ms.toFixed(1)} ms`,
    );
    console.log(levelToAscii(level));
  }
}
