// What the viewer page needs beside the artifact: its settings for readers (bars hidden at first, heading navigation),
// a person's reading preferences, the latest version numbers, other artifacts with the same tags, and likes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, createHarness, type Harness, publish, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
const cli: Record<string, string> = {};

beforeAll(async () => {
  h = await createHarness();
  for (const name of ['owner', 'reader', 'other', 'member']) {
    web[name] = await signIn(h, `${name}@team.example`);
    cli[name] = await cliToken(h, web[name]!);
  }
});
afterAll(async () => {
  await h?.close();
});

async function call(who: string | null, method: string, path: string, body?: unknown, via: 'web' | 'cli' = 'web') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who && via === 'web')
    Object.assign(headers, { cookie: web[who]!, origin: h.appUrl, 'sec-fetch-site': 'same-origin' });
  if (who && via === 'cli') headers.authorization = `Bearer ${cli[who]}`;
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const page = (title: string) => ({ 'index.html': `<!doctype html><title>${title}</title><h1>${title}</h1>` });

async function newArtifact(who: string, options: Parameters<typeof publish>[3] = {}) {
  const result = await publish(h, cli[who]!, page(options.title ?? 'Report'), options);
  expect(result.status).toBe(200);
  return result.body.artifactId as string;
}

describe('viewer settings of an artifact', () => {
  it('are set by people who manage it, as booleans, without touching its update time', async () => {
    const id = await newArtifact('owner', { shares: ['reader@team.example'] });
    const before = (await call('owner', 'GET', `/artifacts/${id}`)).body.artifact;
    expect(before).toMatchObject({ collapseHeader: false, toc: true, tocSetting: { artifact: true, space: true } });

    const changed = await call('owner', 'PATCH', `/artifacts/${id}`, { collapseHeader: true, toc: false }, 'cli');
    expect(changed.status).toBe(200);
    expect(changed.body.artifact).toMatchObject({
      collapseHeader: true,
      toc: false,
      tocSetting: { artifact: false, space: true },
      updatedAt: before.updatedAt,
    });

    // Readers get what the viewer needs, not the switches.
    const read = (await call('reader', 'GET', `/artifacts/${id}`)).body.artifact;
    expect(read).toMatchObject({ collapseHeader: true, toc: false, tocSetting: null });

    expect((await call('owner', 'PATCH', `/artifacts/${id}`, { toc: 'no' })).body.error.code).toBe('INVALID_SETTINGS');
    expect((await call('reader', 'PATCH', `/artifacts/${id}`, { toc: true })).status).toBe(404);
  });

  it('follow the space: a person turns heading navigation off for their own artifacts, a team admin for the team', async () => {
    const id = await newArtifact('owner');
    expect((await call('owner', 'PUT', '/settings/preferences', { toc: false })).body.preferences).toEqual({
      toc: false,
      contentLang: null,
    });
    expect((await call('owner', 'GET', `/artifacts/${id}`)).body.artifact).toMatchObject({
      toc: false,
      tocSetting: { artifact: true, space: false },
    });
    await call('owner', 'PUT', '/settings/preferences', { toc: true });
    expect((await call('owner', 'GET', `/artifacts/${id}`)).body.artifact.toc).toBe(true);

    expect((await call('owner', 'POST', '/teams', { slug: 'viewers', name: 'Viewers' })).status).toBe(200);
    await call('owner', 'POST', '/teams/viewers/members', {
      invite: [{ email: 'member@team.example', role: 'member' }],
    });
    const teamArtifact = await newArtifact('owner', { team: 'viewers' });
    expect((await call('member', 'PATCH', '/teams/viewers', { toc: false })).status).toBe(403);
    const changed = await call('owner', 'PATCH', '/teams/viewers', { toc: false });
    expect(changed.body.team).toMatchObject({ name: 'Viewers', toc: false });
    expect((await call('member', 'GET', `/artifacts/${teamArtifact}`)).body.artifact).toMatchObject({
      toc: false,
      tocSetting: { artifact: true, space: false },
    });
    expect((await call('owner', 'PATCH', '/teams/viewers', { toc: 1 })).body.error.code).toBe('INVALID_SETTINGS');
  });
});

describe('reading preferences', () => {
  it('keep the language to read in the account, from the web app only', async () => {
    expect((await call('reader', 'PUT', '/settings/preferences', { contentLang: 'zh' })).body.preferences).toEqual({
      toc: true,
      contentLang: 'zh',
    });
    expect((await call('reader', 'GET', '/me')).body.preferences.contentLang).toBe('zh');
    expect((await call('reader', 'PUT', '/settings/preferences', { contentLang: 'auto' })).body.preferences).toEqual({
      toc: true,
      contentLang: null,
    });
    expect((await call('reader', 'PUT', '/settings/preferences', { contentLang: 'xx' })).body.error.code).toBe(
      'INVALID_SETTINGS',
    );
    expect((await call('reader', 'PUT', '/settings/preferences', { contentLang: 'en' }, 'cli')).status).toBe(403);
  });
});

describe('latest versions', () => {
  it('are told to anyone who can read the artifact, and follow new versions of each language', async () => {
    const id = await newArtifact('owner', { shares: ['reader@team.example'] });
    expect((await call('reader', 'GET', `/artifacts/${id}/latest`)).body).toEqual({
      ok: true,
      latestVersion: 1,
      languages: {},
    });
    await publish(h, cli.owner!, page('Report v2'), { artifactId: id });
    await publish(h, cli.owner!, page('报告'), { artifactId: id, lang: 'zh' });
    expect((await call('reader', 'GET', `/artifacts/${id}/latest`)).body).toMatchObject({
      latestVersion: 2,
      languages: { zh: 3 },
    });
    expect((await call('other', 'GET', `/artifacts/${id}/latest`)).status).toBe(404);
    expect((await call(null, 'GET', `/artifacts/${id}/latest`)).status).toBe(404);
    await call('owner', 'DELETE', `/artifacts/${id}`);
    expect((await call('owner', 'GET', `/artifacts/${id}/latest`)).status).toBe(404);
  });

  it('of a public artifact are told to everyone', async () => {
    const id = await newArtifact('owner', { visibility: 'link' });
    expect((await call(null, 'GET', `/artifacts/${id}/latest`)).body.latestVersion).toBe(1);
  });
});

describe('artifacts with the same tags', () => {
  it('are listed by tag for people who manage the artifact, in its space only', async () => {
    const others = [];
    for (const title of ['One', 'Two', 'Three', 'Four']) {
      others.push(await newArtifact('owner', { title, tags: ['alpha'] }));
    }
    const both = await newArtifact('owner', { title: 'Both', tags: ['alpha', 'beta'] });
    const betaOnly = await newArtifact('owner', { title: 'Beta', tags: ['beta'] });
    const gone = await newArtifact('owner', { title: 'Gone', tags: ['beta'] });
    await call('owner', 'DELETE', `/artifacts/${gone}`);
    await newArtifact('other', { title: 'Elsewhere', tags: ['alpha'] });
    const id = await newArtifact('owner', {
      title: 'Me',
      tags: ['alpha', 'beta', 'lonely'],
      shares: ['reader@team.example'],
    });

    const { groups } = (await call('owner', 'GET', `/artifacts/${id}/related`)).body;
    // Most recent first, three per tag; an artifact shown under an earlier tag is not repeated; the deleted one and
    // the other person's are left out, and so is a tag with nothing else.
    expect(groups.map((group: any) => [group.tag, group.count, group.artifacts.map((a: any) => a.title)])).toEqual([
      ['alpha', 6, ['Both', 'Four', 'Three']],
      ['beta', 3, ['Beta']],
    ]);
    expect(groups[1].artifacts[0]).toMatchObject({ id: betaOnly, viewUrl: `${h.appUrl}/v/${betaOnly}` });
    expect(others).toHaveLength(4);
    expect(both).toBeTruthy();

    expect((await call('reader', 'GET', `/artifacts/${id}/related`)).status).toBe(404);
    expect((await call(null, 'GET', `/artifacts/${id}/related`)).status).toBe(401);
  });
});

describe('likes', () => {
  it('are one per person, set (not toggled) by anyone who can read the artifact', async () => {
    const id = await newArtifact('owner', { shares: ['reader@team.example'] });
    const liked = await call('reader', 'POST', `/artifacts/${id}/like`, { liked: true });
    expect(liked.body).toMatchObject({ count: 1, liked: true, recent: [{ name: expect.any(String) }] });
    // Again: still one.
    expect((await call('reader', 'POST', `/artifacts/${id}/like`, { liked: true })).body.count).toBe(1);
    expect((await call('owner', 'POST', `/artifacts/${id}/like`, { liked: true }, 'cli')).body.count).toBe(2);

    expect((await call('owner', 'GET', `/artifacts/${id}`)).body.artifact.likes).toMatchObject({
      count: 2,
      liked: true,
    });
    const list = (await call('owner', 'GET', '/artifacts')).body.artifacts.find((item: any) => item.id === id);
    expect(list.likes).toBe(2);
    const people = (await call('reader', 'GET', `/artifacts/${id}/likes`)).body;
    expect(people.count).toBe(2);
    expect(people.people).toHaveLength(2);

    expect((await call('reader', 'POST', `/artifacts/${id}/like`, { liked: false })).body).toMatchObject({
      count: 1,
      liked: false,
    });
    expect((await call('reader', 'POST', `/artifacts/${id}/like`, { liked: false })).body.count).toBe(1);

    expect((await call('other', 'POST', `/artifacts/${id}/like`, { liked: true })).status).toBe(404);
    expect((await call('reader', 'POST', `/artifacts/${id}/like`, { liked: 'yes' })).body.error.code).toBe(
      'INVALID_LIKE',
    );
    expect((await call(null, 'GET', `/artifacts/${id}/likes`)).status).toBe(401);
  });

  it('of a public artifact show strangers the count, and names but not email addresses', async () => {
    const id = await newArtifact('owner', { visibility: 'link' });
    await call('owner', 'POST', `/artifacts/${id}/like`, { liked: true });
    expect((await call(null, 'GET', `/artifacts/${id}`)).body.artifact.likes).toEqual({
      count: 1,
      liked: false,
      recent: [],
    });
    const seen = (await call('other', 'POST', `/artifacts/${id}/like`, { liked: true })).body;
    expect(seen.count).toBe(2);
    const list = (await call('other', 'GET', `/artifacts/${id}/likes`)).body.people;
    expect(JSON.stringify(list)).not.toContain('owner@team.example');
  });
});
