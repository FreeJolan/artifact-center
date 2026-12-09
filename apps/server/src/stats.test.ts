// Statistics for administrators (design phase 3, section 6).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, createHarness, type Harness, publish, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
let cli: string;

beforeAll(async () => {
  h = await createHarness();
  web.admin = await signIn(h, 'admin@example.com');
  web.ann = await signIn(h, 'ann@team.example');
  cli = await cliToken(h, web.ann!);
});
afterAll(async () => {
  await h?.close();
});

async function call(who: string, method: string, path: string, body?: unknown) {
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers: {
      cookie: web[who]!,
      origin: h.appUrl,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

describe('statistics', () => {
  it('count people, artifacts, storage and the last 30 days, for administrators only', async () => {
    const page = '<!doctype html><title>Stats</title><p>stats</p>';
    const id = (await publish(h, cli, { 'index.html': page }, { title: 'Popular' })).body.artifactId;
    await publish(h, cli, { 'index.html': '<p>second</p>' }, { artifactId: id });
    await call('ann', 'POST', `/artifacts/${id}/viewed`, {});
    await h.settle();

    expect((await call('ann', 'GET', '/admin/stats')).status).toBe(403);
    const stats = (await call('admin', 'GET', '/admin/stats?fresh=1')).body;
    expect(stats).toMatchObject({
      days: 30,
      people: { total: 2, active: 2 },
      teams: 0,
      artifacts: { live: 1, deleted: 0, blocked: 0 },
      versions: 2,
    });
    expect(stats.storage.counted).toBe(Buffer.byteLength(page) + Buffer.byteLength('<p>second</p>'));
    expect(stats.storage.stored).toBe(stats.storage.counted);
    expect(stats.activity).toHaveLength(30);
    expect(stats.activity.at(-1)).toMatchObject({ publishes: 2, views: 1 });
    expect(stats.topViewed).toEqual([expect.objectContaining({ id, title: 'Popular', views: 1 })]);
    expect(stats.largest[0]).toMatchObject({ id, owner: 'ann@team.example' });
    expect(stats.topPeople[0]).toMatchObject({ email: 'ann@team.example' });
  });
});
