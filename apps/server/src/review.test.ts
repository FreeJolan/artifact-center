// Regression tests for the security review of the server core. Each test names the finding it guards.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clientIp } from './platform/api';
import {
  APP,
  cliToken,
  contentUrl,
  cookieFrom,
  createHarness,
  type Harness,
  navigate,
  openPrivate,
  publish,
  sha256,
  signIn,
} from './testing';

let h: Harness;
let web: string;
let token: string;
let otherToken: string;

beforeAll(async () => {
  h = await createHarness();
  web = await signIn(h, 'owner@team.example');
  token = await cliToken(h, web);
  otherToken = await cliToken(h, await signIn(h, 'other@team.example'));
});

afterAll(async () => {
  await h?.close();
});

const site = { 'index.html': '<!doctype html><html><head><title>T</title></head><body>hi</body></html>' };
const asWeb = (cookie = web) => ({
  cookie,
  origin: APP,
  'sec-fetch-site': 'same-origin',
  'content-type': 'application/json',
});
const json = async (res: Response) => (await res.json()) as any;

describe('CLI and CI credentials stay CLI and CI credentials', () => {
  it('cannot use Better Auth endpoints, so they cannot be exchanged for a web session', async () => {
    const created = await json(
      await h.fetch(`${APP}/api/v1/tokens`, { method: 'POST', headers: asWeb(), body: JSON.stringify({ name: 'ci' }) }),
    );
    const credentials: Record<string, string>[] = [
      { authorization: `Bearer ${token}` },
      { 'x-api-key': created.token.key },
    ];
    for (const headers of credentials) {
      for (const [method, path] of [
        ['POST', '/api/auth/update-user'],
        ['GET', '/api/auth/list-sessions'],
        ['GET', '/api/auth/get-session'],
        ['GET', '/api/auth/api-key/list'],
      ] as const) {
        const res = await h.fetch(`${APP}${path}`, {
          method,
          headers: { ...headers, 'content-type': 'application/json' },
          body: method === 'POST' ? JSON.stringify({ name: 'x' }) : undefined,
        });
        expect(res.status).toBe(403);
        expect(res.headers.getSetCookie()).toEqual([]);
      }
    }
  });

  it('keeps endpoints that bypass the API disabled for browser sessions too', async () => {
    for (const path of ['/api/auth/list-sessions', '/api/auth/api-key/list']) {
      const res = await h.fetch(`${APP}${path}`, { headers: { cookie: web, origin: APP } });
      expect(res.status).toBe(404);
    }
  });
});

describe('uploads', () => {
  it('rejects a declared size that differs from stored content', async () => {
    const big = 'A'.repeat(1000);
    expect((await publish(h, token, { ...site, 'a.txt': big })).status).toBe(200);
    const res = await h.fetch(`${APP}/api/v1/uploads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'site',
        files: [
          { path: 'index.html', size: Buffer.byteLength(site['index.html']), sha256: sha256(site['index.html']) },
          { path: 'b.txt', size: 5, sha256: sha256(big) },
        ],
      }),
    });
    expect((await json(res)).error.code).toBe('SIZE_MISMATCH');
  });

  it('deduplicates per owner: other users must upload content themselves', async () => {
    const secret = 'Only the owner has these bytes';
    await publish(h, token, { ...site, 'mine.txt': secret });
    const res = await json(
      await h.fetch(`${APP}/api/v1/uploads`, {
        method: 'POST',
        headers: { authorization: `Bearer ${otherToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'file',
          files: [{ path: 'x.txt', size: Buffer.byteLength(secret), sha256: sha256(secret) }],
        }),
      }),
    );
    expect(res.plan.map((item: any) => item.sha256)).toEqual([sha256(secret)]);
    const complete = await h.fetch(`${APP}/api/v1/uploads/${res.uploadId}/complete`, {
      method: 'POST',
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect((await json(complete)).error.code).toBe('UPLOAD_INCOMPLETE');
  });

  it('scans content that was first published with --allow-secrets when it is reused without it', async () => {
    const secret = 'aws_access_key_id = AKIAIOSFODNN7EXAMPLE\n';
    expect((await publish(h, token, { ...site, 'config.txt': secret })).body.error.code).toBe('SECRET_DETECTED');
    expect((await publish(h, token, { ...site, 'config.txt': secret }, { allowSecrets: true })).status).toBe(200);
    expect((await publish(h, token, { ...site, 'notes.txt': secret })).body.error.code).toBe('SECRET_DETECTED');
    expect((await publish(h, otherToken, { ...site, 'notes.txt': secret })).body.error.code).toBe('SECRET_DETECTED');
  });

  it('counts unfinished uploads against the quota and limits how many can be open', async () => {
    const small = await createHarness({ USER_STORAGE_LIMIT_MB: '1' });
    try {
      const t = await cliToken(small, await signIn(small, 'q@team.example'));
      const half = 600 * 1024;
      const start = (n: number) =>
        small.fetch(`${small.appUrl}/api/v1/uploads`, {
          method: 'POST',
          headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'file', files: [{ path: 'a.bin', size: half, sha256: sha256(String(n)) }] }),
        });
      expect((await start(1)).status).toBe(200);
      expect((await json(await start(2))).error.code).toBe('QUOTA_EXCEEDED');
    } finally {
      await small.close();
    }
  });
});

describe('private access', () => {
  it('rejects a bootstrap token issued before access was narrowed', async () => {
    const { body } = await publish(h, token, site, { shares: ['bob@outside.example'] });
    const bob = await signIn(h, 'bob@outside.example');
    const open = await h.fetch(`${APP}/open/${body.artifactId}?path=%2F`, { headers: { cookie: bob } });
    const authUrl = open.headers.get('location')!;
    const removed = await h.fetch(`${APP}/api/v1/artifacts/${body.artifactId}/shares`, {
      method: 'POST',
      headers: asWeb(),
      body: JSON.stringify({ remove: ['bob@outside.example'] }),
    });
    expect(removed.status).toBe(200);
    const auth = await h.fetch(authUrl, { headers: navigate });
    expect(auth.status).toBe(403);
    expect(cookieFrom(auth, '__Host-ac_content')).toBeNull();
  });

  it('never redirects outside the content host', async () => {
    const { body } = await publish(h, token, site);
    for (const path of ['/\t/evil.example', '/\n/evil.example', '//evil.example', '/\\evil.example']) {
      const open = await h.fetch(`${APP}/open/${body.artifactId}?path=${encodeURIComponent(path)}`, {
        headers: { cookie: web },
      });
      const auth = await h.fetch(open.headers.get('location')!, { headers: navigate });
      const cookie = `__Host-ac_content=${cookieFrom(auth, '__Host-ac_content')}`;
      const check = await h.fetch(contentUrl(body.artifactId, auth.headers.get('location')!), {
        headers: { ...navigate, cookie },
      });
      expect(check.headers.get('location')).toBe('/');
    }
  });

  it('gives strangers only the latest-version host of a link artifact', async () => {
    const { body } = await publish(h, token, site);
    const id = body.artifactId;
    await h.fetch(`${APP}/api/v1/artifacts/${id}`, {
      method: 'PATCH',
      headers: asWeb(),
      body: JSON.stringify({ visibility: 'link' }),
    });
    const stranger = await signIn(h, 'stranger@team.example');
    const pinned = await openPrivate(h, stranger, id, 1);
    expect((pinned as Response).status).toBe(403);
    expect((await h.fetch(contentUrl(id), { headers: navigate })).status).toBe(200);
  });

  it('keeps the no-referrer policy on the platform redirect', async () => {
    const { body } = await publish(h, token, site);
    const open = await h.fetch(`${APP}/open/${body.artifactId}`, { headers: { cookie: web } });
    expect(open.headers.get('referrer-policy')).toBe('no-referrer');
  });
});

describe('roles and personal data', () => {
  it('stops demoted users from widening access', async () => {
    const admin = await signIn(h, 'admin@example.com');
    const memberWeb = await signIn(h, 'demoted@team.example');
    const memberToken = await cliToken(h, memberWeb);
    const { body } = await publish(h, memberToken, site);
    const users = await json(await h.fetch(`${APP}/api/v1/admin/users?q=demoted`, { headers: { cookie: admin } }));
    const id = users.users[0].id;
    await h.fetch(`${APP}/api/v1/admin/users/${id}`, {
      method: 'PATCH',
      headers: asWeb(admin),
      body: JSON.stringify({ role: 'viewer' }),
    });
    const share = await h.fetch(`${APP}/api/v1/artifacts/${body.artifactId}/shares`, {
      method: 'POST',
      headers: asWeb(memberWeb),
      body: JSON.stringify({ add: ['x@team.example'] }),
    });
    expect((await json(share)).error.code).toBe('PUBLISH_NOT_ALLOWED');
  });

  it('applies a removed allowlist rule to people already signed in', async () => {
    const admin = await signIn(h, 'admin@example.com');
    await h.fetch(`${APP}/api/v1/admin/signup-rules`, {
      method: 'POST',
      headers: asWeb(admin),
      body: JSON.stringify({ kind: 'email', value: 'temp@elsewhere.example' }),
    });
    const tempWeb = await signIn(h, 'temp@elsewhere.example');
    const temp = await cliToken(h, tempWeb);
    const removed = await json(
      await h.fetch(`${APP}/api/v1/admin/signup-rules`, {
        method: 'DELETE',
        headers: asWeb(admin),
        body: JSON.stringify({ kind: 'email', value: 'temp@elsewhere.example' }),
      }),
    );
    expect(removed.changed).toBe(1);
    const me = await json(await h.fetch(`${APP}/api/v1/me`, { headers: { authorization: `Bearer ${temp}` } }));
    expect(me.user).toBeNull();
  });

  it('does not show the owner email to people reaching a link artifact by its link', async () => {
    const { body } = await publish(h, token, site);
    await h.fetch(`${APP}/api/v1/artifacts/${body.artifactId}`, {
      method: 'PATCH',
      headers: asWeb(),
      body: JSON.stringify({ visibility: 'link' }),
    });
    const anonymous = await json(await h.fetch(`${APP}/api/v1/artifacts/${body.artifactId}`));
    expect(anonymous.artifact.owner).toBeNull();
    expect(JSON.stringify(anonymous)).not.toContain('owner@team.example');
  });

  it('takes the client address from the proxy, not from client-supplied headers', () => {
    const headers = new Headers({ 'x-real-ip': '1.1.1.1', 'x-forwarded-for': '1.1.1.1, 203.0.113.7' });
    expect(clientIp(headers, false)).toBe('203.0.113.7');
    expect(clientIp(new Headers({ 'x-real-ip': '198.51.100.2' }), true)).toBe('198.51.100.2');
  });
});

// Review of the web app (viewer and previews).
describe('viewer support', () => {
  it('opens the buttons of /embed pages in a new tab, which the viewer’s sandbox allows', async () => {
    const { body } = await publish(h, token, site);
    const blocked = await (await h.fetch(`${APP}/embed/${body.artifactId}?cookies=blocked&path=%2F`)).text();
    const signedOut = await (await h.fetch(`${APP}/embed/${body.artifactId}?path=%2F`)).text();
    for (const page of [blocked, signedOut]) {
      expect(page).toContain('target="_blank" rel="noopener"');
      expect(page).not.toContain('_top');
    }
  });

  it('serves a single file as a download when asked, even a kind browsers show', async () => {
    const { body } = await publish(h, token, { 'doc.pdf': '%PDF-1.4\n%%EOF\n' }, { kind: 'file', visibility: 'link' });
    // The viewer links to the root, which leads to the file and keeps the query.
    const root = await h.fetch(contentUrl(body.artifactId, '/?download=1'), { headers: navigate });
    expect(root.headers.get('location')).toBe('/doc.pdf?download=1');
    const shown = await h.fetch(contentUrl(body.artifactId, '/doc.pdf'), { headers: navigate });
    expect(shown.status).toBe(200);
    expect(shown.headers.get('content-disposition')).toBeNull();
    const downloaded = await h.fetch(contentUrl(body.artifactId, '/doc.pdf?download=1'), { headers: navigate });
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get('content-disposition')).toMatch(/^attachment;.*doc\.pdf/);
  });

  it('ignores the download switch on sites, where the query belongs to the page', async () => {
    const { body } = await publish(h, token, site, { visibility: 'link' });
    const page = await h.fetch(contentUrl(body.artifactId, '/?download=1'), { headers: navigate });
    expect(page.headers.get('content-disposition')).toBeNull();
    expect(page.headers.get('content-type')).toMatch(/^text\/html/);
  });
});
