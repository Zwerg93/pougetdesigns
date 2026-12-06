import { randomBytes, randomInt } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { ServerConfig } from './config';
import type { GameCore } from './core';
import { silentLogger, type Logger } from './log';
import { Room } from './room';
import { DEFAULT_DIFFICULTY, DIFFICULTIES, NET_TICK_HZ, PROTOCOL_VERSION, ROOM_CODE_ALPHABET } from './shared';
import type { ErrorMsg, ServerMsg } from './shared';
import { normalizeRoomCode, parseClientMsg } from './validate';

declare const __SERVER_VERSION__: string | undefined;
export const SERVER_VERSION = typeof __SERVER_VERSION__ === 'string' ? __SERVER_VERSION__ : 'dev';

/** WebSocket paths that are accepted (nginx forwards /game-ws 1:1; '/' for direct local use). */
export const WS_PATHS: ReadonlySet<string> = new Set(['/game-ws', '/game-ws/', '/']);

/** Token bucket per connection: sustained msgs/s and burst. Clients need ~NET_TICK_HZ + a few. */
const RATE_PER_SEC = NET_TICK_HZ * 2;
const RATE_BURST = NET_TICK_HZ * 3;
/** Connections that keep flooding / sending garbage get closed. */
const MAX_DROPPED = 200;
const MAX_BAD = 30;

interface Conn {
  ws: WebSocket;
  id: string;
  room: Room | null;
  alive: boolean;
  tokens: number;
  lastRefill: number;
  dropped: number;
  bad: number;
  helloTimer: NodeJS.Timeout | null;
}

export interface GameServerOptions {
  config: ServerConfig;
  core: GameCore;
  log?: Logger;
}

export interface GameServer {
  /** Starts listening; resolves with the bound port (use port 0 in tests). */
  listen(): Promise<number>;
  /** Closes all connections and the HTTP server. */
  close(): Promise<void>;
  stats(): { rooms: number; players: number; connections: number };
  readonly rooms: ReadonlyMap<string, Room>;
}

export function createGameServer({ config, core, log = silentLogger }: GameServerOptions): GameServer {
  const startedAt = Date.now();
  const rooms = new Map<string, Room>();
  const conns = new Set<Conn>();
  const allowAllOrigins = config.allowedOrigins.includes('*');
  const allowedOrigins = new Set(config.allowedOrigins);

  const playerCount = (): number => {
    let n = 0;
    for (const r of rooms.values()) n += r.size;
    return n;
  };

  const roomsByDifficulty = (): Record<string, number> => {
    const out: Record<string, number> = Object.fromEntries(DIFFICULTIES.map((d) => [d, 0]));
    for (const r of rooms.values()) out[r.difficulty] = (out[r.difficulty] ?? 0) + 1;
    return out;
  };

  // ---- HTTP -----------------------------------------------------------------
  const http: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && (path === '/health' || path === '/game-ws/health')) {
      const body = JSON.stringify({
        ok: true,
        rooms: rooms.size,
        roomsByDifficulty: roomsByDifficulty(),
        players: playerCount(),
        connections: conns.size,
        uptime: Math.round((Date.now() - startedAt) / 1000),
        version: SERVER_VERSION,
        protocol: PROTOCOL_VERSION,
        themes: config.themeIds,
      });
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(body);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found\n');
  });
  http.headersTimeout = 10_000;
  http.requestTimeout = 15_000;

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: config.maxPayload,
    perMessageDeflate: false, // saves RAM/CPU; messages are tiny
    clientTracking: false,
  });

  const rejectUpgrade = (socket: Duplex, status: number, text: string): void => {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const path = (req.url ?? '/').split('?')[0];
    if (!WS_PATHS.has(path)) return rejectUpgrade(socket, 404, 'Not Found');
    const origin = req.headers.origin;
    if (origin !== undefined && !allowAllOrigins && !allowedOrigins.has(origin)) {
      log('warn', 'origin rejected', { origin });
      return rejectUpgrade(socket, 403, 'Forbidden');
    }
    if (conns.size >= config.maxConnections) return rejectUpgrade(socket, 503, 'Service Unavailable');
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  });

  // ---- connections ----------------------------------------------------------
  const send = (conn: Conn, msg: ServerMsg): void => {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify(msg));
  };
  const sendError = (conn: Conn, code: ErrorMsg['code'], message: string): void =>
    send(conn, { t: 'error', code, message });

  function newRoomCode(): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < 4; i++) code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
      if (!rooms.has(code)) return code;
    }
  }

  function onConnection(ws: WebSocket): void {
    const conn: Conn = {
      ws,
      id: randomBytes(4).toString('hex'),
      room: null,
      alive: true,
      tokens: RATE_BURST,
      lastRefill: Date.now(),
      dropped: 0,
      bad: 0,
      helloTimer: null,
    };
    conns.add(conn);
    conn.helloTimer = setTimeout(() => {
      if (!conn.room) ws.close(4000, 'hello timeout');
    }, config.helloTimeoutMs);
    conn.helloTimer.unref();

    ws.on('pong', () => (conn.alive = true));
    ws.on('message', (data: RawData, isBinary: boolean) => onMessage(conn, data, isBinary));
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      conns.delete(conn);
      if (conn.helloTimer) clearTimeout(conn.helloTimer);
      if (conn.room) {
        const room = conn.room;
        conn.room = null;
        room.leave(conn.id);
        log('info', 'leave', { room: room.code, player: conn.id, players: room.size });
      }
    });
  }

  function takeToken(conn: Conn): boolean {
    const now = Date.now();
    conn.tokens = Math.min(RATE_BURST, conn.tokens + ((now - conn.lastRefill) / 1000) * RATE_PER_SEC);
    conn.lastRefill = now;
    if (conn.tokens < 1) return false;
    conn.tokens -= 1;
    return true;
  }

  function badRequest(conn: Conn, message: string): void {
    conn.bad += 1;
    if (conn.bad > MAX_BAD) {
      conn.ws.close(1008, 'too many bad requests');
      return;
    }
    sendError(conn, 'bad-request', message);
  }

  function onMessage(conn: Conn, data: RawData, isBinary: boolean): void {
    if (!takeToken(conn)) {
      conn.dropped += 1;
      if (conn.dropped > MAX_DROPPED) conn.ws.close(1008, 'rate limit');
      return;
    }
    if (isBinary) return badRequest(conn, 'binary frames are not supported');
    const msg = parseClientMsg(rawToString(data));
    if (!msg) return badRequest(conn, 'malformed or unknown message');

    if (msg.t === 'ping') return send(conn, { t: 'pong', ts: msg.ts });

    if (msg.t === 'hello') {
      if (conn.room) return badRequest(conn, 'already in a room');
      if (msg.v !== PROTOCOL_VERSION) {
        sendError(conn, 'version', `protocol version ${PROTOCOL_VERSION} required`);
        conn.ws.close(4001, 'version');
        return;
      }
      let room: Room | undefined;
      if (msg.room !== undefined) {
        const code = normalizeRoomCode(msg.room);
        room = code ? rooms.get(code) : undefined;
        if (!room) return sendError(conn, 'room-not-found', 'Raum nicht gefunden');
        if (room.isFull) return sendError(conn, 'room-full', 'Raum ist voll');
      } else {
        if (rooms.size >= config.maxRooms) return sendError(conn, 'room-full', 'Server ist voll');
        const seed = msg.seed !== undefined ? core.normalizeSeed(msg.seed) : core.randomSeed();
        const difficulty = msg.difficulty ?? DEFAULT_DIFFICULTY;
        room = new Room({ code: newRoomCode(), seed, difficulty, core, themeIds: config.themeIds, levelCacheSize: config.levelCacheSize });
        rooms.set(room.code, room);
        log('info', 'room created', { room: room.code, seed, difficulty, rooms: rooms.size });
      }
      try {
        room.join({ id: conn.id, send: (d) => conn.ws.readyState === WebSocket.OPEN && conn.ws.send(d) }, msg.name, msg.character);
      } catch (err) {
        log('error', 'join failed', { room: room.code, error: String(err) });
        return sendError(conn, 'bad-request', 'join failed');
      }
      conn.room = room;
      if (conn.helloTimer) clearTimeout(conn.helloTimer);
      conn.helloTimer = null;
      log('info', 'join', { room: room.code, player: conn.id, players: room.size });
      return;
    }

    const room = conn.room;
    if (!room) return badRequest(conn, 'send hello first');
    try {
      if (msg.t === 'state') {
        if (room.applyState(conn.id, msg) === 'invalid') conn.bad += 1;
        if (conn.bad > MAX_BAD) conn.ws.close(1008, 'too many bad requests');
      } else {
        room.collect(conn.id, msg);
      }
    } catch (err) {
      log('error', 'message handling failed', { room: room.code, t: msg.t, error: String(err) });
    }
  }

  // ---- timers ---------------------------------------------------------------
  const tickTimer = setInterval(() => {
    for (const room of rooms.values()) room.tick();
  }, Math.round(1000 / NET_TICK_HZ));

  const heartbeatTimer = setInterval(() => {
    for (const conn of conns) {
      if (!conn.alive) {
        conn.ws.terminate();
        continue;
      }
      conn.alive = false;
      conn.ws.ping();
    }
  }, config.heartbeatMs);

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      if (room.size === 0 && room.emptySince !== null && now - room.emptySince >= config.roomIdleMs) {
        rooms.delete(code);
        log('info', 'room deleted', { room: code, rooms: rooms.size });
      }
    }
  }, Math.min(30_000, Math.max(250, Math.floor(config.roomIdleMs / 4))));

  for (const t of [tickTimer, heartbeatTimer, sweepTimer]) t.unref();

  return {
    rooms,
    stats: () => ({ rooms: rooms.size, players: playerCount(), connections: conns.size }),
    listen: () =>
      new Promise((resolve, reject) => {
        http.once('error', reject);
        http.listen(config.port, config.host, () => {
          http.off('error', reject);
          resolve((http.address() as AddressInfo).port);
        });
      }),
    close: async () => {
      clearInterval(tickTimer);
      clearInterval(heartbeatTimer);
      clearInterval(sweepTimer);
      for (const conn of conns) conn.ws.close(1001, 'server shutting down');
      await new Promise<void>((resolve) => {
        const force = setTimeout(() => {
          for (const conn of conns) conn.ws.terminate();
          http.closeAllConnections();
          resolve();
        }, 2000);
        force.unref();
        http.close(() => {
          clearTimeout(force);
          resolve();
        });
        http.closeIdleConnections();
      });
      wss.close();
    },
  };
}

function rawToString(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}
