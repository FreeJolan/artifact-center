// Storage limits per person and per team (design phase 3, section 3).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, createHarness, type Harness, publish, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
const cli: Record<string, string> = {};
const MiB = 1024 * 1024;

beforeAll(async () => {
  h = await createHarness({ USER_STORAGE_LIMIT_MB: '1', TEAM_STORAGE_LIMIT_MB: '2' });
  for (const [name, email] of [
    ['admin', 'admin@example.com'],
    ['alice', 'alice@team.example'],
    ['bob', 'bob@team.example'],
  ] as const) {
    web[name] = await signIn(h, email);
    cli[name] = await cliToken(h, web[name]!);
  }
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

/** A file of `kb` KiB with distinct content. */
let seq = 0;
const file = (kb: number) => {
  seq += 1;
  return { 'data.bin': Buffer.alloc(kb * 1024, `${seq}-`) };
};

describe('quotas', () => {
  it('count team artifacts against the team, not the person who published them', async () => {
    await call('alice', 'POST', '/teams', { slug: 'labs', name: 'Labs' });
    await call('alice', 'POST', '/teams/labs/members', { invite: [{ email: 'bob@team.example', role: 'member' }] });
    // Alice's own space holds 1 MiB; the team holds 2 MiB.
    expect((await publish(h, cli.alice!, file(700), { kind: 'file' })).status).toBe(200);
    const personalFull = await publish(h, cli.alice!, file(700), { kind: 'file' });
    expect(personalFull.body.error).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { space: 'user' } });
    expect((await publish(h, cli.alice!, file(700), { kind: 'file', team: 'labs' })).status).toBe(200);
    expect((await publish(h, cli.bob!, file(700), { kind: 'file', team: 'labs' })).status).toBe(200);
    const teamFull = await publish(h, cli.bob!, file(700), { kind: 'file', team: 'labs' });
    expect(teamFull.body.error).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { space: 'team' } });
    expect(teamFull.body.error.message).toContain("team's storage");

    const me = (await call('alice', 'GET', '/me')).body;
    expect(me.storage).toMatchObject({ used: 700 * 1024, limit: MiB, override: null });
    const team = (await call('bob', 'GET', '/teams/labs')).body.team;
    expect(team.storage).toMatchObject({ used: 1400 * 1024, limit: 2 * MiB });
  });

  it('check the destination when an artifact moves between spaces', async () => {
    const id = (await publish(h, cli.bob!, file(700), { kind: 'file' })).body.artifactId;
    const moved = await call('bob', 'POST', `/artifacts/${id}/move`, { team: 'labs' });
    expect(moved.body.error.code).toBe('QUOTA_EXCEEDED');
  });

  it('are set by administrators: defaults for everyone, and limits for one person or team', async () => {
    expect((await call('alice', 'GET', '/admin/settings')).status).toBe(403);
    const settings = (await call('admin', 'GET', '/admin/settings')).body;
    expect(settings).toMatchObject({
      settings: { userStorageMb: null, teamStorageMb: null, trashDays: null },
      defaults: { userStorageMb: 1, teamStorageMb: 2 },
    });
    expect((await call('admin', 'PUT', '/admin/settings', { userStorageMb: -1 })).body.error.code).toBe(
      'INVALID_SETTING',
    );
    await call('admin', 'PUT', '/admin/settings', { userStorageMb: 3 });
    expect((await call('alice', 'GET', '/me')).body.storage.limit).toBe(3 * MiB);
    expect((await publish(h, cli.alice!, file(700), { kind: 'file' })).status).toBe(200);

    // One person: Bob gets 0 MiB and cannot publish at all.
    const users = (await call('admin', 'GET', '/admin/users')).body.users as any[];
    const bob = users.find((user) => user.email === 'bob@team.example');
    expect(bob.storage).toMatchObject({ used: 700 * 1024, limit: 3 * MiB, override: null });
    await call('admin', 'PATCH', `/admin/users/${bob.id}`, { storageMb: 0 });
    expect((await publish(h, cli.bob!, file(1), { kind: 'file' })).body.error.code).toBe('QUOTA_EXCEEDED');
    await call('admin', 'PATCH', `/admin/users/${bob.id}`, { storageMb: null });
    expect((await publish(h, cli.bob!, file(1), { kind: 'file' })).status).toBe(200);

    // One team.
    const listed = (await call('admin', 'GET', '/admin/teams')).body.teams;
    expect(listed).toEqual([
      expect.objectContaining({
        slug: 'labs',
        members: 2,
        artifacts: 2,
        storage: expect.objectContaining({ limit: 2 * MiB }),
      }),
    ]);
    const raised = await call('admin', 'PATCH', '/admin/teams/labs', { storageMb: 5 });
    expect(raised.body.storage).toMatchObject({ limit: 5 * MiB, override: 5 });
    expect((await publish(h, cli.bob!, file(700), { kind: 'file', team: 'labs' })).status).toBe(200);
    await call('admin', 'PUT', '/admin/settings', { userStorageMb: null });
  });
});
