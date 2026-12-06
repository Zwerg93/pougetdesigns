// Constants and types from the shared contract. Imported from the plain contract files
// (protocol.ts / types.ts) so that this server's modules – and their tests – do not depend on
// the generator/physics implementation. Runtime functions of the core come in via GameCore.
export * from '../../game/shared/protocol';
export {
  TILE_SIZE,
  LEVEL_ROWS,
  PLAYER_WIDTH,
  PLAYER_HEIGHT,
  COIN_PICKUP_RADIUS,
} from '../../game/shared/types';
export type {
  AnimationName,
  CoinSpawn,
  LevelData,
  Point,
  GameManifest,
} from '../../game/shared/types';
