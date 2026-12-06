// Shared contract for the Catcrime game.
// Used by the Angular client (src/app/features/game), the Node game server (game-server/)
// and the asset generator (game/assets-src). Pure TypeScript: no DOM, no Node APIs.
//
// Changing anything in this file is a contract change: update GAME_CONTRACT.md as well.

/** Size of one tile in pixels (world units). */
export const TILE_SIZE = 20;

/** Internal render resolution (the canvas is scaled up with nearest-neighbour). */
export const VIEW_WIDTH = 480; // 24 tiles
export const VIEW_HEIGHT = 240; // 12 tiles

/** Fixed simulation step: 60 updates per second. */
export const STEP_MS = 1000 / 60;

/**
 * Height of one floor in tiles. A level has 1..MAX_FLOORS floors stacked vertically
 * (LevelData.rows = LEVEL_ROWS * floors); width varies per level (see LevelData.columns).
 */
export const LEVEL_ROWS = 12;
/** Maximum number of floors of a level (room grid, see GAME_CONTRACT.md). */
export const MAX_FLOORS = 3;

/** Collision values stored in LevelData.collision. */
export const enum Collision {
  Air = 0,
  Solid = 1,
  /** One-way platform: solid only when landing on it from above. */
  Platform = 2,
  /** Spikes: not solid, touching them sends the player back to the level spawn. Only on difficulty 'hard'. */
  Hazard = 3,
  /** Spring pad in the ground: solid; standing on it with the hitbox centre launches the player (PHYSICS.springVelocity). */
  Spring = 4,
  /** Crumbling one-way platform: behaves like Platform while intact; the client removes it for a while after it was stood on. */
  Crumble = 5,
}

/** Difficulty setting of a world. Part of the world identity: same seed + different difficulty = different levels. */
export type Difficulty = 'easy' | 'normal' | 'hard';
export const DIFFICULTIES: readonly Difficulty[] = ['easy', 'normal', 'hard'];
export const DEFAULT_DIFFICULTY: Difficulty = 'normal';

/**
 * Tile atlas layout, identical for every theme (public/game/themes/<id>.png, 8 columns x 8 rows of 20px).
 * Index = row * 8 + col. -1 means "draw nothing".
 */
export const Tile = {
  /** 0..15: solid tile auto-tiled by 4-bit neighbour mask: N=1, E=2, S=4, W=8 (bit set = neighbour is solid). */
  SOLID_BASE: 0,
  /** 16..19: inner corners for a fully surrounded solid tile whose diagonal neighbour is air. */
  INNER_NE: 16,
  INNER_NW: 17,
  INNER_SE: 18,
  INNER_SW: 19,
  /** 20..23: one-way platform left end, middle, right end, single. */
  PLATFORM_LEFT: 20,
  PLATFORM_MID: 21,
  PLATFORM_RIGHT: 22,
  PLATFORM_SINGLE: 23,
  /** 24..31: decoration standing on ground (no collision), e.g. grass, flowers, rocks, bushes. */
  DECO_GROUND_BASE: 24,
  DECO_GROUND_COUNT: 8,
  /** 32..35: decoration hanging from a ceiling (no collision), e.g. vines, stalactites, icicles. */
  DECO_CEILING_BASE: 32,
  DECO_CEILING_COUNT: 4,
  /** 36..39: background-wall decoration drawn behind everything (no collision), e.g. moss, crystals, windows. */
  DECO_WALL_BASE: 36,
  DECO_WALL_COUNT: 4,
  /** 40: door closed, 41: door open. Doors are 1 tile wide and 2 tiles high: top half = index, bottom half = index + 8. */
  DOOR_CLOSED: 40,
  DOOR_OPEN: 41,
  /** 56: sign arrow right, 57: sign arrow left (decoration). */
  /** 58: spikes pointing up (stand on the floor), 59: spikes pointing down (hang from a ceiling). Drawn in the tiles layer. */
  SPIKES_UP: 58,
  SPIKES_DOWN: 59,
  /** 60..63 are free for theme-specific extras. */
} as const;

/** Trap kinds placed by the generator (see LevelData.traps). */
export type TrapKind = 'spring' | 'crumble' | 'pot' | 'mousetrap';

/**
 * A room of the room grid in tile columns [x0, x1) over all floors, with its place on the tension curve:
 * 0 = rest zone (no deadly traps, no enemies), 1 = normal, 2 = dense.
 */
export interface LevelRoom {
  x0: number;
  x1: number;
  intensity: 0 | 1 | 2;
}

export interface TrapSpawn {
  /** Stable id within the level, e.g. "t0". */
  id: string;
  kind: TrapKind;
  /**
   * Tile coordinates.
   *  - spring: the Collision.Spring ground tile (the pad is drawn in the tile above it),
   *  - crumble: the Collision.Crumble platform tile,
   *  - pot: the air tile directly below a solid ceiling it hangs from (falls when a player walks underneath),
   *  - mousetrap: a Collision.Hazard tile standing on solid ground.
   */
  tx: number;
  ty: number;
}

/**
 * Trap sheet themes/<id>-traps.png: 160x40, 8 columns x 2 rows of 20px, one sheet per theme
 * (ThemeManifest.traps). Index = row * 8 + col.
 */
export const TrapSprite = {
  SPRING: 0, // idle, drawn in the tile ABOVE the spring tile
  SPRING_PRESSED: 1,
  SPRING_LAUNCH: 2,
  CRUMBLE: 3, // intact
  CRUMBLE_CRACKED: 4, // shaking, about to fall
  CRUMBLE_DEBRIS: 5, // brief debris frame after collapsing
  POT: 6, // hanging / falling object (flower pot, ball of wool, ...)
  POT_SHARDS: 7,
  MOUSETRAP: 8, // armed
  MOUSETRAP_SNAPPED: 9,
} as const;

/** Item atlas public/game/items.png: 8 columns of 20px. Row 0: coin spin animation, frames 0..5. Row 1: sparkle frames 8..11. */
export const ItemSprite = {
  COIN_FRAMES: [0, 1, 2, 3, 4, 5],
  SPARKLE_FRAMES: [8, 9, 10, 11],
} as const;

export type ThemeId = string; // e.g. 'meadow' | 'cave' | 'snow' | 'night' – defined by public/game/manifest.json

export interface ThemeManifest {
  id: ThemeId;
  name: string; // German display name, e.g. "Wiese"
  tileset: string; // URL relative to site root, e.g. "/game/themes/meadow.png"
  background: string; // parallax background image (480x240), e.g. "/game/themes/meadow-bg.png"
  skyTop: string; // CSS colour for the sky gradient top
  skyBottom: string; // CSS colour for the sky gradient bottom
  /** Trap sheet (160x40, see TrapSprite), e.g. "/game/themes/meadow-traps.png". Optional for older manifests. */
  traps?: string;
}

export type AnimationName =
  | 'idle-left' | 'idle-right'
  | 'run-left' | 'run-right'
  | 'jump-left' | 'jump-right'
  | 'fall-left' | 'fall-right';

export interface CharacterManifest {
  id: string; // e.g. 'cat1'
  name: string; // display name
  sheet: string; // URL, e.g. "/game/characters/cat1.png"
  frameWidth: number; // source frame size in px
  frameHeight: number;
  columns: number; // frames per row in the sheet
  /** Draw offset of the frame relative to the hitbox top-left, in px. */
  offsetX: number;
  offsetY: number;
  /** Frame indices into the sheet (index = row * columns + col) and frames per second. */
  animations: Record<AnimationName, { frames: number[]; fps: number }>;
}

/** public/game/manifest.json */
export interface GameManifest {
  version: number;
  items: string; // "/game/items.png"
  /** Enemy sheet, layout ENEMY_SHEET in enemies.ts (e.g. "/game/enemies.png"). Optional: missing = fallback boxes. */
  enemies?: string;
  themes: ThemeManifest[];
  characters: CharacterManifest[];
}

export interface Point {
  x: number;
  y: number;
}

export interface CoinSpawn {
  /** Stable id within the level, e.g. "c0", "c1" – used by the server to track collection. */
  id: string;
  /** Tile coordinates of the coin. */
  tx: number;
  ty: number;
}

export interface DoorSpawn {
  /** 'left' leads to level index - 1, 'right' to level index + 1. Level 0 has no left door. */
  side: 'left' | 'right';
  /** Tile coordinates of the door's BOTTOM tile (the tile the player stands in front of). */
  tx: number;
  ty: number;
}

export interface LevelData {
  /** World seed this level belongs to. */
  seed: string;
  /** 0-based level index inside the world. */
  index: number;
  difficulty: Difficulty;
  themeId: ThemeId;
  columns: number;
  rows: number; // LEVEL_ROWS * floors (12, 24 or 36)
  /** Row-major collision grid, length columns * rows, values from Collision. */
  collision: number[];
  /** Row-major visual layers, values are Tile atlas indices or -1. */
  background: number[]; // wall decoration behind everything
  tiles: number[]; // terrain + platforms
  decoration: number[]; // ground / ceiling decoration in front of terrain
  doors: DoorSpawn[];
  coins: CoinSpawn[];
  /**
   * Traps and springs, sorted by id. Springs/crumbles/mousetraps are also encoded in `collision`
   * (Spring / Crumble / Hazard); pots only live here. Optional so hand-built test levels stay valid.
   */
  traps?: TrapSpawn[];
  /** Rooms of the room grid, left to right, covering all columns (optional: hand-built test levels have none). */
  rooms?: LevelRoom[];
  /** Spawn point (tile coords) when entering from the left door / at the start of level 0. */
  spawnLeft: Point;
  /** Spawn point (tile coords) when entering from the right door (coming back from index + 1). */
  spawnRight: Point;
  /** Debug: tile path found by the reachability check from spawnLeft to the right door. */
  debugPath?: Point[];
  /** How many generation attempts were needed (debug/statistics). */
  attempts: number;
}

/** Player physics state, simulated identically on every client. */
export interface PlayerState {
  x: number; // hitbox top-left in px
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  facing: 'left' | 'right';
  /** Frames left in which a jump is still allowed after walking off a ledge (coyote time). */
  coyote: number;
  /** Frames left in which a buffered jump press is still executed when landing. */
  jumpBuffer: number;
  /** True while rising from a spring launch (releasing jump does not cut the launch). Optional, default false. */
  springing?: boolean;
}

export interface InputState {
  left: boolean;
  right: boolean;
  /** True while the jump button is held (variable jump height). */
  jump: boolean;
  /** True only in the frame the jump button was pressed. */
  jumpPressed: boolean;
  /** True while "down" is held: drop through one-way platforms. */
  down: boolean;
}

/** Player hitbox size in px. */
export const PLAYER_WIDTH = 14;
export const PLAYER_HEIGHT = 14;

/** Radius (px) around a coin centre in which it counts as collected. */
export const COIN_PICKUP_RADIUS = 12;
