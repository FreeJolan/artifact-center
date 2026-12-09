// Cleanup policies (design phase 3, section 5).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHourlyCleanup } from './platform/api';
import { cliToken, createHarness, type Harness, publish, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
const cli: Record<string, string> = {};
const DAY = 86_400_000;

beforeAll(async () => {
  h = await createHarness();
  for (const [name, email] of [
    ['admin', 'admin@example.com'],
    ['vera', 'vera@team.example'],
    ['uma', 'uma@team.example'],
    ['tom', 'tom@team.example'],
  ] as const) {
    web[name] = await signIn(h, email);
    cli[name] = await cliToken(h, web[name]!);
  }
});
afterAll(async () => {
  await h?.close();
});

async function call(who: string, method: string, path: string, body?: unknown, via: 'web' | 'cli' = 'web') {
  const headers: Record<string, string> =
    via === 'web'
      ? { cookie: web[who]!, origin: h.appUrl, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }
      : { authorization: `Bearer ${cli[who]}`, 'content-type': 'application/json' };
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const page = (text: string) => ({ 'index.html': `<!doctype html><title>${text}</title><p>${text}</p>` });
let moved = 0;
const advance = (ms: number) => {
  h.advance(ms);
  moved += ms;
};

describe('cleanup policies', () => {
  afterAll(() => h.advance(-moved));

  it('are changed in the web app, and say what they would remove first', async () => {
    const id = (await publish(h, cli.vera!, page('v1'))).body.artifactId;
    for (const text of ['v2', 'v3', 'v4']) await publish(h, cli.vera!, page(text), { artifactId: id });
    advance(2 * DAY);
    expect((await call('vera', 'PUT', '/settings/cleanup', { policy: { keepVersions: 2 } }, 'cli')).status).toBe(403);
    expect((await call('vera', 'PUT', '/settings/cleanup', { policy: { unusedDays: 3 } })).body.error.code).toBe(
      'INVALID_POLICY',
    );
    const dry = await call('vera', 'PUT', '/settings/cleanup', { policy: { keepVersions: 2 }, dryRun: true });
    expect(dry.body.wouldRemove).toEqual({ versions: 2, artifacts: 0 });
    expect((await call('vera', 'GET', '/settings/cleanup')).body.policy).toBeNull();

    const saved = await call('vera', 'PUT', '/settings/cleanup', { policy: { keepVersions: 2 } });
    expect(saved.body.policy).toEqual({ keepVersions: 2, versionDays: null, unusedDays: null });
    const before = (await call('vera', 'GET', `/artifacts/${id}`)).body.artifact;
    const result = await runHourlyCleanup(h.ctx);
    expect(result.cleanup.versions).toBe(2);
    const after = (await call('vera', 'GET', `/artifacts/${id}`)).body.artifact;
    expect(after.versions.map((v: any) => v.number)).toEqual([4, 3]);
    // Storage counts only what the remaining versions use.
    expect(after.latestVersion).toBe(4);
    expect(before.versions).toHaveLength(4);
    const me = (await call('vera', 'GET', '/me')).body.storage.used;
    expect(me).toBe(Buffer.byteLength(page('v3')['index.html']) + Buffer.byteLength(page('v4')['index.html']));
  });

  it('delete old versions of a team’s artifacts with the team’s policy', async () => {
    await call('uma', 'POST', '/teams', { slug: 'ops', name: 'Ops' });
    const id = (await publish(h, cli.uma!, page('old'), { team: 'ops' })).body.artifactId;
    advance(11 * DAY);
    await publish(h, cli.uma!, page('new'), { artifactId: id });
    expect((await call('uma', 'PUT', '/teams/ops/cleanup', { policy: { versionDays: 10 } })).status).toBe(200);
    await runHourlyCleanup(h.ctx);
    const detail = (await call('uma', 'GET', `/artifacts/${id}`)).body.artifact;
    expect(detail.versions.map((v: any) => v.number)).toEqual([2]);
  });

  it('move artifacts nobody opened to the trash with the instance policy, and tell their owners', async () => {
    const opened = (await publish(h, cli.tom!, page('opened'), { title: 'Opened' })).body.artifactId;
    const forgotten = (await publish(h, cli.tom!, page('forgotten'), { title: 'Forgotten' })).body.artifactId;
    const kept = (await publish(h, cli.tom!, page('kept'), { title: 'Kept' })).body.artifactId;
    await call('tom', 'PATCH', `/artifacts/${kept}`, { keep: true });
    advance(20 * DAY);
    await call('tom', 'POST', `/artifacts/${opened}/viewed`, {});
    await h.settle();
    advance(15 * DAY);

    expect((await call('tom', 'PUT', '/admin/cleanup', { policy: { unusedDays: 30 } })).status).toBe(403);
    const set = await call('admin', 'PUT', '/admin/cleanup', { policy: { unusedDays: 30 } });
    expect(set.body.policy).toMatchObject({ unusedDays: 30 });
    const result = await runHourlyCleanup(h.ctx);
    await h.settle();
    expect(result.cleanup.trashed).toBeGreaterThanOrEqual(1);
    expect((await call('tom', 'GET', `/artifacts/${forgotten}`)).body.artifact.deletedAt).not.toBeNull();
    expect((await call('tom', 'GET', `/artifacts/${opened}`)).body.artifact.deletedAt).toBeNull();
    expect((await call('tom', 'GET', `/artifacts/${kept}`)).body.artifact.deletedAt).toBeNull();
    // Vera has a policy of her own, so the instance's does not apply to her.
    const vera = (await call('vera', 'GET', '/artifacts?scope=mine')).body.artifacts;
    expect(vera).toHaveLength(1);

    const inbox = (await call('tom', 'GET', '/notifications')).body.notifications[0];
    expect(inbox).toMatchObject({ kind: 'cleanup.trashed', data: { count: 1, days: 30 } });
    expect(inbox.data.titles).toContain('Forgotten');
    expect(h.emails.filter((m) => m.to === 'tom@team.example').at(-1)?.subject).toContain('Moved to the trash');
    await call('admin', 'PUT', '/admin/cleanup', { policy: {} });
  });

  it('purge the trash after the days administrators set', async () => {
    const id = (await publish(h, cli.tom!, page('to purge'))).body.artifactId;
    await call('tom', 'DELETE', `/artifacts/${id}`);
    expect((await call('tom', 'GET', `/artifacts/${id}`)).body.artifact.purgeAt).toBeNull();
    await call('admin', 'PUT', '/admin/settings', { trashDays: 7 });
    const purgeAt = (await call('tom', 'GET', `/artifacts/${id}`)).body.artifact.purgeAt;
    expect(Date.parse(purgeAt) - h.ctx.now().getTime()).toBeGreaterThan(6 * DAY);
    advance(8 * DAY);
    const result = await runHourlyCleanup(h.ctx);
    expect(result.cleanup.purged).toBeGreaterThanOrEqual(1);
    expect((await call('tom', 'GET', `/artifacts/${id}`)).status).toBe(404);
    await call('admin', 'PUT', '/admin/settings', { trashDays: null });
  });
});
