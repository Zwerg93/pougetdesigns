import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEMES, loadConfig, resolveThemes } from '../src/config';
import { LevelCache } from '../src/levels';
import { normalizeRoomCode, parseClientMsg, sanitizeCharacter, sanitizeDifficulty, sanitizeName } from '../src/validate';
import { fakeCore } from './helpers';

describe('validate', () => {
  it('parses valid messages and rejects malformed ones', () => {
    expect(parseClientMsg('{"t":"ping","ts":1}')).toEqual({ t: 'ping', ts: 1 });
    expect(parseClientMsg('[]')).toBeNull();
    expect(parseClientMsg('null')).toBeNull();
    expect(parseClientMsg('{"t":"state","level":-1,"x":0,"y":0,"facing":"left","anim":"idle-left"}')).toBeNull();
    expect(parseClientMsg('{"t":"state","level":0.5,"x":0,"y":0,"facing":"left","anim":"idle-left"}')).toBeNull();
    expect(parseClientMsg('{"t":"state","level":0,"x":1e400,"y":0,"facing":"left","anim":"idle-left"}')).toBeNull();
    expect(parseClientMsg('{"t":"state","level":0,"x":0,"y":0,"facing":"up","anim":"idle-left"}')).toBeNull();
    expect(parseClientMsg('{"t":"collect","level":0,"coinId":""}')).toBeNull();
    expect(parseClientMsg('{"t":"hello","v":1,"name":"x","character":"cat1","room":5}')).toBeNull();
  });

  it('sanitises names, characters and room codes', () => {
    expect(sanitizeName('\u0007​  ')).toBe('Katze');
    expect(sanitizeName('Miau\nMiau')).toBe('Miau Miau');
    expect(sanitizeName('a  b\tc')).toBe('a b c');
    expect(sanitizeName(42)).toBe('Katze');
    expect(sanitizeName('😺'.repeat(20))).toBe('😺'.repeat(16));
    expect(sanitizeCharacter('cat-2')).toBe('cat-2');
    expect(sanitizeCharacter('Cat2')).toBe('cat1');
    expect(sanitizeDifficulty('hard')).toBe('hard');
    expect(sanitizeDifficulty('HARD')).toBe('normal');
    expect(sanitizeDifficulty(undefined)).toBe('normal');
    expect(normalizeRoomCode(' ab2c ')).toBe('AB2C');
    expect(normalizeRoomCode('AB0C')).toBeNull(); // 0 not in alphabet
    expect(normalizeRoomCode('ABCDE')).toBeNull();
  });
});

describe('LevelCache', () => {
  it('caches and evicts least recently used levels', () => {
    const core = fakeCore();
    const cache = new LevelCache(core, 'S', DEFAULT_THEMES, 3, 'hard');
    cache.get(0); cache.get(1); cache.get(2);
    cache.get(0); // 0 is now most recent
    cache.get(3); // evicts 1
    expect(cache.size).toBe(3);
    expect(core.generated).toBe(4);
    cache.get(0);
    expect(core.generated).toBe(4);
    cache.get(1);
    expect(core.generated).toBe(5);
    expect(core.calls.every((c) => c.difficulty === 'hard')).toBe(true);
  });
});

describe('config', () => {
  it('uses defaults', () => {
    const c = loadConfig({ GAME_MANIFEST: '/does/not/exist.json' });
    expect(c).toMatchObject({ host: '127.0.0.1', port: 8090, themeSource: 'default' });
    expect(c.themeIds).toEqual(['meadow', 'cave', 'snow', 'night']);
    expect(c.allowedOrigins).toContain('https://pougetdesigns.com');
  });

  it('reads themes from env or manifest', () => {
    expect(resolveThemes({ GAME_THEMES: 'a, b ,c' }, '/').themeIds).toEqual(['a', 'b', 'c']);
    const dir = mkdtempSync(join(tmpdir(), 'catcrime-'));
    const path = join(dir, 'manifest.json');
    writeFileSync(path, JSON.stringify({ version: 1, themes: [{ id: 'snow' }, { id: 'cave' }] }));
    expect(resolveThemes({ GAME_MANIFEST: path }, '/')).toMatchObject({ themeIds: ['snow', 'cave'] });
  });

  it('parses env values', () => {
    const c = loadConfig({ HOST: '0.0.0.0', PORT: '9000', ALLOWED_ORIGINS: 'https://a.example, *', GAME_THEMES: 'x' });
    expect(c).toMatchObject({ host: '0.0.0.0', port: 9000, allowedOrigins: ['https://a.example', '*'], themeIds: ['x'] });
    expect(loadConfig({ PORT: 'abc', GAME_THEMES: 'x' }).port).toBe(8090);
  });
});
