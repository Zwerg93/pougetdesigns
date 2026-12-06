import type { GameCore } from './core';
import type { LevelData } from './shared';

/** Per-room LRU cache of generated levels (Map keeps insertion order; re-insert on hit). */
export class LevelCache {
  private readonly levels = new Map<number, LevelData>();

  constructor(
    private readonly core: GameCore,
    private readonly seed: string,
    private readonly themeIds: readonly string[],
    private readonly maxSize: number,
  ) {}

  get(index: number): LevelData {
    const hit = this.levels.get(index);
    if (hit) {
      this.levels.delete(index);
      this.levels.set(index, hit);
      return hit;
    }
    const level = this.core.generateLevel(this.seed, index, this.themeIds);
    this.levels.set(index, level);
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
