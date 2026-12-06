import { canCollect, generateLevel, normalizeSeed, randomSeed } from '@game/shared';
import type { GameCore } from './core';

/** The real shared core, bundled into dist/server.mjs by esbuild. */
export const realCore: GameCore = { generateLevel, canCollect, normalizeSeed, randomSeed };
