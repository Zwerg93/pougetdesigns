// Deterministic seeding utilities. Everything that has to be identical on client and server goes
// through createRng – never Math.random (randomSeed is the single, intentional exception).

export interface Rng {
  /** Float in [0, 1). */
  next(): number;
  /** Integer in [min, maxInclusive]. */
  int(min: number, maxInclusive: number): number;
  /** True with probability p. */
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
}

/** Stable 32-bit hash of a string (FNV-1a with a murmur3 finaliser for better avalanche). */
export function hashString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** mulberry32 – small, fast and good enough for level generation. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min, maxInclusive) {
      return min + Math.floor(next() * (maxInclusive - min + 1));
    },
    chance(p) {
      return next() < p;
    },
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new Error('pick() from empty list');
      return items[Math.floor(next() * items.length)];
    },
  };
}

const SEED_WORDS = ['MIAU', 'PFOTE', 'KATER', 'TATZE', 'SCHNURR', 'MAUNZ', 'FELL', 'NAPF', 'KRALLE', 'MAUS'];

/** Human readable random world seed, e.g. "MIAU-7F3A". Uses Math.random on purpose. */
export function randomSeed(): string {
  const word = SEED_WORDS[Math.floor(Math.random() * SEED_WORDS.length)];
  const hex = Math.floor(Math.random() * 0x10000).toString(16).toUpperCase().padStart(4, '0');
  return `${word}-${hex}`;
}

/** trim, uppercase, only [A-Z0-9-], max 16 chars. Empty result -> randomSeed(). */
export function normalizeSeed(input: string): string {
  const cleaned = (input ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '-')
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 16);
  return cleaned.length > 0 ? cleaned : randomSeed();
}

/** Numeric seed of one level inside a world. */
export function levelSeed(worldSeed: string, index: number): number {
  return hashString(`${worldSeed}#level#${index}`);
}
