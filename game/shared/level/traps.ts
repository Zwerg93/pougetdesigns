// Trap placement (generator side). Runtime behaviour lives in ../traps.ts.
//
//  - spikes (hard) and mousetraps (normal/hard): Collision.Hazard, added in validated groups like before;
//    the reachability check treats them as deadly, so the guaranteed paths never touch them.
//  - springs: a ground tile becomes Collision.Spring; every spring is validated (the jump model knows
//    spring launches), preferred where it opens up otherwise unreachable ledges.
//  - crumbling platforms: whole one-way platform runs become Collision.Crumble. The jump model treats them
//    as platforms (they always come back), so no validation is needed.
//  - pots: hang below a ceiling above a flat run of floor and fall when a player walks underneath. They
//    are dodgeable by not stopping below them (warning shake before falling), never block a path and
//    are not part of the jump model.

import { Collision, Difficulty, Point } from '../types';
import type { Rng } from '../seed';
import type { Reachability } from './reachability';

export interface Validation {
  reach: Reachability;
  fromLeft: Set<number>;
  debugPath: Point[];
}

export interface TrapContext {
  collision: number[];
  columns: number;
  rows: number;
  rng: Rng;
  exits: { spawnLeft: Point; spawnRight: Point; leftDoor: Point; rightDoor: Point };
  /** Cells of ladders/hatches/shafts and the landing zones below them: no traps there. */
  noTrap: Set<number>;
  /** Tension curve: room intensity (0 rest zone, 1 normal, 2 dense) of tile column x. */
  intensityAt: (x: number) => number;
  /** Re-run all guarantees on `collision` as it is now. */
  validate: () => Validation | null;
  /** Minimum number of reachable coin cells that must remain. */
  coinsNeeded: number;
}

export interface TrapBudget {
  spikes: number;
  mousetraps: number;
  springs: number;
  crumbleRuns: number;
  pots: number;
}

/** Deadly traps keep this many tiles (horizontally, within 2 rows) away from spawns and doors. */
export const EXIT_CLEARANCE = 4;
/** Score bonus for trap candidates in dense rooms. */
const DENSE_BONUS = 1.5;

function steps(index: number, cap: number): number {
  return Math.min(Math.max(0, Math.floor(index)), cap);
}

/** Target number of spikes on 'hard': grows with level index and width. */
export function spikeTarget(index: number, columns: number): number {
  return Math.round(columns * (0.04 + 0.014 * steps(index, 8)));
}

/** How many traps of each kind a level gets (easy: hardly any, hard: many). */
export function trapBudget(index: number, difficulty: Difficulty, columns: number, floors: number): TrapBudget {
  const s = steps(index, 8);
  const size = (columns / 50) * (1 + 0.5 * (floors - 1));
  if (difficulty === 'easy') {
    return { spikes: 0, mousetraps: 0, springs: index >= 1 ? 1 : 0, crumbleRuns: index >= 2 ? 1 : 0, pots: 0 };
  }
  if (difficulty === 'hard') {
    return {
      spikes: Math.round(spikeTarget(index, columns) * (floors > 1 ? 1.2 : 1)),
      mousetraps: Math.round((1 + s / 2) * size),
      springs: Math.min(4, floors + (s >= 4 ? 1 : 0)),
      crumbleRuns: Math.round((2 + s / 2) * size),
      pots: Math.round((2 + s / 2) * size),
    };
  }
  return {
    spikes: 0,
    mousetraps: index >= 2 ? Math.round(Math.min(3, s / 3) * size) : 0,
    springs: 1 + (s >= 3 ? 1 : 0),
    crumbleRuns: Math.round((1 + s / 3) * size),
    pots: index >= 1 ? Math.round((1 + s / 4) * size) : 0,
  };
}

function helpers(ctx: TrapContext) {
  const { collision, columns, rows } = ctx;
  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= columns || y >= rows ? Collision.Solid : collision[y * columns + x];
  const solid = (x: number, y: number): boolean => at(x, y) === Collision.Solid;
  const air = (x: number, y: number): boolean => at(x, y) === Collision.Air;
  const nearExit = (x: number, y: number, dist: number): boolean => {
    const { spawnLeft, spawnRight, leftDoor, rightDoor } = ctx.exits;
    return [spawnLeft, spawnRight, leftDoor, rightDoor].some((p) => Math.abs(p.x - x) <= dist && Math.abs(p.y - y) <= 2);
  };
  return { at, solid, air, nearExit };
}

/**
 * Hazards ('spike': floor + ceiling, 'mousetrap': flat floor only). Candidates are scored, then added in
 * small batches; every batch must keep all guarantees, otherwise its cells are tried in halves.
 * Mousetrap cells are added to `marks`. Returns the final validation.
 */
export function placeHazards(
  ctx: TrapContext,
  current: Validation,
  kind: 'spike' | 'mousetrap',
  target: number,
  marks: Set<number>,
): Validation {
  const { collision, columns, rows, rng } = ctx;
  const { solid, air, nearExit } = helpers(ctx);
  const { spawnLeft, spawnRight } = ctx.exits;

  interface Candidate {
    cell: number;
    score: number;
  }
  const floor: Candidate[] = [];
  const ceiling: Candidate[] = [];
  for (let y = 1; y < rows - 1; y++) {
    for (let x = 4; x <= columns - 5; x++) {
      if (!air(x, y)) continue;
      if ((x === spawnLeft.x && y === spawnLeft.y) || (x === spawnRight.x && y === spawnRight.y)) continue;
      const cell = y * columns + x;
      if (ctx.noTrap.has(cell) || ctx.noTrap.has(cell + columns)) continue;
      const tie = rng.next();
      const intensity = ctx.intensityAt(x);
      // rest zones stay free of deadly traps, and nothing deadly right behind a door / spawn
      if (intensity === 0 || nearExit(x, y, EXIT_CLEARANCE)) continue;
      const dense = intensity === 2 ? DENSE_BONUS : 0;
      if (solid(x, y + 1)) {
        if (kind === 'mousetrap') {
          // flat floor with free space around: a 1-tile trap to jump over
          if (!current.fromLeft.has(cell)) continue;
          if (!solid(x - 1, y + 1) || !solid(x + 1, y + 1) || !air(x - 1, y) || !air(x + 1, y) || !air(x, y - 1)) continue;
          floor.push({ cell, score: 1 + tie + dense });
          continue;
        }
        let wallL = false;
        let wallR = false;
        for (let k = 1; k <= 3; k++) {
          if (solid(x - k, y)) wallL = true;
          if (solid(x + k, y)) wallR = true;
        }
        const nextToDrop = !solid(x - 1, y + 1) || !solid(x + 1, y + 1);
        const nextToStep = solid(x - 1, y) || solid(x + 1, y);
        const score = (wallL && wallR ? 3 : nextToDrop || nextToStep ? 2 : 1) + tie + dense;
        floor.push({ cell, score });
      } else if (kind === 'spike' && solid(x, y - 1) && air(x, y + 1)) {
        ceiling.push({ cell, score: 1.5 + tie + dense });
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

  const maxValidations = kind === 'spike' ? 4 + Math.ceil(target / 4) : 2 + Math.ceil(target / 3);
  let validations = 0;
  let placed = 0;
  const tryCells = (cells: number[]): boolean => {
    for (const c of cells) collision[c] = Collision.Hazard;
    validations++;
    const v = ctx.validate();
    if (v && v.reach.coinCellsFrom(v.fromLeft).size >= ctx.coinsNeeded) {
      current = v;
      placed += cells.length;
      if (kind === 'mousetrap') for (const c of cells) marks.add(c);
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
  const spacing = kind === 'mousetrap' ? 3 : 1;
  let i = 0;
  while (placed < target && i < order.length && validations < maxValidations) {
    const group: number[] = [];
    while (placed + group.length < target && i < order.length) {
      const c = order[i++].cell;
      const near = (g: number): boolean => Math.floor(g / columns) === Math.floor(c / columns) && Math.abs(g - c) <= spacing;
      if (collision[c] !== Collision.Air || group.some(near) || [...marks].some(near)) continue;
      if (kind === 'mousetrap' && (collision[c - 1] !== Collision.Air || collision[c + 1] !== Collision.Air)) continue;
      group.push(c);
    }
    if (group.length === 0) break;
    place(group);
  }
  return current;
}

/** Springs: ground tiles below reachable standing cells with open air above. Spring cells are pushed to `out`. */
export function placeSprings(ctx: TrapContext, current: Validation, target: number, out: number[]): Validation {
  const { collision, columns, rng } = ctx;
  const { at, solid, air, nearExit } = helpers(ctx);
  const reach = current.reach;
  interface Candidate {
    cell: number; // the ground tile that becomes the spring
    score: number;
  }
  const list: Candidate[] = [];
  for (const n of current.fromLeft) {
    const x = n % columns;
    const y = Math.floor(n / columns);
    if (x < 4 || x > columns - 5 || y < 6 || !air(x, y) || !solid(x, y + 1) || nearExit(x, y, 3)) continue;
    const ground = n + columns;
    if (ctx.noTrap.has(ground) || ctx.noTrap.has(n)) continue;
    let open = true;
    for (let k = 1; k <= 5 && open; k++) {
      const c = at(x, y - k);
      if (c !== Collision.Air && c !== Collision.Platform) open = false;
    }
    if (!open) continue;
    // something worth reaching 3..7 rows up: ledges / platforms not reachable yet score highest
    let score = rng.next();
    for (let dy = 3; dy <= 7; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const tx = x + dx;
        const ty = y - dy;
        if (ty < 0 || !reach.isStanding(tx, ty)) continue;
        score += current.fromLeft.has(ty * columns + tx) ? 0.3 : 2;
      }
    }
    if (solid(x - 1, y) || solid(x + 1, y)) score += 1; // at a wall / in a pit: a way up
    list.push({ cell: ground, score });
  }
  list.sort((a, b) => b.score - a.score || a.cell - b.cell);
  // the best spaced-out candidates as one group; split in halves if the group breaks a guarantee
  const group: number[] = [];
  const spaced = (a: number, b: number): boolean => Math.abs((a % columns) - (b % columns)) > 3 || Math.abs(a - b) >= 6 * columns;
  for (const cand of list) {
    if (group.length >= target + 1) break;
    if (group.every((g) => spaced(g, cand.cell))) group.push(cand.cell);
  }
  let validations = 0;
  const place = (cells: number[]): void => {
    if (cells.length === 0 || validations >= target + 2 || out.length >= target) return;
    cells = cells.slice(0, target - out.length);
    for (const c of cells) collision[c] = Collision.Spring;
    validations++;
    const v = ctx.validate();
    if (v && v.reach.coinCellsFrom(v.fromLeft).size >= ctx.coinsNeeded) {
      current = v;
      out.push(...cells);
      return;
    }
    for (const c of cells) collision[c] = Collision.Solid;
    if (cells.length === 1) return;
    const mid = cells.length >> 1;
    place(cells.slice(0, mid));
    place(cells.slice(mid));
  };
  place(group);
  if (out.length < target) place(group.filter((c) => !out.includes(c) && collision[c] === Collision.Solid));
  return current;
}

/** Turn whole one-way platform runs into crumbling platforms. Returns the crumble cells. */
export function placeCrumbles(ctx: TrapContext, runs: number): number[] {
  const { collision, columns, rows, rng } = ctx;
  if (runs <= 0) return [];
  const all: number[][] = [];
  for (let y = 0; y < rows; y++) {
    let run: number[] = [];
    for (let x = 0; x <= columns; x++) {
      const cell = y * columns + x;
      if (x < columns && collision[cell] === Collision.Platform && !ctx.noTrap.has(cell)) run.push(cell);
      else {
        if (run.length > 0) all.push(run);
        run = [];
      }
    }
  }
  const out: number[] = [];
  for (let k = 0; k < runs && all.length > 0; k++) {
    const i = rng.int(0, all.length - 1);
    for (const c of all[i]) {
      collision[c] = Collision.Crumble;
      out.push(c);
    }
    all.splice(i, 1);
  }
  return out.sort((a, b) => a - b);
}

/** Pots hanging below ceilings above flat, reachable floor. Returns the pot cells. */
export function placePots(ctx: TrapContext, current: Validation, target: number): number[] {
  const { columns, rows, rng } = ctx;
  const { at, solid, air, nearExit } = helpers(ctx);
  if (target <= 0) return [];
  const reach = current.reach;
  const list: { cell: number; score: number }[] = [];
  for (let y = 1; y < rows - 3; y++) {
    for (let x = 4; x <= columns - 5; x++) {
      if (!air(x, y) || !solid(x, y - 1)) continue;
      const cell = y * columns + x;
      if (ctx.noTrap.has(cell)) continue;
      // free fall of at least 3 rows onto solid floor, nothing in between
      let fy = y + 1;
      while (fy < rows && air(x, fy)) fy++;
      if (fy - y < 3 || fy >= rows || at(x, fy) !== Collision.Solid) continue;
      const stand = (fy - 1) * columns + x;
      const intensity = ctx.intensityAt(x);
      if (intensity === 0 || !current.fromLeft.has(stand) || nearExit(x, fy - 1, EXIT_CLEARANCE)) continue;
      // no pot above a mousetrap / spikes: dodging one must not run you into the other
      if ([-1, 0, 1].some((dx) => at(x + dx, fy - 1) === Collision.Hazard)) continue;
      // a run of floor to escape to on both sides
      if (!reach.isStanding(x - 1, fy - 1) || !reach.isStanding(x + 1, fy - 1)) continue;
      let blocked = false;
      for (let yy = y; yy < fy && !blocked; yy++) if (ctx.noTrap.has(yy * columns + x)) blocked = true;
      if (blocked) continue;
      list.push({ cell, score: rng.next() + (fy - y >= 5 ? 0.5 : 0) + (intensity === 2 ? DENSE_BONUS : 0) });
    }
  }
  list.sort((a, b) => b.score - a.score || a.cell - b.cell);
  const out: number[] = [];
  for (const c of list) {
    if (out.length >= target) break;
    if (out.some((o) => Math.abs((o % columns) - (c.cell % columns)) <= 3 && Math.abs(o - c.cell) < 8 * columns)) continue;
    out.push(c.cell);
  }
  return out.sort((a, b) => a - b);
}
