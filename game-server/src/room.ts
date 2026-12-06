import type { GameCore } from './core';
import { LevelCache } from './levels';
import {
  LEVEL_ROWS,
  MAX_PLAYERS_PER_ROOM,
  PLAYER_HEIGHT,
  PLAYER_WIDTH,
  TILE_SIZE,
} from './shared';
import type { CoinSpawn, CollectMsg, Difficulty, LevelData, NetPlayer, Point, ServerMsg, StateMsg } from './shared';

/** Latency tolerance for coin pickups: the reported position may lag behind by this many px. */
export const COLLECT_TOLERANCE_PX = 1.5 * TILE_SIZE;
/** A player may change level at most this often (limits level generation per client). */
export const LEVEL_CHANGE_COOLDOWN_MS = 250;
/** Snapshots are re-sent at least this often even without changes. */
export const SNAPSHOT_KEEPALIVE_MS = 1000;

/** Anything that can receive serialised server messages (a WebSocket in production). */
export interface RoomClient {
  readonly id: string;
  send(data: string): void;
}

interface Member {
  client: RoomClient;
  player: NetPlayer;
  lastLevelChange: number;
}

export interface RoomOptions {
  code: string;
  seed: string;
  difficulty: Difficulty;
  core: GameCore;
  themeIds: readonly string[];
  levelCacheSize: number;
  now?: () => number;
}

export type StateResult = 'ok' | 'invalid' | 'throttled';

export class Room {
  readonly code: string;
  readonly seed: string;
  readonly difficulty: Difficulty;
  private readonly core: GameCore;
  private readonly levels: LevelCache;
  private readonly members = new Map<string, Member>();
  private readonly collected = new Map<number, Set<string>>();
  private readonly now: () => number;
  private dirty = false;
  private lastSnapshot = 0;
  /** Timestamp since when the room is empty, or null while somebody is inside. */
  emptySince: number | null;

  constructor(opts: RoomOptions) {
    this.code = opts.code;
    this.seed = opts.seed;
    this.difficulty = opts.difficulty;
    this.core = opts.core;
    this.now = opts.now ?? Date.now;
    this.levels = new LevelCache(opts.core, opts.seed, opts.themeIds, opts.levelCacheSize, opts.difficulty);
    this.emptySince = this.now();
  }

  get size(): number {
    return this.members.size;
  }

  get isFull(): boolean {
    return this.members.size >= MAX_PLAYERS_PER_ROOM;
  }

  get cachedLevels(): number {
    return this.levels.size;
  }

  level(index: number): LevelData {
    return this.levels.get(index);
  }

  /** Adds a player (caller checked isFull), sends welcome to them and joined to the others. */
  join(client: RoomClient, name: string, character: string): NetPlayer {
    const start = this.level(0).spawnLeft;
    const player: NetPlayer = {
      id: client.id,
      name,
      character,
      level: 0,
      x: start.x * TILE_SIZE,
      y: start.y * TILE_SIZE,
      facing: 'right',
      anim: 'idle-right',
      coins: 0,
    };
    this.broadcast({ t: 'joined', player });
    this.members.set(client.id, { client, player, lastLevelChange: 0 });
    this.emptySince = null;
    this.dirty = true;
    const collected: Record<number, string[]> = {};
    for (const [index, ids] of this.collected) if (ids.size > 0) collected[index] = [...ids];
    this.sendTo(client, {
      t: 'welcome',
      you: client.id,
      room: this.code,
      seed: this.seed,
      difficulty: this.difficulty,
      players: this.players(),
      collected,
    });
    return player;
  }

  leave(id: string): void {
    if (!this.members.delete(id)) return;
    this.broadcast({ t: 'left', id });
    this.dirty = true;
    if (this.members.size === 0) this.emptySince = this.now();
  }

  players(): NetPlayer[] {
    return [...this.members.values()].map((m) => m.player);
  }

  /** Applies a structurally valid state message after plausibility checks. */
  applyState(id: string, msg: StateMsg): StateResult {
    const member = this.members.get(id);
    if (!member) return 'invalid';
    const p = member.player;
    if (msg.level > p.level + 1) return 'invalid';
    if (msg.level !== p.level) {
      const t = this.now();
      if (t - member.lastLevelChange < LEVEL_CHANGE_COOLDOWN_MS) return 'throttled';
      member.lastLevelChange = t;
    }
    const level = this.level(msg.level);
    const rows = level.rows || LEVEL_ROWS;
    // Generous bounds: the hitbox may stick out a little at the edges or while falling/jumping.
    if (msg.x < -TILE_SIZE || msg.x > level.columns * TILE_SIZE) return 'invalid';
    if (msg.y < -4 * TILE_SIZE || msg.y > (rows + 2) * TILE_SIZE) return 'invalid';
    if (
      p.level !== msg.level || p.x !== msg.x || p.y !== msg.y || p.facing !== msg.facing || p.anim !== msg.anim
    ) {
      p.level = msg.level;
      p.x = msg.x;
      p.y = msg.y;
      p.facing = msg.facing;
      p.anim = msg.anim;
      this.dirty = true;
    }
    return 'ok';
  }

  /** Server-authoritative coin pickup. Broadcasts 'coin' or answers 'coin-rejected'. */
  collect(id: string, msg: CollectMsg): boolean {
    const member = this.members.get(id);
    if (!member) return false;
    const reject = (): false => {
      this.sendTo(member.client, { t: 'coin-rejected', level: msg.level, coinId: msg.coinId });
      return false;
    };
    const p = member.player;
    if (p.level !== msg.level) return reject();
    const taken = this.collected.get(msg.level);
    if (taken?.has(msg.coinId)) return reject();
    const coin = this.level(msg.level).coins.find((c) => c.id === msg.coinId);
    if (!coin || !this.closeEnough(p, coin)) return reject();

    if (taken) taken.add(msg.coinId);
    else this.collected.set(msg.level, new Set([msg.coinId]));
    p.coins += 1;
    this.dirty = true;
    this.broadcast({ t: 'coin', level: msg.level, coinId: msg.coinId, by: id, coins: p.coins });
    return true;
  }

  /**
   * canCollect with the last reported position, moved up to COLLECT_TOLERANCE_PX towards the coin
   * to compensate for latency between the client's pickup and its last state message.
   */
  private closeEnough(pos: Point, coin: CoinSpawn): boolean {
    if (this.core.canCollect({ x: pos.x, y: pos.y }, coin)) return true;
    const coinX = (coin.tx + 0.5) * TILE_SIZE;
    const coinY = (coin.ty + 0.5) * TILE_SIZE;
    const dx = coinX - (pos.x + PLAYER_WIDTH / 2);
    const dy = coinY - (pos.y + PLAYER_HEIGHT / 2);
    const dist = Math.hypot(dx, dy);
    const shift = Math.min(1, COLLECT_TOLERANCE_PX / dist);
    return this.core.canCollect({ x: pos.x + dx * shift, y: pos.y + dy * shift }, coin);
  }

  /** Called by the server tick: sends a snapshot if something changed or the keepalive is due. */
  tick(): boolean {
    if (this.members.size === 0) return false;
    const t = this.now();
    if (!this.dirty && t - this.lastSnapshot < SNAPSHOT_KEEPALIVE_MS) return false;
    this.dirty = false;
    this.lastSnapshot = t;
    this.broadcast({ t: 'snapshot', players: this.players() });
    return true;
  }

  /** Sends one serialised message to all members (serialised once). */
  broadcast(msg: ServerMsg): void {
    if (this.members.size === 0) return;
    const data = JSON.stringify(msg);
    for (const m of this.members.values()) m.client.send(data);
  }

  private sendTo(client: RoomClient, msg: ServerMsg): void {
    client.send(JSON.stringify(msg));
  }
}
