// Builds the web app's vendor bundles into public/_artc/vendor: the preview kit (marked, DOMPurify, highlight.js) and
// the comment editor (ProseMirror and markdown-it).
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
await build({
  entryPoints: [join(here, 'web/preview-kit.js'), join(here, 'web/comment-kit.js')],
  outdir: join(here, 'public/_artc/vendor'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome110', 'firefox115', 'safari16'],
  minify: true,
  legalComments: 'eof',
  logLevel: 'warning',
});
console.log('Built public/_artc/vendor/preview-kit.js and comment-kit.js');
