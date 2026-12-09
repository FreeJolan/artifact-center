// Builds the self-contained Node.js server for Docker and other long-running hosts into dist/node:
//   index.mjs   the server (platform and content gateway on one port)
//   public/     the web app and entry script
//   skill/      the agent skill served by /skill and /.well-known
//   migrations/ database migrations, applied at startup
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist/node');

execFileSync('pnpm', ['-r', 'build'], { cwd: root, stdio: 'inherit' });
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, 'apps/server/src/node.ts')],
  outfile: join(out, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  external: ['pg-native'],
  legalComments: 'none',
  logLevel: 'warning',
});
cpSync(join(root, 'apps/server/public'), join(out, 'public'), { recursive: true });
cpSync(join(root, 'dist/skill'), join(out, 'skill'), { recursive: true });
cpSync(join(root, 'packages/db/migrations'), join(out, 'migrations'), { recursive: true });
console.log('Built dist/node');
