// Bundles the CLI into one dependency-free ES module.
//   node build.mjs             builds the whole skill into dist/skill (served by the server)
//   node build.mjs <outfile>   builds only the CLI file (used by tests)
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const version =
  process.env.ARTIFACT_CENTER_VERSION || JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const skillRoot = join(root, 'dist/skill');
const outfile = process.argv[2] || join(skillRoot, 'artifact-center/scripts/artifact-center.mjs');

await build({
  entryPoints: [join(here, 'src/main.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  banner: { js: '#!/usr/bin/env node\n// Artifact Center CLI. Generated from packages/cli; do not edit.' },
  define: { __CLI_VERSION__: JSON.stringify(version) },
  legalComments: 'none',
  logLevel: 'warning',
});

if (!process.argv[2]) {
  mkdirSync(join(skillRoot, 'artifact-center'), { recursive: true });
  copyFileSync(join(root, 'skills/artifact-center/SKILL.md'), join(skillRoot, 'artifact-center/SKILL.md'));
  copyFileSync(join(root, 'skills/install.sh'), join(skillRoot, 'install.sh'));
}
console.log(`Built ${process.argv[2] ? outfile : skillRoot} (${version})`);
