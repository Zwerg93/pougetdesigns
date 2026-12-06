import { ProgressStore, type KeyValueStore } from './storage';

class MemoryStore implements KeyValueStore {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe('ProgressStore', () => {
  it('keeps the best level and coin count per seed', () => {
    const p = new ProgressStore(new MemoryStore());
    expect(p.get('MIAU-1')).toBeNull();
    p.record('MIAU-1', 'normal', 2, 5);
    p.record('MIAU-1', 'normal', 1, 9);
    expect(p.get('MIAU-1', 'normal')).toMatchObject({ maxLevel: 2, coins: 9 });
    expect(p.get('OTHER', 'normal')).toBeNull();
  });

  it('stores each difficulty separately', () => {
    const p = new ProgressStore(new MemoryStore());
    p.record('MIAU-1', 'hard', 1, 2);
    expect(p.get('MIAU-1', 'hard')).toMatchObject({ maxLevel: 1, coins: 2 });
    expect(p.get('MIAU-1', 'easy')).toBeNull();
  });

  it('survives broken JSON and missing storage', () => {
    const store = new MemoryStore();
    store.setItem('catcrime.progress', '{nope');
    expect(new ProgressStore(store).get('X')).toBeNull();
    const none = new ProgressStore(null);
    expect(none.record('X', 'normal', 1, 1)).toMatchObject({ maxLevel: 1, coins: 1 });
  });

  it('limits the number of stored seeds', () => {
    const store = new MemoryStore();
    const p = new ProgressStore(store);
    for (let i = 0; i < 60; i++) p.record(`S${i}`, 'normal', i, 0, i + 1);
    const all = JSON.parse(store.getItem('catcrime.progress')!);
    expect(Object.keys(all).length).toBe(50);
    expect(all['normal:S0']).toBeUndefined();
    expect(all['normal:S59']).toBeDefined();
  });
});
