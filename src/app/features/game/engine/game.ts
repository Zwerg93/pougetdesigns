import {
  PLAYER_HEIGHT,
  PLAYER_WIDTH,
  STEP_MS,
  TILE_SIZE,
  VIEW_HEIGHT,
  VIEW_WIDTH,
  animationFor,
  canCollect,
  coinCenter,
  createPlayer,
  DEFAULT_DIFFICULTY,
  enterPlayer,
  enemyContact,
  enemyPose,
  levelEnemies,
  stompBounce,
  STUN_STEPS,
  type EnemyPose,
  type EnemySpawn,
  generateLevel,
  touchingHazard,
  stepPlayer,
  touchingDoor,
  TrapRuntime,
  type AnimationName,
  type Difficulty,
  type LevelData,
  type NetPlayer,
  type PlayerState,
  type Point,
  type ServerMsg,
  type WelcomeMsg,
} from '@game/shared';
import { INTERPOLATION_DELAY_MS, SnapshotBuffer } from '../net/interpolation';
import type { NetClient } from '../net/client';
import type { GameAssets } from './assets';
import type { GameAudio } from './audio';
import { centerCamera, followCamera, type CameraConfig, type CameraPos } from './camera';
import type { InputController } from './input';
import { FixedStepLoop } from './loop';
import { ParticleSystem } from './particles';
import { Renderer, type RenderEnemy, type RenderPlayer } from './renderer';
import type { ProgressStore } from './storage';

export interface HudState {
  levelIndex: number;
  themeName: string;
  levelCoins: number;
  levelCoinsTotal: number;
  totalCoins: number;
  seed: string;
  difficulty: Difficulty;
  /** How often the player hit spikes in this run. */
  falls: number;
}

export interface HudPlayer {
  id: string;
  name: string;
  coins: number;
  level: number;
  isMe: boolean;
}

export interface DebugInfo {
  fps: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  vx: number;
  vy: number;
  onGround: boolean;
  level: number;
  columns: number;
  rows: number;
  traps: number;
  attempts: number;
  genMs: number;
  coins: number;
  remotes: number;
  particles: number;
}

export interface GameCallbacks {
  hud(state: HudState): void;
  players(players: HudPlayer[]): void;
  debug(info: DebugInfo | null): void;
  paused(paused: boolean): void;
  /** All coins of a level were collected (by the local player's pickup). */
  levelComplete?(levelIndex: number): void;
}

export interface GameOptions {
  canvas: HTMLCanvasElement;
  assets: GameAssets;
  seed: string;
  difficulty?: Difficulty;
  characterId: string;
  name: string;
  audio: GameAudio;
  input: InputController;
  progress: ProgressStore;
  callbacks: GameCallbacks;
  net?: NetClient | null;
  welcome?: WelcomeMsg | null;
}

const CAMERA: CameraConfig = {
  viewWidth: VIEW_WIDTH,
  viewHeight: VIEW_HEIGHT,
  deadzoneWidth: 64,
  deadzoneHeight: 48,
};
/** Fade duration (steps) for level transitions, each direction. */
const FADE_STEPS = 14;
const LEVEL_CACHE_SIZE = 12;
/** Invulnerability after a spike hit (steps, ~0.5 s). */
const INVULNERABLE_STEPS = 30;

interface Transition {
  phase: 'out' | 'in';
  t: number;
  targetIndex: number;
  arriveFrom: 'left' | 'right';
}

/** A stomped enemy: frozen where it was hit, harmless until `until` (level steps). */
interface Stunned {
  pose: EnemyPose;
  until: number;
}

interface Remote {
  info: NetPlayer;
  buffer: SnapshotBuffer;
  /** Animation currently shown and when it started (game time, s). */
  anim: string;
  animStart: number;
}

export class Game {
  readonly seed: string;
  readonly difficulty: Difficulty;
  private readonly renderer: Renderer;
  private readonly loop: FixedStepLoop;
  private readonly particles = new ParticleSystem();
  private readonly levels = new Map<number, LevelData>();
  private readonly genTimes = new Map<number, number>();
  private readonly collected = new Map<number, Set<string>>();
  /** Multiplayer: coins collected optimistically, waiting for the server ("level:coinId"). */
  private readonly pending = new Set<string>();
  private readonly remotes = new Map<string, Remote>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private resizeObserver: ResizeObserver | null = null;
  private readonly onWindowResize = () => this.renderer.resize();

  private levelIndex = 0;
  private level!: LevelData;
  /** Local trap state of the current level (crumbling platforms, pots, ...); its grid is what the player collides with. */
  private traps!: TrapRuntime;
  private player!: PlayerState;
  private prev: Point = { x: 0, y: 0 };
  private entrySpawn: Point = { x: 0, y: 0 };
  private entryFrom: 'left' | 'right' = 'left';
  private camera: CameraPos = { x: 0, y: 0 };
  private transition: Transition | null = null;
  private steps = 0;
  private anim: AnimationName = 'idle-right';
  private animStart = 0;
  private paused = false;
  private debug = false;
  private fps = 0;
  private lastDebugEmit = 0;
  private myCoins = 0;
  private lastPlayersKey = '';
  private destroyed = false;
  private invulnerable = 0;
  private falls = 0;
  /** Enemies of the current level and the stomped ones (client-local). */
  private enemies: EnemySpawn[] = [];
  private readonly stunned = new Map<string, Stunned>();
  /** Steps since entering the current level (enemy clock in single player, stun timer). */
  private levelSteps = 0;

  constructor(private readonly opts: GameOptions) {
    this.seed = opts.welcome?.seed ?? opts.seed;
    this.difficulty = opts.welcome?.difficulty ?? opts.difficulty ?? DEFAULT_DIFFICULTY;
    this.renderer = new Renderer(opts.canvas, opts.assets);
    this.loop = new FixedStepLoop(STEP_MS, {
      update: () => this.update(),
      render: (alpha) => this.render(alpha),
      fps: (fps) => (this.fps = fps),
    });
    opts.input.onTrigger = (action) => {
      if (action === 'pause') this.togglePause();
      else if (action === 'debug') this.toggleDebug();
    };
    if (opts.net) this.attachNet(opts.net, opts.welcome ?? null);
    this.enterLevel(0, 'left');
  }

  start(): void {
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.renderer.resize());
      this.resizeObserver.observe(this.opts.canvas);
    }
    window.addEventListener('resize', this.onWindowResize);
    this.renderer.resize();
    this.loop.start();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.loop.stop();
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.onWindowResize);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.opts.input.onTrigger = null;
    const net = this.opts.net;
    if (net) {
      net.onMessage = null;
      net.onWelcome = null;
    }
  }

  // ---------------------------------------------------------------- public controls

  get isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.opts.input.releaseAll();
    this.opts.callbacks.paused(paused);
  }

  togglePause(): void {
    this.setPaused(!this.paused);
  }

  toggleDebug(): void {
    this.debug = !this.debug;
    if (!this.debug) this.opts.callbacks.debug(null);
  }

  get debugEnabled(): boolean {
    return this.debug;
  }

  // ---------------------------------------------------------------- levels

  private getLevel(index: number): LevelData {
    let level = this.levels.get(index);
    if (!level) {
      const t0 = performance.now();
      level = generateLevel(this.seed, index, this.opts.assets.themeIds, this.difficulty);
      this.genTimes.set(index, performance.now() - t0);
      this.levels.set(index, level);
      // keep the cache small: drop the level furthest away
      if (this.levels.size > LEVEL_CACHE_SIZE) {
        let far = index;
        for (const k of this.levels.keys()) if (Math.abs(k - this.levelIndex) > Math.abs(far - this.levelIndex)) far = k;
        if (far !== index && far !== this.levelIndex) this.levels.delete(far);
      }
    }
    return level;
  }

  private collectedSet(index: number): Set<string> {
    let s = this.collected.get(index);
    if (!s) {
      s = new Set();
      this.collected.set(index, s);
    }
    return s;
  }

  /** @param carried the player as it touched the door: its running speed carries over into the new level. */
  private enterLevel(index: number, arriveFrom: 'left' | 'right', carried: PlayerState | null = null): void {
    this.levelIndex = index;
    this.level = this.getLevel(index);
    this.traps = new TrapRuntime(this.level);
    this.entrySpawn = arriveFrom === 'left' ? this.level.spawnLeft : this.level.spawnRight;
    this.entryFrom = arriveFrom;
    this.spawnPlayer(carried);
    this.enemies = levelEnemies(this.level);
    this.stunned.clear();
    this.levelSteps = 0;
    this.particles.clear();
    this.emitHud();
    this.emitPlayers();
    this.recordProgress();
    // pre-generate the neighbours while the player looks around
    this.later(() => this.getLevel(index + 1), 400);
    if (index > 0) this.later(() => this.getLevel(index - 1), 800);
    this.opts.net?.sendState(this.netState(), true);
  }

  private spawnPlayer(carried: PlayerState | null = null): void {
    // look into the level; through a door the running speed is kept (held direction continues)
    this.player = carried ? enterPlayer(this.entrySpawn, this.entryFrom, carried) : createPlayer(this.entrySpawn);
    if (!carried && this.entryFrom === 'right' && this.levelIndex > 0) this.player.facing = 'left';
    this.prev = { x: this.player.x, y: this.player.y };
    this.camera = centerCamera(
      this.player.x + PLAYER_WIDTH / 2,
      this.player.y + PLAYER_HEIGHT / 2,
      this.worldWidth,
      this.worldHeight,
      CAMERA,
    );
  }

  private get worldWidth(): number {
    return this.level.columns * TILE_SIZE;
  }

  private get worldHeight(): number {
    return this.level.rows * TILE_SIZE;
  }

  private later(fn: () => void, ms: number): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.destroyed) fn();
    }, ms);
    this.timers.add(t);
  }

  // ---------------------------------------------------------------- simulation

  private update(): void {
    if (this.paused) {
      this.opts.input.sample(); // drain edges
      return;
    }
    this.steps++;
    this.particles.update();

    const tr = this.transition;
    this.levelSteps++;
    if (tr) {
      this.opts.input.sample();
      this.prev = { x: this.player.x, y: this.player.y };
      tr.t++;
      if (tr.phase === 'out' && tr.t >= FADE_STEPS) {
        this.enterLevel(tr.targetIndex, tr.arriveFrom, this.player);
        tr.phase = 'in';
        tr.t = 0;
      } else if (tr.phase === 'in' && tr.t >= FADE_STEPS) {
        this.transition = null;
      }
      return;
    }

    const input = this.opts.input.sample();
    const p = this.player;
    this.prev = { x: p.x, y: p.y };
    const wasOnGround = p.onGround;
    const prevVy = p.vy;
    stepPlayer(p, input, this.traps.grid);
    const ev = this.traps.step(p);

    if (ev.sprung) {
      this.opts.audio.spring();
      this.particles.dust(p.x + PLAYER_WIDTH / 2, p.y + PLAYER_HEIGHT, '#fde68a');
    } else if (wasOnGround && !p.onGround && p.vy < 0) this.opts.audio.jump();
    if (ev.crumbled) this.opts.audio.crumble();
    if (ev.potFell) this.opts.audio.potFall();
    if (ev.potBroke) this.opts.audio.potBreak();
    if (!wasOnGround && p.onGround && prevVy > 2.5) this.particles.dust(p.x + PLAYER_WIDTH / 2, p.y + PLAYER_HEIGHT);

    // Fell out of the world → back to the entry point.
    if (p.y > this.worldHeight + 3 * TILE_SIZE || p.x < -3 * TILE_SIZE || p.x > this.worldWidth + 3 * TILE_SIZE) {
      this.spawnPlayer();
      return;
    }

    if (this.invulnerable > 0) this.invulnerable--;
    else if (ev.hit || touchingHazard(p, this.traps.grid)) {
      this.hitHazard();
      return;
    }

    if (this.checkEnemies(input.jump)) return;

    this.checkCoins();

    const door = touchingDoor(p, this.level);
    if (door) {
      const target = door.side === 'right' ? this.levelIndex + 1 : this.levelIndex - 1;
      if (target >= 0) {
        this.transition = { phase: 'out', t: 0, targetIndex: target, arriveFrom: door.side === 'right' ? 'left' : 'right' };
        this.opts.audio.door();
        // Do NOT release the input here: held keys/touch buttons get no new "down" event after the
        // transition, so releasing them made the cat stop although the direction was still held.
      }
    }

    // ambient twinkle on a random remaining coin
    if (this.steps % 45 === 0) {
      const set = this.collectedSet(this.levelIndex);
      const left = this.level.coins.filter((c) => !set.has(c.id));
      if (left.length) {
        const c = coinCenter(left[Math.floor(Math.random() * left.length)]);
        this.particles.twinkle(c.x + (Math.random() - 0.5) * 8, c.y + (Math.random() - 0.5) * 8);
      }
    }

    this.opts.net?.sendState(this.netState());
  }

  /** Spikes, mousetraps, falling pots: short hit effect, back to the entry spawn, ~0.5 s invulnerable. Coins stay collected. */
  private hitHazard(): void {
    const p = this.player;
    this.particles.hit(p.x + PLAYER_WIDTH / 2, p.y + PLAYER_HEIGHT / 2);
    this.opts.audio.hurt();
    this.falls++;
    this.spawnPlayer();
    this.invulnerable = INVULNERABLE_STEPS;
    this.emitHud();
    this.opts.net?.sendState(this.netState(), true);
  }

  /**
   * Enemy clock in steps. Single player: steps since entering the level. Multiplayer: a shared
   * wall clock, so everybody in the room sees the enemies (nearly) in the same place.
   */
  private enemyClock(alpha = 0): number {
    if (this.opts.net) return Date.now() / STEP_MS; // continuous already, no interpolation needed
    return this.levelSteps + alpha;
  }

  /** Stomps and enemy hits. Returns true if the player was sent back to the spawn. */
  private checkEnemies(jumpHeld: boolean): boolean {
    for (const [id, s] of this.stunned) {
      if (s.until > this.levelSteps) continue;
      this.stunned.delete(id);
      const e = this.enemies.find((x) => x.id === id);
      if (e) {
        const pose = enemyPose(e, this.enemyClock());
        this.particles.dust(pose.x + pose.w / 2, pose.y + pose.h, '#cbd5e1');
      }
    }
    if (this.enemies.length === 0) return false;
    const p = this.player;
    const t = this.enemyClock();
    for (const e of this.enemies) {
      if (this.stunned.has(e.id)) continue;
      const pose = enemyPose(e, t);
      const contact = enemyContact(p, this.prev.y, pose);
      if (contact === 'stomp') {
        stompBounce(p, jumpHeld);
        this.stunned.set(e.id, { pose: { ...pose, moving: false }, until: this.levelSteps + STUN_STEPS });
        this.particles.dust(pose.x + pose.w / 2, pose.y, '#fde68a');
        this.opts.audio.stomp();
      } else if (contact === 'hit' && this.invulnerable === 0) {
        this.hitHazard();
        return true;
      }
    }
    return false;
  }

  private checkCoins(): void {
    const set = this.collectedSet(this.levelIndex);
    const net = this.opts.net;
    for (const coin of this.level.coins) {
      if (set.has(coin.id) || !canCollect(this.player, coin)) continue;
      set.add(coin.id);
      const c = coinCenter(coin);
      this.particles.coinBurst(c.x, c.y);
      this.opts.audio.coin();
      if (net && net.status === 'online') {
        net.sendState(this.netState(), true); // server validates against the last reported position
        this.pending.add(`${this.levelIndex}:${coin.id}`);
        net.sendCollect(this.levelIndex, coin.id);
      } else if (net) {
        // offline in a room: keep it optimistic, the server will resync on reconnect
        this.pending.add(`${this.levelIndex}:${coin.id}`);
      }
      if (set.size >= this.level.coins.length) {
        this.opts.audio.allCoins();
        this.opts.callbacks.levelComplete?.(this.levelIndex);
      }
      this.emitHud();
      this.recordProgress();
    }
  }

  private netState() {
    return {
      level: this.levelIndex,
      x: this.player.x,
      y: this.player.y,
      facing: this.player.facing,
      anim: animationFor(this.player),
    };
  }

  private get totalCoins(): number {
    if (this.opts.net) return this.myCoins + this.pending.size;
    let n = 0;
    for (const s of this.collected.values()) n += s.size;
    return n;
  }

  private recordProgress(): void {
    this.opts.progress.record(this.seed, this.difficulty, this.levelIndex, this.totalCoins);
  }

  // ---------------------------------------------------------------- rendering

  private render(alpha: number): void {
    const p = this.player;
    const a = this.paused || this.transition ? 1 : alpha;
    const x = this.prev.x + (p.x - this.prev.x) * a;
    const y = this.prev.y + (p.y - this.prev.y) * a;
    const time = (this.steps + a) * (STEP_MS / 1000);

    this.camera = followCamera(
      this.camera,
      x + PLAYER_WIDTH / 2,
      y + PLAYER_HEIGHT / 2,
      this.worldWidth,
      this.worldHeight,
      CAMERA,
    );

    const anim = animationFor(p);
    if (anim !== this.anim) {
      this.anim = anim;
      this.animStart = time;
    }

    const others: RenderPlayer[] = [];
    const renderT = performance.now() - INTERPOLATION_DELAY_MS;
    for (const r of this.remotes.values()) {
      const s = r.buffer.sample(renderT);
      if (!s || s.level !== this.levelIndex) continue;
      if (s.anim !== r.anim) {
        r.anim = s.anim;
        r.animStart = time;
      }
      others.push({ x: s.x, y: s.y, anim: s.anim, animTime: time - r.animStart, characterId: r.info.character, name: r.info.name });
    }

    const enemies: RenderEnemy[] = [];
    const et = this.enemyClock(this.paused ? 0 : alpha);
    for (const e of this.enemies) {
      const s = this.stunned.get(e.id);
      enemies.push({ kind: e.kind, pose: s ? s.pose : enemyPose(e, et), stunned: !!s });
    }

    let fade = 0;
    const tr = this.transition;
    if (tr) fade = tr.phase === 'out' ? tr.t / FADE_STEPS : 1 - tr.t / FADE_STEPS;

    this.renderer.render({
      level: this.level,
      traps: this.traps.sprites(),
      camera: this.camera,
      time,
      collected: this.collectedSet(this.levelIndex),
      me: { x, y, anim, animTime: time - this.animStart, characterId: this.opts.characterId },
      meHidden: this.invulnerable > 0 && Math.floor(this.invulnerable / 4) % 2 === 1,
      others,
      enemies,
      particles: this.particles.list,
      fade,
      debug: this.debug,
    });

    if (this.debug) {
      const now = performance.now();
      if (now - this.lastDebugEmit > 250) {
        this.lastDebugEmit = now;
        this.opts.callbacks.debug({
          fps: Math.round(this.fps),
          x: Math.round(p.x * 10) / 10,
          y: Math.round(p.y * 10) / 10,
          tx: Math.floor((p.x + PLAYER_WIDTH / 2) / TILE_SIZE),
          ty: Math.floor((p.y + PLAYER_HEIGHT / 2) / TILE_SIZE),
          vx: Math.round(p.vx * 100) / 100,
          vy: Math.round(p.vy * 100) / 100,
          onGround: p.onGround,
          level: this.levelIndex,
          columns: this.level.columns,
          rows: this.level.rows,
          traps: this.level.traps?.length ?? 0,
          attempts: this.level.attempts,
          genMs: Math.round((this.genTimes.get(this.levelIndex) ?? 0) * 10) / 10,
          coins: this.level.coins.length,
          remotes: others.length,
          particles: this.particles.list.length,
        });
      }
    }
  }

  // ---------------------------------------------------------------- HUD

  private emitHud(): void {
    const theme = this.opts.assets.themes.get(this.level.themeId)?.theme;
    this.opts.callbacks.hud({
      levelIndex: this.levelIndex,
      themeName: theme?.name ?? this.level.themeId,
      levelCoins: Math.min(this.collectedSet(this.levelIndex).size, this.level.coins.length),
      levelCoinsTotal: this.level.coins.length,
      totalCoins: this.totalCoins,
      seed: this.seed,
      difficulty: this.difficulty,
      falls: this.falls,
    });
  }

  private emitPlayers(): void {
    const net = this.opts.net;
    if (!net) return;
    const list: HudPlayer[] = [
      { id: net.myId ?? 'me', name: this.opts.name, coins: this.totalCoins, level: this.levelIndex, isMe: true },
    ];
    for (const [id, r] of this.remotes) {
      list.push({ id, name: r.info.name, coins: r.info.coins, level: r.info.level, isMe: false });
    }
    list.sort((a, b) => b.coins - a.coins || a.name.localeCompare(b.name));
    const key = list.map((p) => `${p.id}:${p.name}:${p.coins}:${p.level}`).join('|');
    if (key === this.lastPlayersKey) return;
    this.lastPlayersKey = key;
    this.opts.callbacks.players(list);
  }

  // ---------------------------------------------------------------- network

  private attachNet(net: NetClient, welcome: WelcomeMsg | null): void {
    net.onMessage = (msg) => this.handleServer(msg);
    net.onWelcome = (msg) => this.applyWelcome(msg);
    if (welcome) this.applyWelcome(welcome, true);
  }

  private applyWelcome(msg: WelcomeMsg, initial = false): void {
    if (!initial && msg.seed !== this.seed) {
      // A new room with another seed would not match our world; keep playing offline-style.
      console.warn('[catcrime] Raum hat einen anderen Seed – ignoriere Sync.');
    }
    for (const [lvl, ids] of Object.entries(msg.collected ?? {})) {
      const set = this.collectedSet(Number(lvl));
      for (const id of ids) set.add(id);
    }
    // Pending coins that the server does not know about get re-sent after a reconnect.
    for (const key of [...this.pending]) {
      const [lvl, id] = [Number(key.split(':')[0]), key.slice(key.indexOf(':') + 1)];
      if (msg.collected?.[lvl]?.includes(id)) this.pending.delete(key);
      else this.opts.net?.sendCollect(lvl, id);
    }
    this.remotes.clear();
    for (const p of msg.players) {
      if (p.id === msg.you) this.myCoins = p.coins;
      else this.upsertRemote(p);
    }
    if (this.level) {
      this.emitHud();
      this.emitPlayers();
      if (!initial) this.opts.net?.sendState(this.netState(), true);
    }
  }

  private upsertRemote(p: NetPlayer): void {
    let r = this.remotes.get(p.id);
    if (!r) {
      r = { info: p, buffer: new SnapshotBuffer(), anim: p.anim, animStart: 0 };
      this.remotes.set(p.id, r);
    }
    r.info = p;
    r.buffer.push(performance.now(), p);
  }

  private handleServer(msg: ServerMsg): void {
    const me = this.opts.net?.myId;
    switch (msg.t) {
      case 'joined':
        if (msg.player.id !== me) this.upsertRemote(msg.player);
        this.emitPlayers();
        break;
      case 'left':
        this.remotes.delete(msg.id);
        this.emitPlayers();
        break;
      case 'snapshot': {
        const seen = new Set<string>();
        for (const p of msg.players) {
          seen.add(p.id);
          if (p.id === me) this.myCoins = p.coins;
          else this.upsertRemote(p);
        }
        for (const id of [...this.remotes.keys()]) if (!seen.has(id)) this.remotes.delete(id);
        this.emitPlayers();
        break;
      }
      case 'coin': {
        const set = this.collectedSet(msg.level);
        const wasVisible = !set.has(msg.coinId);
        set.add(msg.coinId);
        this.pending.delete(`${msg.level}:${msg.coinId}`);
        if (msg.by === me) {
          this.myCoins = msg.coins;
        } else {
          const r = this.remotes.get(msg.by);
          if (r) r.info = { ...r.info, coins: msg.coins };
          if (wasVisible && msg.level === this.levelIndex) {
            const coin = this.level.coins.find((c) => c.id === msg.coinId);
            if (coin) {
              const c = coinCenter(coin);
              this.particles.coinBurst(c.x, c.y);
              this.opts.audio.remoteCoin();
            }
          }
        }
        this.emitHud();
        this.emitPlayers();
        this.recordProgress();
        break;
      }
      case 'coin-rejected': {
        const key = `${msg.level}:${msg.coinId}`;
        if (this.pending.delete(key)) this.collectedSet(msg.level).delete(msg.coinId);
        this.emitHud();
        this.emitPlayers();
        break;
      }
      case 'error':
        console.warn(`[catcrime] Serverfehler: ${msg.code} – ${msg.message}`);
        break;
      default:
        break;
    }
  }
}
