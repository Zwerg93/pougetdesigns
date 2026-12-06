import { loadConfig } from './config';
import { stdoutLogger as log } from './log';
import { realCore } from './real-core';
import { createGameServer, SERVER_VERSION } from './server';

const config = loadConfig();
const server = createGameServer({ config, core: realCore, log });

const port = await server.listen().catch((err: unknown) => {
  log('error', 'listen failed', { error: String(err) });
  process.exit(1);
});
log('info', 'catcrime game server listening', {
  host: config.host,
  port,
  version: SERVER_VERSION,
  themes: config.themeIds,
  themeSource: config.themeSource,
  allowedOrigins: config.allowedOrigins,
});

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log('info', 'shutting down', { signal, ...server.stats() });
  const hardExit = setTimeout(() => process.exit(0), 5000);
  hardExit.unref();
  await server.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  log('error', 'uncaught exception', { error: String(err), stack: err.stack });
});
