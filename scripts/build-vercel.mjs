// Builds the Vercel deployment with the Build Output API (https://vercel.com/docs/build-output-api):
//   .vercel/output/static            the web app and entry script (served by the CDN on every host)
//   .vercel/output/functions/index.func   one Node.js function for the platform and the content gateway
//   .vercel/output/config.json       routes and the hourly cleanup cron
// Runs database migrations first when MIGRATE=1 (the deploy workflow), or on Vercel's own build machines.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.vercel/output');
const fn = join(out, 'functions/index.func');

const run = (command, args, env = {}) =>
  execFileSync(command, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });

run('pnpm', ['-r', 'build']);
if (process.env.MIGRATE === '1' || process.env.VERCEL === '1')
  run('pnpm', ['--filter', '@artifact-center/db', 'migrate']);

rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });

await build({
  entryPoints: [join(root, 'apps/server/src/vercel.ts')],
  outfile: join(fn, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Some dependencies still call require(); give the ES module bundle one.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  // Optional native bindings that pg tries to load; the pure JavaScript client is used.
  external: ['pg-native'],
  define: { 'process.env.ARTIFACT_CENTER_VERSION': JSON.stringify(process.env.ARTIFACT_CENTER_VERSION ?? '') },
  legalComments: 'none',
  logLevel: 'warning',
});
cpSync(join(root, 'dist/skill'), join(fn, 'skill'), { recursive: true });
writeFileSync(
  join(fn, '.vc-config.json'),
  `${JSON.stringify(
    {
      runtime: 'nodejs22.x',
      handler: 'index.mjs',
      launcherType: 'Nodejs',
      shouldAddHelpers: false,
      supportsResponseStreaming: true,
      maxDuration: 300,
    },
    null,
    2,
  )}\n`,
);

cpSync(join(root, 'apps/server/public'), join(out, 'static'), { recursive: true });
writeFileSync(
  join(out, 'config.json'),
  `${JSON.stringify(
    {
      version: 3,
      routes: [
        { src: '/_artc/(.*)', headers: { 'Cache-Control': 'public, max-age=0, must-revalidate' }, continue: true },
        { handle: 'filesystem' },
        { src: '/(.*)', dest: '/index' },
      ],
      crons: [{ path: '/api/cron/hourly', schedule: '17 * * * *' }],
    },
    null,
    2,
  )}\n`,
);
console.log('Built .vercel/output');
