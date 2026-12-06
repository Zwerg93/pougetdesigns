// Coarse room grid above the chunk WFC (Spelunky-like macro layout).
//
// A level has `floors` floors (1..MAX_FLOORS) of three chunk bands each. Its chunk columns are split into
// rooms 3..5 chunks wide. A main path walks through the rooms from the left door (floor `doorFloorLeft`)
// to the right door (floor `doorFloorRight`); in every room it may change the floor by one. Each floor
// change becomes a ladder (hatch + one-way platforms every 3 rows, usable in both directions). Room borders
// the path does not cross on a floor are often walled off with a pinned pillar (wall* chunks), so the player has to
// find the ladders. Floor segments cut off from the path get an extra ladder ("Nebenräume") and are
// preferred spots for treasure coins. Optional drop shafts add one-way shortcuts on normal/hard.
//
// The plan only pins chunks; the WFC fills everything else, and the reachability check in generate.ts
// still decides whether a layout is playable.

import { Difficulty, MAX_FLOORS } from '../types';
import type { Rng } from '../seed';
import { Band } from './chunks';

export interface Room {
  /** Chunk columns [x0, x1). */
  x0: number;
  x1: number;
}

export interface PathStep {
  room: number;
  /** Floor on which the path enters / leaves the room. */
  entry: number;
  exit: number;
}

/** Connection between floor `upper` and `upper + 1` in chunk column `cx`. */
export interface FloorLink {
  cx: number;
  upper: number;
  kind: 'ladder' | 'drop';
}

export interface RoomPlan {
  floors: number;
  chunkColumns: number;
  rooms: Room[];
  doorFloorLeft: number;
  doorFloorRight: number;
  path: PathStep[];
  links: FloorLink[];
  /** Pinned rock columns (wall between two rooms on one floor). */
  walls: { cx: number; floor: number }[];
  /** Pinned chunk ids per WFC cell (row-major: band row * chunkColumns + cx), or undefined. */
  pins: (string[] | undefined)[];
  /** Per WFC cell: 'path' (main path runs through this floor of the room) or 'side'. */
  roles: ('path' | 'side')[];
  /** Per room: 0 = rest zone (no deadly traps, no enemies), 1 = normal, 2 = dense (see roomIntensity). */
  intensity: number[];
}

/**
 * Tension curve over the rooms of a level: the first room is always a rest zone (arriving players are
 * never greeted by traps), a dense room is always followed by a rest zone, the last room is at most
 * normal (no trap right in front of the exit). Dense rooms get likelier with the level index and the
 * difficulty; the first two levels have none.
 */
export function roomIntensity(rooms: number, index: number, difficulty: Difficulty, rng: Rng): number[] {
  const s = steps(index, 8);
  const pDense = index <= 1 ? 0 : difficulty === 'easy' ? 0.1 : difficulty === 'hard' ? 0.3 + 0.05 * s : 0.15 + 0.035 * s;
  const pCalm = difficulty === 'easy' ? 0.35 : difficulty === 'hard' ? 0.1 : 0.2;
  const out: number[] = [];
  for (let r = 0; r < rooms; r++) {
    const roll = rng.next();
    if (r === 0 || out[r - 1] === 2) out.push(0);
    else out.push(roll < pDense ? 2 : roll < pDense + pCalm ? 0 : 1);
  }
  if (rooms > 1) out[rooms - 1] = Math.min(out[rooms - 1], 1);
  return out;
}

function steps(index: number, cap: number): number {
  return Math.min(Math.max(0, Math.floor(index)), cap);
}

/** Number of floors of a level, drawn from the level rng. */
export function chooseFloors(index: number, difficulty: Difficulty, rng: Rng): number {
  const r = rng.next();
  if (difficulty === 'easy') return index >= 2 && r < 0.35 ? 2 : 1;
  if (difficulty === 'hard') {
    if (index === 0) return r < 0.6 ? 2 : 1;
    return r < 0.15 ? 1 : r < 0.65 ? 2 : MAX_FLOORS;
  }
  if (index === 0) return 1;
  if (index < 4) return r < 0.5 ? 2 : 1;
  return r < 0.25 ? 1 : r < 0.75 ? 2 : MAX_FLOORS;
}

/** Split chunk columns into rooms of 3..5 chunks. */
function splitRooms(chunkColumns: number, rng: Rng): Room[] {
  const rooms: Room[] = [];
  let x = 0;
  while (chunkColumns - x >= 7) {
    const w = rng.int(3, 4);
    rooms.push({ x0: x, x1: x + w });
    x += w;
  }
  const rest = chunkColumns - x;
  if (rest >= 6) {
    rooms.push({ x0: x, x1: x + 3 });
    rooms.push({ x0: x + 3, x1: chunkColumns });
  } else rooms.push({ x0: x, x1: chunkColumns });
  return rooms;
}

export function planRooms(chunkColumns: number, floors: number, index: number, difficulty: Difficulty, rng: Rng): RoomPlan {
  const rooms = splitRooms(chunkColumns, rng);
  const R = rooms.length;
  const bands = floors * 3;
  const pins: (string[] | undefined)[] = new Array(bands * chunkColumns);
  const roles: ('path' | 'side')[] = new Array(bands * chunkColumns).fill('side');
  const cellOf = (floor: number, band: Band, cx: number): number => (floor * 3 + band) * chunkColumns + cx;
  const pin = (floor: number, band: Band, cx: number, ids: string[]): void => {
    pins[cellOf(floor, band, cx)] = ids;
  };
  const pinned = (floor: number, band: Band, cx: number): boolean => pins[cellOf(floor, band, cx)] !== undefined;

  // door floors
  let doorFloorLeft = 0;
  let doorFloorRight = 0;
  if (floors > 1) {
    const r = rng.next();
    if (r < 0.45) {
      doorFloorLeft = 0;
      doorFloorRight = floors - 1;
    } else if (r < 0.65) {
      doorFloorLeft = floors - 1;
      doorFloorRight = 0;
    } else {
      doorFloorLeft = rng.int(0, floors - 1);
      doorFloorRight = rng.int(0, floors - 1);
    }
  }
  // entrances: flat ground at the door row, free air above it
  pin(doorFloorLeft, Band.Bottom, 0, ['flat2']);
  pin(doorFloorLeft, Band.Middle, 0, ['air']);
  pin(doorFloorRight, Band.Bottom, chunkColumns - 1, ['flat2']);
  pin(doorFloorRight, Band.Middle, chunkColumns - 1, ['air']);

  const links: FloorLink[] = [];
  const walls: { cx: number; floor: number }[] = [];
  /** Chunk columns of room r that may hold a floor link between `upper` and `upper + 1`. */
  const linkColumns = (r: number, upper: number): number[] => {
    const out: number[] = [];
    const { x0, x1 } = rooms[r];
    // never in the first column of a room (walls go there) or in the level's outermost columns (doors)
    for (let cx = x0 + 1; cx < x1; cx++) {
      if (cx <= 0 || cx >= chunkColumns - 1) continue;
      if (walls.some((w) => w.cx === cx && (w.floor === upper || w.floor === upper + 1))) continue;
      // hatch in the upper floor's bottom band, ladder cells in the lower floor
      if (pinned(upper, Band.Bottom, cx) || pinned(upper + 1, Band.Top, cx) || pinned(upper + 1, Band.Middle, cx)) continue;
      if (pinned(upper + 1, Band.Bottom, cx)) continue;
      // keep links one column apart (two hatches side by side would be one wide hole)
      if (links.some((l) => Math.abs(l.cx - cx) <= 1 && Math.abs(l.upper - upper) <= 1)) continue;
      out.push(cx);
    }
    return out;
  };
  const addLink = (r: number, upper: number, kind: 'ladder' | 'drop'): boolean => {
    const cols = linkColumns(r, upper);
    if (cols.length === 0) return false;
    const cx = rng.pick(cols);
    links.push({ cx, upper, kind });
    if (kind === 'ladder') {
      pin(upper, Band.Bottom, cx, ['hatch']);
      pin(upper + 1, Band.Top, cx, ['hatchT']);
      pin(upper + 1, Band.Middle, cx, ['ladderM']);
      pin(upper + 1, Band.Bottom, cx, ['flat2', 'flat3']);
    } else {
      pin(upper, Band.Bottom, cx, ['dropShaft']);
      pin(upper + 1, Band.Top, cx, ['shaftT']);
    }
    return true;
  };

  // main path
  const path: PathStep[] = [];
  const pVert = difficulty === 'easy' ? 0.35 : 0.5;
  let f = doorFloorLeft;
  for (let r = 0; r < R; r++) {
    const entry = f;
    const roomsLeft = R - 1 - r;
    let target = f;
    if (Math.abs(doorFloorRight - f) > roomsLeft) target = f + Math.sign(doorFloorRight - f);
    else if (floors > 1 && rng.chance(pVert)) {
      const options = [f - 1, f + 1].filter((t) => t >= 0 && t < floors && Math.abs(doorFloorRight - t) <= roomsLeft);
      if (options.length > 0) target = rng.pick(options);
    }
    if (target !== f && !addLink(r, Math.min(f, target), 'ladder')) target = f;
    f = target;
    path.push({ room: r, entry, exit: f });
  }
  // a failed forced ladder (no free column) leaves the path short of the right door: link in the last room(s)
  for (let r = R - 1; r >= 0 && f !== doorFloorRight; r--) {
    if (addLink(r, Math.min(f, f + Math.sign(doorFloorRight - f)), 'ladder')) f += Math.sign(doorFloorRight - f);
  }

  for (const step of path) {
    const lo = Math.min(step.entry, step.exit);
    const hi = Math.max(step.entry, step.exit);
    const { x0, x1 } = rooms[step.room];
    for (let fl = lo; fl <= hi; fl++) {
      for (let band = 0; band < 3; band++) for (let cx = x0; cx < x1; cx++) roles[(fl * 3 + band) * chunkColumns + cx] = 'path';
    }
  }

  // walls on room borders the path does not cross on that floor
  const pWall = difficulty === 'easy' ? 0.35 : difficulty === 'hard' ? 0.75 : 0.6;
  for (let r = 0; r + 1 < R; r++) {
    const cx = rooms[r + 1].x0;
    for (let fl = 0; fl < floors; fl++) {
      if (fl === path[r].exit) continue;
      if (pinned(fl, Band.Top, cx) || pinned(fl, Band.Middle, cx) || pinned(fl, Band.Bottom, cx)) continue;
      if (!rng.chance(pWall)) continue;
      walls.push({ cx, floor: fl });
      pin(fl, Band.Top, cx, [fl === 0 ? 'wallT' : 'wallT2']);
      pin(fl, Band.Middle, cx, ['wallM']);
      pin(fl, Band.Bottom, cx, ['wallB']);
    }
  }

  // floor segments (runs of rooms between walls); connect every segment to the path with ladders
  if (floors > 1) {
    const wallAt = new Set(walls.map((w) => `${w.floor}:${w.cx}`));
    const segOf: number[][] = []; // [floor][room] -> segment id
    let segCount = 0;
    for (let fl = 0; fl < floors; fl++) {
      segOf.push([]);
      for (let r = 0; r < R; r++) {
        if (r > 0 && !wallAt.has(`${fl}:${rooms[r].x0}`)) segOf[fl].push(segOf[fl][r - 1]);
        else segOf[fl].push(segCount++);
      }
    }
    const connected = new Set<number>();
    for (const step of path) {
      const lo = Math.min(step.entry, step.exit);
      const hi = Math.max(step.entry, step.exit);
      for (let fl = lo; fl <= hi; fl++) connected.add(segOf[fl][step.room]);
    }
    const roomOfColumn = (cx: number): number => rooms.findIndex((rm) => cx >= rm.x0 && cx < rm.x1);
    const spread = (): void => {
      // ladders join the segments of both floors
      let changed = true;
      while (changed) {
        changed = false;
        for (const l of links) {
          if (l.kind !== 'ladder') continue;
          const r = roomOfColumn(l.cx);
          const a = segOf[l.upper][r];
          const b = segOf[l.upper + 1][r];
          if (connected.has(a) !== connected.has(b)) {
            connected.add(a);
            connected.add(b);
            changed = true;
          }
        }
      }
    };
    spread();
    for (let guard = 0; guard < 2 * floors * R; guard++) {
      let done = true;
      for (let fl = 0; fl < floors && done; fl++) {
        for (let r = 0; r < R && done; r++) {
          if (connected.has(segOf[fl][r])) continue;
          // try a ladder to a connected neighbour floor in this room
          for (const other of [fl - 1, fl + 1]) {
            if (other < 0 || other >= floors || !connected.has(segOf[other][r])) continue;
            if (addLink(r, Math.min(fl, other), 'ladder')) {
              done = false;
              break;
            }
          }
          if (!done) spread();
        }
      }
      if (done) break;
    }

    // optional one-way drop shafts (shortcuts down)
    if (difficulty !== 'easy') {
      const drops = difficulty === 'hard' ? 1 + steps(index, 4) / 4 : 0.6;
      for (let k = 0; k < Math.floor(drops + rng.next()); k++) {
        const r = rng.int(0, R - 1);
        addLink(r, rng.int(0, floors - 2), 'drop');
      }
    }
  }

  const intensity = roomIntensity(R, index, difficulty, rng);
  return { floors, chunkColumns, rooms, doorFloorLeft, doorFloorRight, path, links, walls, pins, roles, intensity };
}
