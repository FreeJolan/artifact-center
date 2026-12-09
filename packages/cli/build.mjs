// Bundles the CLI into one dependency-free ES module for the agent skill.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const version =
  process.env.ARTIFACT_CENTER_VERSION || JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const outfile = process.argv[2] || join(root, 'dist/skill/artifact-center/scripts/artifact-center.mjs');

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
console.log(`Built ${outfile} (${version})`);
