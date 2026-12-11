// Descriptions and tags (design phase 3, section 1).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, createHarness, type Harness, publish, signIn } from './testing';

let h: Harness;
let web: string;
let cli: string;

beforeAll(async () => {
  h = await createHarness();
  web = await signIn(h, 'owner@team.example');
  cli = await cliToken(h, web);
});
afterAll(async () => {
  await h?.close();
});

async function call(method: string, path: string, body?: unknown) {
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${cli}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const page = (text: string) => ({ 'index.html': `<!doctype html><title>${text}</title><p>${text}</p>` });

describe('descriptions and tags', () => {
  it('are set when publishing and kept on updates unless given', async () => {
    const created = await publish(h, cli, page('Q3 revenue'), {
      description: '  Revenue by region,\r\n\r\n\r\nfor the board  ',
      tags: 'Finance, q3, finance',
    });
    expect(created.body).toMatchObject({
      description: 'Revenue by region,\n\nfor the board',
      tags: ['finance', 'q3'],
    });
    const id = created.body.artifactId as string;
    const updated = await publish(h, cli, page('Q3 revenue v2'), { artifactId: id });
    expect(updated.body).toMatchObject({ version: 2, description: 'Revenue by region,\n\nfor the board' });
    expect(updated.body.tags).toEqual(['finance', 'q3']);
    // Unchanged content still applies new labels, which do not count as an update.
    const before = (await call('GET', `/artifacts/${id}`)).body.artifact.updatedAt;
    const relabeled = await publish(h, cli, page('Q3 revenue v2'), { artifactId: id, tags: '' });
    expect(relabeled.body).toMatchObject({ unchanged: true, tags: [] });
    expect((await call('GET', `/artifacts/${id}`)).body.artifact.updatedAt).toBe(before);
  });

  it('are changed without publishing, by people who manage the artifact', async () => {
    const id = (await publish(h, cli, page('Roadmap'))).body.artifactId as string;
    const changed = await call('PATCH', `/artifacts/${id}`, { description: 'Next quarter', tags: ['plan', 'Design'] });
    expect(changed.body.artifact).toMatchObject({
      description: 'Next quarter',
      tags: ['plan', 'design'],
      latestVersion: 1,
    });
    expect((await call('PATCH', `/artifacts/${id}`, { tags: ['a/b'] })).body.error.code).toBe('INVALID_TAGS');
    expect((await call('PATCH', `/artifacts/${id}`, { description: 'x'.repeat(501) })).body.error.code).toBe(
      'INVALID_DESCRIPTION',
    );
    const other = await cliToken(h, await signIn(h, 'other@team.example'));
    const refused = await h.fetch(`${h.appUrl}/api/v1/artifacts/${id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${other}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tags: ['mine'] }),
    });
    expect(refused.status).toBe(404);
  });

  it('filter the lists, and search matches titles and descriptions', async () => {
    const a = (
      await publish(h, cli, page('Alpha'), { title: 'Alpha', description: 'Launch checklist', tags: ['launch'] })
    ).body.artifactId;
    const b = (
      await publish(h, cli, page('Beta'), { title: 'Beta', description: 'Hiring plan', tags: ['launch', 'people'] })
    ).body.artifactId;
    const ids = async (query: string) =>
      ((await call('GET', `/artifacts?scope=mine&${query}`)).body.artifacts as any[]).map((item) => item.id);
    expect(await ids('tag=launch')).toEqual([b, a]);
    expect(await ids('tag=PEOPLE')).toEqual([b]);
    expect(await ids('q=checklist')).toEqual([a]);
    expect(await ids('q=hiring%20beta')).toEqual([b]);
    expect(await ids(`q=${a}`)).toEqual([a]);
    expect(await ids('q=50%25_off')).toEqual([]);
    expect(await ids('tag=launch&q=alpha')).toEqual([a]);
    const listed = (await call('GET', '/artifacts?scope=mine&tag=people')).body.artifacts[0];
    expect(listed).toMatchObject({ description: 'Hiring plan', tags: ['launch', 'people'] });
  });
});
