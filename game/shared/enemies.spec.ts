import { describe, expect, it } from 'vitest';
import {
  ENEMY_DEFS,
  ENEMY_SPAWN_CLEARANCE,
  enemyContact,
  enemyCount,
  enemyPose,
  EnemySpawn,
  enemySpeedFactor,
  enemyTarget,
  levelEnemies,
  stompBounce,
  STOMP_BOUNCE,
} from './enemies';
import { generateLevel } from './level/generate';
import { createPlayer, PHYSICS } from './physics';
import { Collision, Difficulty, DIFFICULTIES, LEVEL_ROWS, LevelData, PLAYER_HEIGHT, TILE_SIZE } from './types';

const THEMES = ['meadow', 'cave', 'snow', 'night'];
const T = TILE_SIZE;

function at(level: LevelData, x: number, y: number): number {
  return x < 0 || y < 0 || x >= level.columns || y >= level.rows ? Collision.Solid : level.collision[y * level.columns + x];
}

/** Tiles covered by the patrol of a spawn (hitbox at every position). */
function patrolTiles(e: EnemySpawn): { x0: number; x1: number } {
  const def = ENEMY_DEFS[e.kind];
  return { x0: Math.floor(e.x0 / T), x1: Math.floor((e.x1 + def.w - 1) / T) };
}

describe('enemies: placement', () => {
  it('is deterministic', () => {
    for (const d of DIFFICULTIES) {
      const a = levelEnemies(generateLevel('MIAU-1234', 4, THEMES, d));
      const b = levelEnemies(generateLevel('MIAU-1234', 4, THEMES, d));
      expect(a).toEqual(b);
    }
  });

  it('scales with difficulty: easy has none at first, hard has the most', () => {
    expect(enemyCount(0, 26, 'easy')).toBe(0);
    expect(enemyCount(1, 30, 'easy')).toBe(0);
    for (let i = 0; i < 10; i++) {
      expect(enemyCount(i, 74, 'easy')).toBeLessThanOrEqual(2);
      expect(enemyCount(i, 74, 'easy')).toBeLessThanOrEqual(enemyCount(i, 74, 'normal'));
      expect(enemyCount(i, 74, 'normal')).toBeLessThanOrEqual(enemyCount(i, 74, 'hard'));
    }
    expect(enemySpeedFactor(3, 'easy')).toBeLessThan(enemySpeedFactor(3, 'normal'));
    expect(enemySpeedFactor(3, 'normal')).toBeLessThan(enemySpeedFactor(3, 'hard'));

    const total = (d: Difficulty): number => {
      let n = 0;
      for (let s = 0; s < 6; s++) for (let i = 0; i < 5; i++) n += levelEnemies(generateLevel(`SEED-${s}`, i, THEMES, d)).length;
      return n;
    };
    const easy = total('easy');
    const normal = total('normal');
    const hard = total('hard');
    expect(easy).toBeLessThan(normal);
    expect(normal).toBeLessThan(hard);
    expect(hard).toBeGreaterThan(6 * 5 * 2); // hard levels actually get their enemies placed
  });

  it('keeps spawns/doors clear and only uses safe runs (ground support, headroom, no spikes)', () => {
    for (const d of DIFFICULTIES) {
      for (let s = 0; s < 8; s++) {
        for (let i = 0; i < 8; i++) {
          const level = generateLevel(`SAFE-${s}`, i, THEMES, d);
          const enemies = levelEnemies(level);
          expect(enemies.length).toBeLessThanOrEqual(enemyCount(i, level.columns, d));
          for (const e of enemies) {
            const def = ENEMY_DEFS[e.kind];
            const { x0, x1 } = patrolTiles(e);
            expect(x0).toBeGreaterThan(level.spawnLeft.x + ENEMY_SPAWN_CLEARANCE);
            expect(x1).toBeLessThan(level.spawnRight.x - ENEMY_SPAWN_CLEARANCE);
            expect(e.x0).toBeLessThanOrEqual(e.x1);
            if (def.flier) {
              const row = Math.floor((e.y + def.h / 2) / T);
              for (let x = x0; x <= x1; x++) {
                for (let y = row - 1; y <= row + 2; y++) expect(at(level, x, y)).toBe(Collision.Air);
              }
            } else {
              const row = Math.floor(e.y / T);
              expect(e.y + def.h).toBe((row + 1) * T); // standing on the floor of its row
              for (let x = x0; x <= x1; x++) {
                const below = at(level, x, row + 1);
                expect(below === Collision.Solid || below === Collision.Platform).toBe(true);
                for (let y = row - 3; y <= row; y++) expect(at(level, x, y)).toBe(Collision.Air);
              }
            }
          }
        }
      }
    }
  });

  it('fair placement: no enemies in rest zones, on drop/hatch landings, below pots or next to hazards', () => {
    for (const d of DIFFICULTIES) {
      for (let s = 0; s < 10; s++) {
        for (let i = 2; i <= 10; i++) {
          const level = generateLevel(`FAIR-E-${s}`, i, THEMES, d);
          const ctx = `${level.seed}#${i}/${d}`;
          const rooms = level.rooms!;
          const pots = (level.traps ?? []).filter((t) => t.kind === 'pot');
          for (const e of levelEnemies(level)) {
            const { x0, x1 } = patrolTiles(e);
            for (const r of rooms) {
              if (r.intensity === 0) expect(x1 < r.x0 || x0 >= r.x1, `${ctx} ${e.id} in a rest zone`).toBe(true);
            }
            if (ENEMY_DEFS[e.kind].flier) continue;
            const row = Math.floor(e.y / T);
            const floorTop = Math.floor(row / LEVEL_ROWS) * LEVEL_ROWS;
            for (let x = x0; x <= x1; x++) {
              expect(at(level, x - 1, row) === Collision.Hazard || at(level, x + 1, row) === Collision.Hazard, `${ctx} ${e.id} next to a hazard`).toBe(false);
              expect(pots.some((p) => p.tx === x && p.ty < row && p.ty >= floorTop), `${ctx} ${e.id} below a pot`).toBe(false);
              if (floorTop > 0) {
                // the column above is closed before the floor above: nobody drops onto this enemy
                let y = row - 1;
                while (y >= 0 && (at(level, x, y) === Collision.Air || at(level, x, y) === Collision.Platform)) y--;
                expect(y >= floorTop, `${ctx} ${e.id} on a landing below a shaft at x=${x}`).toBe(true);
              }
            }
          }
        }
      }
    }
  }, 120_000);

  it('placement hits its target almost always (fragmented hard terrain included)', () => {
    for (const [d, maxMissing] of [
      ['easy', 0.03],
      ['normal', 0.04],
      ['hard', 0.08],
    ] as const) {
      let want = 0;
      let got = 0;
      for (let s = 0; s < 15; s++) {
        for (let i = 0; i < 10; i++) {
          const level = generateLevel(`RATE-${s}`, i, THEMES, d);
          const target = enemyTarget(level);
          const n = levelEnemies(level).length;
          expect(n, `${level.seed}#${i}/${d}`).toBeLessThanOrEqual(target);
          want += target;
          got += n;
        }
      }
      expect((want - got) / want, d).toBeLessThanOrEqual(maxMissing);
    }
  }, 120_000);

  it('easy never uses the fast kinds', () => {
    for (let s = 0; s < 10; s++) {
      for (let i = 0; i < 10; i++) {
        for (const e of levelEnemies(generateLevel(`EASY-${s}`, i, THEMES, 'easy'))) {
          expect(['robot', 'mouse']).toContain(e.kind);
        }
      }
    }
  });
});

describe('enemies: movement', () => {
  const e: EnemySpawn = { id: 'e0', kind: 'dog', x0: 100, x1: 160, y: 168, speed: 1, pause: 10, phase: 0 };

  it('patrols back and forth with pauses', () => {
    expect(enemyPose(e, 0)).toMatchObject({ x: 100, facing: 'right', moving: true });
    expect(enemyPose(e, 30).x).toBe(130);
    expect(enemyPose(e, 65)).toMatchObject({ x: 160, moving: false });
    expect(enemyPose(e, 80)).toMatchObject({ x: 150, facing: 'left', moving: true });
    expect(enemyPose(e, 135)).toMatchObject({ x: 100, facing: 'left', moving: false });
    // periodic, also for negative / huge clocks
    expect(enemyPose(e, 140 + 30)).toEqual(enemyPose(e, 30));
    expect(enemyPose(e, -110)).toEqual(enemyPose(e, 30));
    expect(enemyPose(e, 140 * 1e8 + 30).x).toBeCloseTo(130, 3);
  });

  it('never leaves its range', () => {
    for (let t = 0; t < 400; t += 0.7) {
      const p = enemyPose(e, t);
      expect(p.x).toBeGreaterThanOrEqual(e.x0);
      expect(p.x).toBeLessThanOrEqual(e.x1);
    }
  });
});

describe('enemies: contact', () => {
  const groundY = 10 * T;

  it('walking into an enemy is a hit, also into a flat mouse', () => {
    for (const kind of ['dog', 'robot', 'mouse'] as const) {
      const def = ENEMY_DEFS[kind];
      const pose = { x: 100, y: groundY - def.h, w: def.w, h: def.h, facing: 'left' as const, moving: true };
      const p = createPlayer({ x: 4, y: 9 });
      p.x = 100 - 14 + 4; // overlapping from the left
      expect(p.y + PLAYER_HEIGHT).toBe(groundY);
      expect(enemyContact(p, p.y, pose)).toBe('hit');
      p.x = 40;
      expect(enemyContact(p, p.y, pose)).toBeNull();
    }
  });

  it('landing on top is a stomp, and the stomp bounces', () => {
    const def = ENEMY_DEFS.dog;
    const pose = { x: 100, y: groundY - def.h, w: def.w, h: def.h, facing: 'left' as const, moving: true };
    const p = createPlayer({ x: 5, y: 9 });
    p.x = 101;
    p.vy = 4;
    const prevY = pose.y - PLAYER_HEIGHT - 2;
    p.y = prevY + 4;
    expect(enemyContact(p, prevY, pose)).toBe('stomp');
    stompBounce(p, false);
    expect(p.vy).toBe(-STOMP_BOUNCE);
    stompBounce(p, true);
    expect(p.vy).toBe(-PHYSICS.jumpVelocity);
  });

  it('jumping up into a crow is a hit', () => {
    const def = ENEMY_DEFS.crow;
    const pose = { x: 100, y: 100, w: def.w, h: def.h, facing: 'left' as const, moving: true };
    const p = createPlayer({ x: 5, y: 9 });
    p.x = 100;
    p.y = 105;
    p.vy = -3;
    expect(enemyContact(p, 108, pose)).toBe('hit');
  });
});
