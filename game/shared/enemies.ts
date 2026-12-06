// Enemies: deterministic placement from (seed, level index, difficulty) and closed-form movement.
//
// Nothing here is networked. Every client computes the same spawns from the level, and the pose of an
// enemy is a pure function of time (enemyPose), so players who use the same clock see the same enemy
// in the same place. Stomped (stunned) enemies are client-local state.
//
// Separate from generateLevel on purpose: LevelData stays byte-identical, and the server (which only
// validates coins) never has to know about enemies.
//
// Placement rules that keep every coin and both doors reachable:
//  - Ground enemies only patrol flat runs with at least 3 free tiles above the walking row (the player
//    jumps ~3.4 tiles high, every enemy is at most 12px tall), so they can always be jumped over;
//    landing on one is a stomp, never a hit. They never stand on spikes or in front of a wall gap.
//  - Fliers only use open air with a free row above and two free rows below their flight line.
//  - No enemy comes closer than ENEMY_SPAWN_CLEARANCE tiles to a spawn (and therefore a door).
//  - Enemies are never permanent obstacles: they move and pause, and can be stunned by a stomp.
//  - Fairness: no ground enemy where you land after dropping through a shaft/hatch, below a hanging pot
//    or right next to a mousetrap/spikes; rest zones of the tension curve (LevelData.rooms) stay free,
//    dense rooms get twice the share.

import { createRng, Rng } from './seed';
import { difficultyLevelSeed } from './level/generate';
import { PHYSICS } from './physics';
import {
  Collision,
  DEFAULT_DIFFICULTY,
  Difficulty,
  LEVEL_ROWS,
  LevelData,
  LevelRoom,
  PLAYER_HEIGHT,
  PLAYER_WIDTH,
  PlayerState,
  TILE_SIZE,
} from './types';

export type EnemyKind = 'dog' | 'robot' | 'mouse' | 'crow';
/** Order of the rows in the enemy sheet (see ENEMY_SHEET). */
export const ENEMY_KINDS: readonly EnemyKind[] = ['dog', 'robot', 'mouse', 'crow'];

export interface EnemySpawn {
  /** Stable id within the level, e.g. "e0". */
  id: string;
  kind: EnemyKind;
  /** Patrol range of the hitbox left edge in px (x0 <= x1). The enemy starts at x0 at phase 0. */
  x0: number;
  x1: number;
  /** Hitbox top in px (fliers: centre line of the bobbing). */
  y: number;
  /** Speed in px per step (STEP_MS). */
  speed: number;
  /** Steps the enemy waits at each end of its range. */
  pause: number;
  /** Time offset in steps, so enemies don't move in lockstep. */
  phase: number;
}

export interface EnemyPose {
  /** Hitbox top-left in px. */
  x: number;
  y: number;
  w: number;
  h: number;
  facing: 'left' | 'right';
  moving: boolean;
}

export interface EnemyDef {
  /** Hitbox size in px. */
  w: number;
  h: number;
  /** Base speed (px/step) and end pause (steps) on 'normal'. */
  speed: number;
  pause: number;
  /** Minimum / maximum patrol length in tiles. */
  minTiles: number;
  maxTiles: number;
  flier: boolean;
}

export const ENEMY_DEFS: Readonly<Record<EnemyKind, EnemyDef>> = {
  /** Wachhund: patrols, sniffs at the ends. */
  dog: { w: 16, h: 12, speed: 0.75, pause: 40, minTiles: 4, maxTiles: 7, flier: false },
  /** Staubsaugerroboter: slow and flat, turns slowly. */
  robot: { w: 16, h: 8, speed: 0.5, pause: 30, minTiles: 2, maxTiles: 8, flier: false },
  /** Maus: small and quick, stops often. */
  mouse: { w: 10, h: 6, speed: 1.3, pause: 50, minTiles: 2, maxTiles: 5, flier: false },
  /** Krähe: flies back and forth, bobbing. */
  crow: { w: 14, h: 10, speed: 0.9, pause: 0, minTiles: 4, maxTiles: 9, flier: true },
};

/** Fliers bob up and down by this many px with this period (steps). */
export const CROW_BOB = 4;
export const CROW_BOB_PERIOD = 80;
/** Tiles around spawnLeft / spawnRight (and the doors next to them) that stay free of enemies. */
export const ENEMY_SPAWN_CLEARANCE = 5;
/** Enemy hitboxes are shrunk by this many px for contact tests (the player's by HAZARD_INSET). */
export const ENEMY_INSET = 1;
const PLAYER_INSET = 2;
/** A contact counts as a stomp if the player's feet were at most this far (and less than the enemy height - 2) below the enemy top in the previous step. */
export const STOMP_TOLERANCE = 6;
/** Upward speed after a stomp (holding jump bounces higher: PHYSICS.jumpVelocity). */
export const STOMP_BOUNCE = 5.2;
/** How long a stomped enemy stays stunned (harmless), in steps. */
export const STUN_STEPS = 360;

/**
 * Enemy sprite sheet public/game/enemies.png: frames of 24x16 px, 8 columns, two rows per kind in
 * ENEMY_KINDS order (row 2k = facing right, 2k + 1 = facing left). Columns 0-3: move cycle,
 * 4-5: idle (pause), 6-7: stunned. Frames are drawn bottom-centred on the hitbox (fliers: centred).
 */
export const ENEMY_SHEET = {
  frameWidth: 24,
  frameHeight: 16,
  columns: 8,
  MOVE_FRAMES: [0, 1, 2, 3],
  IDLE_FRAMES: [4, 5],
  STUN_FRAMES: [6, 7],
} as const;

// ---------------------------------------------------------------------------------------------- tuning

/** Number of enemies in a level. easy: none in the first two levels, at most 2. */
export function enemyCount(index: number, columns: number, difficulty: Difficulty = DEFAULT_DIFFICULTY): number {
  const i = Math.max(0, Math.floor(index));
  if (difficulty === 'easy') return i < 2 ? 0 : Math.min(2, 1 + Math.floor((i - 2) / 3));
  if (difficulty === 'hard') return Math.min(Math.floor(columns / 7), 2 + i);
  return Math.min(Math.floor(columns / 10), 1 + Math.floor(i * 0.75));
}

/** Speed multiplier (pauses shrink by the same factor). */
export function enemySpeedFactor(index: number, difficulty: Difficulty = DEFAULT_DIFFICULTY): number {
  const i = Math.min(Math.max(0, Math.floor(index)), 8);
  if (difficulty === 'easy') return 0.7;
  if (difficulty === 'hard') return 1.3 + 0.04 * i;
  return 1 + 0.03 * i;
}

function kindWeights(index: number, difficulty: Difficulty): [EnemyKind, number][] {
  if (difficulty === 'easy') return [['robot', 2], ['mouse', 1]];
  if (difficulty === 'hard') return [['robot', 0.8], ['mouse', 1], ['dog', 1.4], ['crow', 1]];
  const list: [EnemyKind, number][] = [['robot', 1], ['mouse', 1]];
  if (index >= 1) list.push(['dog', 1.2]);
  if (index >= 3) list.push(['crow', 0.6]);
  return list;
}

function pickKind(rng: Rng, weights: [EnemyKind, number][]): EnemyKind {
  let total = 0;
  for (const [, w] of weights) total += w;
  let r = rng.next() * total;
  for (const [k, w] of weights) {
    r -= w;
    if (r < 0) return k;
  }
  return weights[weights.length - 1][0];
}

// ---------------------------------------------------------------------------------------------- placement

/** A horizontal run of tiles an enemy can move along: x from `x0` to `x1` (inclusive) in row `y`. */
export interface EnemySite {
  flier: boolean;
  y: number;
  x0: number;
  x1: number;
}

/** All runs where ground enemies / fliers may move, already clipped to the spawn clearance. */
export function enemySites(
  level: Pick<LevelData, 'columns' | 'rows' | 'collision' | 'spawnLeft' | 'spawnRight' | 'traps'>,
): EnemySite[] {
  const { columns, rows, collision } = level;
  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= columns || y >= rows ? Collision.Solid : collision[y * columns + x];
  const air = (x: number, y: number): boolean => at(x, y) === Collision.Air;
  const open = (x: number, y: number): boolean => at(x, y) === Collision.Air || at(x, y) === Collision.Platform;
  /** Ground cell (x, y) lies below a way down from the floor above (drop shaft, hatch ladder): players land here. */
  const landing = (x: number, y: number): boolean => {
    const floorTop = Math.floor(y / LEVEL_ROWS) * LEVEL_ROWS;
    if (floorTop === 0) return false;
    let yy = y - 1;
    while (yy >= 0 && open(x, yy)) yy--;
    return yy < floorTop;
  };
  const pots = (level.traps ?? []).filter((t) => t.kind === 'pot');
  /** A pot hangs above (x, y) on the same floor (it would fall onto the patrol). */
  const belowPot = (x: number, y: number): boolean =>
    pots.some((p) => p.tx === x && p.ty < y && Math.floor(p.ty / LEVEL_ROWS) === Math.floor(y / LEVEL_ROWS));
  const fair = (x: number, y: number): boolean =>
    at(x - 1, y) !== Collision.Hazard && at(x + 1, y) !== Collision.Hazard && !belowPot(x, y) && ![-1, 0, 1].some((dx) => landing(x + dx, y));
  const minX = level.spawnLeft.x + ENEMY_SPAWN_CLEARANCE + 1;
  const maxX = level.spawnRight.x - ENEMY_SPAWN_CLEARANCE - 1;
  const sites: EnemySite[] = [];
  const runs = (flier: boolean, y: number, ok: (x: number) => boolean): void => {
    let start = -1;
    for (let x = minX; x <= maxX + 1; x++) {
      if (x <= maxX && ok(x)) {
        if (start < 0) start = x;
      } else if (start >= 0) {
        sites.push({ flier, y, x0: start, x1: x - 1 });
        start = -1;
      }
    }
  };
  for (let y = 3; y < rows - 1; y++) {
    runs(false, y, (x) => {
      const below = at(x, y + 1);
      return (
        (below === Collision.Solid || below === Collision.Platform) &&
        air(x, y) &&
        air(x, y - 1) &&
        air(x, y - 2) &&
        air(x, y - 3) &&
        fair(x, y)
      );
    });
  }
  // fliers: the upper half of every floor
  for (let top = 0; top < rows; top += LEVEL_ROWS) {
    for (let y = top + 1; y <= top + 6 && y < rows - 2; y++) {
      runs(true, y, (x) => air(x, y - 1) && air(x, y) && air(x, y + 1) && air(x, y + 2));
    }
  }
  return sites;
}

function enemyRng(level: Pick<LevelData, 'seed' | 'index' | 'difficulty'>): Rng {
  return createRng((difficultyLevelSeed(level.seed, level.index, level.difficulty) ^ 0x6e3b1d27) >>> 0);
}

/**
 * Enemies of a level. Deterministic: same LevelData (seed, index, difficulty, collision) ⇒ same list.
 * Enemies are spread over the level width like coins; ground kinds fall back to other kinds when
 * a section has no suitable run.
 */
/**
 * Enemies a level should get: enemyCount scaled to the part of the level that is not a rest zone
 * (rest zones of the tension curve stay free; a little extra density makes up for them).
 */
export function enemyTarget(level: Pick<LevelData, 'index' | 'columns' | 'difficulty' | 'rooms'>): number {
  const count = enemyCount(level.index, level.columns, level.difficulty ?? DEFAULT_DIFFICULTY);
  const rooms = level.rooms;
  if (count <= 0 || !rooms || rooms.length === 0) return count;
  let active = 0;
  for (const r of rooms) if (r.intensity > 0) active += r.x1 - r.x0;
  if (active === 0) return 0;
  return Math.max(1, Math.min(count, Math.round((count * 1.2 * active) / level.columns)));
}

export function levelEnemies(level: LevelData): EnemySpawn[] {
  const difficulty = level.difficulty ?? DEFAULT_DIFFICULTY;
  const count = enemyTarget(level);
  if (count <= 0) return [];
  const rng = enemyRng(level);
  const factor = enemySpeedFactor(level.index, difficulty);
  const weights = kindWeights(level.index, difficulty);
  const sites = enemySites(level);
  const T = TILE_SIZE;

  /** Tile intervals [x0, x1] per row already taken (with a gap of 2 tiles to the next enemy). */
  const taken: EnemySite[] = [];
  const free = (flier: boolean, y: number, x0: number, x1: number): boolean =>
    !taken.some((t) => x0 <= t.x1 + 2 && x1 >= t.x0 - 2 && Math.abs(t.y - y) <= (flier || t.flier ? 3 : 1));

  // tension curve: rest zones get no enemies, dense rooms twice the share (D'Hondt over intensity x width)
  const rooms: LevelRoom[] = level.rooms ?? [{ x0: 0, x1: level.columns, intensity: 1 }];
  const active = rooms.filter((r) => r.intensity > 0);
  const pool = active.length > 0 ? active : rooms;
  const share = pool.map(() => 0);
  for (let i = 0; i < count; i++) {
    let best = 0;
    let bestQ = -1;
    pool.forEach((r, k) => {
      const q = (Math.max(1, r.intensity) * (r.x1 - r.x0)) / (share[k] + 1);
      if (q > bestQ) {
        bestQ = q;
        best = k;
      }
    });
    share[best]++;
  }
  const regions: [number, number][] = [];
  pool.forEach((r, k) => {
    for (let n = 0; n < share[k]; n++) regions.push([r.x0, r.x1]);
  });
  const whole: [number, number][] = pool.map((r) => [r.x0, r.x1]);

  /** Candidate placements of `kind` inside [rx0, rx1). */
  const optionsIn = (kind: EnemyKind, rx0: number, rx1: number): { site: EnemySite; x0: number; x1: number }[] => {
    const def = ENEMY_DEFS[kind];
    const options: { site: EnemySite; x0: number; x1: number }[] = [];
    for (const site of sites) {
      if (site.flier !== def.flier) continue;
      const lo = Math.max(site.x0, rx0);
      const hi = Math.min(site.x1, rx1 - 1);
      if (hi - lo + 1 < def.minTiles) continue;
      const len = Math.min(hi - lo + 1, def.maxTiles);
      for (let st = lo; st + len - 1 <= hi; st++) {
        if (free(def.flier, site.y, st, st + len - 1)) options.push({ site, x0: st, x1: st + len - 1 });
      }
    }
    return options;
  };

  const enemies: EnemySpawn[] = [];
  for (const [rx0, rx1] of regions) {
    const wanted = pickKind(rng, weights);
    const order: EnemyKind[] = [wanted, ...weights.map(([k]) => k).filter((k) => k !== wanted)];
    let placed = false;
    // first the assigned room, then any other room that is not a rest zone
    for (const [ax0, ax1] of [[rx0, rx1] as [number, number], ...whole]) {
      for (const kind of order) {
        const options = optionsIn(kind, ax0, ax1);
        if (options.length === 0) continue;
        const def = ENEMY_DEFS[kind];
        const o = options[rng.int(0, options.length - 1)];
        const len = rng.int(def.minTiles, o.x1 - o.x0 + 1);
        const start = o.x0 + rng.int(0, o.x1 - o.x0 + 1 - len);
        const tx0 = start;
        const tx1 = start + len - 1;
        taken.push({ flier: def.flier, y: o.site.y, x0: tx0, x1: tx1 });
        const y = def.flier ? o.site.y * T + (T - def.h) / 2 : (o.site.y + 1) * T - def.h;
        const pause = Math.round(def.pause / factor);
        const speed = Math.round(def.speed * factor * 1000) / 1000;
        const x0 = tx0 * T + 1;
        const x1 = (tx1 + 1) * T - def.w - 1;
        const period = 2 * ((x1 - x0) / speed + pause);
        enemies.push({ id: '', kind, x0, x1, y, speed, pause, phase: Math.floor(rng.next() * period) });
        placed = true;
        break;
      }
      if (placed) break;
    }
    if (!placed) rng.next(); // keep the stream length independent of the outcome
  }
  enemies.sort((a, b) => a.x0 - b.x0 || a.y - b.y);
  enemies.forEach((e, i) => (e.id = `e${i}`));
  return enemies;
}

// ---------------------------------------------------------------------------------------------- simulation

/** Position of an enemy at time t (steps; any clock, e.g. steps since entering the level). */
export function enemyPose(e: EnemySpawn, t: number): EnemyPose {
  const def = ENEMY_DEFS[e.kind];
  const range = Math.max(0, e.x1 - e.x0);
  const travel = range / e.speed;
  const period = 2 * (travel + e.pause);
  let x = e.x0;
  let facing: 'left' | 'right' = 'right';
  let moving = false;
  if (period > 0) {
    const u = (((t + e.phase) % period) + period) % period;
    if (u < travel) {
      x = e.x0 + u * e.speed;
      moving = true;
    } else if (u < travel + e.pause) {
      x = e.x1;
    } else if (u < 2 * travel + e.pause) {
      x = e.x1 - (u - travel - e.pause) * e.speed;
      facing = 'left';
      moving = true;
    } else {
      facing = 'left';
    }
  }
  let y = e.y;
  if (def.flier) y += CROW_BOB * Math.sin((2 * Math.PI * ((t + e.phase) % CROW_BOB_PERIOD)) / CROW_BOB_PERIOD);
  return { x, y, w: def.w, h: def.h, facing, moving: moving || def.flier };
}

/** Result of touching an enemy: 'stomp' (landed on it from above) or 'hit' (back to the spawn). */
export type EnemyContact = 'stomp' | 'hit';

/**
 * Contact between the player and an enemy pose, or null.
 * @param prevY the player's y before the last physics step (to tell a stomp from a side hit).
 */
export function enemyContact(player: PlayerState, prevY: number, pose: EnemyPose): EnemyContact | null {
  const px0 = player.x + PLAYER_INSET;
  const px1 = player.x + PLAYER_WIDTH - PLAYER_INSET;
  const ex0 = pose.x + ENEMY_INSET;
  const ex1 = pose.x + pose.w - ENEMY_INSET;
  if (px1 <= ex0 || px0 >= ex1) return null;
  const feet = player.y + PLAYER_HEIGHT;
  const top = pose.y + ENEMY_INSET;
  // feet may touch the top of the enemy without the inset (stomps should feel generous)
  if (feet <= pose.y || player.y + PLAYER_INSET >= pose.y + pose.h - ENEMY_INSET) return null;
  // a player standing next to a flat enemy must not count as stomping it: tolerance < enemy height
  if (player.vy >= 0 && prevY + PLAYER_HEIGHT <= pose.y + Math.min(STOMP_TOLERANCE, pose.h - 2)) return 'stomp';
  if (feet <= top) return null;
  return 'hit';
}

/** Bounce after a stomp: higher while jump is held. Mutates player. */
export function stompBounce(player: PlayerState, jumpHeld: boolean): void {
  player.vy = -(jumpHeld ? PHYSICS.jumpVelocity : STOMP_BOUNCE);
  player.onGround = false;
  player.coyote = 0;
}
