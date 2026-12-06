// Level generator: room plan (rooms.ts) -> chunk WFC (macro layout) -> rasterise -> doors/spawns ->
// reachability (A*) -> spikes + traps (traps.ts) -> coins -> auto-tiling + decoration (micro pass).
// Deterministic: all randomness comes from createRng.

import {
  CoinSpawn,
  Collision,
  DEFAULT_DIFFICULTY,
  Difficulty,
  DoorSpawn,
  LEVEL_ROWS,
  LevelData,
  LevelRoom,
  Point,
  TrapSpawn,
} from '../types';
import { createRng, levelSeed, Rng } from '../seed';
import { Band, CHUNKS, CHUNK_SIZE, ChunkTag, chunkIndex, fitsHorizontally, fitsVertically } from './chunks';
import { buildModel, solveWfc, WfcModel } from './wfc';
import { Reachability } from './reachability';
import { autotile } from './autotile';
import { decorate } from './decorate';
import { chooseFloors, planRooms, Room, RoomPlan } from './rooms';
import { placeCrumbles, placeHazards, placePots, placeSprings, TrapContext, trapBudget, Validation } from './traps';

/** Generation attempts before the guaranteed-playable fallback layout is used. */
export const MAX_ATTEMPTS = 16;
/** Row (within a floor) the player stands in at both doors / spawns (surface of the pinned 'flat2' entrance chunk). */
export const DOOR_ROW = 9;
const DEFAULT_THEME = 'meadow';

/** Index clamped to 0..cap. */
function steps(index: number, cap: number): number {
  return Math.min(Math.max(0, Math.floor(index)), cap);
}

/**
 * Level width in tiles (always 2 + a multiple of CHUNK_SIZE):
 * one floor: easy 26..50, normal 34..66, hard 42..74 (+4 per level).
 * Levels with more floors are narrower (2 floors: x0.75, 3 floors: x0.6 of the chunk columns, at least 6).
 */
export function levelColumns(index: number, difficulty: Difficulty = DEFAULT_DIFFICULTY, floors = 1): number {
  let k: number;
  if (difficulty === 'easy') k = 6 + steps(index, 6);
  else if (difficulty === 'hard') k = 10 + steps(index, 8);
  else k = 8 + steps(index, 8);
  if (floors === 2) k = Math.max(6, Math.round(k * 0.75));
  else if (floors >= 3) k = Math.max(6, Math.round(k * 0.6));
  return 2 + CHUNK_SIZE * k;
}

/** Themes change every two levels and cycle through the list. */
export function themeForLevel(index: number, themeIds: readonly string[]): string {
  if (themeIds.length === 0) return DEFAULT_THEME;
  const i = Math.floor(Math.max(0, index) / 2) % themeIds.length;
  return themeIds[i];
}

/** Number of coins in a level (8..20 for one floor, up to 26 with more floors; hard gets 2 extra). */
export function coinCount(columns: number, difficulty: Difficulty = DEFAULT_DIFFICULTY, floors = 1): number {
  let base = Math.max(8, Math.min(20, 8 + Math.floor((columns - 34) / 3)));
  if (difficulty === 'hard') base = Math.min(20, base + 2);
  if (floors > 1) base = Math.min(26, Math.round(base * (1 + 0.45 * (floors - 1))));
  return base;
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
  rock: (d) => 0.6 + 0.6 * d,
  tunnel: (d) => 0.6 + 0.8 * d,
  treasure: () => 1,
  shaft: () => 1,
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
  rock: 0.6,
  tunnel: 0.7,
  treasure: 0.8,
  shaft: 1,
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
  rock: 1.3,
  tunnel: 1.4,
  treasure: 1.2,
  shaft: 1,
};
/** Per-tag factors for cells off the main path ("Nebenräume"): caves, corridors and treasure. */
const SIDE_SCALE: Partial<Record<ChunkTag, number>> = { air: 0.6, rock: 2.5, tunnel: 2.2, treasure: 3, platform: 1.2 };
/** Chunks that block a floor completely: never chosen freely on the main path. */
const BLOCKING = new Set(['rockM', 'rockMEdgeL', 'rockMEdgeR']);

/** 0..1 curve fed into TAG_SCALE: easy rises slowly, hard starts at 0.5 and saturates at level 4. */
function curve(index: number, difficulty: Difficulty): number {
  if (difficulty === 'easy') return (steps(index, 8) / 8) * 0.4;
  if (difficulty === 'hard') return Math.min(1, 0.5 + steps(index, 8) / 8);
  return steps(index, 8) / 8;
}

function chunkWeights(index: number, difficulty: Difficulty, themeId: string): number[] {
  const d = curve(index, difficulty);
  return CHUNKS.map((c) => {
    if (c.pinOnly) return 0;
    if (c.hardOnly && difficulty !== 'hard') return 0;
    if (c.themes && !c.themes.includes(themeId)) return 0;
    const w = c.weight * TAG_SCALE[c.tag](d);
    if (difficulty === 'easy') return w * EASY_SCALE[c.tag];
    if (difficulty === 'hard') return w * HARD_SCALE[c.tag];
    return w;
  });
}

/** Weights per WFC cell: pins, main path vs. side rooms. */
function cellWeights(plan: RoomPlan, base: number[]): number[][] {
  const { chunkColumns, floors } = plan;
  const out: number[][] = [];
  for (let y = 0; y < floors * 3; y++) {
    const band = y % 3;
    for (let cx = 0; cx < chunkColumns; cx++) {
      const cell = y * chunkColumns + cx;
      const pins = plan.pins[cell];
      if (pins) {
        out.push(CHUNKS.map((c) => (pins.includes(c.id) ? 1 : 0)));
        continue;
      }
      const side = plan.roles[cell] === 'side';
      out.push(
        CHUNKS.map((c, i) => {
          if (c.band !== band || base[i] === 0) return 0;
          let w = base[i];
          if (side) w *= SIDE_SCALE[c.tag] ?? 1;
          else if (BLOCKING.has(c.id)) w = 0;
          return w;
        }),
      );
    }
  }
  return out;
}

let adjacencyCache: WfcModel | null = null;

function model(): WfcModel {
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
  return adjacencyCache;
}

const ENTRANCE_GROUND = chunkIndex('flat2');
const ENTRANCE_AIR = chunkIndex('air');
const FALLBACK_SKY = chunkIndex('sky');

/** Run the chunk WFC. Returns chunk indices [bandRow][chunkColumn] or null. */
function layoutWithWfc(rng: Rng, plan: RoomPlan, weights: number[][]): number[][] | null {
  const { chunkColumns } = plan;
  const height = plan.floors * 3;
  const result = solveWfc(model(), {
    width: chunkColumns,
    height,
    rng,
    maxBacktracks: 48 * plan.floors,
    cellWeights: weights,
    initial: (_x, y, p) => CHUNKS[p].band === y % 3,
  });
  if (!result) return null;
  const layout: number[][] = [];
  for (let y = 0; y < height; y++) layout.push(result.cells.slice(y * chunkColumns, (y + 1) * chunkColumns));
  return layout;
}

function fallbackLayout(chunkColumns: number): number[][] {
  return [
    new Array<number>(chunkColumns).fill(FALLBACK_SKY),
    new Array<number>(chunkColumns).fill(ENTRANCE_AIR),
    new Array<number>(chunkColumns).fill(ENTRANCE_GROUND),
  ];
}

/** Chunk layout -> collision grid with solid side walls, plus the treasure ('$') cells and pinned link cells. */
function rasterise(layout: number[][], columns: number): { collision: number[]; treasure: Set<number>; links: Set<number> } {
  const rows = layout.length * CHUNK_SIZE;
  const collision = new Array<number>(columns * rows).fill(Collision.Solid);
  const treasure = new Set<number>();
  const links = new Set<number>();
  for (let band = 0; band < layout.length; band++) {
    layout[band].forEach((chunkId, cx) => {
      const chunk = CHUNKS[chunkId];
      for (let j = 0; j < CHUNK_SIZE; j++) {
        for (let i = 0; i < CHUNK_SIZE; i++) {
          const ch = chunk.rows[j][i];
          const value = ch === '#' ? Collision.Solid : ch === '=' ? Collision.Platform : Collision.Air;
          const cell = (band * CHUNK_SIZE + j) * columns + 1 + cx * CHUNK_SIZE + i;
          collision[cell] = value;
          if (ch === '$') treasure.add(cell);
          if (chunk.tag === 'shaft') links.add(cell);
        }
      }
    });
  }
  return { collision, treasure, links };
}

// ---------------------------------------------------------------------------------------------- validation

interface Exits {
  index: number;
  spawnLeft: Point;
  spawnRight: Point;
  leftDoor: Point;
  rightDoor: Point;
}

/**
 * All playability guarantees for a collision grid (doors already carved). Spikes and mousetraps count as
 * deadly. Returns null if any guarantee is violated.
 */
function validate(collision: number[], columns: number, rows: number, exits: Exits): Validation | null {
  const reach = new Reachability({ columns, rows, collision });
  const node = (p: Point): number => p.y * columns + p.x;
  const { index, spawnLeft, spawnRight, leftDoor, rightDoor } = exits;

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

// ---------------------------------------------------------------------------------------------- finishing

interface Finished {
  collision: number[];
  rows: number;
  doors: DoorSpawn[];
  coins: CoinSpawn[];
  traps: TrapSpawn[];
  mousetraps: Set<number>;
  spawnLeft: Point;
  spawnRight: Point;
  debugPath: Point[];
  rooms: LevelRoom[];
}

/** Doors, validation, spikes, traps and coins for one candidate layout. Returns null if the layout is not playable. */
function finish(
  layout: number[][],
  plan: {
    floors: number;
    doorFloorLeft: number;
    doorFloorRight: number;
    roles?: ('path' | 'side')[];
    chunkColumns: number;
    rooms?: Room[];
    intensity?: number[];
  },
  columns: number,
  index: number,
  rng: Rng,
  difficulty: Difficulty,
): Finished | null {
  const { collision, treasure, links } = rasterise(layout, columns);
  const rows = plan.floors * LEVEL_ROWS;
  const yLeft = plan.doorFloorLeft * LEVEL_ROWS + DOOR_ROW;
  const yRight = plan.doorFloorRight * LEVEL_ROWS + DOOR_ROW;
  const doors: DoorSpawn[] = [];
  if (index > 0) doors.push({ side: 'left', tx: 0, ty: yLeft });
  doors.push({ side: 'right', tx: columns - 1, ty: yRight });
  for (const d of doors) {
    collision[d.ty * columns + d.tx] = Collision.Air;
    collision[(d.ty - 1) * columns + d.tx] = Collision.Air;
  }
  const exits: Exits = {
    index,
    spawnLeft: { x: 2, y: yLeft },
    spawnRight: { x: columns - 3, y: yRight },
    leftDoor: { x: 0, y: yLeft },
    rightDoor: { x: columns - 1, y: yRight },
  };
  const { spawnLeft, spawnRight } = exits;

  let v = validate(collision, columns, rows, exits);
  if (!v) return null;

  const levelRooms = tileRooms(plan, columns);
  const roomAt = (x: number): LevelRoom => levelRooms.find((r) => x >= r.x0 && x < r.x1) ?? levelRooms[levelRooms.length - 1];
  const ctx: TrapContext = {
    collision,
    columns,
    rows,
    rng,
    exits,
    noTrap: withLandings(collision, columns, rows, links),
    intensityAt: (x) => roomAt(x).intensity,
    validate: () => validate(collision, columns, rows, exits),
    coinsNeeded: Math.min(8, coinCount(columns, difficulty, plan.floors)) + 4,
  };
  const budget = trapBudget(index, difficulty, columns, plan.floors);
  const mousetraps = new Set<number>();
  // pots first (they never change reachability): spikes and mousetraps then keep out of their shadow
  const pots = placePots(ctx, v, budget.pots);
  for (const pot of pots) for (const c of potShadow(collision, columns, rows, pot)) ctx.noTrap.add(c);
  if (budget.spikes > 0) v = placeHazards(ctx, v, 'spike', budget.spikes, new Set());
  if (budget.mousetraps > 0) v = placeHazards(ctx, v, 'mousetrap', budget.mousetraps, mousetraps);
  const springs: number[] = [];
  if (budget.springs > 0) v = placeSprings(ctx, v, budget.springs, springs);
  const crumbles = placeCrumbles(ctx, budget.crumbleRuns);

  const { reach, fromLeft, debugPath } = v;
  const node = (p: Point): number => p.y * columns + p.x;

  // coins on cells the player demonstrably passes through, spread over the level
  const blocked = new Set<number>([node(spawnLeft), node(spawnRight)]);
  for (const p of pots) for (let k = 0; k < 2; k++) blocked.add(p + k * columns);
  for (const sp of springs) blocked.add(sp - columns); // the pad itself
  const candidates: number[] = [];
  for (const c of reach.coinCellsFrom(fromLeft)) {
    const x = c % columns;
    if (x <= 1 || x >= columns - 2 || blocked.has(c) || collision[c] !== Collision.Air) continue;
    candidates.push(c);
  }
  const wanted = coinCount(columns, difficulty, plan.floors);
  if (candidates.length < Math.min(8, wanted)) return null;
  candidates.sort((a, b) => (a % columns) - (b % columns) || a - b);

  const standing = (c: number): boolean => reach.isStanding(c % columns, Math.floor(c / columns));
  /** Side rooms of the room plan (cells off the main path). */
  const sideCell = (c: number): boolean => {
    if (!plan.roles) return false;
    const x = c % columns;
    const y = Math.floor(c / columns);
    if (x < 1 || x >= columns - 1) return false;
    const cx = Math.floor((x - 1) / CHUNK_SIZE);
    const by = Math.floor(y / CHUNK_SIZE);
    return plan.roles[by * plan.chunkColumns + cx] === 'side';
  };
  /** hard: how risky/remote a coin cell is (high up, in the air, near spikes or above a gap). */
  const risk = (c: number): number => {
    const x = c % columns;
    const y = Math.floor(c / columns);
    let r = LEVEL_ROWS - (y % LEVEL_ROWS) + (standing(c) ? 0 : 3);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < columns && ny < rows && collision[ny * columns + nx] === Collision.Hazard) r += 2;
      }
    }
    return r;
  };

  const chosen = new Set<number>();
  // rewards first: treasure spots of dead-end chunks, then a few coins in side rooms
  const treasureSpots = candidates.filter((c) => treasure.has(c));
  const sideSpots = candidates.filter((c) => !treasure.has(c) && sideCell(c));
  const rewardTarget = Math.min(Math.floor(wanted / 3), treasureSpots.length + Math.min(sideSpots.length, 2 * plan.floors));
  const pickSpread = (pool: number[]): void => {
    if (pool.length === 0) return;
    const c = rng.pick(pool);
    // keep reward coins apart: no other chosen coin in the 3x3 around it (treasure pairs may touch)
    chosen.add(c);
  };
  for (let i = 0; i < 64 && chosen.size < rewardTarget; i++) {
    const pool = (chosen.size < treasureSpots.length && i % 3 !== 2 ? treasureSpots : sideSpots).filter((c) => !chosen.has(c));
    if (pool.length === 0) {
      const any = [...treasureSpots, ...sideSpots].filter((c) => !chosen.has(c));
      if (any.length === 0) break;
      pickSpread(any);
    } else pickSpread(pool);
  }

  // guide coins ("Wegweiser"): a coin in the shaft of ladders/hatches and above springs on the way,
  // so the coin trail points at the ways between floors
  const onPath = new Set(debugPath.map(node));
  const springTops = new Set<number>();
  for (const sp of springs) for (let k = 3; k <= 5; k++) springTops.add(sp - k * columns);
  const guides = candidates.filter((c) => !chosen.has(c) && ((links.has(c) && onPath.has(c)) || springTops.has(c)));
  const guideTarget = Math.min(guides.length, Math.max(1, Math.floor(wanted / 5)));
  for (const c of guides) {
    if (chosen.size >= rewardTarget + guideTarget) break;
    if ([...chosen].some((o) => Math.abs((o % columns) - (c % columns)) <= 2 && Math.abs(Math.floor(o / columns) - Math.floor(c / columns)) <= 3)) continue;
    if (rng.chance(0.7)) chosen.add(c);
  }

  const span = columns - 4;
  const binsWanted = wanted - chosen.size;
  for (let i = 0; i < binsWanted; i++) {
    const x0 = 2 + Math.floor((i * span) / binsWanted);
    const x1 = 2 + Math.floor(((i + 1) * span) / binsWanted);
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

  const trapCells: { kind: TrapSpawn['kind']; cell: number }[] = [
    ...springs.map((cell) => ({ kind: 'spring' as const, cell })),
    ...crumbles.map((cell) => ({ kind: 'crumble' as const, cell })),
    ...pots.map((cell) => ({ kind: 'pot' as const, cell })),
    ...[...mousetraps].map((cell) => ({ kind: 'mousetrap' as const, cell })),
  ];
  trapCells.sort((a, b) => (a.cell % columns) - (b.cell % columns) || a.cell - b.cell);
  const traps: TrapSpawn[] = trapCells.map((t, i) => ({ id: `t${i}`, kind: t.kind, tx: t.cell % columns, ty: Math.floor(t.cell / columns) }));

  return { collision, rows, doors, coins, traps, mousetraps, spawnLeft, spawnRight, debugPath, rooms: levelRooms };
}

/** Room plan rooms in tile columns, covering 0..columns (the fallback layout is one rest zone + one normal room). */
function tileRooms(plan: { chunkColumns: number; rooms?: Room[]; intensity?: number[] }, columns: number): LevelRoom[] {
  const rooms = plan.rooms ?? [
    { x0: 0, x1: Math.min(3, plan.chunkColumns) },
    { x0: Math.min(3, plan.chunkColumns), x1: plan.chunkColumns },
  ];
  const intensity = plan.intensity ?? [0, 1];
  return rooms
    .filter((r) => r.x1 > r.x0)
    .map((r, i, all) => ({
      x0: i === 0 ? 0 : 1 + r.x0 * CHUNK_SIZE,
      x1: i === all.length - 1 ? columns : 1 + r.x1 * CHUNK_SIZE,
      intensity: Math.max(0, Math.min(2, intensity[i] ?? 1)) as 0 | 1 | 2,
    }));
}

/** Cells a falling pot passes and the floor it lands on (3 wide): no spikes / mousetraps there. */
function potShadow(collision: number[], columns: number, rows: number, pot: number): number[] {
  const x = pot % columns;
  let y = Math.floor(pot / columns);
  const out: number[] = [];
  while (y < rows && collision[y * columns + x] === Collision.Air) {
    for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && x + dx < columns) out.push(y * columns + x + dx);
    y++;
  }
  return out;
}

/** Shaft cells plus the landing zones below them (3 columns wide down to the ground, 5 wide on it). */
function withLandings(collision: number[], columns: number, rows: number, links: Set<number>): Set<number> {
  const out = new Set(links);
  const open = (c: number): boolean => collision[c] === Collision.Air || collision[c] === Collision.Platform;
  for (const cell of links) {
    const below = cell + columns;
    if (below >= columns * rows || links.has(below) || !open(cell)) continue;
    // lowest open cell of a shaft column: follow the fall down to the ground
    const x = cell % columns;
    let y = Math.floor(cell / columns) + 1;
    while (y < rows && open(y * columns + x)) {
      for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && x + dx < columns) out.add(y * columns + x + dx);
      y++;
    }
    for (let dx = -2; dx <= 2; dx++) {
      const gx = x + dx;
      if (gx >= 0 && gx < columns && y - 1 >= 0) out.add((y - 1) * columns + gx);
    }
  }
  return out;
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
  const floors = chooseFloors(index, difficulty, rng);
  let columns = levelColumns(index, difficulty, floors);
  const chunkColumns = (columns - 2) / CHUNK_SIZE;
  const themeId = themeForLevel(index, themeIds);
  const base = chunkWeights(index, difficulty, themeId);

  let finished: Finished | null = null;
  let attempts = 0;
  while (!finished && attempts < MAX_ATTEMPTS) {
    attempts++;
    const plan = planRooms(chunkColumns, floors, index, difficulty, rng);
    const layout = layoutWithWfc(rng, plan, cellWeights(plan, base));
    if (layout) finished = finish(layout, plan, columns, index, rng, difficulty);
  }
  if (!finished) {
    // guaranteed playable: one flat floor
    attempts++;
    const flatColumns = levelColumns(index, difficulty, 1);
    const fallback = { floors: 1, doorFloorLeft: 0, doorFloorRight: 0, chunkColumns: (flatColumns - 2) / CHUNK_SIZE };
    // (tileRooms gives the fallback a rest zone at the start and one normal room)
    finished = finish(fallbackLayout(fallback.chunkColumns), fallback, flatColumns, index, rng, difficulty);
    if (!finished) throw new Error('catcrime: fallback level failed validation'); // cannot happen (flat floor)
    columns = flatColumns;
  }

  const { collision, rows, doors, coins, traps, mousetraps, spawnLeft, spawnRight, debugPath, rooms } = finished;
  const reserved: Point[] = [spawnLeft, spawnRight];
  for (const d of doors) reserved.push({ x: d.tx, y: d.ty }, { x: d.tx, y: d.ty - 1 });
  for (const t of traps) {
    reserved.push({ x: t.tx, y: t.ty });
    if (t.kind === 'spring') reserved.push({ x: t.tx, y: t.ty - 1 });
  }
  const deco = decorate({ columns, rows, collision, reserved, rng: createRng(seed ^ 0x9e3779b9) });

  return {
    seed: worldSeed,
    index,
    difficulty,
    themeId,
    columns,
    rows,
    collision,
    background: deco.background,
    tiles: autotile(collision, columns, rows, mousetraps),
    decoration: deco.decoration,
    doors,
    coins,
    traps,
    rooms,
    spawnLeft,
    spawnRight,
    debugPath,
    attempts,
  };
}
