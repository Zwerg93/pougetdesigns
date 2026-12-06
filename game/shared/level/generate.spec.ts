import { describe, expect, it } from 'vitest';
import { generateLevel, levelColumns, themeForLevel } from './generate';
import { flightTemplates, launchFromSpring, Reachability, templateInput } from './reachability';
import { Collision, Difficulty, DIFFICULTIES, LEVEL_ROWS, LevelData, MAX_FLOORS, PLAYER_HEIGHT, PLAYER_WIDTH, TILE_SIZE, Tile } from '../types';
import { createPlayer, PHYSICS, stepPlayer, touchingHazard } from '../physics';
import { hashString } from '../seed';

const THEMES = ['meadow', 'cave', 'snow', 'night'];
const SEEDS: Record<Difficulty, number> = { easy: 100, normal: 150, hard: 100 };
const MAX_INDEX = 10;

/**
 * hashString(JSON) of 'normal' levels (seeds x index 0..10), recorded with the room-grid generator (v2).
 * Guards against accidental changes: a generator change changes every existing world, so update this
 * list only on purpose (and mention it in the contract).
 */
const NORMAL_SNAPSHOT_SEEDS = ['MIAU-7F3A', 'KATER-01', 'PFOTE-42', 'SNAP-1', 'SNAP-2'];
const NORMAL_SNAPSHOT: string[] = [
  'd68ae535', '2cab653b', 'e4a12261', '09fe8e40', '607c61a4', '26bfaede', '4b29750c', '5fe195c7', '69c51f2e', '5cb09cf3', 'b65896bb',
  '7d7688b1', 'e127cc2b', 'ee44fff8', 'fc14646f', '736a80bd', 'f30c9d3b', '2914f396', 'f16b73d0', '3c5780f6', '3eec3449', '2fd5069f',
  'f9ec05cd', '9a075e2e', '840d78c0', '45c0379f', '7b377b8f', 'e6ea1d5c', '99ecb4ae', 'ded7e241', '8c4a675b', '48c248e2', '9b233dbc',
  '08cfeee5', '3c567dae', 'c5548189', '8e27602d', '351701f8', '31c44d6b', '129de3e7', 'ac96cdaf', '83836b1f', '8e6b4f7e', '54fc5009',
  '7922e68e', 'ddc42738', 'a077d162', '763215e4', 'ffd7419c', '56e5f2cd', 'edbcfaca', '22640fd7', 'b98c3de3', '560e3e31', 'e27fdcbd',
];

/** Number of non-walking steps (jumps, falls, drops) in the A* debug path. */
function pathJumps(level: LevelData): number {
  const p = level.debugPath ?? [];
  let n = 0;
  for (let k = 1; k < p.length; k++) if (!(Math.abs(p[k].x - p[k - 1].x) === 1 && p[k].y === p[k - 1].y)) n++;
  return n;
}

/** Spike tiles (hazards that are not mousetraps). */
function hazards(level: LevelData): number {
  const traps = new Set((level.traps ?? []).filter((t) => t.kind === 'mousetrap').map((t) => t.ty * level.columns + t.tx));
  return level.collision.filter((c, i) => c === Collision.Hazard && !traps.has(i)).length;
}

function trapCount(level: LevelData, kind: string): number {
  return (level.traps ?? []).filter((t) => t.kind === kind).length;
}

function at(level: LevelData, x: number, y: number): number {
  return level.collision[y * level.columns + x];
}

describe('generateLevel', () => {
  it('is deterministic per difficulty (same seed -> byte-identical JSON)', () => {
    for (const difficulty of DIFFICULTIES) {
      for (const seed of ['MIAU-7F3A', 'KATER-0001', 'X']) {
        for (let i = 0; i <= 6; i++) {
          const a = generateLevel(seed, i, THEMES, difficulty);
          expect(a.difficulty).toBe(difficulty);
          expect(JSON.stringify(a)).toBe(JSON.stringify(generateLevel(seed, i, THEMES, difficulty)));
        }
      }
      expect(JSON.stringify(generateLevel('A', 3, THEMES, difficulty))).not.toBe(JSON.stringify(generateLevel('B', 3, THEMES, difficulty)));
    }
    // difficulties are separate worlds
    expect(JSON.stringify(generateLevel('A', 3, THEMES, 'easy').collision)).not.toBe(JSON.stringify(generateLevel('A', 3, THEMES, 'hard').collision));
    // default = normal
    expect(JSON.stringify(generateLevel('A', 2, THEMES))).toBe(JSON.stringify(generateLevel('A', 2, THEMES, 'normal')));
  });

  it("'normal' levels match the recorded snapshot (no accidental generator changes)", () => {
    const hashes: string[] = [];
    for (const seed of NORMAL_SNAPSHOT_SEEDS) {
      for (let i = 0; i <= 10; i++) {
        hashes.push(hashString(JSON.stringify(generateLevel(seed, i, THEMES, 'normal'))).toString(16).padStart(8, '0'));
      }
    }
    expect(hashes).toEqual(NORMAL_SNAPSHOT);
  });

  it('levelColumns grows and themes change every 2 levels', () => {
    expect(levelColumns(0)).toBe(34);
    expect(levelColumns(8)).toBe(66);
    expect(levelColumns(50)).toBe(66);
    for (const d of DIFFICULTIES) {
      for (let i = 1; i < 12; i++) expect(levelColumns(i, d)).toBeGreaterThanOrEqual(levelColumns(i - 1, d));
      for (let i = 0; i < 12; i++) expect((levelColumns(i, d) - 2) % 4).toBe(0);
    }
    for (let i = 0; i < 12; i++) {
      expect(levelColumns(i, 'easy')).toBeLessThan(levelColumns(i, 'normal'));
      expect(levelColumns(i, 'normal')).toBeLessThan(levelColumns(i, 'hard'));
    }
    // more floors -> narrower levels, never below 6 chunks
    for (const d of DIFFICULTIES) {
      for (let i = 0; i < 12; i++) {
        expect(levelColumns(i, d, 2)).toBeLessThanOrEqual(levelColumns(i, d, 1));
        expect(levelColumns(i, d, 3)).toBeLessThanOrEqual(levelColumns(i, d, 2));
        expect(levelColumns(i, d, 3)).toBeGreaterThanOrEqual(26);
      }
    }
    expect(themeForLevel(0, THEMES)).toBe('meadow');
    expect(themeForLevel(1, THEMES)).toBe('meadow');
    expect(themeForLevel(2, THEMES)).toBe('cave');
    expect(themeForLevel(9, THEMES)).toBe('meadow');
    expect(themeForLevel(3, [])).toBe('meadow');
  });

  it.each(DIFFICULTIES)('%s: many seeds x levels 0..10: structure, doors, paths, coins, spawns, spikes', (difficulty) => {
    let maxMs = 0;
    let totalMs = 0;
    let count = 0;
    const attempts = new Map<number, number>();
    for (let s = 0; s < SEEDS[difficulty]; s++) {
      const seed = `SEED-${s}`;
      for (let index = 0; index <= MAX_INDEX; index++) {
        const t0 = performance.now();
        const level = generateLevel(seed, index, THEMES, difficulty);
        const ms = performance.now() - t0;
        maxMs = Math.max(maxMs, ms);
        totalMs += ms;
        count++;
        attempts.set(level.attempts, (attempts.get(level.attempts) ?? 0) + 1);
        const ctx = `${seed}#${index}/${difficulty}`;
        const { columns, rows } = level;

        // arrays
        const floors = rows / LEVEL_ROWS;
        expect(Number.isInteger(floors) && floors >= 1 && floors <= MAX_FLOORS, ctx).toBe(true);
        expect(columns, ctx).toBe(levelColumns(index, difficulty, floors));
        expect(level.difficulty, ctx).toBe(difficulty);
        for (const arr of [level.collision, level.background, level.tiles, level.decoration]) {
          expect(arr.length, ctx).toBe(columns * rows);
        }
        const traps = level.traps ?? [];
        const trapAt = new Map(traps.map((t) => [t.ty * columns + t.tx, t]));
        traps.forEach((t, i) => expect(t.id, ctx).toBe(`t${i}`));
        let badTiles = 0;
        for (let i = 0; i < columns * rows; i++) {
          const c = level.collision[i];
          const t = level.tiles[i];
          const trap = trapAt.get(i);
          if (c === Collision.Solid || c === Collision.Spring) badTiles += t >= Tile.SOLID_BASE && t <= Tile.INNER_SW ? 0 : 1;
          else if (c === Collision.Platform) badTiles += t >= Tile.PLATFORM_LEFT && t <= Tile.PLATFORM_SINGLE ? 0 : 1;
          else if (c === Collision.Air) badTiles += t === -1 ? 0 : 1;
          if (c === Collision.Spring || c === Collision.Crumble) badTiles += trap?.kind === (c === Collision.Spring ? 'spring' : 'crumble') ? 0 : 1;
          if (c === Collision.Crumble) badTiles += t === -1 ? 0 : 1;
          if (c === Collision.Spring) badTiles += level.collision[i - columns] === Collision.Air ? 0 : 1;
          if (c === Collision.Hazard) {
            const x = i % columns;
            const y = Math.floor(i / columns);
            const below = y + 1 >= rows || level.collision[i + columns] === Collision.Solid;
            if (trap) badTiles += trap.kind === 'mousetrap' && below && t === -1 ? 0 : 1;
            else badTiles += t === (below ? Tile.SPIKES_UP : Tile.SPIKES_DOWN) ? 0 : 1;
            badTiles += level.decoration[i] === -1 ? 0 : 1; // no decoration on spikes
            badTiles += x >= 4 && x <= columns - 5 ? 0 : 1; // not directly in front of doors
            for (const sp of [level.spawnLeft, level.spawnRight]) badTiles += sp.x === x && sp.y === y ? 1 : 0;
          }
          if (c > Collision.Crumble) badTiles++;
        }
        for (const t of traps) {
          if (t.kind === 'pot') {
            badTiles += at(level, t.tx, t.ty) === Collision.Air && at(level, t.tx, t.ty - 1) === Collision.Solid ? 0 : 1;
          }
        }
        expect(badTiles, ctx).toBe(0);
        if (difficulty !== 'hard') expect(hazards(level), ctx).toBe(0);
        if (difficulty === 'easy') {
          expect(trapCount(level, 'mousetrap') + trapCount(level, 'pot'), ctx).toBe(0);
        }
        // the guaranteed path never stands in spikes (the A* itself treats spikes as deadly)
        for (const p of level.debugPath ?? []) expect(at(level, p.x, p.y), ctx).not.toBe(Collision.Hazard);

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
          expect(d.ty % LEVEL_ROWS, ctx).toBe(9);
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
        expect(level.coins.length, ctx).toBeLessThanOrEqual(26);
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
    console.log(`${difficulty}: generated ${count} levels: avg ${avg.toFixed(2)} ms, max ${maxMs.toFixed(1)} ms, attempts`, Object.fromEntries(attempts));
    expect(avg).toBeLessThan(40);
  }, 300_000);

  it('hard is measurably harder than normal, normal harder than easy', () => {
    const stats = (d: Difficulty) => {
      let cols = 0;
      let jumps = 0;
      let spikes = 0;
      let n = 0;
      for (let s = 0; s < 40; s++) {
        for (let i = 0; i <= MAX_INDEX; i++) {
          const level = generateLevel(`METRIC-${s}`, i, THEMES, d);
          cols += level.columns;
          jumps += pathJumps(level);
          spikes += hazards(level);
          n++;
        }
      }
      return { cols: cols / n, jumps: jumps / n, spikes: spikes / n };
    };
    const easy = stats('easy');
    const normal = stats('normal');
    const hard = stats('hard');
    // eslint-disable-next-line no-console
    console.log('metrics', { easy, normal, hard });
    expect(easy.cols).toBeLessThan(normal.cols);
    expect(normal.cols).toBeLessThan(hard.cols);
    expect(easy.jumps).toBeLessThan(normal.jumps);
    expect(normal.jumps).toBeLessThan(hard.jumps);
    expect(easy.spikes).toBe(0);
    expect(normal.spikes).toBe(0);
    expect(hard.spikes).toBeGreaterThan(3);
    // spikes grow with the index on hard
    let early = 0;
    let late = 0;
    for (let s = 0; s < 30; s++) {
      early += hazards(generateLevel(`SPK-${s}`, 0, THEMES, 'hard'));
      late += hazards(generateLevel(`SPK-${s}`, 8, THEMES, 'hard'));
    }
    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(early * 2);
  }, 120_000);

  it('room grid: multi-floor levels really use several floors; traps scale with the difficulty', () => {
    const lethal: Record<Difficulty, number> = { easy: 0, normal: 0, hard: 0 };
    const springs: Record<Difficulty, number> = { easy: 0, normal: 0, hard: 0 };
    let multi = 0;
    let spanning = 0;
    for (const d of DIFFICULTIES) {
      for (let s = 0; s < 25; s++) {
        for (let i = 0; i <= MAX_INDEX; i++) {
          const level = generateLevel(`ROOMS-${s}`, i, THEMES, d);
          lethal[d] += trapCount(level, 'mousetrap') + trapCount(level, 'pot') + hazards(level);
          springs[d] += trapCount(level, 'spring');
          const floors = level.rows / LEVEL_ROWS;
          if (floors < 2) continue;
          multi++;
          const reach = new Reachability(level);
          const used = new Set([...reach.flood(level.spawnLeft)].map((n) => Math.floor(Math.floor(n / level.columns) / LEVEL_ROWS)));
          if (used.size >= 2) spanning++;
          // every reachable spring pad launches somewhere
          for (const t of level.traps ?? []) {
            if (t.kind !== 'spring') continue;
            expect(reach.isSpringNode(t.tx, t.ty - 1), `${level.seed}#${i}/${d} spring ${t.id}`).toBe(true);
          }
        }
      }
    }
    // eslint-disable-next-line no-console
    console.log('rooms', { multi, spanning, lethal, springs });
    expect(multi).toBeGreaterThan(200);
    expect(spanning / multi).toBeGreaterThan(0.95);
    expect(lethal.easy).toBe(0);
    expect(lethal.normal).toBeGreaterThan(100);
    expect(lethal.hard).toBeGreaterThan(lethal.normal * 2);
    expect(springs.easy).toBeGreaterThan(0);
  }, 120_000);

  it('every edge of the jump graph is confirmed by the real physics', () => {
    let checked = 0;
    for (let s = 0; s < 6; s++) {
      for (const [index, difficulty] of [
        [0, 'normal'],
        [4, 'normal'],
        [8, 'normal'],
        [2, 'hard'],
        [8, 'hard'],
        [5, 'easy'],
      ] as const) {
        const level = generateLevel(`PHYS-${s}`, index, THEMES, difficulty);
        const reach = new Reachability(level);
        const nodes = reach.flood(level.spawnLeft);
        for (const node of nodes) {
          const x = node % level.columns;
          const y = Math.floor(node / level.columns);
          for (const t of flightTemplates()) {
            const spring = reach.isSpringNode(x, y);
            if ((t.kind === 'spring') !== spring) continue;
            const starts: number[] = t.kind === 'fall' ? [x - 1, x + 1] : [x];
            for (const sx of starts) {
              const sc = at(level, sx, y);
              if (t.kind === 'fall' && (sc === Collision.Solid || sc === Collision.Hazard || reach.isStanding(sx, y))) continue;
              const below = at(level, x, y + 1);
              if (t.kind === 'drop' && below !== Collision.Platform && below !== Collision.Crumble) continue;
              const hit = reach.replay(t, sx, y);
              if (!hit) continue;
              const p = createPlayer({ x: sx, y });
              if (t.kind === 'fall') p.onGround = false;
              if (t.kind === 'spring') launchFromSpring(p, t.spec.offset ?? 0);
              let landed = -1;
              let spiked = false;
              for (let f = 0; f < 200; f++) {
                stepPlayer(p, templateInput(t.spec, f), level);
                if (touchingHazard(p, level)) spiked = true;
                // landing on a spring pad launches right away: onGround is already false again
                const bounced = p.springing === true && p.vy === -PHYSICS.springVelocity;
                if (p.onGround || bounced) {
                  const cx = Math.floor((p.x + PLAYER_WIDTH / 2) / TILE_SIZE);
                  const cy = Math.floor((p.y + PLAYER_HEIGHT - 1) / TILE_SIZE);
                  landed = cy * level.columns + cx;
                  break;
                }
              }
              const ctx = `${level.seed}#${index}/${difficulty} from ${sx},${y} ${JSON.stringify(t.spec)}`;
              expect(landed, ctx).toBe(hit.node);
              expect(spiked, ctx).toBe(false);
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
