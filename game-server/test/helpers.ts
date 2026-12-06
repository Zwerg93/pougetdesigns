import { WebSocket } from 'ws';
import { DEFAULT_ALLOWED_ORIGINS, DEFAULT_THEMES, type ServerConfig } from '../src/config';
import type { GameCore } from '../src/core';
import { createGameServer, type GameServer } from '../src/server';
import { COIN_PICKUP_RADIUS, LEVEL_ROWS, PLAYER_HEIGHT, PLAYER_WIDTH, TILE_SIZE } from '../src/shared';
import type { CoinSpawn, Difficulty, LevelData, Point, ServerMsg } from '../src/shared';

/** Deterministic stand-in for the shared core (generator/physics are developed separately). */
export function fakeCore(): GameCore & { generated: number; calls: { seed: string; index: number; difficulty: Difficulty | undefined }[] } {
  const core = {
    generated: 0,
    calls: [] as { seed: string; index: number; difficulty: Difficulty | undefined }[],
    generateLevel(seed: string, index: number, themeIds: readonly string[], difficulty?: Difficulty): LevelData {
      core.generated += 1;
      core.calls.push({ seed, index, difficulty });
      const columns = 32 + Math.min(index, 32);
      const n = columns * LEVEL_ROWS;
      return {
        seed,
        index,
        difficulty: difficulty ?? 'normal',
        themeId: themeIds[index % themeIds.length],
        columns,
        rows: LEVEL_ROWS,
        collision: new Array(n).fill(0),
        background: new Array(n).fill(-1),
        tiles: new Array(n).fill(-1),
        decoration: new Array(n).fill(-1),
        doors: index === 0 ? [{ side: 'right', tx: columns - 2, ty: 10 }] : [
          { side: 'left', tx: 1, ty: 10 },
          { side: 'right', tx: columns - 2, ty: 10 },
        ],
        coins: [
          { id: 'c0', tx: 5, ty: 9 },
          { id: 'c1', tx: 20, ty: 3 },
        ],
        spawnLeft: { x: 3, y: 10 },
        spawnRight: { x: columns - 4, y: 10 },
        attempts: 1,
      };
    },
    canCollect(p: Point, coin: CoinSpawn): boolean {
      const dx = p.x + PLAYER_WIDTH / 2 - (coin.tx + 0.5) * TILE_SIZE;
      const dy = p.y + PLAYER_HEIGHT / 2 - (coin.ty + 0.5) * TILE_SIZE;
      return Math.hypot(dx, dy) <= COIN_PICKUP_RADIUS;
    },
    normalizeSeed: (input: string) => input.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16) || 'RANDOM-1',
    randomSeed: () => 'MIAU-7F3A',
  };
  return core;
}

export function testConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    allowedOrigins: DEFAULT_ALLOWED_ORIGINS,
    themeIds: DEFAULT_THEMES,
    themeSource: 'test',
    roomIdleMs: 60_000,
    maxRooms: 50,
    maxConnections: 50,
    maxPayload: 4096,
    levelCacheSize: 32,
    heartbeatMs: 30_000,
    helloTimeoutMs: 5_000,
    ...overrides,
  };
}

export interface TestClient {
  ws: WebSocket;
  messages: ServerMsg[];
  send(msg: unknown): void;
  sendRaw(data: string | Buffer): void;
  /** Waits for the next message (after the ones already consumed) matching the predicate. */
  next<T extends ServerMsg['t']>(t: T, pred?: (m: Extract<ServerMsg, { t: T }>) => boolean, timeoutMs?: number): Promise<Extract<ServerMsg, { t: T }>>;
  closed: Promise<{ code: number; reason: string }>;
  close(): void;
}

export async function connect(port: number, opts: { origin?: string; path?: string } = {}): Promise<TestClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${opts.path ?? '/game-ws'}`, {
    headers: opts.origin ? { origin: opts.origin } : {},
  });
  const messages: ServerMsg[] = [];
  const waiters: (() => void)[] = [];
  const consumed = new Set<ServerMsg>();
  ws.on('message', (data) => {
    messages.push(JSON.parse(data.toString()) as ServerMsg);
    for (const w of waiters.splice(0)) w();
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const client: TestClient = {
    ws,
    messages,
    closed,
    send: (msg) => ws.send(JSON.stringify(msg)),
    sendRaw: (data) => ws.send(data),
    close: () => ws.close(),
    next: (t, pred, timeoutMs = 2000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting for '${t}'; got ${JSON.stringify(messages)}`)), timeoutMs);
        const check = (): void => {
          const hit = messages.find(
            (m) => !consumed.has(m) && m.t === t && (!pred || pred(m as never)),
          );
          if (hit) {
            consumed.add(hit);
            clearTimeout(timer);
            resolve(hit as never);
          } else waiters.push(check);
        };
        check();
      }),
  };
  return client;
}

export async function startServer(overrides: Partial<ServerConfig> = {}): Promise<{ server: GameServer; port: number; core: ReturnType<typeof fakeCore> }> {
  const core = fakeCore();
  const server = createGameServer({ config: testConfig(overrides), core });
  const port = await server.listen();
  return { server, port, core };
}

export const hello = (extra: Record<string, unknown> = {}) => ({ t: 'hello', v: 1, name: 'Mimi', character: 'cat1', ...extra });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
