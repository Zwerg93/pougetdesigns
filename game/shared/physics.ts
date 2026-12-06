// Player physics: fixed 60 Hz step, axis-separated collision against the tile grid.
// Pure and deterministic: the same inputs produce the same floats on every JS engine.

import {
  AnimationName,
  COIN_PICKUP_RADIUS,
  CoinSpawn,
  Collision,
  DoorSpawn,
  InputState,
  LevelData,
  PLAYER_HEIGHT,
  PLAYER_WIDTH,
  PlayerState,
  Point,
  TILE_SIZE,
} from './types';

/** All tuning values in px per step (STEP_MS) or frames. The reachability check derives its jump model from these. */
export const PHYSICS = Object.freeze({
  /** Added to vy every step. */
  gravity: 0.42,
  /** Terminal fall speed; must stay below TILE_SIZE so the player can never tunnel through a tile. */
  maxFallSpeed: 7,
  /** Horizontal acceleration on the ground / in the air while a direction is held. */
  runAccel: 0.35,
  airAccel: 0.25,
  /** Deceleration when no direction is held (also added when turning around). */
  groundFriction: 0.3,
  airFriction: 0.08,
  maxRunSpeed: 2.2,
  /** Initial upward speed of a jump. */
  jumpVelocity: 7.6,
  /** Releasing the jump button caps the upward speed to this value (variable jump height). */
  jumpCutVelocity: 3,
  coyoteFrames: 6,
  jumpBufferFrames: 6,
  /** Upward speed of a spring launch (~6.5 tiles high); not cut when jump is released. */
  springVelocity: 10.5,
});

const EPS = 1e-6;
// Local copies: per-file transpilers (vitest, tsx) don't inline the const enum across modules.
const SOLID: number = Collision.Solid;
const PLATFORM: number = Collision.Platform;
const HAZARD: number = Collision.Hazard;
const SPRING: number = Collision.Spring;
const CRUMBLE: number = Collision.Crumble;

/** Blocks movement from every side (solid ground and spring pads). */
export function isSolidCollision(c: number): boolean {
  return c === SOLID || c === SPRING;
}

/** Carries a player landing from above (one-way platforms, intact crumbling platforms). */
export function isOneWayCollision(c: number): boolean {
  return c === PLATFORM || c === CRUMBLE;
}
/** touchingHazard shrinks the hitbox by this many px on every side (forgiving spikes). */
export const HAZARD_INSET = 2;

/** Minimal level shape needed for collision lookups. */
export type CollisionGrid = Pick<LevelData, 'columns' | 'rows' | 'collision'>;

/**
 * Collision value of a tile; everything outside the level counts as solid (nobody leaves the world).
 * Hazard tiles behave like air for movement; use touchingHazard() to detect them.
 */
export function collisionAt(level: CollisionGrid, tx: number, ty: number): number {
  if (tx < 0 || ty < 0 || tx >= level.columns || ty >= level.rows) return SOLID;
  return level.collision[ty * level.columns + tx];
}

/** New player standing on the floor of the given spawn tile, horizontally centred. */
export function createPlayer(spawn: Point): PlayerState {
  return {
    x: spawn.x * TILE_SIZE + (TILE_SIZE - PLAYER_WIDTH) / 2,
    y: (spawn.y + 1) * TILE_SIZE - PLAYER_HEIGHT,
    vx: 0,
    vy: 0,
    onGround: true,
    facing: 'right',
    coyote: 0,
    jumpBuffer: 0,
  };
}

/** Advance the player by one fixed step (STEP_MS). Mutates `player`. */
export function stepPlayer(player: PlayerState, input: InputState, level: CollisionGrid): void {
  const P = PHYSICS;
  const p = player;

  // --- horizontal velocity -------------------------------------------------
  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  if (dir !== 0) {
    let accel = p.onGround ? P.runAccel : P.airAccel;
    if (p.vx * dir < 0) accel += p.onGround ? P.groundFriction : P.airFriction; // snappy turn-around
    p.vx += dir * accel;
    if (p.vx > P.maxRunSpeed) p.vx = P.maxRunSpeed;
    if (p.vx < -P.maxRunSpeed) p.vx = -P.maxRunSpeed;
    p.facing = dir > 0 ? 'right' : 'left';
  } else {
    const friction = p.onGround ? P.groundFriction : P.airFriction;
    if (Math.abs(p.vx) <= friction) p.vx = 0;
    else p.vx -= Math.sign(p.vx) * friction;
  }

  // --- jump: coyote time + jump buffer --------------------------------------
  if (p.onGround) p.coyote = P.coyoteFrames;
  else if (p.coyote > 0) p.coyote--;
  if (input.jumpPressed) p.jumpBuffer = P.jumpBufferFrames;
  else if (p.jumpBuffer > 0) p.jumpBuffer--;

  if (p.jumpBuffer > 0 && p.coyote > 0) {
    p.vy = -P.jumpVelocity;
    p.jumpBuffer = 0;
    p.coyote = 0;
    p.onGround = false;
  }
  if (p.springing && p.vy >= 0) p.springing = false;
  if (!input.jump && !p.springing && p.vy < -P.jumpCutVelocity) p.vy = -P.jumpCutVelocity;

  p.vy += P.gravity;
  if (p.vy > P.maxFallSpeed) p.vy = P.maxFallSpeed;

  // --- move X ---------------------------------------------------------------
  if (p.vx !== 0) {
    p.x += p.vx;
    const top = Math.floor(p.y / TILE_SIZE);
    const bottom = Math.floor((p.y + PLAYER_HEIGHT - EPS) / TILE_SIZE);
    if (p.vx > 0) {
      const tx = Math.floor((p.x + PLAYER_WIDTH - EPS) / TILE_SIZE);
      for (let ty = top; ty <= bottom; ty++) {
        if (isSolidCollision(collisionAt(level, tx, ty))) {
          p.x = tx * TILE_SIZE - PLAYER_WIDTH;
          p.vx = 0;
          break;
        }
      }
    } else {
      const tx = Math.floor(p.x / TILE_SIZE);
      for (let ty = top; ty <= bottom; ty++) {
        if (isSolidCollision(collisionAt(level, tx, ty))) {
          p.x = (tx + 1) * TILE_SIZE;
          p.vx = 0;
          break;
        }
      }
    }
  }

  // --- move Y ---------------------------------------------------------------
  const prevBottom = p.y + PLAYER_HEIGHT;
  p.y += p.vy;
  const left = Math.floor(p.x / TILE_SIZE);
  const right = Math.floor((p.x + PLAYER_WIDTH - EPS) / TILE_SIZE);
  let landed = false;
  if (p.vy > 0) {
    const ty = Math.floor((p.y + PLAYER_HEIGHT - EPS) / TILE_SIZE);
    const tileTop = ty * TILE_SIZE;
    for (let tx = left; tx <= right; tx++) {
      const c = collisionAt(level, tx, ty);
      if (isSolidCollision(c) || (isOneWayCollision(c) && !input.down && prevBottom <= tileTop + EPS)) {
        p.y = tileTop - PLAYER_HEIGHT;
        p.vy = 0;
        landed = true;
        break;
      }
    }
  } else if (p.vy < 0) {
    const ty = Math.floor(p.y / TILE_SIZE);
    for (let tx = left; tx <= right; tx++) {
      if (isSolidCollision(collisionAt(level, tx, ty))) {
        p.y = (ty + 1) * TILE_SIZE;
        p.vy = 0;
        break;
      }
    }
  }

  // --- ground check -----------------------------------------------------------
  let grounded = landed;
  if (!grounded && p.vy >= 0) {
    const feet = p.y + PLAYER_HEIGHT;
    const ty = Math.round(feet / TILE_SIZE);
    if (Math.abs(feet - ty * TILE_SIZE) < 0.01) {
      for (let tx = left; tx <= right; tx++) {
        const c = collisionAt(level, tx, ty);
        if (isSolidCollision(c) || (isOneWayCollision(c) && !input.down)) {
          grounded = true;
          break;
        }
      }
    }
  }
  p.onGround = grounded;

  // --- spring: standing with the hitbox centre over a spring pad launches the player --------
  if (grounded) {
    const feetRow = Math.round((p.y + PLAYER_HEIGHT) / TILE_SIZE);
    const centreCol = Math.floor((p.x + PLAYER_WIDTH / 2) / TILE_SIZE);
    if (collisionAt(level, centreCol, feetRow) === SPRING) {
      p.vy = -P.springVelocity;
      p.onGround = false;
      p.springing = true;
      p.coyote = 0;
      p.jumpBuffer = 0;
    }
  }
}

export function animationFor(player: PlayerState): AnimationName {
  const side = player.facing;
  if (!player.onGround) return player.vy < 0 ? `jump-${side}` : `fall-${side}`;
  if (Math.abs(player.vx) > 0.3) return `run-${side}`;
  return `idle-${side}`;
}

/** Centre of a coin in px. */
export function coinCenter(coin: CoinSpawn): Point {
  return { x: coin.tx * TILE_SIZE + TILE_SIZE / 2, y: coin.ty * TILE_SIZE + TILE_SIZE / 2 };
}

/**
 * True if the hitbox centre is within COIN_PICKUP_RADIUS of the coin centre.
 * A Point is interpreted as the hitbox top-left in px (like PlayerState.x/y).
 */
export function canCollect(player: PlayerState | Point, coin: CoinSpawn): boolean {
  const c = coinCenter(coin);
  const dx = player.x + PLAYER_WIDTH / 2 - c.x;
  const dy = player.y + PLAYER_HEIGHT / 2 - c.y;
  return dx * dx + dy * dy <= COIN_PICKUP_RADIUS * COIN_PICKUP_RADIUS;
}

/** The door whose 1x2 tile area overlaps the player hitbox, or null. */
export function touchingDoor(player: PlayerState, level: LevelData): DoorSpawn | null {
  for (const door of level.doors) {
    const dx = door.tx * TILE_SIZE;
    const dy = (door.ty - 1) * TILE_SIZE;
    if (
      player.x < dx + TILE_SIZE &&
      player.x + PLAYER_WIDTH > dx &&
      player.y < dy + 2 * TILE_SIZE &&
      player.y + PLAYER_HEIGHT > dy
    ) {
      return door;
    }
  }
  return null;
}

/** True if the hitbox, shrunk by HAZARD_INSET px on every side, overlaps a hazard (spike) tile. */
export function touchingHazard(player: PlayerState, level: CollisionGrid): boolean {
  const x0 = Math.floor((player.x + HAZARD_INSET) / TILE_SIZE);
  const x1 = Math.floor((player.x + PLAYER_WIDTH - HAZARD_INSET - EPS) / TILE_SIZE);
  const y0 = Math.floor((player.y + HAZARD_INSET) / TILE_SIZE);
  const y1 = Math.floor((player.y + PLAYER_HEIGHT - HAZARD_INSET - EPS) / TILE_SIZE);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (tx >= 0 && ty >= 0 && tx < level.columns && ty < level.rows && level.collision[ty * level.columns + tx] === HAZARD) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Player entering a level through a door: placed like createPlayer on the spawn, looking into the
 * level. The horizontal speed of `carried` (the player as it touched the door) is kept when it points
 * into the level, so a held direction continues seamlessly after the transition.
 */
export function enterPlayer(spawn: Point, arriveFrom: 'left' | 'right', carried?: PlayerState | null): PlayerState {
  const p = createPlayer(spawn);
  const dir = arriveFrom === 'left' ? 1 : -1;
  p.facing = dir > 0 ? 'right' : 'left';
  if (carried && carried.vx * dir > 0) p.vx = Math.max(-PHYSICS.maxRunSpeed, Math.min(PHYSICS.maxRunSpeed, carried.vx));
  return p;
}
