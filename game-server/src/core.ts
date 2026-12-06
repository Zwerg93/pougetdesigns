import type { CoinSpawn, Difficulty, LevelData, Point } from './shared';

/**
 * The parts of the shared game core (game/shared) the server needs.
 * main.ts passes the real implementation (real-core.ts); tests can pass a fake.
 */
export interface GameCore {
  generateLevel(worldSeed: string, index: number, themeIds: readonly string[], difficulty?: Difficulty): LevelData;
  canCollect(player: Point, coin: CoinSpawn): boolean;
  normalizeSeed(input: string): string;
  randomSeed(): string;
}
