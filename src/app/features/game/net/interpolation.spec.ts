import { SnapshotBuffer, type RemoteSample } from './interpolation';

const s = (x: number, y = 0, level = 0): RemoteSample => ({ level, x, y, facing: 'right', anim: 'run-right' });

describe('SnapshotBuffer', () => {
  it('returns null without data', () => {
    expect(new SnapshotBuffer().sample(0)).toBeNull();
  });

  it('interpolates linearly between snapshots', () => {
    const b = new SnapshotBuffer();
    b.push(1000, s(0, 0));
    b.push(1066, s(66, 33));
    const r = b.sample(1033)!;
    expect(r.x).toBeCloseTo(33);
    expect(r.y).toBeCloseTo(16.5);
  });

  it('holds the last state when render time is ahead', () => {
    const b = new SnapshotBuffer();
    b.push(1000, s(10));
    b.push(1066, s(20));
    expect(b.sample(5000)!.x).toBe(20);
    expect(b.sample(0)!.x).toBe(10);
  });

  it('snaps on a level change and on teleports', () => {
    const b = new SnapshotBuffer();
    b.push(0, s(400, 0, 0));
    b.push(100, s(20, 0, 1));
    expect(b.sample(50)).toEqual(s(20, 0, 1));
    const c = new SnapshotBuffer();
    c.push(0, s(0));
    c.push(100, s(500));
    expect(c.sample(10)!.x).toBe(500);
  });

  it('picks the right pair from many snapshots and drops old ones', () => {
    const b = new SnapshotBuffer();
    for (let i = 0; i < 10; i++) b.push(i * 100, s(i * 10));
    expect(b.sample(450)!.x).toBeCloseTo(45);
    expect(b.size).toBeLessThan(10);
    expect(b.sample(860)!.x).toBeCloseTo(86);
  });

  it('ignores out-of-order snapshots', () => {
    const b = new SnapshotBuffer();
    b.push(100, s(10));
    b.push(50, s(99));
    expect(b.size).toBe(1);
  });
});
