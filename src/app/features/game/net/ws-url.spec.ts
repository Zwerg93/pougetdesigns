import { gameServerUrl, normalizeRoomCode } from './ws-url';

describe('gameServerUrl', () => {
  it('uses wss on https', () => {
    expect(gameServerUrl({ protocol: 'https:', host: 'pougetdesigns.com', hostname: 'pougetdesigns.com', port: '' })).toBe(
      'wss://pougetdesigns.com/game-ws',
    );
  });
  it('uses ws on http', () => {
    expect(gameServerUrl({ protocol: 'http:', host: 'example.test:8080', hostname: 'example.test', port: '8080' })).toBe(
      'ws://example.test:8080/game-ws',
    );
  });
  it('talks to the local game server from the dev server', () => {
    expect(gameServerUrl({ protocol: 'http:', host: 'localhost:4200', hostname: 'localhost', port: '4200' })).toBe(
      'ws://localhost:8090/game-ws',
    );
  });
});

describe('normalizeRoomCode', () => {
  it('upper-cases and removes invalid characters', () => {
    expect(normalizeRoomCode(' ab-c0d9x', 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789')).toBe('ABCD');
    expect(normalizeRoomCode('a1i9', 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789')).toBe('A9');
  });
});
