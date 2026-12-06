import { describe, expect, it } from 'vitest';
import { TRAP_TIMING, TrapRuntime } from './traps';
import { createPlayer, stepPlayer, touchingHazard } from './physics';
import { Collision, InputState, LevelData, TrapSpawn, TrapSprite } from './types';
import { levelFromAscii } from './test-utils';
import { generateLevel } from './level/generate';

const NONE: InputState = { left: false, right: false, jump: false, jumpPressed: false, down: false };

function withTraps(rows: string[], traps: Omit<TrapSpawn, 'id'>[]): LevelData {
  const level = levelFromAscii(rows);
  level.traps = traps.map((t, i) => ({ ...t, id: `t${i}` }));
  return level;
}

const ROOM = [
  '############',
  '#..........#',
  '#..........#',
  '#..........#',
  '#..........#',
  '#..........#',
  '#..........#',
  '#..........#',
  '#...~~.....#',
  '#..........#',
  '#..........#',
  '#####T######',
];

describe('TrapRuntime', () => {
  it('a crumbling platform collapses after being stood on and comes back later', () => {
    const level = withTraps(ROOM, [
      { kind: 'crumble', tx: 4, ty: 8 },
      { kind: 'crumble', tx: 5, ty: 8 },
    ]);
    const traps = new TrapRuntime(level);
    const p = createPlayer({ x: 4, y: 5 });
    p.onGround = false;
    let collapsedAt = -1;
    for (let f = 0; f < 200 && collapsedAt < 0; f++) {
      stepPlayer(p, NONE, traps.grid);
      if (traps.step(p).crumbled) collapsedAt = f;
    }
    expect(collapsedAt).toBeGreaterThan(TRAP_TIMING.crumbleShake);
    expect(traps.isGone(4, 8)).toBe(true);
    expect(level.collision[8 * level.columns + 4]).toBe(Collision.Crumble); // level data stays untouched
    // the player falls through to the floor
    for (let f = 0; f < 60; f++) {
      stepPlayer(p, NONE, traps.grid);
      traps.step(p);
    }
    expect(p.y + 14).toBe(11 * 20);
    for (let f = 0; f < TRAP_TIMING.crumbleGone + 5; f++) traps.step(p);
    expect(traps.isGone(4, 8)).toBe(false);
    expect(traps.grid.collision[8 * level.columns + 4]).toBe(Collision.Crumble);
  });

  it('a pot shakes, falls and hits a player standing below; a running player escapes', () => {
    const rows = [...ROOM];
    rows[8] = '#..........#';
    const level = withTraps(rows, [{ kind: 'pot', tx: 6, ty: 1 }]);
    const traps = new TrapRuntime(level);
    const p = createPlayer({ x: 6, y: 10 });
    let hit = false;
    for (let f = 0; f < 120 && !hit; f++) {
      stepPlayer(p, NONE, traps.grid);
      hit = traps.step(p).hit;
    }
    expect(hit).toBe(true);
    // shards, then it hangs again after the respawn time
    expect(traps.sprites().some((s) => s.frame === TrapSprite.POT_SHARDS)).toBe(true);
    for (let f = 0; f < TRAP_TIMING.potBroken + TRAP_TIMING.potRespawn + 2; f++) traps.step(createPlayer({ x: 2, y: 10 }));
    expect(traps.sprites()).toEqual([{ frame: TrapSprite.POT, x: 120, y: 20 }]);

    // running through below it: the pot falls behind the player
    const runner = new TrapRuntime(level);
    const q = createPlayer({ x: 3, y: 10 });
    let runHit = false;
    let fell = false;
    for (let f = 0; f < 150; f++) {
      stepPlayer(q, { ...NONE, right: q.x < 9 * 20 }, runner.grid);
      const ev = runner.step(q);
      runHit ||= ev.hit;
      fell ||= ev.potFell;
    }
    expect(fell).toBe(true);
    expect(runHit).toBe(false);
  });

  it('mousetraps snap when touched (deadly like spikes) and springs report their launch', () => {
    const rows = [...ROOM];
    rows[10] = '#.......^..#';
    const level = withTraps(rows, [
      { kind: 'spring', tx: 5, ty: 11 },
      { kind: 'mousetrap', tx: 8, ty: 10 },
    ]);
    const traps = new TrapRuntime(level);
    const p = createPlayer({ x: 7, y: 10 });
    let hit = false;
    for (let f = 0; f < 60 && !hit; f++) {
      stepPlayer(p, { ...NONE, right: true }, traps.grid);
      hit = traps.step(p).hit;
    }
    expect(hit).toBe(true);
    expect(touchingHazard(p, traps.grid)).toBe(true);
    expect(traps.sprites().find((s) => s.x === 160)?.frame).toBe(TrapSprite.MOUSETRAP_SNAPPED);

    const s = createPlayer({ x: 3, y: 10 });
    let sprung = false;
    for (let f = 0; f < 60 && !sprung; f++) {
      stepPlayer(s, { ...NONE, right: f < 20 }, traps.grid);
      sprung = traps.step(s).sprung;
    }
    expect(sprung).toBe(true);
    // the spring pad is drawn in the tile above its collision tile
    expect(traps.sprites().find((d) => d.x === 100)).toMatchObject({ y: 200 });
  });

  it('is deterministic: generated levels replay identically', () => {
    const level = generateLevel('TRAPS-1', 6, ['meadow'], 'hard');
    expect((level.traps ?? []).length).toBeGreaterThan(0);
    const run = (): string => {
      const traps = new TrapRuntime(level);
      const p = createPlayer(level.spawnLeft);
      const log: string[] = [];
      for (let f = 0; f < 600; f++) {
        stepPlayer(p, { ...NONE, right: true, jump: f % 40 < 10, jumpPressed: f % 40 === 0 }, traps.grid);
        const ev = traps.step(p);
        log.push(`${p.x.toFixed(2)},${p.y.toFixed(2)},${ev.hit},${traps.sprites().length}`);
      }
      return log.join('|');
    };
    expect(run()).toBe(run());
  });
});
