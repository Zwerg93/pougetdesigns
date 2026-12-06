import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Must match the order of `themes` in public/game/manifest.json (the client uses that list). */
export const DEFAULT_THEMES: readonly string[] = ['meadow', 'cave', 'snow', 'night'];

export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'https://pougetdesigns.com',
  'https://www.pougetdesigns.com',
  'http://localhost:4200',
  'http://localhost:4000',
];

export interface ServerConfig {
  host: string;
  port: number;
  /** Accepted Origin headers; '*' allows all. Connections without Origin (non-browser) are allowed. */
  allowedOrigins: readonly string[];
  themeIds: readonly string[];
  /** Where themeIds came from (for logs / health). */
  themeSource: string;
  /** Empty rooms are deleted after this many ms. */
  roomIdleMs: number;
  maxRooms: number;
  maxConnections: number;
  maxPayload: number;
  /** Level cache size per room (LRU). */
  levelCacheSize: number;
  heartbeatMs: number;
  /** Connections that do not send hello within this time are closed. */
  helloTimeoutMs: number;
}

type Env = Record<string, string | undefined>;

function int(env: Env, key: string, def: number, min = 0): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return def;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min ? n : def;
}

function list(raw: string): string[] {
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

const THEME_ID = /^[a-z0-9-]{1,32}$/;

/** Reads theme ids (in order) from a GameManifest file. Returns null if missing/invalid. */
export function themesFromManifest(path: string): string[] | null {
  try {
    if (!existsSync(path)) return null;
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { themes?: { id?: unknown }[] };
    const ids = (manifest.themes ?? []).map((t) => t.id).filter((id): id is string => typeof id === 'string');
    return ids.length > 0 && ids.every((id) => THEME_ID.test(id)) ? ids : null;
  } catch {
    return null;
  }
}

/**
 * Theme list priority:
 *  1. GAME_THEMES="meadow,cave,snow,night"
 *  2. GAME_MANIFEST=/path/to/manifest.json (or the repo's public/game/manifest.json if found)
 *  3. DEFAULT_THEMES
 */
export function resolveThemes(env: Env, baseDir: string): { themeIds: string[]; source: string } {
  if (env['GAME_THEMES']) {
    const ids = list(env['GAME_THEMES']);
    if (ids.length > 0 && ids.every((id) => THEME_ID.test(id))) return { themeIds: ids, source: 'env GAME_THEMES' };
  }
  const candidates = env['GAME_MANIFEST']
    ? [resolve(env['GAME_MANIFEST'])]
    : [
        resolve(baseDir, '../../public/game/manifest.json'), // game-server/src|dist -> repo/public
        resolve(process.cwd(), 'public/game/manifest.json'),
        resolve(process.cwd(), '../public/game/manifest.json'),
      ];
  for (const path of candidates) {
    const ids = themesFromManifest(path);
    if (ids) return { themeIds: ids, source: `manifest ${path}` };
  }
  return { themeIds: [...DEFAULT_THEMES], source: 'default' };
}

export function loadConfig(env: Env = process.env): ServerConfig {
  const baseDir = dirname(fileURLToPath(import.meta.url));
  const { themeIds, source } = resolveThemes(env, baseDir);
  return {
    host: env['HOST'] || '127.0.0.1',
    port: int(env, 'PORT', 8090),
    allowedOrigins: env['ALLOWED_ORIGINS'] ? list(env['ALLOWED_ORIGINS']) : DEFAULT_ALLOWED_ORIGINS,
    themeIds,
    themeSource: source,
    roomIdleMs: int(env, 'ROOM_IDLE_MS', 5 * 60_000, 1000),
    maxRooms: int(env, 'MAX_ROOMS', 500, 1),
    maxConnections: int(env, 'MAX_CONNECTIONS', 400, 1),
    maxPayload: int(env, 'MAX_PAYLOAD', 4096, 256),
    levelCacheSize: int(env, 'LEVEL_CACHE_SIZE', 32, 1),
    heartbeatMs: int(env, 'HEARTBEAT_MS', 30_000, 1000),
    helloTimeoutMs: int(env, 'HELLO_TIMEOUT_MS', 10_000, 500),
  };
}
