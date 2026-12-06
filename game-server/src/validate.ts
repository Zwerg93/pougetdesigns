import { DEFAULT_DIFFICULTY, DIFFICULTIES, MAX_NAME_LENGTH, ROOM_CODE_ALPHABET } from './shared';
import type { AnimationName, ClientMsg, Difficulty } from './shared';

export const ANIMATIONS: ReadonlySet<string> = new Set<AnimationName>([
  'idle-left', 'idle-right', 'run-left', 'run-right', 'jump-left', 'jump-right', 'fall-left', 'fall-right',
]);

export const DEFAULT_NAME = 'Katze';
export const DEFAULT_CHARACTER = 'cat1';
/** Upper bound for level indices (sanity limit, far beyond what anybody plays). */
export const MAX_LEVEL_INDEX = 100_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isLevelIndex = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_LEVEL_INDEX;

/** Removes control/format characters, collapses whitespace, trims and limits to MAX_NAME_LENGTH code points. */
export function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_NAME;
  const cleaned = raw
    .slice(0, 256)
    .replace(/\s+/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  const limited = Array.from(cleaned).slice(0, MAX_NAME_LENGTH).join('').trim();
  return limited || DEFAULT_NAME;
}

/** Character ids: only [a-z0-9-], 1..32 chars. Anything else falls back to the default cat. */
export function sanitizeCharacter(raw: unknown): string {
  return typeof raw === 'string' && /^[a-z0-9-]{1,32}$/.test(raw) ? raw : DEFAULT_CHARACTER;
}

/** Valid difficulty or the default ('normal') for anything else. */
export function sanitizeDifficulty(raw: unknown): Difficulty {
  return typeof raw === 'string' && (DIFFICULTIES as readonly string[]).includes(raw) ? (raw as Difficulty) : DEFAULT_DIFFICULTY;
}

/** Normalised room code (uppercase, trimmed) or null if it cannot be a valid code. */
export function normalizeRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  if (code.length !== 4) return null;
  for (const ch of code) if (!ROOM_CODE_ALPHABET.includes(ch)) return null;
  return code;
}

/**
 * Structural validation of a client message. Returns null for anything malformed or unknown.
 * Semantic checks (level bounds, level jumps) happen in the room.
 */
export function parseClientMsg(data: string): ClientMsg | null {
  let msg: unknown;
  try {
    msg = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isObj(msg)) return null;
  switch (msg['t']) {
    case 'hello': {
      if (!isFiniteNum(msg['v'])) return null;
      const room = msg['room'];
      const seed = msg['seed'];
      if (room !== undefined && room !== null && typeof room !== 'string') return null;
      if (seed !== undefined && seed !== null && typeof seed !== 'string') return null;
      return {
        t: 'hello',
        v: msg['v'],
        name: sanitizeName(msg['name']),
        character: sanitizeCharacter(msg['character']),
        difficulty: sanitizeDifficulty(msg['difficulty']),
        ...(typeof room === 'string' && room.trim() !== '' ? { room } : {}),
        ...(typeof seed === 'string' ? { seed: seed.slice(0, 64) } : {}),
      };
    }
    case 'state': {
      const { level, x, y, facing, anim } = msg;
      if (!isLevelIndex(level) || !isFiniteNum(x) || !isFiniteNum(y)) return null;
      if (facing !== 'left' && facing !== 'right') return null;
      if (typeof anim !== 'string' || !ANIMATIONS.has(anim)) return null;
      return { t: 'state', level, x, y, facing, anim: anim as AnimationName };
    }
    case 'collect': {
      const { level, coinId } = msg;
      if (!isLevelIndex(level) || typeof coinId !== 'string' || coinId.length === 0 || coinId.length > 32) return null;
      return { t: 'collect', level, coinId };
    }
    case 'ping': {
      if (!isFiniteNum(msg['ts'])) return null;
      return { t: 'ping', ts: msg['ts'] };
    }
    default:
      return null;
  }
}
