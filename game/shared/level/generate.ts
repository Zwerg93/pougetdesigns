// Level generator: chunk WFC (macro layout) -> rasterise -> doors/spawns -> reachability (A*) ->
// spikes (hard) -> coins -> auto-tiling + decoration (micro pass).
// Deterministic: all randomness comes from createRng. Difficulty 'normal' is byte-identical to the
// generator before difficulties existed (same seed stream, same weights, hard-only chunks get weight 0).

import { CoinSpawn, Collision, DEFAULT_DIFFICULTY, Difficulty, DoorSpawn, LEVEL_ROWS, LevelData, Point } from '../types';
import { createRng, levelSeed, Rng } from '../seed';
import { Band, BAND_COUNT, CHUNKS, CHUNK_SIZE, ChunkTag, chunkIndex, fitsHorizontally, fitsVertically } from './chunks';
import { buildModel, solveWfc, WfcModel } from './wfc';
import { Reachability } from './reachability';
import { autotile } from './autotile';
import { decorate } from './decorate';

/** Generation attempts before the guaranteed-playable fallback layout is used. */
export const MAX_ATTEMPTS = 16;
/** Row the player stands in at both doors / spawns (surface of the pinned 'flat2' entrance chunk). */
export const DOOR_ROW = 9;
const DEFAULT_THEME = 'meadow';

/** Index clamped to 0..cap. */
function steps(index: number, cap: number): number {
  return Math.min(Math.max(0, Math.floor(index)), cap);
}

/**
 * Level width in tiles (always 2 + a multiple of CHUNK_SIZE):
 * easy 26..50, normal 34..66, hard 42..74 (+4 per level).
 */
export function levelColumns(index: number, difficulty: Difficulty = DEFAULT_DIFFICULTY): number {
  if (difficulty === 'easy') return 2 + CHUNK_SIZE * (6 + steps(index, 6));
  if (difficulty === 'hard') return 2 + CHUNK_SIZE * (10 + steps(index, 8));
  return 2 + CHUNK_SIZE * (8 + steps(index, 8));
}

/** Themes change every two levels and cycle through the list. */
export function themeForLevel(index: number, themeIds: readonly string[]): string {
  if (themeIds.length === 0) return DEFAULT_THEME;
  const i = Math.floor(Math.max(0, index) / 2) % themeIds.length;
  return themeIds[i];
}

/** Number of coins in a level of the given width (8..20; hard gets 2 extra). */
export function coinCount(columns: number, difficulty: Difficulty = DEFAULT_DIFFICULTY): number {
  const base = Math.max(8, Math.min(20, 8 + Math.floor((columns - 34) / 3)));
  return difficulty === 'hard' ? Math.min(20, base + 2) : base;
}

/** Numeric seed of a level: 'normal' keeps the original seed stream, other difficulties are separate worlds. */
export function difficultyLevelSeed(worldSeed: string, index: number, difficulty: Difficulty): number {
  return levelSeed(difficulty === 'normal' ? worldSeed : `${worldSeed}:${difficulty}`, index);
}

// ---------------------------------------------------------------------------------------------- WFC model

const TAG_SCALE: Record<ChunkTag, (d: number) => number> = {
  air: () => 1,
  flat: (d) => 1 - 0.5 * d,
  step: (d) => 1.3 + 0.6 * d,
  step2: (d) => 0.5 + 1.2 * d,
  pit: (d) => 0.5 + 1.2 * d,
  platform: (d) => 0.9 + 1.0 * d,
  hill: (d) => 1 + 1.2 * d,
  ceiling: () => 1,
};

/** Extra per-tag factors on top of TAG_SCALE (normal = 1 everywhere). */
const EASY_SCALE: Record<ChunkTag, number> = {
  air: 1.2,
  flat: 2.2,
  step: 1.2,
  step2: 0.15,
  pit: 0.25,
  platform: 0.35,
  hill: 0.6,
  ceiling: 0.6,
};
const HARD_SCALE: Record<ChunkTag, number> = {
  air: 0.8,
  flat: 0.35,
  step: 1.2,
  step2: 1.8,
  pit: 2.2,
  platform: 1.8,
  hill: 1.4,
  ceiling: 1.5,
};

/** 0..1 curve fed into TAG_SCALE: easy rises slowly, hard starts at 0.5 and saturates at level 4. */
function curve(index: number, difficulty: Difficulty): number {
  if (difficulty === 'easy') return (steps(index, 8) / 8) * 0.4;
  if (difficulty === 'hard') return Math.min(1, 0.5 + steps(index, 8) / 8);
  return steps(index, 8) / 8;
}

function chunkWeights(index: number, difficulty: Difficulty): number[] {
  const d = curve(index, difficulty);
  return CHUNKS.map((c) => {
    if (c.hardOnly && difficulty !== 'hard') return 0;
    const w = c.weight * TAG_SCALE[c.tag](d);
    if (difficulty === 'easy') return w * EASY_SCALE[c.tag];
    if (difficulty === 'hard') return w * HARD_SCALE[c.tag];
    return w;
  });
}

let adjacencyCache: WfcModel | null = null;

function modelFor(weights: number[]): WfcModel {
  if (!adjacencyCache) {
    adjacencyCache = buildModel(
      CHUNKS.map(() => 1),
      (a, b, dir) => {
        const A = CHUNKS[a];
        const B = CHUNKS[b];
        switch (dir) {
          case 0:
            return fitsVertically(B, A); // b north of a
          case 1:
            return fitsHorizontally(A, B); // b east of a
          case 2:
            return fitsVertically(A, B); // b south of a
          default:
            return fitsHorizontally(B, A); // b west of a
        }
      },
    );
  }
  return { ...adjacencyCache, weights };
}

const ENTRANCE_GROUND = chunkIndex('flat2');
const ENTRANCE_AIR = chunkIndex('air');
const FALLBACK_SKY = chunkIndex('sky');

/** Run the chunk WFC. Returns chunk indices [band][chunkColumn] or null. */
function layoutWithWfc(rng: Rng, chunkColumns: number, weights: number[]): number[][] | null {
  const result = solveWfc(modelFor(weights), {
    width: chunkColumns,
    height: BAND_COUNT,
    rng,
    maxBacktracks: 48,
    initial: (x, y, p) => {
      const chunk = CHUNKS[p];
      if (chunk.band !== y) return false;
      // pin the entrances: flat ground at DOOR_ROW + 1 and free air above it
      if (x === 0 || x === chunkColumns - 1) {
        if (y === Band.Bottom) return p === ENTRANCE_GROUND;
        if (y === Band.Middle) return p === ENTRANCE_AIR;
      }
      return true;
    },
  });
  if (!result) return null;
  const layout: number[][] = [];
  for (let y = 0; y < BAND_COUNT; y++) layout.push(result.cells.slice(y * chunkColumns, (y + 1) * chunkColumns));
  return layout;
}

function fallbackLayout(chunkColumns: number): number[][] {
  return [
    new Array<number>(chunkColumns).fill(FALLBACK_SKY),
    new Array<number>(chunkColumns).fill(ENTRANCE_AIR),
    new Array<number>(chunkColumns).fill(ENTRANCE_GROUND),
  ];
}

/** Chunk layout -> collision grid with solid side walls. */
function rasterise(layout: number[][], columns: number): number[] {
  const collision = new Array<number>(columns * LEVEL_ROWS).fill(Collision.Solid);
  for (let band = 0; band < BAND_COUNT; band++) {
    layout[band].forEach((chunkId, cx) => {
      const rows = CHUNKS[chunkId].rows;
      for (let j = 0; j < CHUNK_SIZE; j++) {
        for (let i = 0; i < CHUNK_SIZE; i++) {
          const ch = rows[j][i];
          const value = ch === '#' ? Collision.Solid : ch === '=' ? Collision.Platform : Collision.Air;
          collision[(band * CHUNK_SIZE + j) * columns + 1 + cx * CHUNK_SIZE + i] = value;
        }
      }
    });
  }
  return collision;
}

// ---------------------------------------------------------------------------------------------- validation

interface Validation {
  reach: Reachability;
  fromLeft: Set<number>;
  debugPath: Point[];
}

/**
 * All playability guarantees for a collision grid (doors already carved). Spikes count as deadly.
 * Returns null if any guarantee is violated.
 */
function validate(collision: number[], columns: number, index: number, spawnLeft: Point, spawnRight: Point): Validation | null {
  const reach = new Reachability({ columns, rows: LEVEL_ROWS, collision });
  const node = (p: Point): number => p.y * columns + p.x;
  const rightDoor = { x: columns - 1, y: DOOR_ROW };
  const leftDoor = { x: 0, y: DOOR_ROW };

  // 1. from spawnLeft the right door must be reachable (A* for the debug path)
  const debugPath = reach.findPath(spawnLeft, rightDoor);
  if (!debugPath) return null;
  const fromLeft = reach.flood(spawnLeft);
  const all = new Set(fromLeft);
  // 2. from spawnRight the left door must be reachable
  if (index > 0) {
    if (!reach.findPath(spawnRight, leftDoor)) return null;
    for (const n of reach.flood(spawnRight)) all.add(n);
  }
  // 3. no soft-locks: from every reachable tile both exits stay reachable
  const toRight = reach.canReach(all, node(rightDoor));
  for (const n of all) if (!toRight.has(n)) return null;
  if (index > 0) {
    const toLeft = reach.canReach(all, node(leftDoor));
    for (const n of all) if (!toLeft.has(n)) return null;
  }
  return { reach, fromLeft, debugPath };
}

// ---------------------------------------------------------------------------------------------- spikes

/** Target number of spikes on 'hard': grows with level index and width. */
export function spikeTarget(index: number, columns: number): number {
  return Math.round(columns * (0.04 + 0.014 * steps(index, 8)));
}

/**
 * Place spikes (hard only). Candidates are scored (pit floors > next to drops/steps > flat floor,
 * plus some ceiling spikes), then added in small batches; every batch must keep all guarantees,
 * otherwise its spikes are tried one by one. Returns the final validation.
 */
function placeSpikes(
  collision: number[],
  columns: number,
  index: number,
  rng: Rng,
  spawnLeft: Point,
  spawnRight: Point,
  current: Validation,
): Validation {
  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= columns || y >= LEVEL_ROWS ? Collision.Solid : collision[y * columns + x];
  const solid = (x: number, y: number): boolean => at(x, y) === Collision.Solid;
  const air = (x: number, y: number): boolean => at(x, y) === Collision.Air;

  interface Candidate {
    cell: number;
    score: number;
    ceiling: boolean;
  }
  const floor: Candidate[] = [];
  const ceiling: Candidate[] = [];
  for (let y = 1; y < LEVEL_ROWS - 1; y++) {
    for (let x = 4; x <= columns - 5; x++) {
      if (!air(x, y)) continue;
      if ((x === spawnLeft.x && y === spawnLeft.y) || (x === spawnRight.x && y === spawnRight.y)) continue;
      const cell = y * columns + x;
      const tie = rng.next();
      if (solid(x, y + 1)) {
        let wallL = false;
        let wallR = false;
        for (let k = 1; k <= 3; k++) {
          if (solid(x - k, y)) wallL = true;
          if (solid(x + k, y)) wallR = true;
        }
        const nextToDrop = !solid(x - 1, y + 1) || !solid(x + 1, y + 1);
        const nextToStep = solid(x - 1, y) || solid(x + 1, y);
        const score = (wallL && wallR ? 3 : nextToDrop || nextToStep ? 2 : 1) + tie;
        floor.push({ cell, score, ceiling: false });
      } else if (solid(x, y - 1) && air(x, y + 1)) {
        ceiling.push({ cell, score: 1.5 + tie, ceiling: true });
      }
    }
  }
  const byScore = (a: Candidate, b: Candidate): number => b.score - a.score || a.cell - b.cell;
  floor.sort(byScore);
  ceiling.sort(byScore);
  // interleave: roughly every fourth spike hangs from a ceiling
  const order: Candidate[] = [];
  let fi = 0;
  let ci = 0;
  while (fi < floor.length || ci < ceiling.length) {
    const takeCeiling = ci < ceiling.length && (fi >= floor.length || order.length % 4 === 3);
    order.push(takeCeiling ? ceiling[ci++] : floor[fi++]);
  }

  const target = spikeTarget(index, columns);
  const maxValidations = 6 + Math.ceil(target / 3);
  let validations = 0;
  let placed = 0;
  const minCoins = Math.min(8, coinCount(columns, 'hard'));
  const tryCells = (cells: number[]): boolean => {
    for (const c of cells) collision[c] = Collision.Hazard;
    validations++;
    const v = validate(collision, columns, index, spawnLeft, spawnRight);
    if (v && v.reach.coinCellsFrom(v.fromLeft).size >= minCoins + 4) {
      current = v;
      placed += cells.length;
      return true;
    }
    for (const c of cells) collision[c] = Collision.Air;
    return false;
  };

  /** Group testing: try a whole group, split it in halves when it breaks a guarantee. */
  const place = (cells: number[]): void => {
    if (cells.length === 0 || validations >= maxValidations) return;
    if (tryCells(cells) || cells.length === 1) return;
    const mid = cells.length >> 1;
    place(cells.slice(0, mid));
    place(cells.slice(mid));
  };
  let i = 0;
  while (placed < target && i < order.length && validations < maxValidations) {
    const group: number[] = [];
    while (placed + group.length < target && i < order.length) {
      const c = order[i++].cell;
      if (collision[c] === Collision.Air && !group.some((g) => Math.abs(g - c) === 1)) group.push(c);
    }
    if (group.length === 0) break;
    place(group);
  }
  return current;
}

// ---------------------------------------------------------------------------------------------- finishing

interface Finished {
  collision: number[];
  doors: DoorSpawn[];
  coins: CoinSpawn[];
  spawnLeft: Point;
  spawnRight: Point;
  debugPath: Point[];
}

/** Doors, validation, spikes and coins for one candidate layout. Returns null if the layout is not playable. */
function finish(layout: number[][], columns: number, index: number, rng: Rng, difficulty: Difficulty): Finished | null {
  const collision = rasterise(layout, columns);
  const doors: DoorSpawn[] = [];
  if (index > 0) doors.push({ side: 'left', tx: 0, ty: DOOR_ROW });
  doors.push({ side: 'right', tx: columns - 1, ty: DOOR_ROW });
  for (const d of doors) {
    collision[d.ty * columns + d.tx] = Collision.Air;
    collision[(d.ty - 1) * columns + d.tx] = Collision.Air;
  }
  const spawnLeft: Point = { x: 2, y: DOOR_ROW };
  const spawnRight: Point = { x: columns - 3, y: DOOR_ROW };

  let v = validate(collision, columns, index, spawnLeft, spawnRight);
  if (!v) return null;
  if (difficulty === 'hard') v = placeSpikes(collision, columns, index, rng, spawnLeft, spawnRight, v);
  const { reach, fromLeft, debugPath } = v;
  const node = (p: Point): number => p.y * columns + p.x;

  // coins on cells the player demonstrably passes through, spread over the level
  const blocked = new Set<number>([node(spawnLeft), node(spawnRight)]);
  const candidates: number[] = [];
  for (const c of reach.coinCellsFrom(fromLeft)) {
    const x = c % columns;
    if (x <= 1 || x >= columns - 2 || blocked.has(c) || collision[c] !== Collision.Air) continue;
    candidates.push(c);
  }
  const wanted = coinCount(columns, difficulty);
  if (candidates.length < Math.min(8, wanted)) return null;
  candidates.sort((a, b) => (a % columns) - (b % columns) || a - b);

  const standing = (c: number): boolean => reach.isStanding(c % columns, Math.floor(c / columns));
  /** hard: how risky/remote a coin cell is (high up, in the air, near spikes or above a gap). */
  const risk = (c: number): number => {
    const x = c % columns;
    const y = Math.floor(c / columns);
    let r = LEVEL_ROWS - y + (standing(c) ? 0 : 3);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < columns && ny < LEVEL_ROWS && collision[ny * columns + nx] === Collision.Hazard) r += 2;
      }
    }
    return r;
  };

  const chosen = new Set<number>();
  const span = columns - 4;
  for (let i = 0; i < wanted; i++) {
    const x0 = 2 + Math.floor((i * span) / wanted);
    const x1 = 2 + Math.floor(((i + 1) * span) / wanted);
    const inBin = candidates.filter((c) => c % columns >= x0 && c % columns < x1 && !chosen.has(c));
    if (inBin.length === 0) continue;
    if (difficulty === 'hard') {
      if (rng.chance(0.65)) {
        let best = inBin[0];
        for (const c of inBin) if (risk(c) > risk(best)) best = c;
        chosen.add(best);
      } else {
        chosen.add(rng.pick(inBin));
      }
      continue;
    }
    if (difficulty === 'easy') {
      const grounded = inBin.filter(standing);
      chosen.add(rng.pick(grounded.length > 0 && rng.chance(0.8) ? grounded : inBin));
      continue;
    }
    const airborne = inBin.filter((c) => !standing(c));
    const pool = airborne.length > 0 && rng.chance(0.45) ? airborne : inBin;
    chosen.add(rng.pick(pool));
  }
  const rest = candidates.filter((c) => !chosen.has(c));
  while (chosen.size < wanted && rest.length > 0) {
    const k = rng.int(0, rest.length - 1);
    chosen.add(rest[k]);
    rest.splice(k, 1);
  }
  const coins: CoinSpawn[] = [...chosen]
    .sort((a, b) => (a % columns) - (b % columns) || a - b)
    .map((c, i) => ({ id: `c${i}`, tx: c % columns, ty: Math.floor(c / columns) }));

  return { collision, doors, coins, spawnLeft, spawnRight, debugPath };
}

// ---------------------------------------------------------------------------------------------- public API

export function generateLevel(
  worldSeed: string,
  index: number,
  themeIds: readonly string[],
  difficulty: Difficulty = DEFAULT_DIFFICULTY,
): LevelData {
  const seed = difficultyLevelSeed(worldSeed, index, difficulty);
  const rng = createRng(seed);
  const columns = levelColumns(index, difficulty);
  const chunkColumns = (columns - 2) / CHUNK_SIZE;
  const weights = chunkWeights(index, difficulty);

  let finished: Finished | null = null;
  let attempts = 0;
  while (!finished && attempts < MAX_ATTEMPTS) {
    attempts++;
    const layout = layoutWithWfc(rng, chunkColumns, weights);
    if (layout) finished = finish(layout, columns, index, rng, difficulty);
  }
  if (!finished) {
    attempts++;
    finished = finish(fallbackLayout(chunkColumns), columns, index, rng, difficulty);
    if (!finished) throw new Error('catcrime: fallback level failed validation'); // cannot happen (flat floor)
  }

  const { collision, doors, coins, spawnLeft, spawnRight, debugPath } = finished;
  const reserved: Point[] = [spawnLeft, spawnRight];
  for (const d of doors) reserved.push({ x: d.tx, y: d.ty }, { x: d.tx, y: d.ty - 1 });
  const deco = decorate({ columns, rows: LEVEL_ROWS, collision, reserved, rng: createRng(seed ^ 0x9e3779b9) });

  return {
    seed: worldSeed,
    index,
    difficulty,
    themeId: themeForLevel(index, themeIds),
    columns,
    rows: LEVEL_ROWS,
    collision,
    background: deco.background,
    tiles: autotile(collision, columns, LEVEL_ROWS),
    decoration: deco.decoration,
    doors,
    coins,
    spawnLeft,
    spawnRight,
    debugPath,
    attempts,
  };
}
