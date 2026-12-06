// Copies the prerendered /404 route to /404.html so nginx' `error_page 404 /404.html` finds a real page.
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const browserDir = join('dist', 'pouget-designs', 'browser');
const source = join(browserDir, '404', 'index.html');
const target = join(browserDir, '404.html');

if (!existsSync(source)) {
  console.error(`[postbuild] ${source} fehlt – wurde die Route "404" prerendered?`);
  process.exit(1);
}
copyFileSync(source, target);
console.log(`[postbuild] ${target} erstellt`);
