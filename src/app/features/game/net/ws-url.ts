export interface LocationLike {
  protocol: string;
  host: string;
  hostname: string;
  port: string;
}

/** Local Angular dev server port; the game server then runs separately on 8090. */
const DEV_PORTS = new Set(['4200', '4000']);

/** WebSocket URL of the game server for the current page location. */
export function gameServerUrl(loc: LocationLike): string {
  const isLocal = loc.hostname === 'localhost' || loc.hostname === '127.0.0.1';
  if (isLocal && DEV_PORTS.has(loc.port)) return `ws://${loc.hostname}:8090/game-ws`;
  const scheme = loc.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${loc.host}/game-ws`;
}

/** Room codes: 4 chars, upper case, from the protocol alphabet. */
export function normalizeRoomCode(input: string, alphabet: string): string {
  return input
    .toUpperCase()
    .split('')
    .filter((c) => alphabet.includes(c))
    .join('')
    .slice(0, 4);
}
