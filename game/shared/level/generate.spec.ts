import { describe, expect, it } from 'vitest';
import { generateLevel, levelColumns, themeForLevel } from './generate';
import { flightTemplates, Reachability, templateInput } from './reachability';
import { Collision, LEVEL_ROWS, LevelData, PLAYER_HEIGHT, PLAYER_WIDTH, TILE_SIZE, Tile } from '../types';
import { createPlayer, stepPlayer } from '../physics';

const THEMES = ['meadow', 'cave', 'snow', 'night'];
const SEEDS = 300;
const MAX_INDEX = 10;

function at(level: LevelData, x: number, y: number): number {
  return level.collision[y * level.columns + x];
}

describe('generateLevel', () => {
  it('is deterministic (same seed -> byte-identical JSON)', () => {
    for (const seed of ['MIAU-7F3A', 'KATER-0001', 'X']) {
      for (let i = 0; i <= 6; i++) {
        expect(JSON.stringify(generateLevel(seed, i, THEMES))).toBe(JSON.stringify(generateLevel(seed, i, THEMES)));
      }
    }
    expect(JSON.stringify(generateLevel('A', 3, THEMES))).not.toBe(JSON.stringify(generateLevel('B', 3, THEMES)));
  });

  it('levelColumns grows and themes change every 2 levels', () => {
    expect(levelColumns(0)).toBe(34);
    expect(levelColumns(8)).toBe(66);
    expect(levelColumns(50)).toBe(66);
    for (let i = 1; i < 10; i++) expect(levelColumns(i)).toBeGreaterThanOrEqual(levelColumns(i - 1));
    expect(themeForLevel(0, THEMES)).toBe('meadow');
    expect(themeForLevel(1, THEMES)).toBe('meadow');
    expect(themeForLevel(2, THEMES)).toBe('cave');
    expect(themeForLevel(9, THEMES)).toBe('meadow');
    expect(themeForLevel(3, [])).toBe('meadow');
  });

  it(`${SEEDS} seeds x levels 0..${MAX_INDEX}: structure, doors, paths, coins, spawns`, () => {
    let maxMs = 0;
    let totalMs = 0;
    let count = 0;
    const attempts = new Map<number, number>();
    for (let s = 0; s < SEEDS; s++) {
      const seed = `SEED-${s}`;
      for (let index = 0; index <= MAX_INDEX; index++) {
        const t0 = performance.now();
        const level = generateLevel(seed, index, THEMES);
        const ms = performance.now() - t0;
        maxMs = Math.max(maxMs, ms);
        totalMs += ms;
        count++;
        attempts.set(level.attempts, (attempts.get(level.attempts) ?? 0) + 1);
        const ctx = `${seed}#${index}`;
        const { columns, rows } = level;

        // arrays
        expect(rows, ctx).toBe(LEVEL_ROWS);
        expect(columns, ctx).toBe(levelColumns(index));
        for (const arr of [level.collision, level.background, level.tiles, level.decoration]) {
          expect(arr.length, ctx).toBe(columns * rows);
        }
        let badTiles = 0;
        for (let i = 0; i < columns * rows; i++) {
          const c = level.collision[i];
          const t = level.tiles[i];
          if (c === Collision.Solid) badTiles += t >= Tile.SOLID_BASE && t <= Tile.INNER_SW ? 0 : 1;
          else if (c === Collision.Platform) badTiles += t >= Tile.PLATFORM_LEFT && t <= Tile.PLATFORM_SINGLE ? 0 : 1;
          else if (c === Collision.Air) badTiles += t === -1 ? 0 : 1;
          else badTiles++;
        }
        expect(badTiles, ctx).toBe(0);

        // doors
        const left = level.doors.find((d) => d.side === 'left');
        const right = level.doors.find((d) => d.side === 'right');
        expect(right, ctx).toBeDefined();
        expect(level.doors.length, ctx).toBe(index === 0 ? 1 : 2);
        expect(right!.tx, ctx).toBe(columns - 1);
        for (const d of level.doors) {
          expect(at(level, d.tx, d.ty), ctx).toBe(Collision.Air);
          expect(at(level, d.tx, d.ty - 1), ctx).toBe(Collision.Air);
          expect(at(level, d.tx, d.ty + 1), ctx).toBe(Collision.Solid);
        }
        if (index > 0) expect(left!.tx, ctx).toBe(0);

        // spawns on solid ground, >= 2 tiles from doors
        for (const sp of [level.spawnLeft, level.spawnRight]) {
          expect(at(level, sp.x, sp.y), ctx).toBe(Collision.Air);
          expect(at(level, sp.x, sp.y + 1), ctx).toBe(Collision.Solid);
          for (const d of level.doors) expect(Math.abs(sp.x - d.tx), ctx).toBeGreaterThanOrEqual(2);
        }

        // paths (independent A* run)
        const reach = new Reachability(level);
        expect(reach.findPath(level.spawnLeft, { x: right!.tx, y: right!.ty }), ctx).not.toBeNull();
        if (left) expect(reach.findPath(level.spawnRight, { x: left.tx, y: left.ty }), ctx).not.toBeNull();
        expect(level.debugPath?.length ?? 0, ctx).toBeGreaterThan(1);

        // coins: reachable from spawnLeft, unique ids, not in doors, enough of them
        const coinCells = reach.coinCellsFrom(reach.flood(level.spawnLeft));
        expect(level.coins.length, ctx).toBeGreaterThanOrEqual(8);
        expect(level.coins.length, ctx).toBeLessThanOrEqual(20);
        const ids = new Set<string>();
        level.coins.forEach((c, i) => {
          expect(c.id, ctx).toBe(`c${i}`);
          ids.add(c.id);
          expect(coinCells.has(c.ty * columns + c.tx), `${ctx} coin ${c.id}`).toBe(true);
          expect(at(level, c.tx, c.ty), ctx).toBe(Collision.Air);
          for (const d of level.doors) expect(c.tx === d.tx && (c.ty === d.ty || c.ty === d.ty - 1), ctx).toBe(false);
        });
        expect(ids.size, ctx).toBe(level.coins.length);
      }
    }
    const avg = totalMs / count;
    // eslint-disable-next-line no-console
    console.log(`generated ${count} levels: avg ${avg.toFixed(2)} ms, max ${maxMs.toFixed(1)} ms, attempts`, Object.fromEntries(attempts));
    expect(avg).toBeLessThan(30);
  }, 120_000);

  it('every edge of the jump graph is confirmed by the real physics', () => {
    let checked = 0;
    for (let s = 0; s < 6; s++) {
      for (const index of [0, 4, 8]) {
        const level = generateLevel(`PHYS-${s}`, index, THEMES);
        const reach = new Reachability(level);
        const nodes = reach.flood(level.spawnLeft);
        for (const node of nodes) {
          const x = node % level.columns;
          const y = Math.floor(node / level.columns);
          for (const t of flightTemplates()) {
            const starts: number[] = t.kind === 'fall' ? [x - 1, x + 1] : [x];
            for (const sx of starts) {
              if (t.kind === 'fall' && (at(level, sx, y) === Collision.Solid || reach.isStanding(sx, y))) continue;
              if (t.kind === 'drop' && at(level, x, y + 1) !== Collision.Platform) continue;
              const hit = reach.replay(t, sx, y);
              if (!hit) continue;
              const p = createPlayer({ x: sx, y });
              if (t.kind === 'fall') p.onGround = false;
              let landed = -1;
              for (let f = 0; f < 200; f++) {
                stepPlayer(p, templateInput(t.spec, f), level);
                if (p.onGround) {
                  const cx = Math.floor((p.x + PLAYER_WIDTH / 2) / TILE_SIZE);
                  const cy = Math.floor((p.y + PLAYER_HEIGHT - 1) / TILE_SIZE);
                  landed = cy * level.columns + cx;
                  break;
                }
              }
              expect(landed, `${level.seed}#${index} from ${sx},${y} ${JSON.stringify(t.spec)}`).toBe(hit.node);
              checked++;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  }, 120_000);
});

describe('reachability', () => {
  it('detects soft-locks (a pit you cannot leave)', () => {
    const rows = [
      '##############',
      '#............#',
      '#............#',
      '#............#',
      '#............#',
      '#............#',
      '#............#',
      '#####...######',
      '#####...######',
      '#####...######',
      '#####...######',
      '##############',
    ];
    const level = { columns: rows[0].length, rows: rows.length, collision: [] as number[] };
    for (const r of rows) for (const ch of r) level.collision.push(ch === '#' ? Collision.Solid : Collision.Air);
    const reach = new Reachability(level);
    const all = reach.flood({ x: 2, y: 6 });
    expect(all.has(10 * level.columns + 6)).toBe(true); // can fall into the pit
    const back = reach.canReach(all, 6 * level.columns + 2);
    expect(back.has(10 * level.columns + 6)).toBe(false); // 4 deep: no way out
    expect(back.has(6 * level.columns + 11)).toBe(true);
    expect(reach.findPath({ x: 2, y: 6 }, { x: 11, y: 6 })).not.toBeNull(); // but you can jump over it
  });
});
