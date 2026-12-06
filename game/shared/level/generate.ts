// Level generator: chunk WFC (macro layout) -> rasterise -> doors/spawns -> reachability (A*) ->
// coins -> auto-tiling + decoration (micro pass). Deterministic: all randomness comes from createRng.

import { CoinSpawn, Collision, DoorSpawn, LEVEL_ROWS, LevelData, Point } from '../types';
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

/** Level width in tiles: 34 for level 0, +4 per level, capped at 66 (always 2 + a multiple of CHUNK_SIZE). */
export function levelColumns(index: number): number {
  return 2 + CHUNK_SIZE * (8 + Math.min(Math.max(0, Math.floor(index)), 8));
}

/** Themes change every two levels and cycle through the list. */
export function themeForLevel(index: number, themeIds: readonly string[]): string {
  if (themeIds.length === 0) return DEFAULT_THEME;
  const i = Math.floor(Math.max(0, index) / 2) % themeIds.length;
  return themeIds[i];
}

/** Number of coins in a level of the given width (8..18). */
export function coinCount(columns: number): number {
  return Math.min(20, 8 + Math.floor((columns - 34) / 3));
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

let adjacencyCache: WfcModel | null = null;

function modelFor(difficulty: number): WfcModel {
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
  const weights = CHUNKS.map((c) => c.weight * TAG_SCALE[c.tag](difficulty));
  return { ...adjacencyCache, weights };
}

const ENTRANCE_GROUND = chunkIndex('flat2');
const ENTRANCE_AIR = chunkIndex('air');
const FALLBACK_SKY = chunkIndex('sky');

/** Run the chunk WFC. Returns chunk indices [band][chunkColumn] or null. */
function layoutWithWfc(rng: Rng, chunkColumns: number, difficulty: number): number[][] | null {
  const result = solveWfc(modelFor(difficulty), {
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

// ---------------------------------------------------------------------------------------------- finishing

interface Finished {
  collision: number[];
  doors: DoorSpawn[];
  coins: CoinSpawn[];
  spawnLeft: Point;
  spawnRight: Point;
  debugPath: Point[];
}

/** Doors, validation and coins for one candidate layout. Returns null if the layout is not playable. */
function finish(layout: number[][], columns: number, index: number, rng: Rng): Finished | null {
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
  const grid = { columns, rows: LEVEL_ROWS, collision };
  const reach = new Reachability(grid);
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

  // 4. coins on cells the player demonstrably passes through, spread over the level
  const blocked = new Set<number>([node(spawnLeft), node(spawnRight)]);
  const candidates: number[] = [];
  for (const c of reach.coinCellsFrom(fromLeft)) {
    const x = c % columns;
    if (x <= 1 || x >= columns - 2 || blocked.has(c) || collision[c] !== Collision.Air) continue;
    candidates.push(c);
  }
  const wanted = coinCount(columns);
  if (candidates.length < Math.min(8, wanted)) return null;
  candidates.sort((a, b) => (a % columns) - (b % columns) || a - b);

  const chosen = new Set<number>();
  const span = columns - 4;
  for (let i = 0; i < wanted; i++) {
    const x0 = 2 + Math.floor((i * span) / wanted);
    const x1 = 2 + Math.floor(((i + 1) * span) / wanted);
    const inBin = candidates.filter((c) => c % columns >= x0 && c % columns < x1 && !chosen.has(c));
    if (inBin.length === 0) continue;
    const airborne = inBin.filter((c) => !reach.isStanding(c % columns, Math.floor(c / columns)));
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

export function generateLevel(worldSeed: string, index: number, themeIds: readonly string[]): LevelData {
  const seed = levelSeed(worldSeed, index);
  const rng = createRng(seed);
  const columns = levelColumns(index);
  const chunkColumns = (columns - 2) / CHUNK_SIZE;
  const difficulty = Math.min(Math.max(index, 0), 8) / 8;

  let finished: Finished | null = null;
  let attempts = 0;
  while (!finished && attempts < MAX_ATTEMPTS) {
    attempts++;
    const layout = layoutWithWfc(rng, chunkColumns, difficulty);
    if (layout) finished = finish(layout, columns, index, rng);
  }
  if (!finished) {
    attempts++;
    finished = finish(fallbackLayout(chunkColumns), columns, index, rng);
    if (!finished) throw new Error('catcrime: fallback level failed validation'); // cannot happen (flat floor)
  }

  const { collision, doors, coins, spawnLeft, spawnRight, debugPath } = finished;
  const reserved: Point[] = [spawnLeft, spawnRight];
  for (const d of doors) reserved.push({ x: d.tx, y: d.ty }, { x: d.tx, y: d.ty - 1 });
  const deco = decorate({ columns, rows: LEVEL_ROWS, collision, reserved, rng: createRng(seed ^ 0x9e3779b9) });

  return {
    seed: worldSeed,
    index,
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
