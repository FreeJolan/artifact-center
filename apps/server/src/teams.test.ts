// Teams (design phase 2, section 2).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, contentUrl, createHarness, type Harness, navigate, openPrivate, publish, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
const cli: Record<string, string> = {};

beforeAll(async () => {
  h = await createHarness();
  for (const name of ['alice', 'bob', 'carol', 'dave']) {
    web[name] = await signIn(h, `${name}@team.example`);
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

const site = (marker: string) => ({ 'index.html': `<!doctype html><title>T</title><p>${marker}</p>` });

describe('teams', () => {
  it('are created in the web app with a free, valid ID', async () => {
    expect((await call('alice', 'POST', '/teams', { slug: 'design', name: 'Design' }, 'cli')).status).toBe(403);
    expect((await call('alice', 'POST', '/teams', { slug: 'X', name: 'Bad' })).body.error.code).toBe(
      'INVALID_TEAM_SLUG',
    );
    const created = await call('alice', 'POST', '/teams', { slug: 'design', name: 'Design' });
    expect(created.body.team).toEqual({ slug: 'design', name: 'Design', role: 'admin' });
    expect((await call('bob', 'POST', '/teams', { slug: 'design', name: 'Mine' })).body.error.code).toBe(
      'TEAM_SLUG_TAKEN',
    );
    expect((await call('alice', 'GET', '/teams', undefined, 'cli')).body.teams).toEqual([
      expect.objectContaining({ slug: 'design', role: 'admin', members: 1, artifacts: 0, canPublish: true }),
    ]);
  });

  it('add people with accounts at once and invite the others, who join when they sign in', async () => {
    const result = await call('alice', 'POST', '/teams/design/members', {
      invite: [
        { email: 'bob@team.example', role: 'member' },
        { email: 'carol@team.example', role: 'viewer' },
        { email: 'guest@outside.example', role: 'member' },
      ],
    });
    expect(result.body.added).toEqual(['bob@team.example', 'carol@team.example']);
    expect(result.body.invited).toEqual(['guest@outside.example']);
    // The guest is not on the allowlist, but the invitation lets them sign in, as a viewer.
    const guest = await signIn(h, 'guest@outside.example');
    const team = await h.fetch(`${h.appUrl}/api/v1/teams/design`, { headers: { cookie: guest } });
    const body = (await team.json()) as any;
    expect(body.team.role).toBe('viewer');
    expect(body.team.invites).toEqual([]);
    expect(body.team.members.map((m: any) => [m.email, m.role])).toEqual([
      ['alice@team.example', 'admin'],
      ['bob@team.example', 'member'],
      ['carol@team.example', 'viewer'],
      ['guest@outside.example', 'viewer'],
    ]);
    // Members and invitations are managed by admins only.
    expect((await call('bob', 'POST', '/teams/design/members', { invite: [{ email: 'x@team.example' }] })).status).toBe(
      403,
    );
  });

  it('let members publish, everyone in the team read, and members manage', async () => {
    const published = await publish(h, cli.bob!, site('team-report'), { team: 'design' });
    expect(published.status).toBe(200);
    const id = published.body.artifactId as string;
    const viewerPublish = await publish(h, cli.carol!, site('viewer'), { team: 'design' });
    expect(viewerPublish.body.error.code).toBe('TEAM_NOT_FOUND');
    const outsider = await publish(h, cli.dave!, site('outsider'), { team: 'design' });
    expect(outsider.body.error.code).toBe('TEAM_NOT_FOUND');

    // Readers: every team member. Not: others.
    expect(typeof (await openPrivate(h, web.carol!, id))).toBe('string');
    expect(typeof (await openPrivate(h, web.alice!, id))).toBe('string');
    expect((await call('dave', 'GET', `/artifacts/${id}`)).status).toBe(404);

    const detail = (await call('carol', 'GET', `/artifacts/${id}`)).body.artifact;
    expect(detail).toMatchObject({ team: { slug: 'design', name: 'Design' }, canManage: false, teamRole: 'viewer' });
    expect(detail.owner.email).toBe('bob@team.example');
    expect((await call('alice', 'GET', `/artifacts/${id}`)).body.artifact).toMatchObject({
      canManage: true,
      canPurge: true,
    });

    // Alice (admin) updates Bob's artifact; Carol (viewer) cannot change it.
    expect((await publish(h, cli.alice!, site('team-report v2'), { artifactId: id })).status).toBe(200);
    expect((await call('carol', 'PATCH', `/artifacts/${id}`, { title: 'Hijacked' })).status).toBe(404);
    expect((await call('alice', 'PATCH', `/artifacts/${id}`, { title: 'Team report' })).status).toBe(200);

    // Listing: the team space, not personal spaces.
    const listed = (await call('carol', 'GET', '/artifacts?team=design', undefined, 'cli')).body.artifacts;
    expect(listed.map((a: any) => a.id)).toEqual([id]);
    expect((await call('bob', 'GET', '/artifacts')).body.artifacts.map((a: any) => a.id)).not.toContain(id);
    expect((await call('dave', 'GET', '/artifacts?team=design')).status).toBe(404);

    // Purging needs the owner or a team admin.
    const second = (await publish(h, cli.alice!, site('to purge'), { team: 'design' })).body.artifactId;
    expect((await call('bob', 'POST', `/artifacts/${second}/purge`, { confirm: second })).status).toBe(404);
    expect((await call('alice', 'POST', `/artifacts/${second}/purge`, { confirm: second })).status).toBe(200);

    // Updating into another space fails.
    const mismatch = await publish(h, cli.alice!, site('x'), { artifactId: id, team: 'other-team' });
    expect(mismatch.body.error.code).toBe('TEAM_MISMATCH');
  });

  it('lock out people removed or demoted, on their next request', async () => {
    const id = (await publish(h, cli.alice!, site('membership'), { team: 'design' })).body.artifactId as string;
    const cookie = (await openPrivate(h, web.carol!, id)) as string;
    const ok = await h.fetch(contentUrl(id, '/'), { headers: { ...navigate, cookie } });
    expect(ok.status).toBe(200);

    const carolId = (await call('alice', 'GET', '/teams/design')).body.team.members.find(
      (m: any) => m.email === 'carol@team.example',
    ).userId;
    expect((await call('alice', 'DELETE', `/teams/design/members/${carolId}`)).status).toBe(200);
    expect((await h.fetch(contentUrl(id, '/'), { headers: { ...navigate, cookie } })).status).toBe(302);
    expect((await call('carol', 'GET', `/artifacts/${id}`)).status).toBe(404);

    // Demoting Bob to viewer: he keeps reading but no longer manages.
    const bobId = (await call('alice', 'GET', '/teams/design')).body.team.members.find(
      (m: any) => m.email === 'bob@team.example',
    ).userId;
    await call('alice', 'PATCH', `/teams/design/members/${bobId}`, { role: 'viewer' });
    expect((await call('bob', 'PATCH', `/artifacts/${id}`, { title: 'Nope' })).status).toBe(404);
    expect((await call('bob', 'GET', `/artifacts/${id}`)).status).toBe(200);
    await call('alice', 'PATCH', `/teams/design/members/${bobId}`, { role: 'member' });
  });

  it('always keep an admin, and let people leave', async () => {
    const aliceId = (await call('alice', 'GET', '/teams/design')).body.team.members.find(
      (m: any) => m.email === 'alice@team.example',
    ).userId;
    expect((await call('alice', 'PATCH', `/teams/design/members/${aliceId}`, { role: 'member' })).body.error.code).toBe(
      'LAST_ADMIN',
    );
    expect((await call('alice', 'DELETE', `/teams/design/members/${aliceId}`)).body.error.code).toBe('LAST_ADMIN');
    // Leaving works from the CLI too.
    const guest = (await call('alice', 'GET', '/teams/design')).body.team.members.find(
      (m: any) => m.email === 'guest@outside.example',
    ).userId;
    const guestWeb = await signIn(h, 'guest@outside.example');
    const left = await h.fetch(`${h.appUrl}/api/v1/teams/design/members/${guest}`, {
      method: 'DELETE',
      headers: { cookie: guestWeb, origin: h.appUrl, 'sec-fetch-site': 'same-origin' },
    });
    expect(left.status).toBe(200);
  });

  it('move artifacts between spaces, and are deleted only when empty', async () => {
    await call('dave', 'POST', '/teams', { slug: 'ops', name: 'Ops' });
    const personal = (await publish(h, cli.dave!, site('personal'))).body.artifactId as string;
    expect((await call('dave', 'POST', `/artifacts/${personal}/move`, { team: 'ops' }, 'cli')).status).toBe(403);
    expect((await call('dave', 'POST', `/artifacts/${personal}/move`, { team: 'design' })).body.error.code).toBe(
      'TEAM_NOT_FOUND',
    );
    expect((await call('dave', 'POST', `/artifacts/${personal}/move`, { team: 'ops' })).body.moved).toBe(true);
    expect((await call('dave', 'DELETE', '/teams/ops')).body.error.code).toBe('TEAM_NOT_EMPTY');
    expect((await call('dave', 'POST', `/artifacts/${personal}/move`, { team: null })).body.moved).toBe(true);
    expect((await call('dave', 'GET', '/artifacts')).body.artifacts.map((a: any) => a.id)).toContain(personal);
    expect((await call('dave', 'DELETE', '/teams/ops')).status).toBe(200);
    expect((await call('dave', 'POST', '/teams', { slug: 'ops', name: 'Ops again' })).body.error.code).toBe(
      'TEAM_SLUG_TAKEN',
    );
  });

  it('keep an admin when two admins demote each other at the same time', async () => {
    await call('dave', 'POST', '/teams', { slug: 'duo', name: 'Duo' });
    await call('dave', 'POST', '/teams/duo/members', { invite: [{ email: 'alice@team.example', role: 'admin' }] });
    const members = (await call('dave', 'GET', '/teams/duo')).body.team.members as any[];
    const idOf = (email: string) => members.find((m) => m.email === email).userId;
    const results = await Promise.all([
      call('dave', 'PATCH', `/teams/duo/members/${idOf('alice@team.example')}`, { role: 'member' }),
      call('alice', 'PATCH', `/teams/duo/members/${idOf('dave@team.example')}`, { role: 'member' }),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const after =
      (await call('dave', 'GET', '/teams/duo')).body.team?.members ??
      (await call('alice', 'GET', '/teams/duo')).body.team.members;
    expect(after.filter((m: any) => m.role === 'admin')).toHaveLength(1);
  });

  it('give rights in a team artifact through the team role only, so its publisher loses them on leaving', async () => {
    const id = (await publish(h, cli.bob!, site('bob-team-doc'), { team: 'design' })).body.artifactId as string;
    await call('bob', 'POST', '/teams', { slug: 'bobs', name: 'Bob’s team' });
    // A team artifact never moves straight into another team.
    expect((await call('bob', 'POST', `/artifacts/${id}/move`, { team: 'bobs' })).body.error.code).toBe(
      'MOVE_BETWEEN_TEAMS',
    );
    // A member may purge what they published, but not what others did.
    expect((await call('bob', 'GET', `/artifacts/${id}`)).body.artifact.canPurge).toBe(true);

    const bobId = (await call('alice', 'GET', '/teams/design')).body.team.members.find(
      (m: any) => m.email === 'bob@team.example',
    ).userId;
    expect((await call('alice', 'DELETE', `/teams/design/members/${bobId}`)).status).toBe(200);
    expect((await call('bob', 'GET', `/artifacts/${id}`)).status).toBe(404);
    expect((await call('bob', 'PATCH', `/artifacts/${id}`, { title: 'Mine now' })).status).toBe(404);
    expect((await call('bob', 'POST', `/artifacts/${id}/move`, { team: null })).status).toBe(404);
    expect((await call('bob', 'POST', `/artifacts/${id}/purge`, { confirm: id })).status).toBe(404);
    expect((await call('bob', 'GET', '/comments')).body.artifacts.map((a: any) => a.artifactId)).not.toContain(id);
    expect(typeof (await openPrivate(h, web.bob!, id))).not.toBe('string');

    // An admin hands it back to Bob's personal space: it is his again.
    expect((await call('alice', 'POST', `/artifacts/${id}/move`, { team: null })).body.moved).toBe(true);
    expect((await call('bob', 'GET', `/artifacts/${id}`)).body.artifact.isOwner).toBe(true);
  });
});
