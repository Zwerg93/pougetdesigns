// Tile-level reachability (A* / flood fill) whose jump model is derived from the REAL physics.
//
// Nodes are "standing tiles": a non-solid tile with solid ground or a one-way platform directly below.
// Edges:
//  - walking one tile left/right,
//  - flight templates: short input scripts (jump with different hold times, run with different delays
//    and durations, walk off a ledge, drop through a platform) that are simulated ONCE with stepPlayer
//    in an empty world. The recorded trajectory (hitbox in tile coordinates per frame) is then replayed
//    from every node against the level grid.
// Conservative by construction: the hitbox is enlarged by MARGIN px for collision tests, a template is
// discarded as soon as it would touch a solid tile (instead of guessing what the collision would do),
// and a landing only counts when the tile under the hitbox centre carries the player.
// Hazard (spike) tiles are deadly: touching one with the enlarged hitbox invalidates a template, and
// nobody can stand in a hazard tile.
// Spring pads are solid; a standing node above a spring has no walking/jumping edges, only 'spring'
// templates (launch with PHYSICS.springVelocity, steered in the air, simulated from three start offsets
// because walking onto the pad launches the player as soon as the hitbox centre is over it).
// Crumbling platforms count as one-way platforms: they always come back, and collapsing under the
// player is the same as dropping through (drop templates).

import { Collision, InputState, LEVEL_ROWS, PLAYER_HEIGHT, PLAYER_WIDTH, Point, TILE_SIZE } from '../types';
import { CollisionGrid, collisionAt, createPlayer, PHYSICS, stepPlayer } from '../physics';

const T = TILE_SIZE;
const EPS = 1e-6;
// Local copies: per-file transpilers (vitest, tsx) don't inline the const enum across modules.
const AIR: number = Collision.Air;
const SOLID: number = Collision.Solid;
const PLATFORM: number = Collision.Platform;
const HAZARD: number = Collision.Hazard;
const SPRING: number = Collision.Spring;
const CRUMBLE: number = Collision.Crumble;
/** Safety margin (px) around the hitbox for collision checks: humans don't start jumps pixel-perfect. */
const MARGIN = 2;
/** Coin cells must be passed within this distance (px, per axis) of the tile centre. */
const COIN_TOLERANCE = 6;
/** Cost of walking one tile, in frames. */
const WALK_COST = T / 2.2;

interface Frame {
  /** Enlarged hitbox in tile coordinates relative to the start tile (falling = not landing this frame). */
  minCx: number;
  maxCx: number;
  minCy: number;
  maxCy: number;
  /** Feet crossed into row `row` while falling: a landing is possible here. */
  cross: boolean;
  row: number;
  /** minCy of the hitbox if it lands on row `row`. */
  landMinCy: number;
  /** Tile column under the hitbox centre, and the real (not enlarged) hitbox columns. */
  centerCx: number;
  realMinCx: number;
  realMaxCx: number;
  /** "down" was held: no landing on one-way platforms. */
  down: boolean;
  /** Tile the hitbox centre is close to (coin can be collected), or NaN. */
  coinCx: number;
  coinCy: number;
  /** Frames since the start (edge cost). */
  t: number;
}

export type TemplateKind = 'jump' | 'fall' | 'drop' | 'spring';

export interface Template {
  kind: TemplateKind;
  spec: TemplateSpec;
  frames: Frame[];
}

export interface TemplateSpec {
  kind: TemplateKind;
  dir: -1 | 0 | 1;
  /** Frames the jump button is held (jump templates). */
  hold: number;
  /** Frames before the direction is pressed, and for how long. */
  delay: number;
  move: number;
  /** Horizontal start offset in px (spring templates only). */
  offset?: number;
}

const DUMMY_COLS = 81;
const DUMMY_ROWS = 64;
/** High enough that a spring launch (~6.5 tiles) never touches the dummy world's top. */
const DUMMY_START = { x: 40, y: 12 };
/** Longest fall a template follows (drop shafts between floors are ~13 rows deep). */
const MAX_FALL_ROWS = 2 * LEVEL_ROWS + 2;
const MAX_FRAMES = 160;

function simulate(spec: TemplateSpec): Template {
  const level: CollisionGrid = {
    columns: DUMMY_COLS,
    rows: DUMMY_ROWS,
    collision: new Array<number>(DUMMY_COLS * DUMMY_ROWS).fill(AIR),
  };
  const p = createPlayer(DUMMY_START);
  if (spec.kind === 'fall') p.onGround = false;
  if (spec.kind === 'spring') launchFromSpring(p, spec.offset ?? 0);
  const baseX = DUMMY_START.x * T;
  const baseY = DUMMY_START.y * T;
  const frames: Frame[] = [];
  let prevBottom = p.y + PLAYER_HEIGHT - baseY;
  let last: Frame | null = null;
  let lastCoin = NaN;

  for (let f = 0; f < MAX_FRAMES; f++) {
    const input = templateInput(spec, f);
    stepPlayer(p, input, level);
    const rx = p.x - baseX;
    const ry = p.y - baseY;
    const bottom = ry + PLAYER_HEIGHT;
    const maxCy = Math.floor((bottom - EPS) / T);
    const cross = p.vy > 0 && Math.floor((prevBottom - EPS) / T) < maxCy;
    prevBottom = bottom;

    const cx = rx + PLAYER_WIDTH / 2;
    const cy = ry + PLAYER_HEIGHT / 2;
    const tcx = Math.floor(cx / T);
    const tcy = Math.floor(cy / T);
    const nearCentre =
      Math.abs(cx - (tcx * T + T / 2)) <= COIN_TOLERANCE && Math.abs(cy - (tcy * T + T / 2)) <= COIN_TOLERANCE;

    const frame: Frame = {
      minCx: Math.floor((rx - MARGIN) / T),
      maxCx: Math.floor((rx + PLAYER_WIDTH + MARGIN - EPS) / T),
      minCy: Math.floor((ry - MARGIN) / T),
      maxCy,
      cross,
      row: maxCy,
      landMinCy: Math.floor((maxCy * T - PLAYER_HEIGHT - MARGIN) / T),
      centerCx: Math.floor(cx / T),
      realMinCx: Math.floor(rx / T),
      realMaxCx: Math.floor((rx + PLAYER_WIDTH - EPS) / T),
      down: input.down,
      coinCx: nearCentre ? tcx : NaN,
      coinCy: nearCentre ? tcy : NaN,
      t: f + 1,
    };
    // Compress: only keep frames where something relevant changes.
    const coinKey = nearCentre ? tcy * 1000 + tcx : NaN;
    const same =
      last !== null &&
      !cross &&
      (!nearCentre || coinKey === lastCoin) &&
      last.minCx === frame.minCx &&
      last.maxCx === frame.maxCx &&
      last.minCy === frame.minCy &&
      last.maxCy === frame.maxCy &&
      last.down === frame.down;
    if (!same) {
      frames.push(frame);
      last = frame;
      if (nearCentre) lastCoin = coinKey;
    }
    if (ry > MAX_FALL_ROWS * T || Math.abs(rx) > 30 * T) break;
  }
  return { kind: spec.kind, spec, frames };
}

/** Player state right after a spring launched it (used by the templates and the physics tests). */
export function launchFromSpring(p: { x: number; vy: number; onGround: boolean; springing?: boolean; coyote: number }, offset: number): void {
  p.x += offset;
  p.vy = -PHYSICS.springVelocity;
  p.onGround = false;
  p.springing = true;
  p.coyote = 0;
}

/** Input of a template in frame f (also used by tests to replay templates with the real physics). */
export function templateInput(spec: TemplateSpec, f: number): InputState {
  const moving = spec.dir !== 0 && f >= spec.delay && f < spec.delay + spec.move;
  return {
    left: moving && spec.dir < 0,
    right: moving && spec.dir > 0,
    jump: spec.kind === 'jump' && f < spec.hold,
    jumpPressed: spec.kind === 'jump' && f === 0,
    down: spec.kind === 'drop' && f < 4,
  };
}

function frameKey(t: Template): string {
  return (
    t.kind +
    t.frames
      .map((f) => `${f.minCx},${f.maxCx},${f.minCy},${f.maxCy},${f.cross ? 1 : 0},${f.centerCx},${f.down ? 1 : 0},${f.coinCx},${f.coinCy}`)
      .join(';')
  );
}

let templateCache: Template[] | null = null;

/** All flight templates (computed once, deterministic). */
export function flightTemplates(): readonly Template[] {
  if (templateCache) return templateCache;
  const specs: TemplateSpec[] = [];
  const holds = [3, 8, MAX_FRAMES];
  const delays = [0, 6, 12, 16];
  const moves = [6, 14, MAX_FRAMES];
  for (const hold of holds) {
    specs.push({ kind: 'jump', dir: 0, hold, delay: 0, move: 0 });
    for (const dir of [-1, 1] as const)
      for (const delay of delays) for (const move of moves) specs.push({ kind: 'jump', dir, hold, delay, move });
  }
  for (const kind of ['fall', 'drop'] as const) {
    specs.push({ kind, dir: 0, hold: 0, delay: 0, move: 0 });
    for (const dir of [-1, 1] as const)
      for (const delay of [0, 8]) for (const move of moves) specs.push({ kind, dir, hold: 0, delay, move });
  }
  for (const offset of [0, -8, 8]) {
    specs.push({ kind: 'spring', dir: 0, hold: 0, delay: 0, move: 0, offset });
    for (const dir of [-1, 1] as const)
      for (const delay of [0, 12, 24]) for (const move of [10, MAX_FRAMES]) specs.push({ kind: 'spring', dir, hold: 0, delay, move, offset });
  }
  const seen = new Set<string>();
  const out: Template[] = [];
  for (const spec of specs) {
    const t = simulate(spec);
    const key = frameKey(t);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  templateCache = out;
  return out;
}

/** Prefix tree of all templates of one kind: shared prefixes are checked once per start tile. */
interface TrieNode {
  frame: Frame;
  children: TrieNode[];
  /** Smallest flightTemplates() index passing through this node (keeps edge order = template order). */
  first: number;
}

function frameId(f: Frame): string {
  return `${f.t}|${f.minCx},${f.maxCx},${f.minCy},${f.maxCy},${f.cross ? 1 : 0},${f.row},${f.landMinCy},${f.centerCx},${f.realMinCx},${f.realMaxCx},${f.down ? 1 : 0},${f.coinCx},${f.coinCy}`;
}

let trieCache: Record<TemplateKind, TrieNode[]> | null = null;

function templateTries(): Record<TemplateKind, TrieNode[]> {
  if (trieCache) return trieCache;
  const roots: Record<TemplateKind, TrieNode[]> = { jump: [], fall: [], drop: [], spring: [] };
  const ids = new Map<TrieNode[], Map<string, TrieNode>>();
  flightTemplates().forEach((t, ti) => {
    let level = roots[t.kind];
    for (const f of t.frames) {
      let index = ids.get(level);
      if (!index) ids.set(level, (index = new Map()));
      const id = frameId(f);
      let node = index.get(id);
      if (!node) {
        node = { frame: f, children: [], first: ti };
        index.set(id, node);
        level.push(node);
      }
      level = node.children;
    }
  });
  trieCache = roots;
  return roots;
}

/** Summary of what the jump model allows (used by tests to compare with measured physics). */
export function reachabilityLimits(): { maxRiseTiles: number; maxFlatGapTiles: number } {
  // Measure on synthetic levels with the same replay code the generator uses.
  let maxRise = 0;
  for (let rise = 1; rise <= 6; rise++) {
    // wall of height `rise` right of the start tile, floor below everything
    const cols = 12;
    const rows = 12;
    const grid = new Array<number>(cols * rows).fill(AIR);
    for (let x = 0; x < cols; x++) grid[(rows - 1) * cols + x] = SOLID;
    for (let x = 6; x < cols; x++) for (let y = rows - 1 - rise; y < rows; y++) grid[y * cols + x] = SOLID;
    const r = new Reachability({ columns: cols, rows, collision: grid });
    if (r.findPath({ x: 2, y: rows - 2 }, { x: 8, y: rows - 2 - rise })) maxRise = rise;
  }
  let maxGap = 0;
  for (let gap = 1; gap <= 8; gap++) {
    const cols = 24;
    const rows = 12;
    const grid = new Array<number>(cols * rows).fill(AIR);
    for (let x = 0; x < cols; x++) {
      if (x >= 6 && x < 6 + gap) continue;
      grid[(rows - 2) * cols + x] = SOLID;
      grid[(rows - 1) * cols + x] = SOLID;
    }
    // pit floor is the bottom row too, but deep enough that falling in does not count: mark it as goal-less
    for (let x = 6; x < 6 + gap; x++) grid[(rows - 1) * cols + x] = AIR;
    const r = new Reachability({ columns: cols, rows, collision: grid }, false);
    if (r.findPath({ x: 5, y: rows - 3 }, { x: 6 + gap, y: rows - 3 })) maxGap = gap;
  }
  return { maxRiseTiles: maxRise, maxFlatGapTiles: maxGap };
}

/** Binary min-heap keyed by f-score. */
class Heap {
  private readonly items: number[] = [];
  private readonly keys: number[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: number, key: number): void {
    const items = this.items;
    const keys = this.keys;
    let i = items.length;
    items.push(item);
    keys.push(key);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      items[i] = items[parent];
      keys[i] = keys[parent];
      i = parent;
    }
    items[i] = item;
    keys[i] = key;
  }
  pop(): number {
    const items = this.items;
    const keys = this.keys;
    const top = items[0];
    const lastItem = items.pop()!;
    const lastKey = keys.pop()!;
    const n = items.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        let mk = lastKey;
        if (l < n && keys[l] < mk) {
          m = l;
          mk = keys[l];
        }
        if (r < n && keys[r] < mk) m = r;
        if (m === i) break;
        items[i] = items[m];
        keys[i] = keys[m];
        i = m;
      }
      items[i] = lastItem;
      keys[i] = lastKey;
    }
    return top;
  }
}

/**
 * Reachability graph over one level. Edges are computed lazily and cached, so A* searches and flood
 * fills on the same instance share the work.
 */
export class Reachability {
  private readonly cols: number;
  private readonly rows: number;
  private readonly edges: (number[] | undefined)[];
  /** Coin cells collected by valid flights starting at a node (flat list of cell indices). */
  private readonly coinCells: (number[] | undefined)[];

  /** @param bottomIsFloor if false, the level's bottom edge counts as a pit (only for synthetic tests). */
  constructor(
    private readonly grid: CollisionGrid,
    private readonly bottomIsFloor = true,
  ) {
    this.cols = grid.columns;
    this.rows = grid.rows;
    this.edges = new Array(this.cols * this.rows);
    this.coinCells = new Array(this.cols * this.rows);
  }

  /** Collision value as the jump model sees it (crumbling platforms are platforms). */
  private cell(x: number, y: number): number {
    if (!this.bottomIsFloor && y >= this.rows && x >= 0 && x < this.cols) return AIR;
    const c = collisionAt(this.grid, x, y);
    return c === CRUMBLE ? PLATFORM : c;
  }

  isStanding(x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return false;
    const here = this.cell(x, y);
    if (here === SOLID || here === HAZARD || here === SPRING) return false;
    const below = this.cell(x, y + 1);
    return below === SOLID || below === PLATFORM || below === SPRING;
  }

  /** True if (x, y) is a standing node on a spring pad (the player is launched immediately). */
  isSpringNode(x: number, y: number): boolean {
    return this.isStanding(x, y) && this.cell(x, y + 1) === SPRING;
  }

  private clear(x0: number, x1: number, y0: number, y1: number): boolean {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = this.cell(x, y);
        if (c === SOLID || c === HAZARD || c === SPRING) return false;
      }
    }
    return true;
  }

  /**
   * Check one recorded frame started from tile (sx, sy).
   * Returns a landing node (>= 0), FAIL (-1) or CONTINUE (-2).
   */
  private evalFrame(f: Frame, sx: number, sy: number): number {
    if (f.cross) {
      const row = sy + f.row;
      if (!this.clear(sx + f.minCx, sx + f.maxCx, sy + f.landMinCy, row - 1)) return -1;
      const support = this.cell(sx + f.centerCx, row);
      if (support === SOLID || support === SPRING || (support === PLATFORM && !f.down)) {
        const lx = sx + f.centerCx;
        const ly = row - 1;
        if (lx < 0 || ly < 0 || lx >= this.cols || ly >= this.rows) return -1;
        return ly * this.cols + lx;
      }
      // something carries an edge of the hitbox but not its centre: physics would land, we don't model it
      for (let x = sx + f.realMinCx; x <= sx + f.realMaxCx; x++) {
        const c = this.cell(x, row);
        if (c === SOLID || c === SPRING || (c === PLATFORM && !f.down)) return -1;
      }
    }
    if (sy + f.maxCy >= this.rows + 1) return -1; // fell out of the synthetic test level
    if (!this.clear(sx + f.minCx, sx + f.maxCx, sy + f.minCy, sy + f.maxCy)) return -1;
    return -2;
  }

  private coinCellOf(f: Frame, sx: number, sy: number): number {
    if (f.coinCx !== f.coinCx) return -1;
    const cx = sx + f.coinCx;
    const cy = sy + f.coinCy;
    return cx >= 0 && cy >= 0 && cx < this.cols && cy < this.rows ? cy * this.cols + cx : -1;
  }

  /**
   * Replay a single template from tile (sx, sy). Returns the landing node (index y * columns + x) and its
   * cost in frames, or null. Pushes the passed coin cells into `coins` on success. (edgesOf uses the
   * equivalent, faster prefix-tree walk.)
   */
  replay(t: Template, sx: number, sy: number, coins: number[] = []): { node: number; cost: number } | null {
    const start = coins.length;
    for (const f of t.frames) {
      const r = this.evalFrame(f, sx, sy);
      if (r >= 0) return { node: r, cost: f.t };
      if (r === -1) break;
      const coin = this.coinCellOf(f, sx, sy);
      if (coin >= 0) coins.push(coin);
    }
    coins.length = start;
    return null;
  }

  /** Walk a template prefix tree from (sx, sy); calls land() for every landing, collects coin cells on landing paths. */
  private walk(
    nodes: TrieNode[],
    sx: number,
    sy: number,
    stack: number[],
    coins: Set<number>,
    land: (node: number, cost: number, order: number) => void,
  ): void {
    for (const n of nodes) {
      const r = this.evalFrame(n.frame, sx, sy);
      if (r === -1) continue;
      if (r >= 0) {
        land(r, n.frame.t, n.first);
        for (const c of stack) coins.add(c);
        continue;
      }
      const coin = this.coinCellOf(n.frame, sx, sy);
      if (coin >= 0) stack.push(coin);
      if (n.children.length > 0) this.walk(n.children, sx, sy, stack, coins, land);
      if (coin >= 0) stack.pop();
    }
  }

  /** Outgoing edges of a standing node as flat [target, cost, target, cost, ...]. */
  edgesOf(node: number): number[] {
    const cached = this.edges[node];
    if (cached) return cached;
    const x = node % this.cols;
    const y = (node - x) / this.cols;
    const out: number[] = [];
    const coins = new Set<number>([node]);
    const stack: number[] = [];
    // [order, target, cost]; sorted by order so the edge list matches a template-by-template replay
    const found: number[][] = [];
    const tries = templateTries();
    const onPlatform = this.cell(x, y + 1) === PLATFORM;
    const landing = (target: number, cost: number, order: number): void => {
      if (target !== node) found.push([2e4 + order, target, cost]);
    };

    if (this.cell(x, y + 1) === SPRING) {
      // no walking or jumping on a spring pad: it launches the player right away
      this.walk(tries.spring, x, y, stack, coins, landing);
    } else for (let side = 0; side < 2; side++) {
      const nx = x + (side === 0 ? -1 : 1);
      const c = this.cell(nx, y);
      if (nx < 0 || nx >= this.cols || c === SOLID || c === HAZARD) continue;
      if (this.isStanding(nx, y)) {
        found.push([side * 1e4 - 1, y * this.cols + nx, WALK_COST]);
      } else {
        this.walk(tries.fall, nx, y, stack, coins, (target, cost, order) => {
          if (target !== node) found.push([side * 1e4 + order, target, WALK_COST + cost]);
        });
      }
    }
    if (this.cell(x, y + 1) !== SPRING) {
      this.walk(tries.jump, x, y, stack, coins, landing);
      if (onPlatform) this.walk(tries.drop, x, y, stack, coins, landing);
    }

    found.sort((a, b) => a[0] - b[0]);
    for (const [, target, cost] of found) {
      let known = false;
      for (let i = 0; i < out.length; i += 2) {
        if (out[i] === target) {
          if (cost < out[i + 1]) out[i + 1] = cost;
          known = true;
          break;
        }
      }
      if (!known) out.push(target, cost);
    }
    this.edges[node] = out;
    this.coinCells[node] = [...coins];
    return out;
  }

  /** All standing nodes reachable from `start` (tile coords). */
  flood(start: Point): Set<number> {
    const seen = new Set<number>();
    if (!this.isStanding(start.x, start.y)) return seen;
    const s = start.y * this.cols + start.x;
    seen.add(s);
    const queue = [s];
    for (let i = 0; i < queue.length; i++) {
      const e = this.edgesOf(queue[i]);
      for (let k = 0; k < e.length; k += 2) {
        if (!seen.has(e[k])) {
          seen.add(e[k]);
          queue.push(e[k]);
        }
      }
    }
    return seen;
  }

  /** Cells (index y * cols + x) the player's centre passes through on flights from the given nodes. */
  coinCellsFrom(nodes: Iterable<number>): Set<number> {
    const out = new Set<number>();
    for (const n of nodes) {
      this.edgesOf(n);
      for (const c of this.coinCells[n] ?? []) out.add(c);
    }
    return out;
  }

  /** Nodes in `nodes` from which `target` can be reached (reverse search over the cached edges). */
  canReach(nodes: Set<number>, target: number): Set<number> {
    const reverse = new Map<number, number[]>();
    for (const n of nodes) {
      const e = this.edgesOf(n);
      for (let k = 0; k < e.length; k += 2) {
        let list = reverse.get(e[k]);
        if (!list) reverse.set(e[k], (list = []));
        list.push(n);
      }
    }
    const ok = new Set<number>([target]);
    const queue = [target];
    for (let i = 0; i < queue.length; i++) {
      for (const prev of reverse.get(queue[i]) ?? []) {
        if (!ok.has(prev)) {
          ok.add(prev);
          queue.push(prev);
        }
      }
    }
    return ok;
  }

  /** A* from start to goal (both standing tiles). Returns the node path in tile coords or null. */
  findPath(start: Point, goal: Point): Point[] | null {
    if (!this.isStanding(start.x, start.y) || !this.isStanding(goal.x, goal.y)) return null;
    const cols = this.cols;
    const s = start.y * cols + start.x;
    const g = goal.y * cols + goal.x;
    const h = (n: number): number => (Math.abs((n % cols) - goal.x) * T) / 2.2;
    const gScore = new Map<number, number>([[s, 0]]);
    const parent = new Map<number, number>();
    const closed = new Set<number>();
    const open = new Heap();
    open.push(s, h(s));
    while (open.size > 0) {
      const cur = open.pop();
      if (cur === g) {
        const path: Point[] = [];
        for (let n: number | undefined = g; n !== undefined; n = parent.get(n)) {
          path.push({ x: n % cols, y: Math.floor(n / cols) });
        }
        return path.reverse();
      }
      if (closed.has(cur)) continue;
      closed.add(cur);
      const base = gScore.get(cur)!;
      const e = this.edgesOf(cur);
      for (let k = 0; k < e.length; k += 2) {
        const next = e[k];
        if (closed.has(next)) continue;
        const cost = base + e[k + 1];
        const old = gScore.get(next);
        if (old === undefined || cost < old) {
          gScore.set(next, cost);
          parent.set(next, cur);
          open.push(next, cost + h(next));
        }
      }
    }
    return null;
  }
}
