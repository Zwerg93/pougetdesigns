// Hand written chunk prototypes for the macro layout (Wave Function Collapse, simple tiled model).
//
// The level (LEVEL_ROWS = 12 rows) is split into three bands of 4 rows: top (rows 0-3), middle (4-7)
// and bottom (8-11). Each band is a row of 4x4 chunks. Two chunks may be neighbours when the shared
// edge has the same "socket": the edge column/row read as a string of '#', '.', '='. That makes ground
// heights, ceilings and platforms continue seamlessly across chunk borders. Platform rows are placed so
// that every level is at most 3 tiles above the next lower one (the jump model allows 3).
//
//   '#' solid   '.' air   '=' one-way platform

export const CHUNK_SIZE = 4;

export const enum Band {
  Top = 0,
  Middle = 1,
  Bottom = 2,
}
export const BAND_COUNT = 3;

export type ChunkTag = 'air' | 'flat' | 'step' | 'step2' | 'pit' | 'platform' | 'hill' | 'ceiling';

export interface ChunkDef {
  id: string;
  band: Band;
  /** Base weight; generate.ts scales it by tag and difficulty. */
  weight: number;
  tag: ChunkTag;
  rows: readonly string[];
  /** Only used on difficulty 'hard' (weight 0 otherwise). Appended at the end so 'normal' stays byte-identical. */
  hardOnly?: boolean;
}

export interface Chunk extends ChunkDef {
  /** Sockets: north = top row, south = bottom row, west = left column, east = right column (top to bottom). */
  north: string;
  east: string;
  south: string;
  west: string;
}

const T = Band.Top;
const M = Band.Middle;
const B = Band.Bottom;

export const CHUNK_DEFS: readonly ChunkDef[] = [
  // ---------------------------------------------------------------- bottom band: ground (bottom row always solid)
  { id: 'flat1', band: B, weight: 3, tag: 'flat', rows: ['....', '....', '....', '####'] },
  { id: 'flat2', band: B, weight: 3, tag: 'flat', rows: ['....', '....', '####', '####'] },
  { id: 'flat3', band: B, weight: 2, tag: 'flat', rows: ['....', '####', '####', '####'] },
  { id: 'flat4', band: B, weight: 1.2, tag: 'hill', rows: ['####', '####', '####', '####'] },
  { id: 'up12', band: B, weight: 1, tag: 'step', rows: ['....', '....', '..##', '####'] },
  { id: 'dn21', band: B, weight: 1, tag: 'step', rows: ['....', '....', '##..', '####'] },
  { id: 'up23', band: B, weight: 1, tag: 'step', rows: ['....', '..##', '####', '####'] },
  { id: 'dn32', band: B, weight: 1, tag: 'step', rows: ['....', '##..', '####', '####'] },
  { id: 'up34', band: B, weight: 0.8, tag: 'step', rows: ['..##', '####', '####', '####'] },
  { id: 'dn43', band: B, weight: 0.8, tag: 'step', rows: ['##..', '####', '####', '####'] },
  { id: 'up13', band: B, weight: 0.5, tag: 'step2', rows: ['....', '..##', '..##', '####'] },
  { id: 'dn31', band: B, weight: 0.5, tag: 'step2', rows: ['....', '##..', '##..', '####'] },
  { id: 'bump1', band: B, weight: 0.8, tag: 'step', rows: ['....', '....', '.##.', '####'] },
  { id: 'dip2', band: B, weight: 0.8, tag: 'pit', rows: ['....', '....', '#..#', '####'] },
  { id: 'pit3', band: B, weight: 0.6, tag: 'pit', rows: ['....', '#..#', '#..#', '####'] },
  { id: 'lowPlat', band: B, weight: 0.8, tag: 'platform', rows: ['....', '.==.', '....', '####'] },
  { id: 'lowPlatL', band: B, weight: 0.6, tag: 'platform', rows: ['....', '..==', '....', '####'] },
  { id: 'lowPlatM', band: B, weight: 0.5, tag: 'platform', rows: ['....', '====', '....', '####'] },
  { id: 'lowPlatR', band: B, weight: 0.6, tag: 'platform', rows: ['....', '==..', '....', '####'] },

  // ---------------------------------------------------------------- middle band: platforms and hills
  { id: 'air', band: M, weight: 5, tag: 'air', rows: ['....', '....', '....', '....'] },
  { id: 'plat', band: M, weight: 1, tag: 'platform', rows: ['....', '....', '....', '.==.'] },
  { id: 'platL', band: M, weight: 0.7, tag: 'platform', rows: ['....', '....', '....', '..=='] },
  { id: 'platM', band: M, weight: 0.5, tag: 'platform', rows: ['....', '....', '....', '===='] },
  { id: 'platR', band: M, weight: 0.7, tag: 'platform', rows: ['....', '....', '....', '==..'] },
  { id: 'hiPlat', band: M, weight: 0.6, tag: 'platform', rows: ['.==.', '....', '....', '....'] },
  { id: 'hillUp', band: M, weight: 1, tag: 'hill', rows: ['....', '....', '....', '..##'] },
  { id: 'hillDn', band: M, weight: 1, tag: 'hill', rows: ['....', '....', '....', '##..'] },
  { id: 'hill5', band: M, weight: 1, tag: 'hill', rows: ['....', '....', '....', '####'] },
  { id: 'hill5Plat', band: M, weight: 0.6, tag: 'platform', rows: ['....', '.==.', '....', '####'] },
  { id: 'hillUp6', band: M, weight: 0.6, tag: 'hill', rows: ['....', '....', '..##', '####'] },
  { id: 'hill6', band: M, weight: 0.6, tag: 'hill', rows: ['....', '....', '####', '####'] },
  { id: 'hillDn6', band: M, weight: 0.6, tag: 'hill', rows: ['....', '....', '##..', '####'] },
  { id: 'hangEnd', band: M, weight: 1, tag: 'ceiling', rows: ['.##.', '....', '....', '....'] },

  // ---------------------------------------------------------------- top band: sky, high platforms, ceilings
  { id: 'sky', band: T, weight: 5, tag: 'air', rows: ['....', '....', '....', '....'] },
  { id: 'skyPlat', band: T, weight: 0.6, tag: 'platform', rows: ['....', '....', '.==.', '....'] },
  { id: 'ceil', band: T, weight: 1.2, tag: 'ceiling', rows: ['####', '....', '....', '....'] },
  { id: 'ceilL', band: T, weight: 0.6, tag: 'ceiling', rows: ['..##', '....', '....', '....'] },
  { id: 'ceilR', band: T, weight: 0.6, tag: 'ceiling', rows: ['##..', '....', '....', '....'] },
  { id: 'ceilDrip', band: T, weight: 0.6, tag: 'ceiling', rows: ['####', '.##.', '....', '....'] },
  { id: 'ceil2', band: T, weight: 0.8, tag: 'ceiling', rows: ['####', '####', '....', '....'] },
  { id: 'ceil2L', band: T, weight: 0.5, tag: 'ceiling', rows: ['####', '..##', '....', '....'] },
  { id: 'ceil2R', band: T, weight: 0.5, tag: 'ceiling', rows: ['####', '##..', '....', '....'] },
  { id: 'pillar', band: T, weight: 0.25, tag: 'ceiling', rows: ['####', '.##.', '.##.', '.##.'] },

  // ---------------------------------------------------------------- hard only (keep at the end!)
  // after 'dn31' this closes a 3 tile wide, 2 deep gap (the widest the jump model allows)
  { id: 'gapEnd', band: B, weight: 1.2, tag: 'pit', rows: ['....', '.###', '.###', '####'], hardOnly: true },
  { id: 'post', band: B, weight: 0.8, tag: 'step', rows: ['....', '.#..', '.#..', '####'], hardOnly: true },
  // stairs of single one-way platforms
  { id: 'stairs', band: M, weight: 0.9, tag: 'platform', rows: ['....', '..=.', '....', '.=..'], hardOnly: true },
  { id: 'stairsHigh', band: T, weight: 0.6, tag: 'platform', rows: ['....', '.=..', '....', '..=.'], hardOnly: true },
  // low, thick ceilings above jumps
  { id: 'ceil3', band: T, weight: 0.6, tag: 'ceiling', rows: ['####', '####', '####', '....'], hardOnly: true },
  { id: 'ceil3L', band: T, weight: 0.4, tag: 'ceiling', rows: ['####', '..##', '..##', '....'], hardOnly: true },
  { id: 'ceil3R', band: T, weight: 0.4, tag: 'ceiling', rows: ['####', '##..', '##..', '....'], hardOnly: true },
];

function column(rows: readonly string[], x: number): string {
  return rows.map((r) => r[x]).join('');
}

function toChunk(def: ChunkDef): Chunk {
  if (def.rows.length !== CHUNK_SIZE || def.rows.some((r) => r.length !== CHUNK_SIZE || /[^#.=]/.test(r))) {
    throw new Error(`chunk ${def.id}: must be ${CHUNK_SIZE}x${CHUNK_SIZE} of '#', '.', '='`);
  }
  return {
    ...def,
    north: def.rows[0],
    south: def.rows[CHUNK_SIZE - 1],
    west: column(def.rows, 0),
    east: column(def.rows, CHUNK_SIZE - 1),
  };
}

export const CHUNKS: readonly Chunk[] = CHUNK_DEFS.map(toChunk);

export function chunkIndex(id: string): number {
  const i = CHUNKS.findIndex((c) => c.id === id);
  if (i < 0) throw new Error(`unknown chunk ${id}`);
  return i;
}

/** a is the left neighbour of b. */
export function fitsHorizontally(a: Chunk, b: Chunk): boolean {
  return a.band === b.band && a.east === b.west;
}

/**
 * a is directly above b (a in band n, b in band n + 1). One-way platforms don't need vertical
 * continuity, so '=' counts as air here.
 */
export function fitsVertically(a: Chunk, b: Chunk): boolean {
  return b.band === a.band + 1 && a.south.replace(/=/g, '.') === b.north.replace(/=/g, '.');
}
