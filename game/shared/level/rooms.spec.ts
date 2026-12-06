import { describe, expect, it } from 'vitest';
import { chooseFloors, planRooms } from './rooms';
import { createRng } from '../seed';
import { Band, CHUNKS, fitsHorizontally, fitsVertically } from './chunks';
import { Difficulty, DIFFICULTIES, MAX_FLOORS } from '../types';

describe('room plan', () => {
  it('chooseFloors: easy stays low, index 0 on normal is a single floor, hard goes up to MAX_FLOORS', () => {
    const count = (d: Difficulty, index: number): Record<number, number> => {
      const out: Record<number, number> = {};
      for (let s = 0; s < 400; s++) {
        const f = chooseFloors(index, d, createRng(s));
        out[f] = (out[f] ?? 0) + 1;
      }
      return out;
    };
    expect(Object.keys(count('easy', 0))).toEqual(['1']);
    expect(Math.max(...Object.keys(count('easy', 8)).map(Number))).toBe(2);
    expect(Object.keys(count('normal', 0))).toEqual(['1']);
    expect(count('normal', 6)[2]).toBeGreaterThan(100);
    expect(count('hard', 6)[MAX_FLOORS]).toBeGreaterThan(60);
  });

  it.each(DIFFICULTIES)('%s: rooms, main path, ladders and walls are consistent', (difficulty) => {
    for (let s = 0; s < 300; s++) {
      const rng = createRng(1000 + s);
      const floors = 1 + (s % MAX_FLOORS);
      const chunkColumns = 6 + (s % 13);
      const plan = planRooms(chunkColumns, floors, s % 9, difficulty, rng);
      const ctx = `${difficulty} seed ${s} ${floors}x${chunkColumns}`;

      // rooms cover the chunk columns, at least 3 wide
      expect(plan.rooms[0].x0, ctx).toBe(0);
      expect(plan.rooms[plan.rooms.length - 1].x1, ctx).toBe(chunkColumns);
      plan.rooms.forEach((r, i) => {
        expect(r.x1 - r.x0, ctx).toBeGreaterThanOrEqual(3);
        if (i > 0) expect(r.x0, ctx).toBe(plan.rooms[i - 1].x1);
      });

      // the path walks from the left door floor to the right door floor, one floor per ladder
      expect(plan.path[0].entry, ctx).toBe(plan.doorFloorLeft);
      for (let i = 1; i < plan.path.length; i++) expect(plan.path[i].entry, ctx).toBe(plan.path[i - 1].exit);
      const last = plan.path[plan.path.length - 1].exit;
      expect(last, ctx).toBe(plan.doorFloorRight);
      for (const step of plan.path) {
        const room = plan.rooms[step.room];
        const lo = Math.min(step.entry, step.exit);
        for (let upper = lo; upper < Math.max(step.entry, step.exit); upper++) {
          const ladder = plan.links.find((l) => l.kind === 'ladder' && l.upper === upper && l.cx >= room.x0 && l.cx < room.x1);
          expect(ladder, `${ctx} ladder in room ${step.room} below floor ${upper}`).toBeDefined();
        }
      }

      // links stay inside the level and away from the door columns, pins match the links
      const pinAt = (floor: number, band: Band, cx: number): string[] | undefined => plan.pins[(floor * 3 + band) * chunkColumns + cx];
      for (const l of plan.links) {
        expect(l.cx, ctx).toBeGreaterThan(0);
        expect(l.cx, ctx).toBeLessThan(chunkColumns - 1);
        expect(l.upper + 1, ctx).toBeLessThan(floors);
        expect(pinAt(l.upper, Band.Bottom, l.cx), ctx).toEqual([l.kind === 'ladder' ? 'hatch' : 'dropShaft']);
        expect(pinAt(l.upper + 1, Band.Top, l.cx), ctx).toEqual([l.kind === 'ladder' ? 'hatchT' : 'shaftT']);
      }
      // walls: never on the floor where the path crosses that room border
      for (const w of plan.walls) {
        const r = plan.rooms.findIndex((room) => room.x0 === w.cx);
        expect(r, ctx).toBeGreaterThan(0);
        expect(plan.path[r - 1].exit, ctx).not.toBe(w.floor);
      }
      // every pinned set is satisfiable locally: each pinned chunk has a pinned or free neighbour that fits
      const height = floors * 3;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x + 1 < chunkColumns; x++) {
          const a = plan.pins[y * chunkColumns + x];
          const b = plan.pins[y * chunkColumns + x + 1];
          if (!a || !b) continue;
          const ok = a.some((ia) => b.some((ib) => fitsHorizontally(CHUNKS.find((c) => c.id === ia)!, CHUNKS.find((c) => c.id === ib)!)));
          expect(ok, `${ctx} ${a}|${b} at ${x},${y}`).toBe(true);
        }
      }
      for (let y = 0; y + 1 < height; y++) {
        for (let x = 0; x < chunkColumns; x++) {
          const a = plan.pins[y * chunkColumns + x];
          const b = plan.pins[(y + 1) * chunkColumns + x];
          if (!a || !b) continue;
          const ok = a.some((ia) => b.some((ib) => fitsVertically(CHUNKS.find((c) => c.id === ia)!, CHUNKS.find((c) => c.id === ib)!)));
          expect(ok, `${ctx} ${a}/${b} at ${x},${y}`).toBe(true);
        }
      }
      if (floors === 1) {
        expect(plan.links, ctx).toEqual([]);
        expect(plan.walls, ctx).toEqual([]);
      }
    }
  });
});
