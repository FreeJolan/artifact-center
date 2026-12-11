// Tags across the lists (design phase 3, section 1): tags in use, grouping by tag, bulk edits, renaming and removing a
// tag in every space someone manages, and the warnings a publish gives about titles and tags.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, createHarness, type Harness, publish, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
const cli: Record<string, string> = {};

async function call(
  who: string,
  method: string,
  path: string,
  body?: unknown,
  via: 'web' | 'cli' = 'cli',
  extra: Record<string, string> = {},
) {
  const headers: Record<string, string> =
    via === 'web'
      ? { cookie: web[who]!, origin: h.appUrl, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }
      : { authorization: `Bearer ${cli[who]}`, 'content-type': 'application/json' };
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers: { ...headers, ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const page = (marker: string) => ({ 'index.html': `<!doctype html><title>${marker}</title><p>${marker}</p>` });

/** Publishes a page as `who` and returns its ID. */
async function make(who: string, title: string, options: { tags?: string[]; team?: string } = {}) {
  const result = await publish(h, cli[who]!, page(`${title} ${Math.random()}`), { title, ...options });
  if (!result.body.artifactId) throw new Error(JSON.stringify(result.body));
  return result.body.artifactId as string;
}

const ids = (list: { id: string }[]) => list.map((item) => item.id);

beforeAll(async () => {
  h = await createHarness();
  for (const name of ['alice', 'bob', 'carol', 'dave']) {
    web[name] = await signIn(h, `${name}@team.example`);
    cli[name] = await cliToken(h, web[name]!);
  }
  // Alice runs the team "atlas" with Bob as a member and Carol as a viewer; Bob runs "zeta", where Alice only views.
  await call('alice', 'POST', '/teams', { slug: 'atlas', name: 'Atlas' }, 'web');
  await call(
    'alice',
    'POST',
    '/teams/atlas/members',
    {
      invite: [
        { email: 'bob@team.example', role: 'member' },
        { email: 'carol@team.example', role: 'viewer' },
      ],
    },
    'web',
  );
  await call('bob', 'POST', '/teams', { slug: 'zeta', name: 'Zeta' }, 'web');
  await call(
    'bob',
    'POST',
    '/teams/zeta/members',
    { invite: [{ email: 'alice@team.example', role: 'viewer' }] },
    'web',
  );
});
afterAll(async () => {
  await h?.close();
});

describe('tags in use', () => {
  let a: string;
  let b: string;
  let c: string;
  let d: string;

  it('are counted per list, latest update first, and narrow to artifacts with every tag given', async () => {
    a = await make('alice', 'Alpha', { tags: ['plan', 'q3'] });
    b = await make('alice', 'Beta', { tags: ['plan'] });
    c = await make('alice', 'Gamma');
    d = await make('alice', 'Delta', { tags: ['design', 'plan', 'q3'] });
    const all = (await call('alice', 'GET', '/tags?scope=mine')).body;
    expect(all.tags.map((entry: any) => [entry.tag, entry.count])).toEqual([
      ['plan', 3],
      ['q3', 2],
      ['design', 1],
    ]);
    expect(all.tags[0].latestAt).toEqual(expect.any(String));
    expect(all).toMatchObject({ total: 4, untagged: { count: 1 } });

    // Within "plan" and "q3": the counts are of those two artifacts.
    const refined = (await call('alice', 'GET', '/tags?scope=mine&tag=plan&tag=q3')).body;
    expect(refined.total).toBe(2);
    expect(refined.tags.map((entry: any) => [entry.tag, entry.count])).toEqual([
      ['plan', 2],
      ['q3', 2],
      ['design', 1],
    ]);
    expect(ids((await call('alice', 'GET', '/artifacts?scope=mine&tag=plan&tag=Q3')).body.artifacts)).toEqual([d, a]);
    expect(ids((await call('alice', 'GET', '/artifacts?scope=mine&untagged=1')).body.artifacts)).toEqual([c]);
  });

  it('give the latest artifacts of each tag for the grouped list, with an artifact in each of its groups', async () => {
    const grouped = (await call('alice', 'GET', '/tags?scope=mine&per=2')).body;
    const group = (tag: string) => grouped.tags.find((entry: any) => entry.tag === tag);
    expect(group('plan')).toMatchObject({ count: 3 });
    expect(ids(group('plan').artifacts)).toEqual([d, b]);
    expect(ids(group('q3').artifacts)).toEqual([d, a]);
    expect(ids(group('design').artifacts)).toEqual([d]);
    expect(ids(grouped.untagged.artifacts)).toEqual([c]);
    expect(group('plan').artifacts[0]).toMatchObject({ title: 'Delta', tags: ['design', 'plan', 'q3'] });
    // A search narrows the groups too.
    const searched = (await call('alice', 'GET', '/tags?scope=mine&per=2&q=alpha')).body;
    expect(searched.tags.map((entry: any) => [entry.tag, ids(entry.artifacts)])).toEqual([
      ['plan', [a]],
      ['q3', [a]],
    ]);
    expect(searched.untagged).toMatchObject({ count: 0, artifacts: [] });
  });

  it('name the file of single-file artifacts in the lists', async () => {
    const file = await publish(h, cli.alice!, { 'Q3 numbers.CSV': 'a,b\n1,2\n' }, { kind: 'file', tags: ['data'] });
    const listed = (await call('alice', 'GET', '/artifacts?scope=mine&tag=data')).body.artifacts[0];
    expect(listed).toMatchObject({ id: file.body.artifactId, kind: 'file', fileName: 'Q3 numbers.CSV' });
    const site = (await call('alice', 'GET', '/artifacts?scope=mine&tag=design')).body.artifacts[0];
    expect(site.fileName).toBeNull();
  });

  it('follow who can see the list', async () => {
    await make('bob', 'Team plan', { tags: ['atlas'], team: 'atlas' });
    // Every member of a team sees its tags, viewers too; others do not.
    expect((await call('carol', 'GET', '/tags?team=atlas')).body.tags.map((entry: any) => entry.tag)).toEqual([
      'atlas',
    ]);
    expect((await call('dave', 'GET', '/tags?team=atlas')).body.error.code).toBe('TEAM_NOT_FOUND');
    // Tags of artifacts shared with someone are in their shared list, not in their own.
    await call('alice', 'POST', `/artifacts/${a}/shares`, { add: ['dave@team.example'] }, 'web');
    const shared = (await call('dave', 'GET', '/tags?scope=shared')).body;
    expect(shared.tags.map((entry: any) => entry.tag)).toEqual(['plan', 'q3']);
    expect((await call('dave', 'GET', '/tags?scope=mine')).body.tags).toEqual([]);
    expect((await h.fetch(`${h.appUrl}/api/v1/tags`)).status).toBe(401);
  });
});

describe('bulk tag edits', () => {
  it('add and remove tags on many artifacts, checking each one on its own', async () => {
    const mine = [await make('alice', 'One'), await make('alice', 'Two', { tags: ['keep'] })];
    const team = await make('bob', 'Team doc', { team: 'atlas' });
    const others = await make('dave', 'Not yours');
    const before = (await call('alice', 'GET', '/artifacts?scope=mine')).body.artifacts;
    const added = await call('alice', 'POST', '/artifacts/tags', {
      ids: [...mine, team, others, 'zzzzzzzzzzzz', mine[0]],
      add: ['Review'],
    });
    expect(added.status).toBe(200);
    expect(added.body.updated).toEqual([
      { id: mine[0], tags: ['review'], changed: true },
      { id: mine[1], tags: ['keep', 'review'], changed: true },
      { id: team, tags: ['review'], changed: true },
    ]);
    expect(added.body.failed).toEqual([
      { id: others, code: 'ARTIFACT_NOT_FOUND', message: expect.any(String) },
      { id: 'zzzzzzzzzzzz', code: 'ARTIFACT_NOT_FOUND', message: expect.any(String) },
    ]);
    expect((await call('dave', 'GET', `/artifacts/${others}`)).body.artifact.tags).toEqual([]);
    // Tagging is not an update: the list keeps its order.
    const after = (await call('alice', 'GET', '/artifacts?scope=mine')).body.artifacts;
    expect(ids(after)).toEqual(ids(before));
    expect(after.find((item: any) => item.id === mine[0]).updatedAt).toBe(
      before.find((item: any) => item.id === mine[0]).updatedAt,
    );

    const again = await call('alice', 'POST', '/artifacts/tags', { ids: [mine[0]], add: ['review'] });
    expect(again.body.updated).toEqual([{ id: mine[0], tags: ['review'], changed: false }]);
    const removed = await call('alice', 'POST', '/artifacts/tags', { ids: mine, remove: ['review', 'keep'] });
    expect(removed.body.updated.map((entry: any) => entry.tags)).toEqual([[], []]);
  });

  it('are not updates, and neither are edits of the description and tags of one artifact', async () => {
    const id = await make('alice', 'Quiet');
    const before = (await call('alice', 'GET', `/artifacts/${id}`)).body.artifact;
    h.advance(60_000);
    const edited = await call('alice', 'PATCH', `/artifacts/${id}`, {
      title: before.title,
      description: 'Now with a description',
      tags: ['quiet'],
    });
    expect(edited.body.artifact).toMatchObject({ tags: ['quiet'], updatedAt: before.updatedAt });
    // A new title is a change to the artifact.
    const renamed = await call('alice', 'PATCH', `/artifacts/${id}`, { title: 'Louder' });
    expect(renamed.body.artifact.updatedAt).not.toBe(before.updatedAt);
  });

  it('report artifacts that cannot take the change, and refuse bad requests', async () => {
    const full = await make('alice', 'Full', { tags: Array.from({ length: 10 }, (_, i) => `t${i}`) });
    const gone = await make('alice', 'Gone');
    const fine = await make('alice', 'Fine');
    await call('alice', 'DELETE', `/artifacts/${gone}`);
    const result = await call('alice', 'POST', '/artifacts/tags', { ids: [full, gone, fine], add: ['extra'] }, 'cli', {
      'accept-language': 'zh-CN',
    });
    expect(result.body.updated).toEqual([{ id: fine, tags: ['extra'], changed: true }]);
    expect(result.body.failed).toEqual([
      { id: full, code: 'TOO_MANY_TAGS', message: '一个产物最多 10 个标签。' },
      { id: gone, code: 'ARTIFACT_DELETED', message: expect.stringContaining('删除') },
    ]);

    const refuse = async (body: unknown) => (await call('alice', 'POST', '/artifacts/tags', body)).body.error.code;
    expect(await refuse({ ids: [], add: ['x'] })).toBe('INVALID_IDS');
    expect(await refuse({ ids: Array.from({ length: 301 }, (_, i) => `id${i}`), add: ['x'] })).toBe('INVALID_IDS');
    expect(await refuse({ ids: [1], add: ['x'] })).toBe('INVALID_IDS');
    expect(await refuse({ ids: [fine] })).toBe('INVALID_TAGS');
    expect(await refuse({ ids: [fine], add: ['a/b'] })).toBe('INVALID_TAGS');
    expect((await h.fetch(`${h.appUrl}/api/v1/artifacts/tags`, { method: 'POST' })).status).toBe(401);
    // From a browser, only the web app itself may send it.
    const crossSite = await h.fetch(`${h.appUrl}/api/v1/artifacts/tags`, {
      method: 'POST',
      headers: { cookie: web.alice!, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [fine], add: ['x'] }),
    });
    expect(crossSite.status).toBe(403);
  });

  it('follow team roles: members change team artifacts, viewers do not', async () => {
    const doc = await make('alice', 'Atlas brief', { team: 'atlas' });
    const byViewer = await call('carol', 'POST', '/artifacts/tags', { ids: [doc], add: ['x'] });
    expect(byViewer.body).toMatchObject({ updated: [], failed: [{ id: doc, code: 'ARTIFACT_NOT_FOUND' }] });
    const byMember = await call('bob', 'POST', '/artifacts/tags', { ids: [doc], add: ['brief'] });
    expect(byMember.body.updated).toEqual([{ id: doc, tags: ['brief'], changed: true }]);
  });

  it('point out a new tag that looks like a typo of one in use', async () => {
    const id = await make('alice', 'Typo');
    const result = await call('alice', 'POST', '/artifacts/tags', { ids: [id], add: ['desing', 'design'] });
    expect(result.body.warnings).toEqual([expect.objectContaining({ code: 'TAG_SIMILAR', tag: 'desing' })]);
  });
});

describe('renaming and removing a tag', () => {
  let personal: string[];
  let atlas: string;
  let zeta: string;

  it('renames it in every space the person manages, with a dry run first', async () => {
    personal = [
      await make('alice', 'Launch plan', { tags: ['launch'] }),
      await make('alice', 'Launch site', { tags: ['launch', 'web'] }),
      await make('alice', 'Old launch', { tags: ['launch'] }),
    ];
    await call('alice', 'DELETE', `/artifacts/${personal[2]}`);
    atlas = await make('bob', 'Atlas launch', { tags: ['launch'], team: 'atlas' });
    // Alice only views "zeta": its artifacts stay as they are.
    zeta = await make('bob', 'Zeta launch', { tags: ['launch'], team: 'zeta' });

    const preview = await call('alice', 'POST', '/tags/rename', { from: 'launch', to: 'Release', dryRun: true }, 'web');
    expect(preview.body).toEqual({
      ok: true,
      from: 'launch',
      to: 'release',
      renamed: 4,
      merge: false,
      dryRun: true,
      spaces: [
        { team: null, count: 3 },
        { team: { slug: 'atlas', name: 'Atlas' }, count: 1 },
      ],
    });
    expect((await call('alice', 'GET', `/artifacts/${personal[0]}`)).body.artifact.tags).toEqual(['launch']);

    const done = await call('alice', 'POST', '/tags/rename', { from: 'launch', to: 'release' }, 'web');
    expect(done.body).toMatchObject({ renamed: 4, dryRun: false });
    const tagsOf = async (who: string, id: string) => (await call(who, 'GET', `/artifacts/${id}`)).body.artifact.tags;
    expect(await tagsOf('alice', personal[0]!)).toEqual(['release']);
    expect(await tagsOf('alice', personal[1]!)).toEqual(['release', 'web']);
    expect(await tagsOf('alice', personal[2]!)).toEqual(['release']);
    expect(await tagsOf('bob', atlas)).toEqual(['release']);
    expect(await tagsOf('bob', zeta)).toEqual(['launch']);
    expect((await call('alice', 'POST', '/tags/rename', { from: 'launch', to: 'x' })).body.error.code).toBe(
      'TAG_NOT_FOUND',
    );
  });

  it('merges into a tag in use, which never puts an artifact over the limit', async () => {
    const full = await make('alice', 'Packed', { tags: ['web', ...Array.from({ length: 8 }, (_, i) => `p${i}`)] });
    await call('alice', 'POST', '/artifacts/tags', { ids: [full], add: ['release'] });
    const preview = await call('alice', 'POST', '/tags/rename', { from: 'web', to: 'release', dryRun: true });
    expect(preview.body).toMatchObject({ renamed: 2, merge: true });
    const merged = await call('alice', 'POST', '/tags/rename', { from: 'web', to: 'release' });
    expect(merged.body).toMatchObject({ renamed: 2, merge: true });
    // Both tags on one artifact become one.
    expect((await call('alice', 'GET', `/artifacts/${personal[1]}`)).body.artifact.tags).toEqual(['release']);
    const packed = (await call('alice', 'GET', `/artifacts/${full}`)).body.artifact.tags;
    expect(packed).toHaveLength(9);
    expect(packed[0]).toBe('release');
  });

  it('can be limited to one space, which must be one the person manages', async () => {
    const own = await make('bob', 'Bob notes', { tags: ['release'] });
    const inTeam = await call('bob', 'POST', '/tags/rename', { from: 'release', to: 'shipped', team: 'atlas' });
    expect(inTeam.body).toMatchObject({ renamed: 1, spaces: [{ team: { slug: 'atlas' }, count: 1 }] });
    expect((await call('bob', 'GET', `/artifacts/${own}`)).body.artifact.tags).toEqual(['release']);
    const personalOnly = await call('bob', 'POST', '/tags/rename', { from: 'release', to: 'out', scope: 'mine' });
    expect(personalOnly.body).toMatchObject({ renamed: 1, spaces: [{ team: null, count: 1 }] });

    const refuse = async (who: string, body: unknown) =>
      (await call(who, 'POST', '/tags/rename', body)).body.error.code;
    expect(await refuse('alice', { from: 'launch', to: 'x', team: 'zeta' })).toBe('TEAM_NOT_FOUND');
    expect(await refuse('carol', { from: 'shipped', to: 'x', team: 'atlas' })).toBe('TEAM_NOT_FOUND');
    expect(await refuse('dave', { from: 'shipped', to: 'x', team: 'atlas' })).toBe('TEAM_NOT_FOUND');
    // Carol manages no team: the tag of the team she views is not hers to change.
    expect(await refuse('carol', { from: 'shipped', to: 'x' })).toBe('TAG_NOT_FOUND');
    expect(await refuse('alice', { from: 'release', to: 'release' })).toBe('INVALID_TAGS');
    expect(await refuse('alice', { from: 'release', to: 'a/b' })).toBe('INVALID_TAGS');
    expect(await refuse('alice', { from: 'release', to: 'x', scope: 'everything' })).toBe('INVALID_SCOPE');
  });

  it('removes it from every artifact that has it', async () => {
    const preview = await call('alice', 'POST', '/tags/remove', { tag: 'release', dryRun: true }, 'web');
    expect(preview.body).toMatchObject({ removed: 4, dryRun: true, spaces: [{ team: null, count: 4 }] });
    const removed = await call('alice', 'POST', '/tags/remove', { tag: 'release' }, 'web');
    expect(removed.body).toMatchObject({ tag: 'release', removed: 4 });
    expect((await call('alice', 'GET', `/artifacts/${personal[0]}`)).body.artifact.tags).toEqual([]);
    expect((await call('alice', 'POST', '/tags/remove', { tag: 'release' })).body.error.code).toBe('TAG_NOT_FOUND');
    expect((await call('alice', 'POST', '/tags/remove', {})).body.error.code).toBe('INVALID_TAGS');
  });
});

describe('tag changes and access that changes', () => {
  it('leave artifacts an administrator took down as they are', async () => {
    const live = await make('alice', 'Live', { tags: ['takedown'] });
    const down = await make('alice', 'Down', { tags: ['takedown'] });
    const admin = await signIn(h, 'admin@example.com');
    const block = await h.fetch(`${h.appUrl}/api/v1/admin/artifacts/${down}/block`, {
      method: 'POST',
      headers: { cookie: admin, origin: h.appUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'test' }),
    });
    expect(block.status).toBe(200);
    const bulk = await call('alice', 'POST', '/artifacts/tags', { ids: [live, down], add: ['x'] });
    expect(bulk.body.failed).toEqual([{ id: down, code: 'ARTIFACT_BLOCKED', message: expect.any(String) }]);
    const renamed = await call('alice', 'POST', '/tags/rename', { from: 'takedown', to: 'kept' });
    expect(renamed.body).toMatchObject({ renamed: 1 });
    // Only the blocked one still has the tag: as far as the owner can change it, nothing has.
    expect((await call('alice', 'POST', '/tags/remove', { tag: 'takedown' })).body.error.code).toBe('TAG_NOT_FOUND');
  });

  it('follow team roles as they change', async () => {
    await call('alice', 'POST', '/teams', { slug: 'orbit', name: 'Orbit' }, 'web');
    await call(
      'alice',
      'POST',
      '/teams/orbit/members',
      { invite: [{ email: 'bob@team.example', role: 'member' }] },
      'web',
    );
    const doc = await make('bob', 'Orbit doc', { tags: ['orbital'], team: 'orbit' });
    expect((await call('bob', 'POST', '/artifacts/tags', { ids: [doc], add: ['moon'] })).body.updated).toHaveLength(1);
    const team = (await call('alice', 'GET', '/teams/orbit', undefined, 'web')).body.team;
    const bob = team.members.find((member: any) => member.email === 'bob@team.example').userId;
    await call('alice', 'PATCH', `/teams/orbit/members/${bob}`, { role: 'viewer' }, 'web');
    // As a viewer, Bob reads the team's tags but changes none of them.
    expect((await call('bob', 'GET', '/tags?team=orbit')).body.tags.map((entry: any) => entry.tag)).toEqual([
      'moon',
      'orbital',
    ]);
    const bulk = await call('bob', 'POST', '/artifacts/tags', { ids: [doc], add: ['sun'] });
    expect(bulk.body).toMatchObject({ updated: [], failed: [{ id: doc, code: 'ARTIFACT_NOT_FOUND' }] });
    expect(
      (await call('bob', 'POST', '/tags/rename', { from: 'moon', to: 'luna', team: 'orbit' })).body.error.code,
    ).toBe('TEAM_NOT_FOUND');
    expect((await call('bob', 'POST', '/tags/rename', { from: 'moon', to: 'luna' })).body.error.code).toBe(
      'TAG_NOT_FOUND',
    );
    // Removed from the team: not even its tags.
    await call('alice', 'DELETE', `/teams/orbit/members/${bob}`, undefined, 'web');
    expect((await call('bob', 'GET', '/tags?team=orbit')).body.error.code).toBe('TEAM_NOT_FOUND');
  });
});

describe('publish warnings', () => {
  it('point out a new artifact titled like one updated in the same space this week', async () => {
    const first = await publish(h, cli.alice!, page('Quarterly review 1'), { title: 'Quarterly review' });
    expect(first.body.warnings).toEqual([]);
    const second = await publish(h, cli.alice!, page('Quarterly review 2'), { title: 'quarterly  Review' });
    expect(second.body.warnings).toEqual([
      expect.objectContaining({
        code: 'SIMILAR_TITLE',
        artifactId: first.body.artifactId,
        viewUrl: first.body.viewUrl,
        title: 'Quarterly review',
      }),
    ]);
    expect(second.body.warnings[0].message).toContain(first.body.viewUrl);
    // Updates, other spaces and deleted artifacts are not compared.
    const update = await publish(h, cli.alice!, page('Quarterly review 3'), { artifactId: first.body.artifactId });
    expect(update.body.warnings).toEqual([]);
    const inTeam = await publish(h, cli.alice!, page('Quarterly review 4'), {
      title: 'Quarterly review',
      team: 'atlas',
    });
    expect(inTeam.body.warnings).toEqual([]);
    await call('alice', 'DELETE', `/artifacts/${first.body.artifactId}`);
    await call('alice', 'DELETE', `/artifacts/${second.body.artifactId}`);
    const later = await publish(h, cli.alice!, page('Quarterly review 5'), { title: 'Quarterly review' });
    expect(later.body.warnings).toEqual([]);
    // A week later, the same title is a new artifact as far as anyone can tell.
    h.advance(8 * 86_400_000);
    const nextWeek = await publish(h, cli.alice!, page('Quarterly review 6'), { title: 'Quarterly review' });
    expect(nextWeek.body.warnings).toEqual([]);
  });

  it('point out new tags that look like typos of tags in use, also when nothing else changed', async () => {
    await make('alice', 'Tagged', { tags: ['roadmap', 'ui'] });
    const typo = await publish(h, cli.alice!, page('Typo 1'), { title: 'Typo one', tags: ['roadmaps', 'uk'] });
    expect(typo.body.warnings).toEqual([
      expect.objectContaining({ code: 'TAG_SIMILAR', tag: 'roadmaps', existing: 'roadmap' }),
    ]);
    const same = await publish(h, cli.alice!, page('Typo 1'), {
      artifactId: typo.body.artifactId,
      tags: ['raodmap'],
    });
    expect(same.body).toMatchObject({ unchanged: true, tags: ['raodmap'] });
    expect(same.body.warnings).toEqual([expect.objectContaining({ code: 'TAG_SIMILAR', tag: 'raodmap' })]);
    // Another space has its own tags.
    const team = await publish(h, cli.alice!, page('Typo 2'), {
      title: 'Team typo',
      team: 'atlas',
      tags: ['roadmaps'],
    });
    expect(team.body.warnings).toEqual([]);
  });
});
