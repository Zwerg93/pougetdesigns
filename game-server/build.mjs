// Bundles src/main.ts + game/shared + ws into ONE self-contained file: dist/server.mjs.
// The result runs in a bare node:24-alpine container without node_modules.
import { build } from 'esbuild';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const outfile = fileURLToPath(new URL('./dist/server.mjs', import.meta.url));

await build({
  entryPoints: [fileURLToPath(new URL('./src/main.ts', import.meta.url))],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false,
  sourcemap: false,
  legalComments: 'none',
  tsconfig: fileURLToPath(new URL('./tsconfig.json', import.meta.url)),
  alias: {
    '@game/shared': fileURLToPath(new URL('../game/shared/index.ts', import.meta.url)),
  },
  // Optional native ws add-ons: ws loads them inside try/catch and falls back to pure JS.
  external: ['bufferutil', 'utf-8-validate'],
  // ws is CommonJS and calls require() for Node built-ins; give the ESM bundle a real require.
  banner: {
    js: "import { createRequire as __catcrimeCreateRequire } from 'node:module';\nconst require = __catcrimeCreateRequire(import.meta.url);",
  },
  define: {
    __SERVER_VERSION__: JSON.stringify(pkg.version),
  },
  logLevel: 'info',
});

console.log(`dist/server.mjs: ${(statSync(outfile).size / 1024).toFixed(1)} KiB`);
