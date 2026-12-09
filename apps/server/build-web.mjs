// Builds the web app's vendor bundle (marked, DOMPurify, highlight.js) into public/_artc/vendor.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
await build({
  entryPoints: [join(here, 'web/preview-kit.js')],
  outfile: join(here, 'public/_artc/vendor/preview-kit.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome110', 'firefox115', 'safari16'],
  minify: true,
  legalComments: 'eof',
  logLevel: 'warning',
});
console.log('Built public/_artc/vendor/preview-kit.js');
