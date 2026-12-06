import {
  Collision,
  ItemSprite,
  PLAYER_HEIGHT,
  PLAYER_WIDTH,
  TILE_SIZE,
  Tile,
  TrapSprite,
  VIEW_HEIGHT,
  VIEW_WIDTH,
  coinCenter,
  ENEMY_KINDS,
  ENEMY_SHEET,
  type DoorSpawn,
  type EnemyKind,
  type EnemyPose,
  type LevelData,
  type TrapSpriteDraw,
} from '@game/shared';
import type { CharacterAssets, GameAssets, ThemeAssets } from './assets';
import { drawCharacter } from './assets';
import { computeViewport, type CameraPos } from './camera';
import type { Particle } from './particles';

export interface RenderPlayer {
  x: number;
  y: number;
  anim: string;
  /** Seconds since the current animation started. */
  animTime: number;
  characterId: string;
  name?: string;
}

export interface RenderEnemy {
  kind: EnemyKind;
  pose: EnemyPose;
  stunned: boolean;
}

export interface RenderFrame {
  level: LevelData;
  /** Trap sprites of this frame (TrapRuntime.sprites()). */
  traps?: readonly TrapSpriteDraw[];
  camera: CameraPos;
  /** Seconds since game start (coin spin, bobbing …). */
  time: number;
  collected: ReadonlySet<string>;
  me: RenderPlayer | null;
  /** Hide the own player this frame (blinking while invulnerable). */
  meHidden?: boolean;
  others: readonly RenderPlayer[];
  /** Enemies of the current level (positions already interpolated). */
  enemies?: readonly RenderEnemy[];
  particles: readonly Particle[];
  /** 0 = fully visible, 1 = black. */
  fade: number;
  debug: boolean;
}

const ATLAS_COLUMNS = 8;
const ITEM_SIZE = 20;
const PARALLAX = 0.35;
const LETTERBOX = '#020617';
/** Theme atlas extras (row 7): signpost tiles. */
const SIGN_RIGHT = 56;
const SIGN_LEFT = 57;

function hasCanvas(): boolean {
  return typeof document !== 'undefined';
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D wird von diesem Browser nicht unterstützt.');
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

/** Draw one 20px tile from an 8-column atlas. */
function drawTile(ctx: CanvasRenderingContext2D, atlas: CanvasImageSource, index: number, dx: number, dy: number): void {
  const sx = (index % ATLAS_COLUMNS) * TILE_SIZE;
  const sy = Math.floor(index / ATLAS_COLUMNS) * TILE_SIZE;
  ctx.drawImage(atlas, sx, sy, TILE_SIZE, TILE_SIZE, dx, dy, TILE_SIZE, TILE_SIZE);
}

/**
 * Canvas 2D renderer. Draws the scene at the internal resolution VIEW_WIDTH × VIEW_HEIGHT and
 * scales it up by an integer factor (nearest neighbour) into the visible canvas.
 */
export class Renderer {
  private readonly display: CanvasRenderingContext2D;
  private readonly view: HTMLCanvasElement;
  private readonly viewCtx: CanvasRenderingContext2D;
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;
  private dpr = 1;

  private cachedLevel: LevelData | null = null;
  private backLayer: HTMLCanvasElement | null = null;
  private frontLayer: HTMLCanvasElement | null = null;
  private skyCache: { key: string; gradient: CanvasGradient } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly assets: GameAssets,
  ) {
    if (!hasCanvas()) throw new Error('Renderer benötigt einen Browser.');
    this.display = ctx2d(canvas);
    this.view = makeCanvas(VIEW_WIDTH, VIEW_HEIGHT);
    this.viewCtx = ctx2d(this.view);
    this.resize();
  }

  /** Match the canvas backing store to its CSS size × devicePixelRatio. */
  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
    const vp = computeViewport(w, h, VIEW_WIDTH, VIEW_HEIGHT);
    this.scale = vp.scale;
    this.offsetX = vp.offsetX;
    this.offsetY = vp.offsetY;
    this.display.imageSmoothingEnabled = false;
  }

  private theme(level: LevelData): ThemeAssets | undefined {
    return this.assets.themes.get(level.themeId) ?? this.assets.themes.values().next().value;
  }

  /** Pre-render the static tile layers of a level once. */
  private prepareLevel(level: LevelData): void {
    if (this.cachedLevel === level) return;
    this.cachedLevel = level;
    const w = level.columns * TILE_SIZE;
    const h = level.rows * TILE_SIZE;
    const back = makeCanvas(w, h);
    const front = makeCanvas(w, h);
    const bctx = ctx2d(back);
    const fctx = ctx2d(front);
    const tileset = this.theme(level)?.tileset ?? null;

    for (let ty = 0; ty < level.rows; ty++) {
      for (let tx = 0; tx < level.columns; tx++) {
        const i = ty * level.columns + tx;
        const dx = tx * TILE_SIZE;
        const dy = ty * TILE_SIZE;
        if (tileset) {
          const bg = level.background[i];
          if (bg >= 0) drawTile(bctx, tileset, bg, dx, dy);
          const t = level.tiles[i];
          if (t >= 0) drawTile(bctx, tileset, t, dx, dy);
          const d = level.decoration[i];
          if (d >= 0) drawTile(fctx, tileset, d, dx, dy);
        } else {
          // Fallback when the tileset image is missing.
          const c = level.collision[i];
          if (c === Collision.Solid) {
            bctx.fillStyle = '#475569';
            bctx.fillRect(dx, dy, TILE_SIZE, TILE_SIZE);
          } else if (c === Collision.Platform) {
            bctx.fillStyle = '#a16207';
            bctx.fillRect(dx, dy, TILE_SIZE, 5);
          } else if (c === Collision.Hazard) {
            bctx.fillStyle = '#e11d48';
            for (let k = 0; k < 4; k++) bctx.fillRect(dx + k * 5 + 1, dy + 12, 3, 8);
          } else if (c === Collision.Spring) {
            bctx.fillStyle = '#475569';
            bctx.fillRect(dx, dy, TILE_SIZE, TILE_SIZE);
          }
        }
      }
    }
    // Signposts next to the doors (atlas 56 = →, 57 = ←), only on free air tiles
    if (tileset) {
      for (const door of level.doors) {
        const tx = door.side === 'right' ? door.tx - 1 : door.tx + 1;
        const i = door.ty * level.columns + tx;
        const below = (door.ty + 1) * level.columns + tx;
        if (tx < 0 || tx >= level.columns) continue;
        if (level.collision[i] !== Collision.Air || level.decoration[i] >= 0) continue;
        if (door.ty + 1 < level.rows && level.collision[below] !== Collision.Solid) continue;
        drawTile(bctx, tileset, door.side === 'right' ? SIGN_RIGHT : SIGN_LEFT, tx * TILE_SIZE, door.ty * TILE_SIZE);
      }
    }
    this.backLayer = back;
    this.frontLayer = front;
  }

  render(frame: RenderFrame): void {
    const { level } = frame;
    this.prepareLevel(level);
    const ctx = this.viewCtx;
    const cam = { x: Math.round(frame.camera.x), y: Math.round(frame.camera.y) };
    const theme = this.theme(level);

    // 1. Sky gradient
    const key = `${theme?.theme.skyTop}|${theme?.theme.skyBottom}`;
    if (!this.skyCache || this.skyCache.key !== key) {
      const g = ctx.createLinearGradient(0, 0, 0, VIEW_HEIGHT);
      g.addColorStop(0, theme?.theme.skyTop ?? '#1e1b4b');
      g.addColorStop(1, theme?.theme.skyBottom ?? '#312e81');
      this.skyCache = { key, gradient: g };
    }
    ctx.fillStyle = this.skyCache.gradient;
    ctx.fillRect(0, 0, VIEW_WIDTH, VIEW_HEIGHT);

    // 2. Parallax background
    const bg = theme?.background;
    if (bg && bg.width > 0) {
      const px = Math.round(cam.x * PARALLAX);
      const start = -(((px % bg.width) + bg.width) % bg.width);
      for (let x = start; x < VIEW_WIDTH; x += bg.width) {
        // anchored to the bottom of the world: taller (multi-floor) levels reveal more sky above it
        const worldBottom = level.rows * TILE_SIZE - VIEW_HEIGHT;
        ctx.drawImage(bg, x, Math.round((worldBottom - cam.y) * PARALLAX) + VIEW_HEIGHT - bg.height);
      }
    }

    ctx.save();
    ctx.translate(-cam.x, -cam.y);

    // 3./4. background layer + tiles (pre-rendered)
    if (this.backLayer) ctx.drawImage(this.backLayer, 0, 0);

    // 4b. traps (springs, crumbling platforms, mousetraps, pots)
    if (frame.traps) this.drawTraps(ctx, frame.traps, theme);

    // 5. doors and coins
    const me = frame.me;
    for (const door of level.doors) this.drawDoor(ctx, door, theme, me, frame.time);
    this.drawCoins(ctx, frame);
    if (frame.enemies) for (const e of frame.enemies) this.drawEnemy(ctx, e, frame.time);

    // 6. other players, 7. own player
    for (const p of frame.others) this.drawPlayer(ctx, p);
    if (me && !frame.meHidden) this.drawPlayer(ctx, me);

    // 8. decoration in front
    if (this.frontLayer) ctx.drawImage(this.frontLayer, 0, 0);

    // 9. particles
    this.drawParticles(ctx, frame.particles, frame.time);

    if (frame.debug) this.drawDebug(ctx, level, me);
    ctx.restore();

    if (frame.fade > 0) {
      ctx.fillStyle = `rgba(2, 6, 23, ${Math.min(1, frame.fade)})`;
      ctx.fillRect(0, 0, VIEW_WIDTH, VIEW_HEIGHT);
    }

    // Upscale into the visible canvas
    const d = this.display;
    d.imageSmoothingEnabled = false;
    d.fillStyle = LETTERBOX;
    d.fillRect(0, 0, this.canvas.width, this.canvas.height);
    d.drawImage(this.view, this.offsetX, this.offsetY, VIEW_WIDTH * this.scale, VIEW_HEIGHT * this.scale);

    // Crisp text (name tags) directly on the display canvas
    if (frame.fade < 0.5) {
      for (const p of frame.others) if (p.name) this.drawNameTag(p, cam);
    }
  }

  private drawDoor(
    ctx: CanvasRenderingContext2D,
    door: DoorSpawn,
    theme: ThemeAssets | undefined,
    me: RenderPlayer | null,
    time: number,
  ): void {
    const dx = door.tx * TILE_SIZE;
    const dy = door.ty * TILE_SIZE;
    let open = false;
    if (me) {
      const cx = me.x + PLAYER_WIDTH / 2;
      const cy = me.y + PLAYER_HEIGHT / 2;
      open = Math.abs(cx - (dx + TILE_SIZE / 2)) < TILE_SIZE * 2.5 && Math.abs(cy - dy) < TILE_SIZE * 2;
    }
    const tileset = theme?.tileset;
    if (tileset) {
      const idx = open ? Tile.DOOR_OPEN : Tile.DOOR_CLOSED;
      drawTile(ctx, tileset, idx, dx, dy - TILE_SIZE);
      drawTile(ctx, tileset, idx + 8, dx, dy);
    } else {
      ctx.fillStyle = open ? '#fbbf24' : '#92400e';
      ctx.fillRect(dx + 2, dy - TILE_SIZE + 2, TILE_SIZE - 4, TILE_SIZE * 2 - 2);
    }
    // Small bobbing arrow above the door
    const bob = Math.round(Math.sin(time * 4) * 1.5);
    const ax = dx + TILE_SIZE / 2;
    const ay = dy - TILE_SIZE - 7 + bob;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    const dir = door.side === 'right' ? 1 : -1;
    for (let i = 0; i < 4; i++) {
      ctx.fillRect(ax - dir * 2 + dir * i, ay - (3 - i), 1, (3 - i) * 2 + 1);
    }
  }

  private drawTraps(ctx: CanvasRenderingContext2D, traps: readonly TrapSpriteDraw[], theme: ThemeAssets | undefined): void {
    const sheet = theme?.traps;
    for (const t of traps) {
      if (sheet) {
        const sx = (t.frame % ATLAS_COLUMNS) * TILE_SIZE;
        const sy = Math.floor(t.frame / ATLAS_COLUMNS) * TILE_SIZE;
        ctx.drawImage(sheet, sx, sy, TILE_SIZE, TILE_SIZE, Math.round(t.x), Math.round(t.y), TILE_SIZE, TILE_SIZE);
        continue;
      }
      // Fallback when the trap sheet is missing.
      const x = Math.round(t.x);
      const y = Math.round(t.y);
      if (t.frame <= TrapSprite.SPRING_LAUNCH) {
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(x + 3, y + (t.frame === TrapSprite.SPRING_PRESSED ? 16 : 12), 14, 4);
      } else if (t.frame <= TrapSprite.CRUMBLE_DEBRIS) {
        ctx.fillStyle = t.frame === TrapSprite.CRUMBLE ? '#a16207' : '#78350f';
        ctx.fillRect(x, y, TILE_SIZE, 5);
      } else if (t.frame <= TrapSprite.POT_SHARDS) {
        ctx.fillStyle = '#c2410c';
        if (t.frame === TrapSprite.POT) ctx.fillRect(x + 5, y + 4, 10, 12);
        else ctx.fillRect(x + 3, y + 16, 14, 3);
      } else {
        ctx.fillStyle = '#92400e';
        ctx.fillRect(x + 2, y + 15, 16, 5);
      }
    }
  }

  private drawCoins(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    const items = this.assets.items;
    for (let i = 0; i < frame.level.coins.length; i++) {
      const coin = frame.level.coins[i];
      if (frame.collected.has(coin.id)) continue;
      const c = coinCenter(coin);
      const bob = Math.round(Math.sin(frame.time * 3 + i * 0.7) * 1.5);
      const fi = Math.floor(frame.time * 10 + i * 2) % ItemSprite.COIN_FRAMES.length;
      this.drawItem(ctx, items, ItemSprite.COIN_FRAMES[fi], c.x, c.y + bob);
    }
  }

  private drawItem(ctx: CanvasRenderingContext2D, items: HTMLImageElement | null, frame: number, cx: number, cy: number): void {
    const x = Math.round(cx - ITEM_SIZE / 2);
    const y = Math.round(cy - ITEM_SIZE / 2);
    if (items) {
      const sx = (frame % ATLAS_COLUMNS) * ITEM_SIZE;
      const sy = Math.floor(frame / ATLAS_COLUMNS) * ITEM_SIZE;
      ctx.drawImage(items, sx, sy, ITEM_SIZE, ITEM_SIZE, x, y, ITEM_SIZE, ITEM_SIZE);
    } else {
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(x + 6, y + 5, 8, 10);
    }
  }

  private drawEnemy(ctx: CanvasRenderingContext2D, e: RenderEnemy, time: number): void {
    const { pose } = e;
    const sheet = this.assets.enemies;
    if (!sheet) {
      ctx.fillStyle = e.stunned ? '#94a3b8' : '#dc2626';
      ctx.fillRect(Math.round(pose.x), Math.round(pose.y), pose.w, pose.h);
      return;
    }
    const S = ENEMY_SHEET;
    const frames = e.stunned ? S.STUN_FRAMES : pose.moving ? S.MOVE_FRAMES : S.IDLE_FRAMES;
    const fps = e.stunned ? 4 : pose.moving ? (e.kind === 'mouse' ? 14 : 8) : 3;
    const col = frames[Math.floor(time * fps) % frames.length];
    const row = 2 * ENEMY_KINDS.indexOf(e.kind) + (pose.facing === 'left' ? 1 : 0);
    const dx = Math.round(pose.x + (pose.w - S.frameWidth) / 2);
    const dy = e.kind === 'crow' ? Math.round(pose.y + (pose.h - S.frameHeight) / 2) : Math.round(pose.y + pose.h - S.frameHeight);
    ctx.drawImage(sheet, col * S.frameWidth, row * S.frameHeight, S.frameWidth, S.frameHeight, dx, dy, S.frameWidth, S.frameHeight);
  }

  private drawPlayer(ctx: CanvasRenderingContext2D, p: RenderPlayer): void {
    const assets: CharacterAssets | undefined =
      this.assets.characters.get(p.characterId) ?? this.assets.characters.values().next().value;
    drawCharacter(ctx, assets, p.anim, p.animTime, Math.round(p.x), Math.round(p.y));
  }

  private drawParticles(ctx: CanvasRenderingContext2D, particles: readonly Particle[], time: number): void {
    const items = this.assets.items;
    for (const p of particles) {
      const t = p.age / p.life;
      if (p.kind === 'pixel') {
        ctx.globalAlpha = 1 - t * t;
        ctx.fillStyle = p.color;
        ctx.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
      } else if (p.kind === 'sparkle') {
        const frames = ItemSprite.SPARKLE_FRAMES;
        const f = frames[Math.min(frames.length - 1, Math.floor(t * frames.length))];
        if (items) this.drawItem(ctx, items, f, p.x, p.y);
        else {
          ctx.fillStyle = '#fff';
          ctx.fillRect(Math.round(p.x) - 1, Math.round(p.y) - 1, 2, 2);
        }
      } else if (p.kind === 'coin') {
        ctx.globalAlpha = 1 - t;
        const fi = Math.floor(time * 24) % ItemSprite.COIN_FRAMES.length;
        this.drawItem(ctx, items, ItemSprite.COIN_FRAMES[fi], p.x, p.y);
      }
      ctx.globalAlpha = 1;
    }
  }

  private drawDebug(ctx: CanvasRenderingContext2D, level: LevelData, me: RenderPlayer | null): void {
    ctx.lineWidth = 1;
    // tension curve: rest zones green, dense rooms red, room borders as dashed lines
    for (const r of level.rooms ?? []) {
      const x = r.x0 * TILE_SIZE;
      const w = (r.x1 - r.x0) * TILE_SIZE;
      const h = level.rows * TILE_SIZE;
      if (r.intensity !== 1) {
        ctx.fillStyle = r.intensity === 0 ? 'rgba(52,211,153,0.08)' : 'rgba(239,68,68,0.08)';
        ctx.fillRect(x, 0, w, h);
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (let ty = 0; ty < level.rows; ty++) {
      for (let tx = 0; tx < level.columns; tx++) {
        const c = level.collision[ty * level.columns + tx];
        const x = tx * TILE_SIZE;
        const y = ty * TILE_SIZE;
        if (c === Collision.Solid) {
          ctx.strokeStyle = 'rgba(248,113,113,0.7)';
          ctx.strokeRect(x + 0.5, y + 0.5, TILE_SIZE - 1, TILE_SIZE - 1);
        } else if (c === Collision.Platform) {
          ctx.fillStyle = 'rgba(96,165,250,0.9)';
          ctx.fillRect(x, y, TILE_SIZE, 2);
        } else if (c === Collision.Hazard) {
          ctx.fillStyle = 'rgba(239,68,68,0.45)';
          ctx.fillRect(x, y, TILE_SIZE, TILE_SIZE);
        } else if (c === Collision.Spring) {
          ctx.fillStyle = 'rgba(250,204,21,0.6)';
          ctx.fillRect(x, y, TILE_SIZE, 4);
        } else if (c === Collision.Crumble) {
          ctx.fillStyle = 'rgba(251,146,60,0.9)';
          ctx.fillRect(x, y, TILE_SIZE, 2);
        } else {
          ctx.fillStyle = 'rgba(255,255,255,0.08)';
          ctx.fillRect(x, y, 1, 1);
        }
      }
    }
    const path = level.debugPath;
    if (path && path.length > 1) {
      ctx.strokeStyle = 'rgba(250,204,21,0.9)';
      ctx.beginPath();
      path.forEach((p, i) => {
        const x = p.x * TILE_SIZE + TILE_SIZE / 2;
        const y = p.y * TILE_SIZE + TILE_SIZE / 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    const spawn = (p: { x: number; y: number }, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(p.x * TILE_SIZE + 7, p.y * TILE_SIZE + 7, 6, 6);
    };
    spawn(level.spawnLeft, 'rgba(52,211,153,0.9)');
    spawn(level.spawnRight, 'rgba(244,114,182,0.9)');
    if (me) {
      ctx.strokeStyle = 'rgba(16,185,129,1)';
      ctx.strokeRect(Math.round(me.x) + 0.5, Math.round(me.y) + 0.5, PLAYER_WIDTH - 1, PLAYER_HEIGHT - 1);
    }
  }

  private drawNameTag(p: RenderPlayer, cam: CameraPos): void {
    const d = this.display;
    const sx = this.offsetX + (p.x + PLAYER_WIDTH / 2 - cam.x) * this.scale;
    const sy = this.offsetY + (p.y - cam.y - 8) * this.scale;
    const size = Math.round(Math.max(10 * this.dpr, Math.min(14 * this.dpr, this.scale * 3.2)));
    d.font = `600 ${size}px Inter, system-ui, sans-serif`;
    d.textAlign = 'center';
    d.textBaseline = 'bottom';
    const text = p.name ?? '';
    const w = d.measureText(text).width + size * 0.8;
    const h = size * 1.35;
    d.fillStyle = 'rgba(15,23,42,0.7)';
    d.fillRect(Math.round(sx - w / 2), Math.round(sy - h), Math.round(w), Math.round(h));
    d.fillStyle = '#fff';
    d.fillText(text, Math.round(sx), Math.round(sy - size * 0.15));
  }
}
