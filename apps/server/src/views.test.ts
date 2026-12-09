// Access logs (design phase 3, section 2).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHourlyCleanup } from './platform/api';
import {
  cliToken,
  contentUrl,
  cookieFrom,
  createHarness,
  type Harness,
  navigate,
  openPrivate,
  publish,
  signIn,
} from './testing';

let h: Harness;
const web: Record<string, string> = {};
const cli: Record<string, string> = {};

beforeAll(async () => {
  h = await createHarness();
  for (const name of ['owner', 'reader', 'other']) {
    web[name] = await signIn(h, `${name}@team.example`);
    cli[name] = await cliToken(h, web[name]!);
  }
});
afterAll(async () => {
  await h?.close();
});

async function call(who: string | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'Test Browser' };
  if (who) Object.assign(headers, { cookie: web[who]!, origin: h.appUrl, 'sec-fetch-site': 'same-origin' });
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const site = (marker: string) => ({
  'index.html': `<!doctype html><title>T</title><p>${marker}</p>`,
  'app.js': 'console.log(1)',
});
const views = async (id: string) => (await call('owner', 'GET', `/artifacts/${id}/views`)).body;

describe('access logs', () => {
  it('record people opening an artifact directly or in the viewer, once per half hour', async () => {
    const id = (await publish(h, cli.owner!, site('logged'), { shares: ['reader@team.example'] })).body.artifactId;
    const cookie = (await openPrivate(h, web.reader!, id)) as string;
    await h.settle();
    // The page itself counts; its scripts and frames do not.
    await h.fetch(contentUrl(id, '/'), { headers: { ...navigate, cookie } });
    await h.fetch(contentUrl(id, '/app.js'), {
      headers: { cookie, 'sec-fetch-dest': 'script', 'sec-fetch-site': 'same-origin' },
    });
    await h.fetch(contentUrl(id, '/'), { headers: { ...navigate, 'sec-fetch-dest': 'iframe', cookie } });
    // The viewer page reports its own view: the same person in the same half hour.
    expect((await call('reader', 'POST', `/artifacts/${id}/viewed`, {})).status).toBe(200);
    await h.settle();
    let stats = await views(id);
    expect(stats).toMatchObject({ days: 30, views: 1, viewers: 1, anonymous: { views: 0 } });
    expect(stats.people).toEqual([expect.objectContaining({ email: 'reader@team.example', views: 1 })]);
    expect(stats.perDay).toHaveLength(30);
    expect(stats.perDay.at(-1).views).toBe(1);
    expect(stats.lastViewedAt).not.toBeNull();

    h.advance(31 * 60_000);
    await call('reader', 'POST', `/artifacts/${id}/viewed`, { version: 1 });
    await call('owner', 'POST', `/artifacts/${id}/viewed`, {});
    await h.settle();
    stats = await views(id);
    expect(stats).toMatchObject({ views: 3, viewers: 2 });
    h.advance(-31 * 60_000);
  });

  it('count anonymous visitors of public artifacts without storing who they are', async () => {
    const id = (await publish(h, cli.owner!, site('public'), { visibility: 'link' })).body.artifactId;
    const visit = (agent: string) =>
      h.fetch(contentUrl(id, '/'), { headers: { ...navigate, 'user-agent': agent, 'x-forwarded-for': '203.0.113.9' } });
    await visit('Browser A');
    await visit('Browser A');
    await visit('Browser B');
    // Signed out in the viewer page: the same visitor as the direct visit with the same browser.
    await h.fetch(`${h.appUrl}/api/v1/artifacts/${id}/viewed`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: h.appUrl,
        'sec-fetch-site': 'same-origin',
        'user-agent': 'Browser B',
        'x-forwarded-for': '203.0.113.9',
      },
      body: '{}',
    });
    await h.settle();
    const stats = await views(id);
    expect(stats).toMatchObject({ views: 2, viewers: 2, anonymous: { views: 2, viewers: 2 }, people: [] });
    expect(JSON.stringify(stats)).not.toContain('203.0.113.9');
  });

  it('count scripts fetching a single file, and cap anonymous viewers per half hour', async () => {
    const id = (await publish(h, cli.owner!, { 'data.csv': 'a,b\n1,2\n' }, { kind: 'file', visibility: 'link' })).body
      .artifactId;
    // No browser fetch metadata: a script or curl.
    await h.fetch(contentUrl(id, '/data.csv'), {
      headers: { 'user-agent': 'curl/8', 'x-forwarded-for': '198.51.100.1' },
    });
    // A partial (range) request is part of a download already counted.
    await h.fetch(contentUrl(id, '/data.csv'), {
      headers: { 'user-agent': 'curl/8 range', range: 'bytes=0-1', 'x-forwarded-for': '198.51.100.1' },
    });
    await h.settle();
    expect((await views(id)).views).toBe(1);

    for (let i = 0; i < 210; i += 1) {
      await h.fetch(contentUrl(id, '/data.csv'), {
        headers: { 'user-agent': `bot ${i}`, 'x-forwarded-for': '198.51.100.2' },
      });
      if (i % 50 === 0) await h.settle();
    }
    await h.settle();
    // The cap is checked before each insert, so writes running at the same moment may pass it by a few.
    const capped = (await views(id)).anonymous.viewers;
    expect(capped).toBeGreaterThanOrEqual(200);
    expect(capped).toBeLessThan(210);
  });

  it('record temporary links by their label', async () => {
    const id = (await publish(h, cli.owner!, site('linked'))).body.artifactId;
    const created = await call('owner', 'POST', `/artifacts/${id}/links`, { expiresIn: '1d', label: 'For the board' });
    const first = await h.fetch(created.body.url, { headers: navigate });
    const cookie = `__Host-ac_content=${cookieFrom(first, '__Host-ac_content')}`;
    await h.fetch(contentUrl(id, '/'), { headers: { ...navigate, cookie } });
    await h.settle();
    const stats = await views(id);
    expect(stats.links).toEqual([expect.objectContaining({ label: 'For the board', views: 1 })]);
    expect(stats.people).toEqual([]);
  });

  it('are shown only to people who manage the artifact, and kept for the retention period', async () => {
    const id = (await publish(h, cli.owner!, site('kept'), { shares: ['reader@team.example'] })).body.artifactId;
    expect((await call('reader', 'GET', `/artifacts/${id}/views`)).status).toBe(404);
    expect((await call('other', 'POST', `/artifacts/${id}/viewed`, {})).status).toBe(404);
    expect((await call('owner', 'GET', `/artifacts/${id}/views?days=91`)).body.error.code).toBe('INVALID_DAYS');
    await call('reader', 'POST', `/artifacts/${id}/viewed`, {});
    await h.settle();
    expect((await views(id)).views).toBe(1);
    h.advance(91 * 86_400_000);
    const cleaned = await runHourlyCleanup(h.ctx);
    expect(cleaned.views).toBeGreaterThan(0);
    expect((await views(id)).views).toBe(0);
    h.advance(-91 * 86_400_000);
  });
});
