import type { GameCore } from './core';
import type { Difficulty, LevelData } from './shared';

/** Per-room LRU cache of generated levels (Map keeps insertion order; re-insert on hit). */
export class LevelCache {
  /** Key: `${difficulty}:${index}` – difficulty is part of the world identity. */
  private readonly levels = new Map<string, LevelData>();

  constructor(
    private readonly core: GameCore,
    private readonly seed: string,
    private readonly themeIds: readonly string[],
    private readonly maxSize: number,
    private readonly difficulty: Difficulty,
  ) {}

  get(index: number): LevelData {
    const key = `${this.difficulty}:${index}`;
    const hit = this.levels.get(key);
    if (hit) {
      this.levels.delete(key);
      this.levels.set(key, hit);
      return hit;
    }
    const level = this.core.generateLevel(this.seed, index, this.themeIds, this.difficulty);
    this.levels.set(key, level);
    if (this.levels.size > this.maxSize) {
      const oldest = this.levels.keys().next().value;
      if (oldest !== undefined) this.levels.delete(oldest);
    }
    return level;
  }

  get size(): number {
    return this.levels.size;
  }
}
