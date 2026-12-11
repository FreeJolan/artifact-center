// The MCP server (design "later", section 3).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, contentUrl, createHarness, type Harness, navigate, signIn } from './testing';

let h: Harness;
let web: string;
let key: string;
let session: string;

beforeAll(async () => {
  h = await createHarness();
  web = await signIn(h, 'agent-owner@team.example');
  session = await cliToken(h, web);
  const created = await h.fetch(`${h.appUrl}/api/v1/tokens`, {
    method: 'POST',
    headers: { cookie: web, origin: h.appUrl, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'MCP', expiresInDays: 30 }),
  });
  key = ((await created.json()) as any).token.key;
});
afterAll(async () => {
  await h?.close();
});

let nextId = 1;
async function rpc(method: string, params?: unknown, token = key, extra: Record<string, string> = {}) {
  const response = await h.fetch(`${h.appUrl}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...extra,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
  return { status: response.status, body: response.status === 202 ? null : ((await response.json()) as any) };
}
const call = async (name: string, args: Record<string, unknown> = {}, token = key) => {
  const response = await rpc('tools/call', { name, arguments: args }, token);
  return response.body.result as { content: { text: string }[]; structuredContent: any; isError?: boolean };
};

describe('the MCP server', () => {
  it('initializes and lists its tools', async () => {
    const init = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(init.body.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'artifact-center' },
    });
    const notified = await h.fetch(`${h.appUrl}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    expect(notified.status).toBe(202);
    const tools = (await rpc('tools/list')).body.result.tools.map((tool: any) => tool.name);
    expect(tools).toEqual([
      'publish',
      'list',
      'tags',
      'tag',
      'info',
      'remove',
      'restore',
      'views',
      'comments',
      'reply',
      'whoami',
    ]);
    expect((await rpc('nope')).body.error.code).toBe(-32601);
  });

  it('publishes, updates and lists artifacts with an access token or a CLI session', async () => {
    const first = await call('publish', {
      files: [
        { path: 'index.html', text: '<!doctype html><title>MCP page</title><p id="m">from mcp</p>' },
        { path: 'logo.png', base64: Buffer.from([137, 80, 78, 71]).toString('base64') },
      ],
      title: 'MCP page',
      description: 'Published over MCP',
      visibility: 'link',
    });
    expect(first.isError).toBeUndefined();
    const published = first.structuredContent;
    expect(published).toMatchObject({ ok: true, version: 1, kind: 'site', visibility: 'link', title: 'MCP page' });
    expect(JSON.parse(first.content[0]!.text).artifactId).toBe(published.artifactId);
    const page = await h.fetch(contentUrl(published.artifactId, '/'), { headers: navigate });
    expect(await page.text()).toContain('from mcp');

    const second = (
      await call('publish', { files: [{ path: 'index.html', text: '<p>v2</p>' }], update: published.viewUrl }, session)
    ).structuredContent;
    expect(second).toMatchObject({ artifactId: published.artifactId, version: 2 });

    const listed = (await call('list', { search: 'mcp' })).structuredContent;
    expect(listed.artifacts.map((a: any) => a.id)).toContain(published.artifactId);
    expect((await call('info', { link: published.artifactId })).structuredContent.versions).toHaveLength(2);
    expect((await call('whoami')).structuredContent.user.email).toBe('agent-owner@team.example');
  });

  it('reports tool errors as results, and refuses missing tokens and foreign origins', async () => {
    const bad = await call('info', { link: 'not a link' });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toContain('Not an artifact link');
    const widen = await call('publish', { files: [{ path: 'a.html', text: 'x' }], share: ['x@team.example'] });
    expect(widen.isError).toBeUndefined();
    const update = await call('publish', {
      files: [{ path: 'a.html', text: 'y' }],
      update: widen.structuredContent.artifactId,
      visibility: 'link',
    });
    expect(update).toMatchObject({ isError: true });
    expect(update.content[0]!.text).toContain('ACCESS_EXPAND_FORBIDDEN');

    // A publish that fails leaves no open upload behind, so retries are not blocked.
    const refused = await call('publish', {
      files: [{ path: 'notes.txt', text: `key = AKIA${'Q'.repeat(16)}` }],
    });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.content[0]!.text).toContain('SECRET_DETECTED');
    const open = await h.ctx.db.execute(`SELECT count(*)::int AS n FROM uploads WHERE status = 'open'`);
    expect((open.rows[0] as { n: number }).n).toBe(0);
    // Bodies are capped before they are read.
    const huge = await h.fetch(`${h.appUrl}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'x'.repeat(29 * 1024 * 1024) }),
    });
    expect(huge.status).toBe(413);

    expect((await rpc('ping', {}, 'wrong-token')).status).toBe(401);
    expect((await rpc('ping', {}, key, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await h.fetch(`${h.appUrl}/mcp`)).status).toBe(405);
  });

  it('lists tags in use, tags an artifact, and filters by several tags or none', async () => {
    const page = (text: string) => [{ path: 'index.html', text: `<!doctype html><title>${text}</title>` }];
    const both = (await call('publish', { files: page('Both'), tags: ['alpha', 'beta'] })).structuredContent;
    await call('publish', { files: page('Alpha only'), tags: ['alpha'] });
    const none = (await call('publish', { files: page('No tags') })).structuredContent;
    const tags = (await call('tags')).structuredContent;
    expect(tags.tags.map((entry: any) => [entry.tag, entry.count])).toEqual([
      ['alpha', 2],
      ['beta', 1],
    ]);
    const listed = (await call('list', { tags: ['alpha', 'beta'] })).structuredContent;
    expect(listed.artifacts.map((item: any) => item.id)).toEqual([both.artifactId]);
    const untagged = (await call('list', { untagged: true })).structuredContent;
    expect(untagged.artifacts.map((item: any) => item.id)).toContain(none.artifactId);
    const tagged = (await call('tag', { link: none.viewUrl, add: ['alphas'] })).structuredContent;
    expect(tagged).toMatchObject({ tags: ['alphas'], warnings: [{ code: 'TAG_SIMILAR', existing: 'alpha' }] });
    const refused = await call('tag', { link: 'zzzzzzzzzzzz', add: ['x'] });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.content[0]!.text).toContain('ARTIFACT_NOT_FOUND');
  });
});
