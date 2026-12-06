import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GameServer } from '../src/server';
import { MAX_PLAYERS_PER_ROOM } from '../src/shared';
import { connect, hello, sleep, startServer, type TestClient } from './helpers';

let server: GameServer;
let port: number;
let core: Awaited<ReturnType<typeof startServer>>['core'];
let clients: TestClient[] = [];

async function client(opts?: Parameters<typeof connect>[1]): Promise<TestClient> {
  const c = await connect(port, opts);
  clients.push(c);
  return c;
}

async function createRoom(extra: Record<string, unknown> = {}) {
  const c = await client();
  c.send(hello(extra));
  const welcome = await c.next('welcome');
  return { c, welcome };
}

const state = (x: number, y: number, level = 0, extra: Record<string, unknown> = {}) => ({
  t: 'state', level, x, y, facing: 'right', anim: 'run-right', ...extra,
});

beforeEach(async () => {
  ({ server, port, core } = await startServer());
});

afterEach(async () => {
  for (const c of clients) c.ws.terminate();
  clients = [];
  await server.close();
});

describe('http', () => {
  it('serves /health', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, rooms: 0, players: 0, version: 'dev' });
    expect(typeof body.uptime).toBe('number');
  });

  it('404 for other paths', async () => {
    expect((await fetch(`http://127.0.0.1:${port}/nope`)).status).toBe(404);
  });

  it('rejects upgrades from foreign origins and wrong paths', async () => {
    await expect(connect(port, { origin: 'https://evil.example' })).rejects.toThrow(/403/);
    await expect(connect(port, { path: '/other' })).rejects.toThrow(/404/);
    const ok = await client({ origin: 'http://localhost:4200' });
    expect(ok.ws.readyState).toBe(ok.ws.OPEN);
  });
});

describe('rooms', () => {
  it('creates a room with a normalised seed', async () => {
    const { welcome } = await createRoom({ seed: '  miau 42 ' });
    expect(welcome.room).toMatch(/^[A-HJ-NP-Z2-9]{4}$/);
    expect(welcome.seed).toBe('MIAU42');
    expect(welcome.players).toHaveLength(1);
    expect(welcome.players[0]).toMatchObject({ id: welcome.you, name: 'Mimi', character: 'cat1', level: 0, coins: 0, x: 60, y: 200 });
    expect(welcome.collected).toEqual({});
    expect(server.stats()).toMatchObject({ rooms: 1, players: 1 });
  });

  it('creates a room with a random seed when none is given', async () => {
    const { welcome } = await createRoom();
    expect(welcome.seed).toBe('MIAU-7F3A');
  });

  it('joins an existing room (case-insensitive code) and notifies others', async () => {
    const { c: a, welcome: wa } = await createRoom();
    const b = await client();
    b.send(hello({ name: 'Felix', room: wa.room.toLowerCase() }));
    const wb = await b.next('welcome');
    expect(wb.room).toBe(wa.room);
    expect(wb.seed).toBe(wa.seed);
    expect(wb.players.map((p) => p.name).sort()).toEqual(['Felix', 'Mimi']);
    const joined = await a.next('joined');
    expect(joined.player).toMatchObject({ id: wb.you, name: 'Felix' });

    b.close();
    const left = await a.next('left');
    expect(left.id).toBe(wb.you);
  });

  it('answers room-not-found and keeps the connection usable', async () => {
    const c = await client();
    c.send(hello({ room: 'ZZZZ' }));
    expect((await c.next('error')).code).toBe('room-not-found');
    c.send(hello({ room: '!!' }));
    expect((await c.next('error')).code).toBe('room-not-found');
    c.send(hello());
    await c.next('welcome');
  });

  it('answers room-full when the room has MAX_PLAYERS_PER_ROOM players', async () => {
    const { welcome } = await createRoom();
    for (let i = 1; i < MAX_PLAYERS_PER_ROOM; i++) {
      const c = await client();
      c.send(hello({ room: welcome.room }));
      await c.next('welcome');
    }
    const extra = await client();
    extra.send(hello({ room: welcome.room }));
    expect((await extra.next('error')).code).toBe('room-full');
  });

  it('rejects a wrong protocol version and closes', async () => {
    const c = await client();
    c.send(hello({ v: 999 }));
    expect((await c.next('error')).code).toBe('version');
    expect((await c.closed).code).toBe(4001);
  });

  it('deletes empty rooms after the idle time', async () => {
    await server.close();
    ({ server, port } = await startServer({ roomIdleMs: 1000 }));
    const { c } = await createRoom();
    expect(server.stats().rooms).toBe(1);
    c.close();
    await sleep(1600);
    expect(server.stats().rooms).toBe(0);
  });
});

describe('difficulty', () => {
  it('stores the creator\'s difficulty; joiners get it in welcome', async () => {
    const { welcome } = await createRoom({ difficulty: 'hard' });
    expect(welcome.difficulty).toBe('hard');
    const b = await client();
    b.send(hello({ room: welcome.room, difficulty: 'easy' })); // ignored for joiners
    expect((await b.next('welcome')).difficulty).toBe('hard');
    const res = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as Record<string, unknown>;
    expect(res['roomsByDifficulty']).toEqual({ easy: 0, normal: 0, hard: 1 });
  });

  it('defaults to normal for missing or invalid values', async () => {
    expect((await createRoom()).welcome.difficulty).toBe('normal');
    expect((await createRoom({ difficulty: 'nightmare' })).welcome.difficulty).toBe('normal');
    expect((await createRoom({ difficulty: 3 })).welcome.difficulty).toBe('normal');
  });

  it('generates levels with the room difficulty', async () => {
    const { c } = await createRoom({ difficulty: 'easy', seed: 'abc' });
    c.send(state(40, 100, 1));
    await c.next('snapshot', (m) => m.players[0].level === 1);
    expect(core.calls.map((x) => [x.seed, x.index, x.difficulty])).toEqual([['ABC', 0, 'easy'], ['ABC', 1, 'easy']]);
  });
});

describe('state & snapshots', () => {
  it('broadcasts snapshots with all players after a state update', async () => {
    const { c: a, welcome } = await createRoom();
    const b = await client();
    b.send(hello({ name: 'Felix', room: welcome.room }));
    const wb = await b.next('welcome');
    b.send(state(123.5, 150));
    const snap = await a.next('snapshot', (m) => m.players.some((p) => p.id === wb.you && p.x === 123.5));
    expect(snap.players).toHaveLength(2);
    expect(snap.players.find((p) => p.id === wb.you)).toMatchObject({ y: 150, anim: 'run-right', facing: 'right' });
  });

  it('sends keepalive snapshots about once per second without changes', async () => {
    const { c } = await createRoom();
    await c.next('snapshot');
    const t0 = Date.now();
    await c.next('snapshot', undefined, 2500);
    expect(Date.now() - t0).toBeGreaterThan(700);
  });

  it('ignores implausible states (out of level, level jumps, NaN)', async () => {
    const { c, welcome } = await createRoom();
    const me = (m: { players: { id: string; x: number; level: number }[] }) => m.players.find((p) => p.id === welcome.you)!;
    c.send(state(100, 100));
    await c.next('snapshot', (m) => me(m).x === 100);
    c.send(state(5000, 100)); // outside the 32-column level
    c.send(state(110, 100, 2)); // level 0 -> 2
    c.send({ ...state(0, 0), x: 'NaN' });
    c.send(state(110, 100, 0, { anim: 'dance' }));
    c.send(state(101, 100));
    const snap = await c.next('snapshot', (m) => me(m).x === 101);
    expect(me(snap).level).toBe(0);
    expect(c.messages.some((m) => m.t === 'snapshot' && [5000, 110].includes(me(m).x))).toBe(false);
    c.send(state(40, 100, 1)); // +1 is fine
    await c.next('snapshot', (m) => me(m).level === 1);
  });

  it('sanitises names and characters', async () => {
    const { welcome } = await createRoom({ name: '  Ka\u0000tze‮ mit sehr langem Namen  ', character: 'EVIL/../x' });
    const p = welcome.players[0];
    expect(p.name).toBe('Katze mit sehr l');
    expect(p.name.length).toBeLessThanOrEqual(16);
    expect(p.character).toBe('cat1');
  });
});

describe('coins', () => {
  async function twoPlayers() {
    const { c: a, welcome } = await createRoom();
    const b = await client();
    b.send(hello({ name: 'Felix', room: welcome.room }));
    const wb = await b.next('welcome');
    return { a, b, aId: welcome.you, bId: wb.you, room: welcome.room };
  }

  it('accepts a pickup at the coin and broadcasts it to everybody', async () => {
    const { a, b, aId } = await twoPlayers();
    a.send(state(103, 183)); // hitbox centre == centre of coin c0 (tile 5,9)
    a.send({ t: 'collect', level: 0, coinId: 'c0' });
    const coinA = await a.next('coin');
    const coinB = await b.next('coin');
    expect(coinA).toEqual({ t: 'coin', level: 0, coinId: 'c0', by: aId, coins: 1 });
    expect(coinB).toEqual(coinA);
  });

  it('allows ~1.5 tiles of latency tolerance', async () => {
    const { c } = await createRoom();
    c.send(state(80, 183)); // 23 px away from the coin centre: > pickup radius, < radius + tolerance
    c.send({ t: 'collect', level: 0, coinId: 'c0' });
    expect((await c.next('coin')).coins).toBe(1);
  });

  it('rejects a coin that was already collected', async () => {
    const { a, b, room } = await twoPlayers();
    a.send(state(103, 183));
    b.send(state(103, 183));
    await sleep(50);
    a.send({ t: 'collect', level: 0, coinId: 'c0' });
    await b.next('coin');
    b.send({ t: 'collect', level: 0, coinId: 'c0' });
    expect(await b.next('coin-rejected')).toEqual({ t: 'coin-rejected', level: 0, coinId: 'c0' });
    // late joiners learn about it in welcome
    const late = await client();
    late.send(hello({ room }));
    expect((await late.next('welcome')).collected).toEqual({ 0: ['c0'] });
  });

  it('rejects a coin that is too far away', async () => {
    const { c } = await createRoom();
    c.send(state(60, 183)); // 43 px away
    c.send({ t: 'collect', level: 0, coinId: 'c0' });
    await c.next('coin-rejected');
  });

  it('rejects unknown coins and coins in another level', async () => {
    const { c } = await createRoom();
    c.send(state(103, 183));
    c.send({ t: 'collect', level: 0, coinId: 'c99' });
    await c.next('coin-rejected', (m) => m.coinId === 'c99');
    c.send({ t: 'collect', level: 1, coinId: 'c0' });
    await c.next('coin-rejected', (m) => m.level === 1);
  });
});

describe('robustness', () => {
  it('answers bad-request for garbage, unknown types and messages before hello', async () => {
    const c = await client();
    c.sendRaw('{not json');
    expect((await c.next('error')).code).toBe('bad-request');
    c.send({ t: 'teleport' });
    expect((await c.next('error')).code).toBe('bad-request');
    c.send({ t: 'state', level: 0, x: 1, y: 1, facing: 'right', anim: 'idle-right' });
    expect((await c.next('error')).code).toBe('bad-request');
    c.send({ t: 'ping', ts: 42 });
    expect((await c.next('pong')).ts).toBe(42);
  });

  it('closes connections that exceed maxPayload', async () => {
    const c = await client();
    c.sendRaw('x'.repeat(5000));
    expect((await c.closed).code).toBe(1009);
  });

  it('rate-limits floods', async () => {
    const c = await client();
    for (let i = 0; i < 200; i++) c.send({ t: 'ping', ts: i });
    await sleep(300);
    const pongs = c.messages.filter((m) => m.t === 'pong').length;
    expect(pongs).toBeGreaterThan(10);
    expect(pongs).toBeLessThan(80);
  });

  it('closes connections that never say hello', async () => {
    await server.close();
    ({ server, port } = await startServer({ helloTimeoutMs: 500 }));
    const c = await client();
    expect((await c.closed).code).toBe(4000);
  });
});
