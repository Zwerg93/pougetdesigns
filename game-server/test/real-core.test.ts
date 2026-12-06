// Runs against the real shared core once game/shared/{seed,level/generate,physics}.ts exist.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEMES } from '../src/config';

const shared = (f: string) => fileURLToPath(new URL(`../../game/shared/${f}`, import.meta.url));
const coreReady = ['seed.ts', 'level/generate.ts', 'physics.ts'].every((f) => existsSync(shared(f)));

describe.skipIf(!coreReady)('real core integration', () => {
  it('generates levels whose coins are collectable at their own position', async () => {
    const { realCore } = await import('../src/real-core');
    const seed = realCore.normalizeSeed('test-seed');
    expect(seed).toBe('TEST-SEED');
    const level = realCore.generateLevel(seed, 1, DEFAULT_THEMES);
    expect(level.columns).toBeGreaterThan(0);
    for (const coin of level.coins) {
      const at = { x: coin.tx * 20 + 3, y: coin.ty * 20 + 3 }; // hitbox centred on the coin
      expect(realCore.canCollect(at, coin)).toBe(true);
    }
    // difficulty is part of the world identity
    expect(realCore.generateLevel(seed, 1, DEFAULT_THEMES, 'hard').difficulty).toBe('hard');
    // deterministic
    expect(JSON.stringify(realCore.generateLevel(seed, 1, DEFAULT_THEMES))).toBe(JSON.stringify(level));
  });
});
