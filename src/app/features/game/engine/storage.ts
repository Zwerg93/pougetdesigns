/** localStorage keys and helpers for the game (all access guarded – storage may be unavailable). */
export const STORAGE_KEYS = {
  name: 'catcrime.name',
  character: 'catcrime.character',
  sound: 'catcrime.sound',
  progress: 'catcrime.progress',
  difficulty: 'catcrime.difficulty',
} as const;

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function browserStorage(): KeyValueStore | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readString(store: KeyValueStore | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeString(store: KeyValueStore | null, key: string, value: string): void {
  try {
    store?.setItem(key, value);
  } catch {
    /* quota / privacy mode – ignore */
  }
}

export interface SeedProgress {
  /** Highest level index reached (0-based). */
  maxLevel: number;
  /** Most coins collected in one run with this seed. */
  coins: number;
  updated: number;
}

const MAX_SEEDS = 50;

/** Storage key of a world: seed + difficulty (the difficulty changes the levels). */
export function worldKey(seed: string, difficulty: string): string {
  return `${difficulty}:${seed}`;
}

/** Best progress per seed and difficulty, stored as one JSON object. */
export class ProgressStore {
  constructor(private readonly store: KeyValueStore | null) {}

  private readAll(): Record<string, SeedProgress> {
    const raw = readString(this.store, STORAGE_KEYS.progress);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, SeedProgress>) : {};
    } catch {
      return {};
    }
  }

  get(seed: string, difficulty = 'normal'): SeedProgress | null {
    const p = this.readAll()[worldKey(seed, difficulty)];
    return p && typeof p.maxLevel === 'number' && typeof p.coins === 'number' ? p : null;
  }

  /** Merge a run result; only improvements are stored. Returns the stored best. */
  record(seed: string, difficulty: string, level: number, coins: number, now = Date.now()): SeedProgress {
    const key = worldKey(seed, difficulty);
    const all = this.readAll();
    const prev = all[key];
    const next: SeedProgress = {
      maxLevel: Math.max(prev?.maxLevel ?? 0, level),
      coins: Math.max(prev?.coins ?? 0, coins),
      updated: now,
    };
    if (prev && prev.maxLevel === next.maxLevel && prev.coins === next.coins) return prev;
    all[key] = next;
    const keys = Object.keys(all);
    if (keys.length > MAX_SEEDS) {
      keys
        .sort((a, b) => (all[a].updated ?? 0) - (all[b].updated ?? 0))
        .slice(0, keys.length - MAX_SEEDS)
        .forEach((k) => delete all[k]);
    }
    writeString(this.store, STORAGE_KEYS.progress, JSON.stringify(all));
    return next;
  }
}
