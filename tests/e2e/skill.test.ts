// End-to-end: the server serves the skill, and the install script installs it the way users run it (curl | sh).
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type ServerType, serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../../apps/server/src/testing';

const run = promisify(execFile);
const repo = join(__dirname, '../..');
let h: Harness;
let server: ServerType;
let work: string;
let base: string;

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

async function install(home: string, env: Record<string, string> = {}) {
  const { stdout } = await run('sh', ['-c', `curl -fsSL ${base}/skill/install.sh | sh`], {
    env: { PATH: process.env.PATH ?? '', HOME: home, ...env },
  });
  return stdout;
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'artifact-center-skill-'));
  const root = join(work, 'skill-root');
  await mkdir(join(root, 'artifact-center/scripts'), { recursive: true });
  execFileSync(
    'node',
    [join(repo, 'packages/cli/build.mjs'), join(root, 'artifact-center/scripts/artifact-center.mjs')],
    {
      env: { ...process.env, ARTIFACT_CENTER_VERSION: '0.1.0' },
    },
  );
  await copyFile(join(repo, 'skills/artifact-center/SKILL.md'), join(root, 'artifact-center/SKILL.md'));
  await copyFile(join(repo, 'skills/install.sh'), join(root, 'install.sh'));
  const port = await freePort();
  base = `http://localhost:${port}`;
  h = await createHarness({ APP_URL: base, FILES_DOMAIN: `localhost:${port}` }, { skillRoot: root });
  server = serve({ fetch: h.app.fetch, port, hostname: '127.0.0.1' });
}, 60_000);

afterAll(async () => {
  server?.close();
  await h?.close();
  if (work) await rm(work, { recursive: true, force: true });
});

describe('skill distribution', () => {
  it('serves an install script for this server and a discovery index whose digest matches the archive', async () => {
    const script = await (await fetch(`${base}/skill/install.sh`)).text();
    expect(script).toContain(`SERVER="${base}"`);
    expect(script).not.toContain('__APP_URL__');
    const index = (await (await fetch(`${base}/.well-known/agent-skills/index.json`)).json()) as any;
    expect(index.skills[0]).toMatchObject({
      name: 'artifact-center',
      type: 'archive',
      url: '/skill/artifact-center.tar.gz',
    });
    expect(index.skills[0].description).toMatch(/^Publish a built static site/);
    // Agent Skills descriptions are at most 1024 characters; the short name is described.
    expect(index.skills[0].description.length).toBeLessThanOrEqual(1024);
    expect(index.skills[0].description).toContain('"center" here means Artifact Center');
    // The front matter value is unquoted YAML: a ": " or a leading quote or bracket would make agents fail to load it.
    expect(index.skills[0].description).not.toMatch(/: |^['"[{]/);
    const archive = Buffer.from(await (await fetch(`${base}/skill/artifact-center.tar.gz`)).arrayBuffer());
    expect(index.skills[0].digest).toBe(`sha256:${createHash('sha256').update(archive).digest('hex')}`);
    const archivePath = join(work, 'a.tar.gz');
    await (await import('node:fs/promises')).writeFile(archivePath, archive);
    const listing = execFileSync('tar', ['-tzvf', archivePath]).toString();
    expect(listing).toMatch(/rwxr-xr-x.*scripts\/artifact-center\.mjs/);
    expect(listing).toContain('scripts/server.json');
    expect(listing).toContain('SKILL.md');
  });

  it('answers conditional requests with 304', async () => {
    const first = await fetch(`${base}/skill/artifact-center.tar.gz`);
    const etag = first.headers.get('etag')!;
    expect((await fetch(`${base}/skill/artifact-center.tar.gz`, { headers: { 'if-none-match': etag } })).status).toBe(
      304,
    );
  });

  it('installs into ~/.agents/skills, links agents that are installed, and configures the server', async () => {
    const home = join(work, 'home1');
    await mkdir(join(home, '.claude'), { recursive: true });
    const output = await install(home);
    expect(output).toContain('Installed:');
    const dest = join(home, '.agents/skills/artifact-center');
    expect((await lstat(join(home, '.claude/skills/artifact-center'))).isSymbolicLink()).toBe(true);
    expect(await readlink(join(home, '.claude/skills/artifact-center'))).toBe(dest);
    await expect(lstat(join(home, '.config/opencode/skills/artifact-center'))).rejects.toThrow();
    const { stdout } = await run('node', [join(dest, 'scripts/artifact-center.mjs'), 'whoami'], {
      env: { PATH: process.env.PATH ?? '', HOME: home },
    });
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, server: base, signedIn: false, cliVersion: '0.1.0' });

    const again = await install(home);
    expect(again).toContain('Claude Code already reads it');
  });

  it('leaves a symlinked installation alone and supports a custom directory', async () => {
    const home = join(work, 'home2');
    const checkout = join(work, 'checkout');
    await mkdir(join(home, '.agents/skills'), { recursive: true });
    await mkdir(checkout, { recursive: true });
    await symlink(checkout, join(home, '.agents/skills/artifact-center'));
    expect(await install(home)).toContain('is a symbolic link');
    expect(await readlink(join(home, '.agents/skills/artifact-center'))).toBe(checkout);

    const custom = join(work, 'custom-skills');
    await install(home, { ARTIFACT_CENTER_SKILLS_DIR: custom });
    expect(await readFile(join(custom, 'artifact-center/SKILL.md'), 'utf8')).toContain('name: artifact-center');
  });

  it('reports a missing skill build instead of serving nothing', async () => {
    const bare = await createHarness({}, { skillRoot: null });
    try {
      const res = await bare.fetch(`${bare.appUrl}/skill/install.sh`);
      expect(res.status).toBe(503);
      expect(((await res.json()) as any).error.code).toBe('SKILL_UNAVAILABLE');
    } finally {
      await bare.close();
    }
  });
});
