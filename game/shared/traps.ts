// Runtime behaviour of traps (client side, pure TS, deterministic per client).
//
// The layout (LevelData.traps + collision) is identical for everyone; the trap STATE is local to each
// client and only reacts to the local player (crumbling platforms, falling pots, snapped mousetraps).
// Usage per fixed step:
//   const traps = new TrapRuntime(level);       // on entering a level
//   stepPlayer(player, input, traps.grid);      // physics against the live grid (collapsed crumbles = air)
//   const ev = traps.step(player);              // ev.hit -> same as touching spikes

import { Collision, LevelData, PLAYER_HEIGHT, PLAYER_WIDTH, PlayerState, TILE_SIZE, TrapKind, TrapSprite } from './types';
import { CollisionGrid, HAZARD_INSET, PHYSICS } from './physics';

const T = TILE_SIZE;
const AIR: number = Collision.Air;
const CRUMBLE: number = Collision.Crumble;

/** Timings in fixed steps (60 per second). */
export const TRAP_TIMING = Object.freeze({
  /** Crumbling platform: shakes this long after being stood on, then is gone for crumbleGone steps. */
  crumbleShake: 30,
  crumbleGone: 150,
  crumbleDebris: 10,
  /** Pot: warning shake after the trigger, then falls with potGravity (px/step²) up to potMaxFall. */
  potShake: 24,
  potGravity: 0.45,
  potMaxFall: 8,
  potBroken: 24,
  /** Steps until a broken pot hangs at its ceiling again. */
  potRespawn: 240,
  mousetrapSnapped: 90,
  springAnim: 14,
});

/** Pot hitbox (px), relative to the tile's top-left. */
const POT_BOX = { x: 4, y: 3, w: 12, h: 14 };

type Phase = 'idle' | 'shake' | 'gone' | 'fall' | 'broken' | 'wait';

interface TrapState {
  kind: TrapKind;
  tx: number;
  ty: number;
  phase: Phase;
  t: number;
  /** Pots: top of the tile the pot is drawn in (px) and fall speed. */
  y: number;
  vy: number;
}

export interface TrapEvents {
  /** The player was hit by a falling pot (or snapped a mousetrap): treat like spikes. */
  hit: boolean;
  /** Something to play a sound for. */
  crumbled: boolean;
  sprung: boolean;
  potFell: boolean;
  potBroke: boolean;
}

export interface TrapSpriteDraw {
  /** TrapSprite index. */
  frame: number;
  /** Top-left in px. */
  x: number;
  y: number;
}

export class TrapRuntime {
  /** Live collision grid for stepPlayer (collapsed crumbling platforms are air). */
  readonly grid: CollisionGrid;
  private readonly traps: TrapState[];
  private readonly collision: number[];

  constructor(private readonly level: LevelData) {
    this.collision = level.collision.slice();
    this.grid = { columns: level.columns, rows: level.rows, collision: this.collision };
    this.traps = (level.traps ?? []).map((t) => ({ kind: t.kind, tx: t.tx, ty: t.ty, phase: 'idle', t: 0, y: t.ty * T, vy: 0 }));
  }

  /** Advance all traps by one step after the player moved. */
  step(p: PlayerState): TrapEvents {
    const ev: TrapEvents = { hit: false, crumbled: false, sprung: false, potFell: false, potBroke: false };
    const cols = this.level.columns;
    const left = Math.floor(p.x / T);
    const right = Math.floor((p.x + PLAYER_WIDTH - 1e-6) / T);
    const feetRow = Math.round((p.y + PLAYER_HEIGHT) / T);
    const onFeetRow = Math.abs(p.y + PLAYER_HEIGHT - feetRow * T) < 0.01;
    const pcx = p.x + PLAYER_WIDTH / 2;
    const pcy = p.y + PLAYER_HEIGHT / 2;

    for (const s of this.traps) {
      s.t++;
      switch (s.kind) {
        case 'crumble': {
          const cell = s.ty * cols + s.tx;
          if (s.phase === 'idle') {
            if (p.onGround && onFeetRow && feetRow === s.ty && s.tx >= left && s.tx <= right) {
              s.phase = 'shake';
              s.t = 0;
            }
          } else if (s.phase === 'shake' && s.t >= TRAP_TIMING.crumbleShake) {
            s.phase = 'gone';
            s.t = 0;
            this.collision[cell] = AIR;
            ev.crumbled = true;
          } else if (s.phase === 'gone' && s.t >= TRAP_TIMING.crumbleGone && !this.overlapsTile(p, s.tx, s.ty)) {
            s.phase = 'idle';
            s.t = 0;
            this.collision[cell] = CRUMBLE;
          }
          break;
        }
        case 'spring': {
          // launched in this very step: stepPlayer leaves vy at exactly -springVelocity on the pad
          if (p.springing && p.vy === -PHYSICS.springVelocity && onFeetRow && feetRow === s.ty && Math.floor(pcx / T) === s.tx) {
            s.phase = 'shake';
            s.t = 0;
            ev.sprung = true;
          } else if (s.phase === 'shake' && s.t >= TRAP_TIMING.springAnim) {
            s.phase = 'idle';
          }
          break;
        }
        case 'mousetrap': {
          if (s.phase === 'idle' && this.overlapsTile(p, s.tx, s.ty, HAZARD_INSET)) {
            s.phase = 'broken';
            s.t = 0;
            ev.hit = true;
          } else if (s.phase === 'broken' && s.t >= TRAP_TIMING.mousetrapSnapped) {
            s.phase = 'idle';
          }
          break;
        }
        case 'pot':
          this.stepPot(s, p, pcx, pcy, ev);
          break;
      }
    }
    return ev;
  }

  private stepPot(s: TrapState, p: PlayerState, pcx: number, pcy: number, ev: TrapEvents): void {
    const cols = this.level.columns;
    if (s.phase === 'idle') {
      // trigger: player (centre) in the column below with nothing solid in between
      if (Math.abs(pcx - (s.tx * T + T / 2)) < T * 0.8 && pcy > s.ty * T + T) {
        const prow = Math.floor(pcy / T);
        let clear = true;
        for (let y = s.ty + 1; y < prow && clear; y++) {
          const c = this.collision[y * cols + s.tx];
          if (c !== AIR && c !== Collision.Hazard) clear = false;
        }
        if (clear) {
          s.phase = 'shake';
          s.t = 0;
        }
      }
    } else if (s.phase === 'shake') {
      if (s.t >= TRAP_TIMING.potShake) {
        s.phase = 'fall';
        s.t = 0;
        s.vy = 0;
        ev.potFell = true;
      }
    } else if (s.phase === 'fall') {
      s.vy = Math.min(TRAP_TIMING.potMaxFall, s.vy + TRAP_TIMING.potGravity);
      s.y += s.vy;
      const bottom = s.y + POT_BOX.y + POT_BOX.h;
      const row = Math.floor(bottom / T);
      const c = row >= this.level.rows ? Collision.Solid : this.collision[row * cols + s.tx];
      const lands = c === Collision.Solid || c === Collision.Spring || c === Collision.Platform || c === CRUMBLE;
      if (this.potHits(s, p)) {
        ev.hit = true;
        this.breakPot(s, ev);
      } else if (lands && bottom >= row * T) {
        s.y = row * T - POT_BOX.y - POT_BOX.h;
        this.breakPot(s, ev);
      }
    } else if (s.phase === 'broken') {
      if (s.t >= TRAP_TIMING.potBroken) {
        s.phase = 'wait';
        s.t = 0;
      }
    } else if (s.phase === 'wait') {
      if (s.t >= TRAP_TIMING.potRespawn) {
        s.phase = 'idle';
        s.t = 0;
        s.y = s.ty * T;
      }
    }
  }

  private breakPot(s: TrapState, ev: TrapEvents): void {
    s.phase = 'broken';
    s.t = 0;
    s.vy = 0;
    ev.potBroke = true;
  }

  private potHits(s: TrapState, p: PlayerState): boolean {
    const x0 = s.tx * T + POT_BOX.x;
    const y0 = s.y + POT_BOX.y;
    return (
      p.x + HAZARD_INSET < x0 + POT_BOX.w &&
      p.x + PLAYER_WIDTH - HAZARD_INSET > x0 &&
      p.y + HAZARD_INSET < y0 + POT_BOX.h &&
      p.y + PLAYER_HEIGHT - HAZARD_INSET > y0
    );
  }

  private overlapsTile(p: PlayerState, tx: number, ty: number, inset = 0): boolean {
    return (
      p.x + inset < (tx + 1) * T &&
      p.x + PLAYER_WIDTH - inset > tx * T &&
      p.y + inset < (ty + 1) * T &&
      p.y + PLAYER_HEIGHT - inset > ty * T
    );
  }

  /** True while the crumbling platform at (tx, ty) is collapsed. */
  isGone(tx: number, ty: number): boolean {
    return this.collision[ty * this.level.columns + tx] === AIR && this.level.collision[ty * this.level.columns + tx] === CRUMBLE;
  }

  /** What to draw this frame (sprites of the theme's trap sheet). */
  sprites(): TrapSpriteDraw[] {
    const out: TrapSpriteDraw[] = [];
    for (const s of this.traps) {
      const x = s.tx * T;
      const y = s.ty * T;
      switch (s.kind) {
        case 'spring': {
          const frame = s.phase === 'shake' ? (s.t < 4 ? TrapSprite.SPRING_PRESSED : TrapSprite.SPRING_LAUNCH) : TrapSprite.SPRING;
          out.push({ frame, x, y: y - T });
          break;
        }
        case 'crumble':
          if (s.phase === 'idle') out.push({ frame: TrapSprite.CRUMBLE, x, y });
          else if (s.phase === 'shake') out.push({ frame: TrapSprite.CRUMBLE_CRACKED, x: x + (s.t % 6 < 3 ? -1 : 1), y });
          else if (s.t < TRAP_TIMING.crumbleDebris) out.push({ frame: TrapSprite.CRUMBLE_DEBRIS, x, y: y + s.t });
          break;
        case 'mousetrap':
          out.push({ frame: s.phase === 'broken' ? TrapSprite.MOUSETRAP_SNAPPED : TrapSprite.MOUSETRAP, x, y });
          break;
        case 'pot':
          if (s.phase === 'idle') out.push({ frame: TrapSprite.POT, x, y });
          else if (s.phase === 'shake') out.push({ frame: TrapSprite.POT, x: x + (s.t % 4 < 2 ? -1 : 1), y });
          else if (s.phase === 'fall') out.push({ frame: TrapSprite.POT, x, y: Math.round(s.y) });
          else if (s.phase === 'broken') out.push({ frame: TrapSprite.POT_SHARDS, x, y: Math.round(s.y) });
          break;
      }
    }
    return out;
  }
}
