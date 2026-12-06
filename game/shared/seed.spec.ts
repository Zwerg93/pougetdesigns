import { describe, expect, it } from 'vitest';
import { createRng, hashString, levelSeed, normalizeSeed, randomSeed } from './seed';

describe('seed', () => {
  it('hashString is stable 32-bit', () => {
    expect(hashString('MIAU-7F3A')).toBe(hashString('MIAU-7F3A'));
    expect(hashString('a')).not.toBe(hashString('b'));
    const h = hashString('hello');
    expect(Number.isInteger(h) && h >= 0 && h < 2 ** 32).toBe(true);
  });

  it('createRng is deterministic and in range', () => {
    const a = createRng(42);
    const b = createRng(42);
    for (let i = 0; i < 1000; i++) {
      const v = a.next();
      expect(v).toBe(b.next());
      expect(v >= 0 && v < 1).toBe(true);
    }
    const r = createRng(7);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const v = r.int(-2, 3);
      expect(v >= -2 && v <= 3).toBe(true);
      seen.add(v);
    }
    expect(seen.size).toBe(6);
    expect(['a', 'b', 'c']).toContain(r.pick(['a', 'b', 'c']));
  });

  it('normalizeSeed cleans input', () => {
    expect(normalizeSeed('  miau 7f3a ')).toBe('MIAU-7F3A');
    expect(normalizeSeed('Kätzchen!!')).toBe('KTZCHEN');
    expect(normalizeSeed('ABCDEFGHIJKLMNOPQRSTUVWXYZ')).toHaveLength(16);
    expect(normalizeSeed('   ')).toMatch(/^[A-Z]+-[0-9A-F]{4}$/);
  });

  it('randomSeed is readable and normalized', () => {
    for (let i = 0; i < 50; i++) {
      const s = randomSeed();
      expect(s).toMatch(/^[A-Z]+-[0-9A-F]{4}$/);
      expect(normalizeSeed(s)).toBe(s);
    }
  });

  it('levelSeed differs per index and world', () => {
    expect(levelSeed('A', 0)).toBe(levelSeed('A', 0));
    expect(levelSeed('A', 0)).not.toBe(levelSeed('A', 1));
    expect(levelSeed('A', 0)).not.toBe(levelSeed('B', 0));
  });
});
