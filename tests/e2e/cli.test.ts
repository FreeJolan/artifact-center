// End-to-end: the bundled CLI, run as a separate process, against the real server listening on a local port.
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type ServerType, serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveDevice, createHarness, type Harness, signIn } from '../../apps/server/src/testing';

const run = promisify(execFile);
let h: Harness;
let server: ServerType;
let work: string;
let cli: string;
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

async function ac(args: string[], env: Record<string, string> = {}): Promise<any> {
  try {
    const { stdout } = await run('node', [cli, ...args], {
      cwd: work,
      env: { ...process.env, ARTIFACT_CENTER_SERVER: base, ARTIFACT_CENTER_HOME: join(work, 'home'), ...env },
    });
    return JSON.parse(stdout);
  } catch (error) {
    const stdout = (error as { stdout?: string }).stdout;
    if (stdout) return JSON.parse(stdout);
    throw error;
  }
}

beforeAll(async () => {
  const port = await freePort();
  base = `http://localhost:${port}`;
  h = await createHarness({ APP_URL: base, FILES_DOMAIN: `localhost:${port}` });
  server = serve({ fetch: h.app.fetch, port, hostname: '127.0.0.1' });
  work = await mkdtemp(join(tmpdir(), 'artifact-center-cli-'));
  cli = join(work, 'artifact-center.mjs');
  execFileSync('node', [join(__dirname, '../../packages/cli/build.mjs'), cli], {
    env: { ...process.env, ARTIFACT_CENTER_VERSION: '0.1.0' },
  });
  await mkdir(join(work, 'site/assets'), { recursive: true });
  await writeFile(join(work, 'site/index.html'), '<!doctype html><title>Weekly report</title><p>Hello</p>');
  await writeFile(join(work, 'site/assets/app.js'), 'console.log("hi")');
  await writeFile(join(work, 'notes.md'), '# Notes\n');
}, 60_000);

afterAll(async () => {
  server?.close();
  await h?.close();
  if (work) await rm(work, { recursive: true, force: true });
});

describe('CLI', () => {
  let link: string;

  it('starts a browser sign-in when publishing for the first time, then publishes after confirmation', async () => {
    const first = await ac(['deploy', 'site']);
    expect(first.ok).toBe(false);
    expect(first.error.code).toBe('LOGIN_REQUIRED');
    expect(first.error.details.url).toMatch(new RegExp(`^${base}/device\\?user_code=`));
    expect(first.error.message).toContain(first.error.details.url);

    const pending = await ac(['login', '--complete', '--wait', '0']);
    expect(pending.error.code).toBe('LOGIN_PENDING');

    const web = await signIn(h, 'dev@team.example');
    await approveDevice(h, web, first.error.details.userCode);
    const done = await ac(['login', '--complete']);
    expect(done).toMatchObject({ ok: true, status: 'signed-in', user: { email: 'dev@team.example' } });

    const published = await ac(['deploy', 'site']);
    expect(published).toMatchObject({
      ok: true,
      version: 1,
      title: 'Weekly report',
      visibility: 'private',
      unchanged: false,
    });
    link = published.viewUrl;
  }, 60_000);

  it('updates the same link, keeps the title and reports unchanged content', async () => {
    const same = await ac(['deploy', 'site', '--update', link]);
    expect(same).toMatchObject({ ok: true, unchanged: true, version: 1 });
    await writeFile(join(work, 'site/index.html'), '<!doctype html><title>Renamed</title><p>Hello again</p>');
    const next = await ac(['deploy', 'site', '--update', link]);
    expect(next).toMatchObject({ ok: true, version: 2, title: 'Weekly report', uploaded: { files: 1 } });
  });

  it('detects history routers and publishes single files', async () => {
    await mkdir(join(work, 'spa'), { recursive: true });
    await writeFile(join(work, 'spa/index.html'), '<title>App</title>');
    await writeFile(join(work, 'spa/main.js'), 'const router = createRouter({ history: createWebHistory() })');
    const spa = await ac(['deploy', 'spa']);
    expect(spa.routing).toBe('spa');
    expect(spa.warnings.map((w: any) => w.code)).toContain('SPA_ROUTING');
    const file = await ac(['deploy', 'notes.md', '--title', 'Meeting notes']);
    expect(file).toMatchObject({ ok: true, kind: 'file', title: 'Meeting notes' });
  });

  it('refuses credentials unless explicitly allowed', async () => {
    await mkdir(join(work, 'leaky'), { recursive: true });
    await writeFile(join(work, 'leaky/index.html'), 'token: AKIAABCDEFGHIJKLMNOP');
    const blocked = await ac(['deploy', 'leaky']);
    expect(blocked.error).toMatchObject({ code: 'SECRET_DETECTED', details: { path: 'index.html' } });
    await writeFile(join(work, 'leaky/.env'), 'A=1');
    expect((await ac(['deploy', 'leaky', '--allow-secrets'])).ok).toBe(true);
  });

  it('lists and revokes temporary links made in the web app', async () => {
    const web = await signIn(h, 'dev@team.example');
    const id = link.split('/v/')[1];
    const created = await h.fetch(`${base}/api/v1/artifacts/${id}/links`, {
      method: 'POST',
      headers: { cookie: web, origin: base, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: JSON.stringify({ expiresIn: '1d', label: 'review' }),
    });
    const linkId = ((await created.json()) as any).link.id as string;
    const listed = await ac(['links', link]);
    expect(listed.links).toEqual([expect.objectContaining({ id: linkId, label: 'review', status: 'active' })]);
    expect((await ac(['links', link, '--revoke', linkId])).revoked).toBe(linkId);
    expect((await ac(['links', link])).links[0].status).toBe('revoked');
  });

  it('publishes to a team and lists its space', async () => {
    const web = await signIn(h, 'dev@team.example');
    const headers = { cookie: web, origin: base, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    await h.fetch(`${base}/api/v1/teams`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ slug: 'cli-team', name: 'CLI team' }),
    });
    expect((await ac(['teams'])).teams).toEqual([expect.objectContaining({ slug: 'cli-team', role: 'admin' })]);
    const published = await ac(['deploy', 'site', '--team', 'cli-team', '--title', 'Team page']);
    expect(published.ok).toBe(true);
    const listed = await ac(['list', '--team', 'cli-team']);
    expect(listed.artifacts.map((a: any) => a.title)).toEqual(['Team page']);
    expect((await ac(['list'])).artifacts.map((a: any) => a.title)).not.toContain('Team page');
    expect((await ac(['deploy', 'site', '--team', 'no-such-team'])).error.code).toBe('TEAM_NOT_FOUND');
  });

  it('lists comment threads and answers them as an agent', async () => {
    const web = await signIn(h, 'dev@team.example');
    const id = link.split('/v/')[1];
    await h.fetch(`${base}/api/v1/artifacts/${id}/comments`, {
      method: 'POST',
      headers: { cookie: web, origin: base, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'Please add a chart', anchor: { exact: 'Hello', prefix: '', suffix: '' } }),
    });
    const open = await ac(['comments', link]);
    const thread = open.artifacts[0].threads[0];
    expect(thread).toMatchObject({ body: 'Please add a chart', anchor: { exact: 'Hello' } });
    const answered = await ac(['reply', thread.id, '--text', 'Added one.'], { CLAUDECODE: '1' });
    expect(answered.ok).toBe(true);
    const after = (await ac(['comments'])).artifacts.find((a: any) => a.artifactId === id).threads[0];
    expect(after.replies).toEqual([
      expect.objectContaining({ body: 'Added one.', via: 'agent', agentName: 'Claude Code' }),
    ]);
    expect((await ac(['reply', thread.id])).error.code).toBe('INVALID_ARGUMENT');
  });

  it('downloads the images of comments for the agent to look at', async () => {
    const web = await signIn(h, 'dev@team.example');
    const id = link.split('/v/')[1];
    const headers = { cookie: web, origin: base, 'sec-fetch-site': 'same-origin' };
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);
    const uploaded = (await (
      await h.fetch(`${base}/api/v1/artifacts/${id}/comment-images`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'image/png' },
        body: png,
      })
    ).json()) as any;
    await h.fetch(`${base}/api/v1/artifacts/${id}/comments`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ body: `It breaks here: ![screenshot](${uploaded.url})` }),
    });
    const thread = (await ac(['comments', link])).artifacts[0].threads.find((t: any) => t.body.includes('breaks'));
    expect(thread.body).toBe(`It breaks here: ![screenshot](${base}${uploaded.url})`);
    expect(thread.images).toEqual([{ url: `${base}${uploaded.url}`, file: expect.stringMatching(/\.png$/) }]);
    expect(await readFile(thread.images[0].file)).toEqual(png);
    expect((await stat(thread.images[0].file)).mode & 0o777).toBe(0o600);
  });

  it('sets how the viewer opens an artifact: bars hidden, heading navigation', async () => {
    const hidden = await ac(['header', link, '--off']);
    expect(hidden).toMatchObject({ ok: true, collapseHeader: true });
    expect((await ac(['info', link])).artifact.collapseHeader).toBe(true);
    expect((await ac(['header', link, '--on'])).collapseHeader).toBe(false);
    expect((await ac(['toc', link, '--off'])).toc).toBe(false);
    expect((await ac(['info', link])).artifact.toc).toBe(false);
    expect((await ac(['toc', link, '--on'])).toc).toBe(true);
    expect((await ac(['toc', link])).error.code).toBe('INVALID_ARGUMENT');
    expect((await ac(['header', link, '--on', '--off'])).error.code).toBe('INVALID_ARGUMENT');
  });

  it('describes and tags artifacts, filters by them, and shows views', async () => {
    const tagged = await ac(['deploy', 'notes.md', '--description', 'Notes from Monday', '--tags', 'meeting, Q3']);
    expect(tagged).toMatchObject({ ok: true, description: 'Notes from Monday', tags: ['meeting', 'q3'] });
    const edited = await ac(['edit', tagged.viewUrl, '--tags', 'meeting,weekly', '--description', 'Weekly notes']);
    expect(edited.artifact).toMatchObject({ description: 'Weekly notes', tags: ['meeting', 'weekly'] });
    expect((await ac(['list', '--tag', 'weekly'])).artifacts.map((a: any) => a.id)).toEqual([tagged.artifactId]);
    expect((await ac(['list', '--search', 'weekly notes'])).artifacts.map((a: any) => a.id)).toEqual([
      tagged.artifactId,
    ]);
    expect((await ac(['edit', tagged.viewUrl])).error.code).toBe('INVALID_ARGUMENT');
    const seen = await ac(['views', tagged.viewUrl]);
    expect(seen).toMatchObject({ ok: true, days: 30, views: 0 });
  });

  it('lists tags in use, tags artifacts, filters by several tags or none, and renames a tag', async () => {
    await mkdir(join(work, 'roadmap'), { recursive: true });
    await writeFile(join(work, 'roadmap/index.html'), '<!doctype html><title>Roadmap 2027</title><p>Plan</p>');
    const plan = await ac(['deploy', 'roadmap', '--tags', 'planning,meeting']);
    const listed = await ac(['tags']);
    expect(listed.tags.map((entry: any) => entry.tag)).toEqual(expect.arrayContaining(['planning', 'meeting']));
    expect(listed.tags.find((entry: any) => entry.tag === 'meeting')).toMatchObject({ count: 2 });
    expect(listed.untagged.count).toBeGreaterThan(0);

    // The same title again in the same week, and a tag one letter off one in use: both are pointed out.
    const again = await ac(['deploy', 'roadmap', '--tags', 'planing']);
    expect(again.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'SIMILAR_TITLE', viewUrl: plan.viewUrl }),
        expect.objectContaining({ code: 'TAG_SIMILAR', tag: 'planing', existing: 'planning' }),
      ]),
    );
    expect(await ac(['tag', again.viewUrl, '--add', 'planning', '--remove', 'planing'])).toMatchObject({
      ok: true,
      tags: ['planning'],
    });
    const both = await ac(['list', '--tag', 'planning', '--tag', 'meeting']);
    expect(both.artifacts.map((a: any) => a.id)).toEqual([plan.artifactId]);
    const untagged = await ac(['list', '--untagged']);
    expect(untagged.artifacts.length).toBeGreaterThan(0);
    expect(untagged.artifacts.every((a: any) => a.tags.length === 0)).toBe(true);
    expect((await ac(['list', '--tag', 'x', '--untagged'])).error.code).toBe('INVALID_ARGUMENT');
    expect((await ac(['tag', again.viewUrl])).error.code).toBe('INVALID_ARGUMENT');

    // The team space also uses the tag: renaming in the personal space says so.
    const teamPage = await ac(['deploy', 'roadmap', '--team', 'cli-team', '--tags', 'planning']);
    expect(teamPage.ok).toBe(true);
    const renamed = await ac(['tags', '--rename', 'planning', '--to', 'roadmap']);
    expect(renamed).toMatchObject({ ok: true, from: 'planning', to: 'roadmap', renamed: 2, merge: false });
    expect(renamed.elsewhere).toEqual([{ team: 'cli-team', count: 1 }]);
    expect(renamed.note).toContain('team cli-team');
    expect(await ac(['tags', '--rename', 'planning', '--to', 'roadmap', '--team', 'cli-team'])).toMatchObject({
      renamed: 1,
    });
    expect((await ac(['list', '--tag', 'roadmap'])).artifacts).toHaveLength(2);
    expect((await ac(['tags', '--rename', 'planning', '--to', 'x'])).error.code).toBe('TAG_NOT_FOUND');
    const after = await ac(['tags', '--rename', 'roadmap', '--to', 'plans', '--team', 'cli-team']);
    expect(after.elsewhere).toEqual([{ team: null, count: 2 }]);
    await ac(['tags', '--rename', 'plans', '--to', 'roadmap', '--team', 'cli-team']);
    expect((await ac(['tags', '--rename', 'roadmap'])).error.code).toBe('INVALID_ARGUMENT');
  });

  it('publishes a version in another language at the same link', async () => {
    const main = await ac(['deploy', 'notes.md', '--lang', 'en', '--title', 'Notes']);
    expect(main).toMatchObject({ ok: true, version: 1 });
    const zh = await ac(['deploy', 'notes.md', '--update', main.viewUrl, '--lang', 'zh-Hant', '--title', '筆記']);
    expect(zh).toMatchObject({ ok: true, lang: 'zh-hant', title: '筆記', unchanged: false });
    expect(zh.viewUrl).toContain('?lang=zh-hant');
    const info = await ac(['info', main.viewUrl]);
    expect(info.artifact.languages).toEqual([expect.objectContaining({ lang: 'zh-hant', latestVersion: 2 })]);
    expect((await ac(['deploy', 'notes.md', '--update', main.viewUrl, '--lang', 'klingon'])).error.code).toBe(
      'INVALID_LANG',
    );
  });

  it('lists, inspects, deletes, restores and purges', async () => {
    const listed = await ac(['list']);
    expect(listed.artifacts.length).toBeGreaterThanOrEqual(3);
    const info = await ac(['info', link]);
    expect(info.artifact.versions.map((v: any) => v.number)).toEqual([2, 1]);
    expect((await ac(['remove', link])).deleted).toBe(true);
    expect((await ac(['list', '--all'])).artifacts.some((a: any) => a.deletedAt)).toBe(true);
    expect((await ac(['restore', link])).ok).toBe(true);
    expect((await ac(['remove', link, '--purge'])).purged).toBe(true);
  });

  it('does not sign in again by itself after logout', async () => {
    expect((await ac(['logout'])).status).toBe('signed-out');
    const denied = await ac(['deploy', 'site']);
    expect(denied.error.code).toBe('LOGGED_OUT');
    expect((await ac(['whoami'])).signedIn).toBe(false);
  });

  it('publishes with an access token in CI and rejects an empty one', async () => {
    const web = await signIn(h, 'dev@team.example');
    const created = await h.fetch(`${base}/api/v1/tokens`, {
      method: 'POST',
      headers: { cookie: web, origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ci', expiresInDays: 30 }),
    });
    const key = ((await created.json()) as any).token.key as string;
    const result = await ac(['deploy', 'site'], {
      ARTIFACT_CENTER_TOKEN: key,
      ARTIFACT_CENTER_HOME: join(work, 'ci-home'),
    });
    expect(result.ok).toBe(true);
    const empty = await ac(['whoami'], { ARTIFACT_CENTER_TOKEN: '' });
    expect(empty.error.code).toBe('TOKEN_EMPTY');
    const bad = await ac(['list'], { ARTIFACT_CENTER_TOKEN: 'artc_invalid' });
    expect(bad.error.code).toBe('TOKEN_INVALID');
  });
});
