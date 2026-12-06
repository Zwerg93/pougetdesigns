import { describe, expect, it } from 'vitest';
import { canCollect, createPlayer, enterPlayer, PHYSICS, stepPlayer, touchingDoor, touchingHazard, animationFor } from './physics';
import { Collision, InputState, PLAYER_HEIGHT, PLAYER_WIDTH, PlayerState, TILE_SIZE } from './types';
import { levelFromAscii } from './test-utils';
import { reachabilityLimits, Reachability } from './level/reachability';

const NONE: InputState = { left: false, right: false, jump: false, jumpPressed: false, down: false };
const input = (p: Partial<InputState>): InputState => ({ ...NONE, ...p });

function run(player: PlayerState, level: ReturnType<typeof levelFromAscii>, frames: number, inp: (f: number) => InputState): void {
  for (let f = 0; f < frames; f++) stepPlayer(player, inp(f), level);
}

const OPEN = levelFromAscii([
  '##############################',
  '#............................#',
  '#............................#',
  '#............................#',
  '#............................#',
  '#............................#',
  '#............................#',
  '#............................#',
  '#............................#',
  '#............................#',
  '#............................#',
  '##############################',
]);

describe('physics', () => {
  it('constants prevent tunnelling', () => {
    expect(PHYSICS.maxFallSpeed).toBeLessThan(TILE_SIZE);
    expect(PHYSICS.maxRunSpeed).toBeGreaterThanOrEqual(2);
    expect(PHYSICS.maxRunSpeed).toBeLessThanOrEqual(2.5);
  });

  it('falls and lands on the ground', () => {
    const p = createPlayer({ x: 5, y: 2 });
    p.onGround = false;
    run(p, OPEN, 120, () => NONE);
    expect(p.onGround).toBe(true);
    expect(p.y + PLAYER_HEIGHT).toBe(11 * TILE_SIZE);
    expect(p.vy).toBe(0);
    expect(animationFor(p)).toBe('idle-right');
  });

  it('cannot walk through walls (including the level edge)', () => {
    const level = levelFromAscii(['..........', '....#.....', '....#.....', '##########']);
    const p = createPlayer({ x: 1, y: 2 });
    run(p, level, 200, () => input({ right: true }));
    expect(p.x + PLAYER_WIDTH).toBeLessThanOrEqual(4 * TILE_SIZE);
    const q = createPlayer({ x: 2, y: 2 });
    run(q, level, 200, () => input({ left: true }));
    expect(q.x).toBe(0);
  });

  it('never leaves the world', () => {
    const level = levelFromAscii(['.....', '.....', '.....']);
    const p = createPlayer({ x: 2, y: 1 });
    run(p, level, 300, (f) => input({ left: f % 100 < 50, right: f % 100 >= 50, jump: true, jumpPressed: f % 30 === 0 }));
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.x + PLAYER_WIDTH).toBeLessThanOrEqual(5 * TILE_SIZE);
    expect(p.y).toBeGreaterThanOrEqual(0);
    expect(p.y + PLAYER_HEIGHT).toBeLessThanOrEqual(3 * TILE_SIZE);
  });

  it('one-way platform: jump through from below, stand on it, drop with down', () => {
    const level = levelFromAscii(['......', '......', '......', '..==..', '......', '......', '######']);
    const p = createPlayer({ x: 2, y: 5 });
    run(p, level, 80, (f) => input({ jump: true, jumpPressed: f === 0 }));
    expect(p.onGround).toBe(true);
    expect(p.y + PLAYER_HEIGHT).toBe(3 * TILE_SIZE); // standing on the platform
    run(p, level, 60, () => input({ down: true }));
    expect(p.y + PLAYER_HEIGHT).toBe(6 * TILE_SIZE); // back on the floor
  });

  it('variable jump height: releasing early jumps lower', () => {
    const high = createPlayer({ x: 5, y: 10 });
    const low = createPlayer({ x: 5, y: 10 });
    let minHigh = high.y;
    let minLow = low.y;
    for (let f = 0; f < 60; f++) {
      stepPlayer(high, input({ jump: true, jumpPressed: f === 0 }), OPEN);
      stepPlayer(low, input({ jump: f < 3, jumpPressed: f === 0 }), OPEN);
      minHigh = Math.min(minHigh, high.y);
      minLow = Math.min(minLow, low.y);
    }
    expect(minLow).toBeGreaterThan(minHigh + TILE_SIZE);
  });

  it('coyote time and jump buffer', () => {
    // walk off a ledge and press jump a few frames later
    const ledge = levelFromAscii(['..........', '..........', '..........', '..........', '###.......', '##########']);
    const p = createPlayer({ x: 2, y: 3 });
    let f = 0;
    while (p.onGround && f < 100) stepPlayer(p, input({ right: true }), ledge), f++;
    stepPlayer(p, input({ right: true }), ledge);
    stepPlayer(p, input({ right: true }), ledge);
    stepPlayer(p, input({ right: true, jump: true, jumpPressed: true }), ledge);
    expect(p.vy).toBeLessThan(-PHYSICS.jumpVelocity + 1);

    // press jump shortly before landing -> jumps right after touching down
    const q = createPlayer({ x: 5, y: 7 });
    q.onGround = false;
    let frames = 0;
    while (q.y + PLAYER_HEIGHT < 11 * TILE_SIZE - 10) stepPlayer(q, NONE, OPEN), frames++;
    stepPlayer(q, input({ jump: true, jumpPressed: true }), OPEN);
    let jumped = false;
    for (let i = 0; i < PHYSICS.jumpBufferFrames; i++) {
      stepPlayer(q, input({ jump: true }), OPEN);
      if (q.vy < -PHYSICS.jumpVelocity + 1) jumped = true;
    }
    expect(jumped).toBe(true);
  });

  it('spikes: walkable like air, touchingHazard with a forgiving inset, deadly for the reachability', () => {
    const level = levelFromAscii(['..........', '..........', '..........', '..........', '##########']);
    level.collision[3 * 10 + 5] = Collision.Hazard;
    const p = createPlayer({ x: 3, y: 3 });
    expect(touchingHazard(p, level)).toBe(false);
    let hit = false;
    for (let f = 0; f < 60; f++) {
      stepPlayer(p, input({ right: true }), level);
      hit ||= touchingHazard(p, level);
      expect(p.y + PLAYER_HEIGHT).toBe(4 * TILE_SIZE); // hazard is not solid
    }
    expect(hit).toBe(true);
    // just touching the tile edge by 1 px does not count
    const q = createPlayer({ x: 4, y: 3 });
    q.x = 5 * TILE_SIZE - PLAYER_WIDTH + 1;
    expect(touchingHazard(q, level)).toBe(false);
    q.x += 2;
    expect(touchingHazard(q, level)).toBe(true);

    // reachability: a single spike can be jumped, but nobody may stand in it
    const r = new Reachability(level);
    expect(r.isStanding(5, 3)).toBe(false);
    expect(r.findPath({ x: 1, y: 3 }, { x: 8, y: 3 })).not.toBeNull();
    // spikes under a low ceiling cannot be jumped -> blocked
    const low = levelFromAscii(['##########', '##########', '##########', '..........', '##########']);
    low.collision[3 * 10 + 5] = Collision.Hazard;
    expect(new Reachability(low).findPath({ x: 1, y: 3 }, { x: 8, y: 3 })).toBeNull();
  });

  it('canCollect and touchingDoor', () => {
    const p = createPlayer({ x: 3, y: 4 });
    expect(canCollect(p, { id: 'c0', tx: 3, ty: 4 })).toBe(true);
    expect(canCollect(p, { id: 'c1', tx: 4, ty: 4 })).toBe(false);
    expect(canCollect({ x: p.x, y: p.y }, { id: 'c0', tx: 3, ty: 4 })).toBe(true);
    const level = { ...OPEN, doors: [{ side: 'right' as const, tx: 6, ty: 4 }] };
    expect(touchingDoor(p, level)).toBeNull();
    const q = createPlayer({ x: 6, y: 4 });
    expect(touchingDoor(q, level)?.side).toBe('right');
  });
});

describe('jump model vs. real physics (simulation)', () => {
  /** Max rise of the feet (px) and max horizontal distance until the feet are back at start height. */
  function measure(): { rise: number; distance: number } {
    const p = createPlayer({ x: 2, y: 10 });
    const startFeet = p.y + PLAYER_HEIGHT;
    const startX = p.x;
    let rise = 0;
    let distance = 0;
    for (let f = 0; f < 200; f++) {
      stepPlayer(p, input({ right: true, jump: true, jumpPressed: f === 0 }), OPEN);
      rise = Math.max(rise, startFeet - (p.y + PLAYER_HEIGHT));
      if (p.onGround && f > 0) break;
      distance = p.x - startX;
    }
    return { rise, distance };
  }

  it('reachability assumptions stay below the measured jump', () => {
    const measured = measure();
    const limits = reachabilityLimits();
    // eslint-disable-next-line no-console
    console.log('measured jump', measured, 'model limits', limits);
    expect(limits.maxRiseTiles).toBeGreaterThanOrEqual(2);
    expect(limits.maxRiseTiles * TILE_SIZE).toBeLessThanOrEqual(measured.rise);
    expect(limits.maxFlatGapTiles).toBeGreaterThanOrEqual(2);
    // centre to centre the player travels (gap + 1) tiles when clearing `gap` tiles
    expect((limits.maxFlatGapTiles + 1) * TILE_SIZE).toBeLessThanOrEqual(measured.distance + PLAYER_WIDTH);
  });

  it('a ledge one tile higher than the model allows is rejected, the allowed one is really climbable', () => {
    const { maxRiseTiles } = reachabilityLimits();
    const make = (h: number): ReturnType<typeof levelFromAscii> => {
      const rows: string[] = [];
      for (let y = 0; y < 12; y++) {
        let row = '';
        for (let x = 0; x < 12; x++) row += y === 11 || (x >= 6 && y >= 11 - h) ? '#' : '.';
        rows.push(row);
      }
      return levelFromAscii(rows);
    };
    const tooHigh = make(maxRiseTiles + 1);
    expect(new Reachability(tooHigh).findPath({ x: 2, y: 10 }, { x: 8, y: 10 - maxRiseTiles - 1 })).toBeNull();

    const ok = make(maxRiseTiles);
    const p = createPlayer({ x: 5, y: 10 });
    run(p, ok, 120, (f) => input({ jump: true, jumpPressed: f === 0, right: f >= 14 }));
    expect(p.onGround).toBe(true);
    expect(p.y + PLAYER_HEIGHT).toBe((11 - maxRiseTiles) * TILE_SIZE);
  });

  it('a spring pad launches the player ~6 tiles high, also without holding jump', () => {
    const level = levelFromAscii([
      '############',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#####T######',
    ]);
    const p = createPlayer({ x: 3, y: 10 });
    let minY = p.y;
    let launches = 0;
    for (let f = 0; f < 90; f++) {
      stepPlayer(p, input({ right: f < 20 }), level);
      if (p.springing && p.vy === -PHYSICS.springVelocity) launches++;
      minY = Math.min(minY, p.y);
    }
    expect(launches).toBeGreaterThanOrEqual(1);
    const rise = 10 * TILE_SIZE + (TILE_SIZE - PLAYER_HEIGHT) - minY;
    expect(rise).toBeGreaterThan(6 * TILE_SIZE);
    // normal jump: ~3.4 tiles
    expect(rise).toBeGreaterThan(1.7 * (PHYSICS.jumpVelocity ** 2 / (2 * PHYSICS.gravity)));
  });

  it('a spring pad is solid from the side and a jump press does not cut the launch', () => {
    const level = levelFromAscii([
      '############',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#.....T....#',
      '#.....#....#',
      '############',
    ]);
    const p = createPlayer({ x: 3, y: 10 });
    run(p, level, 60, () => input({ right: true }));
    expect(p.x + PLAYER_WIDTH).toBeLessThanOrEqual(6 * TILE_SIZE);
    // jump onto it: launch, then pressing jump mid-air changes nothing
    const q = createPlayer({ x: 6, y: 8 });
    q.onGround = false;
    let apex = q.y;
    for (let f = 0; f < 80; f++) {
      stepPlayer(q, input({ jumpPressed: f === 20, jump: f >= 20 && f < 22 }), level);
      apex = Math.min(apex, q.y);
    }
    expect(9 * TILE_SIZE - PLAYER_HEIGHT - apex).toBeGreaterThan(5 * TILE_SIZE);
  });

  it('crumbling platforms carry the player like one-way platforms and can be dropped through', () => {
    const level = levelFromAscii([
      '############',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#...~~~....#',
      '#..........#',
      '#..........#',
      '############',
    ]);
    const p = createPlayer({ x: 5, y: 4 });
    p.onGround = false;
    run(p, level, 60, () => NONE);
    expect(p.onGround).toBe(true);
    expect(p.y + PLAYER_HEIGHT).toBe(8 * TILE_SIZE);
    run(p, level, 60, () => input({ down: true }));
    expect(p.y + PLAYER_HEIGHT).toBe(11 * TILE_SIZE);
    // and from below it is passable
    run(p, level, 80, (f) => input({ jump: true, jumpPressed: f === 0 }));
    expect(p.y + PLAYER_HEIGHT).toBe(8 * TILE_SIZE);
  });

  it('the jump model climbs a ladder of one-way platforms (3 rows apart) and uses springs', () => {
    const ladder = levelFromAscii([
      '############',
      '#..........#',
      '#..........#',
      '#####==#####',
      '####....####',
      '#....==....#',
      '#..........#',
      '#..........#',
      '#....==....#',
      '#..........#',
      '#..........#',
      '############',
    ]);
    const r = new Reachability(ladder);
    expect(r.findPath({ x: 2, y: 10 }, { x: 8, y: 2 }), 'ladder up').not.toBeNull();
    expect(r.findPath({ x: 8, y: 2 }, { x: 2, y: 10 }), 'ladder down').not.toBeNull();

    const spring = levelFromAscii([
      '############',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#......#####',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '#..........#',
      '############',
    ]);
    expect(new Reachability(spring).findPath({ x: 2, y: 10 }, { x: 9, y: 4 })).toBeNull();
    const withPad = levelFromAscii(toRows(spring, { x: 5, y: 11 }));
    expect(new Reachability(withPad).findPath({ x: 2, y: 10 }, { x: 9, y: 4 }), 'spring').not.toBeNull();
  });
});

/** ASCII rows of a test level with a spring pad at `pad`. */
function toRows(level: ReturnType<typeof levelFromAscii>, pad: { x: number; y: number }): string[] {
  const rows: string[] = [];
  for (let y = 0; y < level.rows; y++) {
    let row = '';
    for (let x = 0; x < level.columns; x++) {
      const c = level.collision[y * level.columns + x];
      row += x === pad.x && y === pad.y ? 'T' : c === Collision.Solid ? '#' : '.';
    }
    rows.push(row);
  }
  return rows;
}

describe('enterPlayer (door transitions)', () => {
  it('keeps running speed into the level and faces inwards', () => {
    const carried = createPlayer({ x: 5, y: 9 });
    carried.vx = PHYSICS.maxRunSpeed;
    const p = enterPlayer({ x: 2, y: 9 }, 'left', carried);
    expect(p.vx).toBe(PHYSICS.maxRunSpeed);
    expect(p.facing).toBe('right');
    expect(p.x).toBe(createPlayer({ x: 2, y: 9 }).x);

    carried.vx = -PHYSICS.maxRunSpeed;
    const q = enterPlayer({ x: 20, y: 9 }, 'right', carried);
    expect(q.vx).toBe(-PHYSICS.maxRunSpeed);
    expect(q.facing).toBe('left');
  });

  it('drops speed that points back to the door', () => {
    const carried = createPlayer({ x: 5, y: 9 });
    carried.vx = -1;
    expect(enterPlayer({ x: 2, y: 9 }, 'left', carried).vx).toBe(0);
    expect(enterPlayer({ x: 2, y: 9 }, 'left', null).vx).toBe(0);
  });

  it('a held direction keeps the player running without a restart', () => {
    const carried = createPlayer({ x: 5, y: 9 });
    carried.vx = PHYSICS.maxRunSpeed;
    const p = enterPlayer({ x: 2, y: 10 }, 'left', carried);
    const x0 = p.x;
    stepPlayer(p, input({ right: true }), OPEN);
    expect(p.x - x0).toBeCloseTo(PHYSICS.maxRunSpeed, 5);
  });
});
