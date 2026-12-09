// Comments (design phase 2, section 3).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, createHarness, type Harness, publish, signIn } from './testing';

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

const page = (text: string) => ({ 'index.html': `<!doctype html><title>T</title><p>${text}</p>` });
const anchor = { exact: 'quarterly revenue', prefix: 'The ', suffix: ' grew' };

describe('comments', () => {
  it('are threads that people who can read the artifact start, answer and resolve', async () => {
    const id = (await publish(h, cli.owner!, page('The quarterly revenue grew.'), { shares: ['reader@team.example'] }))
      .body.artifactId;
    const started = await call('reader', 'POST', `/artifacts/${id}/comments`, {
      body: 'Which **quarter**?',
      version: 1,
      path: '/',
      anchor,
    });
    expect(started.status).toBe(200);
    const threadId = started.body.id as string;

    // The owner answers from the CLI as an agent.
    const answered = await call(
      'owner',
      'POST',
      `/comments/${threadId}/replies`,
      { body: 'Q3.', agent: 'Claude Code' },
      'cli',
    );
    expect(answered.status).toBe(200);

    const listed = (await call('reader', 'GET', `/artifacts/${id}/comments`)).body.threads;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: threadId,
      body: 'Which **quarter**?',
      anchor,
      path: '/',
      version: 1,
      resolved: false,
      byYou: true,
      canEdit: true,
      canDelete: true,
      canResolve: true,
      author: { email: 'reader@team.example' },
    });
    expect(listed[0].replies).toEqual([
      expect.objectContaining({ body: 'Q3.', via: 'agent', agentName: 'Claude Code', byYou: false, canDelete: false }),
    ]);

    // Resolving takes the thread out of the open list; the owner may reopen it.
    expect((await call('reader', 'PATCH', `/comments/${threadId}`, { resolved: true })).status).toBe(200);
    expect((await call('owner', 'GET', `/artifacts/${id}/comments`)).body.threads).toEqual([]);
    expect((await call('owner', 'GET', `/artifacts/${id}/comments?status=all`)).body.threads[0].resolved).toBe(true);
    expect((await call('owner', 'PATCH', `/comments/${threadId}`, { resolved: false })).status).toBe(200);

    // Only the author edits; the owner may delete anyone's comment.
    expect((await call('owner', 'PATCH', `/comments/${threadId}`, { body: 'Changed' })).body.error.code).toBe(
      'NOT_YOUR_COMMENT',
    );
    expect((await call('reader', 'PATCH', `/comments/${threadId}`, { body: 'Which quarter, exactly?' })).status).toBe(
      200,
    );
    const edited = (await call('owner', 'GET', `/artifacts/${id}/comments`)).body.threads[0];
    expect(edited.body).toBe('Which quarter, exactly?');
    expect(edited.editedAt).toBeTruthy();
    expect((await call('owner', 'DELETE', `/comments/${threadId}`)).status).toBe(200);
    expect((await call('owner', 'GET', `/artifacts/${id}/comments?status=all`)).body.threads).toEqual([]);
  });

  it('are closed to people who cannot read the artifact, and need a sign-in', async () => {
    const id = (await publish(h, cli.owner!, page('private'))).body.artifactId;
    expect((await call('other', 'GET', `/artifacts/${id}/comments`)).status).toBe(404);
    expect((await call('other', 'POST', `/artifacts/${id}/comments`, { body: 'hi' })).status).toBe(404);
    expect((await call(null, 'GET', `/artifacts/${id}/comments`)).status).toBe(401);

    // A `link` artifact: anyone signed in comments, on the latest version only.
    const open = (await publish(h, cli.owner!, page('open'), { visibility: 'link' })).body.artifactId;
    await publish(h, cli.owner!, page('open v2'), { artifactId: open });
    expect((await call('other', 'POST', `/artifacts/${open}/comments`, { body: 'Nice' })).status).toBe(200);
    expect((await call('other', 'POST', `/artifacts/${open}/comments`, { body: 'Old', version: 1 })).status).toBe(404);
    const listed = (await call('other', 'GET', `/artifacts/${open}/comments`)).body.threads;
    expect(listed[0]).toMatchObject({ version: 2, canResolve: true, canDelete: true });

    // People who reach it only through its public link see names, not other people's email addresses.
    await call('owner', 'POST', `/comments/${listed[0].id}/replies`, { body: 'Thanks' });
    const seen = (await call('other', 'GET', `/artifacts/${open}/comments`)).body.threads[0];
    expect(seen.author.email).toBe('other@team.example');
    expect(seen.replies[0].author.email).toBe('');
    const byOwner = (await call('owner', 'GET', `/artifacts/${open}/comments`)).body.threads[0];
    expect(byOwner.author.email).toBe('other@team.example');
  });

  it('validate what is posted', async () => {
    const id = (await publish(h, cli.owner!, page('validation'))).body.artifactId;
    expect((await call('owner', 'POST', `/artifacts/${id}/comments`, { body: '   ' })).body.error.code).toBe(
      'INVALID_COMMENT',
    );
    expect((await call('owner', 'POST', `/artifacts/${id}/comments`, { body: 'x'.repeat(5001) })).body.error.code).toBe(
      'INVALID_COMMENT',
    );
    expect(
      (await call('owner', 'POST', `/artifacts/${id}/comments`, { body: 'x', anchor: { exact: '' } })).body.error.code,
    ).toBe('INVALID_ANCHOR');
    expect((await call('owner', 'POST', `/artifacts/${id}/comments`, { body: 'x', version: 7 })).body.error.code).toBe(
      'INVALID_VERSION',
    );
    // Long quotes and context are cut, control characters removed.
    const long = await call('owner', 'POST', `/artifacts/${id}/comments`, {
      body: 'ok\u0000',
      anchor: { exact: 'a'.repeat(400), prefix: 'b'.repeat(50), suffix: 'c'.repeat(50) },
    });
    const thread = (await call('owner', 'GET', `/artifacts/${id}/comments`)).body.threads.find(
      (t: any) => t.id === long.body.id,
    );
    expect(thread.body).toBe('ok');
    expect([thread.anchor.exact.length, thread.anchor.prefix.length, thread.anchor.suffix.length]).toEqual([
      300, 32, 32,
    ]);
    // Replies go to threads, not to replies.
    const replyId = (await call('owner', 'POST', `/comments/${long.body.id}/replies`, { body: 'r' })).body.id;
    expect((await call('owner', 'POST', `/comments/${replyId}/replies`, { body: 'rr' })).body.error.code).toBe(
      'NOT_A_THREAD',
    );
  });

  it('are limited to 20 a minute per person', async () => {
    const id = (await publish(h, cli.owner!, page('limit'), { visibility: 'link' })).body.artifactId;
    let status = 200;
    for (let i = 0; i < 21 && status === 200; i += 1) {
      status = (await call('other', 'POST', `/artifacts/${id}/comments`, { body: `n${i}` })).status;
    }
    expect(status).toBe(429);
    h.advance(61_000);
    expect((await call('other', 'POST', `/artifacts/${id}/comments`, { body: 'later' })).status).toBe(200);
  });

  it('show as open-thread counts, and as a list of open threads for the people who manage the artifacts', async () => {
    const id = (await publish(h, cli.owner!, page('counted'), { shares: ['reader@team.example'] })).body.artifactId;
    await call('reader', 'POST', `/artifacts/${id}/comments`, { body: 'one' });
    await call('reader', 'POST', `/artifacts/${id}/comments`, { body: 'two' });
    const list = (await call('owner', 'GET', '/artifacts')).body.artifacts;
    expect(list.find((a: any) => a.id === id).openThreads).toBe(2);
    const open = (await call('owner', 'GET', '/comments', undefined, 'cli')).body.artifacts;
    expect(open.find((a: any) => a.artifactId === id).threads.map((t: any) => t.body)).toEqual(['one', 'two']);
    // People who do not manage it get nothing here.
    expect(
      (await call('reader', 'GET', '/comments')).body.artifacts.find((a: any) => a.artifactId === id),
    ).toBeUndefined();
  });
});
