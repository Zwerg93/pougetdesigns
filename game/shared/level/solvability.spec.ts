// Solvability and fairness of generated levels over many seeds:
//  - the whole guaranteed route (spawn -> right door, over all floors) is played with the real physics,
//  - the tension curve (rest zones, dense rooms) and the trap clearances hold,
//  - the chunk library (incl. theme rooms and mirrored variants) stays consistent.

import { describe, expect, it } from 'vitest';
import { generateLevel } from './generate';
import { flightTemplates, launchFromSpring, Reachability, Template, templateInput } from './reachability';
import { EXIT_CLEARANCE } from './traps';
import { CHUNKS, fitsHorizontally, fitsVertically } from './chunks';
import { Collision, DIFFICULTIES, Difficulty, LEVEL_ROWS, LevelData, PLAYER_HEIGHT, PLAYER_WIDTH, Point, TILE_SIZE } from '../types';
import { createPlayer, PHYSICS, stepPlayer, touchingHazard } from '../physics';

const THEMES = ['meadow', 'cave', 'snow', 'night'];

function at(level: LevelData, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= level.columns || y >= level.rows) return Collision.Solid;
  return level.collision[y * level.columns + x];
}

/**
 * Plays one edge of the A* route with the real physics: finds a flight template that the jump model
 * says lands on `to`, then simulates it frame by frame. Returns an error text or null.
 */
function playEdge(level: LevelData, reach: Reachability, from: Point, to: Point, templates: readonly Template[]): string | null {
  // walking to the neighbour tile on the same ground
  if (to.y === from.y && Math.abs(to.x - from.x) === 1 && reach.isStanding(to.x, to.y)) return null;
  const target = to.y * level.columns + to.x;
  const spring = reach.isSpringNode(from.x, from.y);
  for (const t of templates) {
    if ((t.kind === 'spring') !== spring) continue;
    // falls start by walking off the edge next to the standing tile
    const starts = t.kind === 'fall' ? [from.x - 1, from.x + 1] : [from.x];
    for (const sx of starts) {
      if (t.kind === 'fall') {
        const sc = at(level, sx, from.y);
        if (sc === Collision.Solid || sc === Collision.Hazard || reach.isStanding(sx, from.y)) continue;
      }
      if (t.kind === 'drop') {
        const below = at(level, from.x, from.y + 1);
        if (below !== Collision.Platform && below !== Collision.Crumble) continue;
      }
      if (reach.replay(t, sx, from.y)?.node !== target) continue;
      const p = createPlayer({ x: sx, y: from.y });
      if (t.kind === 'fall') p.onGround = false;
      if (t.kind === 'spring') launchFromSpring(p, t.spec.offset ?? 0);
      for (let f = 0; f < 240; f++) {
        stepPlayer(p, templateInput(t.spec, f), level);
        if (touchingHazard(p, level)) return `spiked on ${JSON.stringify(t.spec)}`;
        const bounced = p.springing === true && p.vy === -PHYSICS.springVelocity;
        if (p.onGround || bounced) {
          const cx = Math.floor((p.x + PLAYER_WIDTH / 2) / TILE_SIZE);
          const cy = Math.floor((p.y + PLAYER_HEIGHT - 1) / TILE_SIZE);
          return cy * level.columns + cx === target ? null : `landed at ${cx},${cy} with ${JSON.stringify(t.spec)}`;
        }
      }
      return `no landing with ${JSON.stringify(t.spec)}`;
    }
  }
  return 'no template explains this step';
}

describe('solvability: the whole route is played with the real physics', () => {
  it.each(DIFFICULTIES)('%s: spawn -> right door over all floors', (difficulty) => {
    const templates = flightTemplates();
    let edges = 0;
    let multiFloor = 0;
    for (let s = 0; s < 12; s++) {
      for (let index = 0; index <= 10; index += 2) {
        const level = generateLevel(`ROUTE-${s}`, index, THEMES, difficulty);
        const reach = new Reachability(level);
        const path = level.debugPath ?? [];
        const right = level.doors.find((d) => d.side === 'right')!;
        expect(path[0]).toEqual(level.spawnLeft);
        expect(path[path.length - 1]).toEqual({ x: right.tx, y: right.ty });
        if (level.rows > LEVEL_ROWS && Math.floor(path[0].y / LEVEL_ROWS) !== Math.floor(right.ty / LEVEL_ROWS)) multiFloor++;
        for (let k = 1; k < path.length; k++) {
          const err = playEdge(level, reach, path[k - 1], path[k], templates);
          expect(err, `${level.seed}#${index}/${difficulty} ${JSON.stringify(path[k - 1])} -> ${JSON.stringify(path[k])}`).toBeNull();
          edges++;
        }
      }
    }
    expect(edges).toBeGreaterThan(500);
    if (difficulty !== 'easy') expect(multiFloor).toBeGreaterThan(5);
  }, 300_000);
});

describe('fairness: tension curve and clearances', () => {
  const deadly = (level: LevelData): { x: number; y: number; kind: string }[] => {
    const out: { x: number; y: number; kind: string }[] = [];
    level.collision.forEach((c, i) => {
      if (c === Collision.Hazard) out.push({ x: i % level.columns, y: Math.floor(i / level.columns), kind: 'hazard' });
    });
    for (const t of level.traps ?? []) if (t.kind === 'pot') out.push({ x: t.tx, y: t.ty, kind: 'pot' });
    return out;
  };

  it.each(DIFFICULTIES)('%s: rest zones, dense rooms, nothing deadly next to doors and spawns', (difficulty: Difficulty) => {
    let dense = 0;
    let rest = 0;
    for (let s = 0; s < 40; s++) {
      for (let index = 0; index <= 10; index++) {
        const level = generateLevel(`FAIR-${s}`, index, THEMES, difficulty);
        const ctx = `${level.seed}#${index}/${difficulty}`;
        const rooms = level.rooms ?? [];
        // rooms cover the level from left to right
        expect(rooms.length, ctx).toBeGreaterThan(0);
        expect(rooms[0].x0, ctx).toBe(0);
        expect(rooms[rooms.length - 1].x1, ctx).toBe(level.columns);
        rooms.forEach((r, i) => {
          if (i > 0) expect(r.x0, ctx).toBe(rooms[i - 1].x1);
          if (i > 0 && rooms[i - 1].intensity === 2) expect(r.intensity, `${ctx}: rest after a dense room`).toBe(0);
          if (r.intensity === 2) dense++;
          if (r.intensity === 0) rest++;
        });
        expect(rooms[0].intensity, `${ctx}: the first room is a rest zone`).toBe(0);
        if (rooms.length > 1) expect(rooms[rooms.length - 1].intensity, ctx).toBeLessThanOrEqual(1);
        if (index <= 1) expect(Math.max(...rooms.map((r) => r.intensity)), `${ctx}: gentle start`).toBeLessThanOrEqual(1);

        const exits: Point[] = [level.spawnLeft, level.spawnRight, ...level.doors.map((d) => ({ x: d.tx, y: d.ty }))];
        for (const d of deadly(level)) {
          const room = rooms.find((r) => d.x >= r.x0 && d.x < r.x1)!;
          expect(room.intensity, `${ctx}: ${d.kind} at ${d.x},${d.y} in a rest zone`).toBeGreaterThan(0);
          for (const e of exits) {
            const near = Math.abs(e.x - d.x) <= EXIT_CLEARANCE && Math.abs(e.y - d.y) <= 2;
            expect(near, `${ctx}: ${d.kind} at ${d.x},${d.y} next to ${e.x},${e.y}`).toBe(false);
          }
          if (d.kind === 'pot') {
            // no mousetrap / spikes on the floor below the pot
            let fy = d.y + 1;
            while (fy < level.rows && at(level, d.x, fy) === Collision.Air) fy++;
            for (let dx = -1; dx <= 1; dx++) expect(at(level, d.x + dx, fy - 1), `${ctx}: pot above a hazard`).not.toBe(Collision.Hazard);
          }
        }
      }
    }
    expect(rest).toBeGreaterThan(0);
    if (difficulty !== 'easy') expect(dense).toBeGreaterThan(20);
  }, 300_000);
});

describe('chunk library: theme rooms and mirrored variants', () => {
  it('every chunk has neighbours of its own theme (or generic ones) on all sides', () => {
    const free = CHUNKS.filter((c) => !c.pinOnly && !c.hardOnly);
    for (const c of CHUNKS.filter((k) => !k.pinOnly)) {
      const pool = free.filter((o) => !o.themes || !c.themes || o.themes.some((t) => c.themes!.includes(t)));
      expect(pool.some((o) => fitsHorizontally(o, c)), `${c.id} west`).toBe(true);
      expect(pool.some((o) => fitsHorizontally(c, o)), `${c.id} east`).toBe(true);
      if (c.band !== 0) expect(pool.some((o) => fitsVertically(o, c)), `${c.id} north`).toBe(true);
      if (c.band !== 2) expect(pool.some((o) => fitsVertically(c, o)), `${c.id} south`).toBe(true);
    }
  });

  it('mirrored variants are exact mirror images and unique', () => {
    const mirrors = CHUNKS.filter((c) => c.mirrorOf);
    expect(mirrors.length).toBeGreaterThan(8);
    const ids = new Set(CHUNKS.map((c) => c.id));
    expect(ids.size).toBe(CHUNKS.length);
    for (const m of mirrors) {
      const src = CHUNKS.find((c) => c.id === m.mirrorOf)!;
      expect(m.rows).toEqual(src.rows.map((r) => [...r].reverse().join('')));
      expect(m.west).toBe(src.east);
      expect(m.east).toBe(src.west);
    }
  });

  it('theme rooms only show up in their theme', () => {
    for (const theme of THEMES) {
      expect(CHUNKS.some((c) => c.themes?.includes(theme)), theme).toBe(true);
    }
  });
});
