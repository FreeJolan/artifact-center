import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  signIn,
} from './testing';

let h: Harness;
let web: string;
let token: string;

beforeAll(async () => {
  h = await createHarness();
  web = await signIn(h, 'owner@team.example');
  token = await cliToken(h, web);
});

afterAll(async () => {
  await h?.close();
});

const site = {
  'index.html': '<!doctype html><html><head><title>T</title></head><body>hello</body></html>',
  'app.js': 'console.log(1)',
};
const asWeb = () => ({ cookie: web, origin: APP, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' });

describe('private access', () => {
  it('redirects to the platform, exchanges a one-time token for a scoped cookie, and serves the page', async () => {
    const { body } = await publish(h, token, site);
    const id = body.artifactId;

    const first = await h.fetch(contentUrl(id), { headers: navigate });
    expect(first.status).toBe(302);
    expect(first.headers.get('location')).toBe(`${APP}/open/${id}?path=%2F`);
    const sub = await h.fetch(contentUrl(id, '/app.js'), {
      headers: { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script' },
    });
    expect(sub.status).toBe(401);

    const open = await h.fetch(first.headers.get('location')!, { headers: { cookie: web } });
    expect(open.status).toBe(302);
    const authUrl = open.headers.get('location')!;
    expect(authUrl).toMatch(new RegExp(`^http://${id}\\.localhost:8787/_artc/auth\\?t=`));

    const auth = await h.fetch(authUrl, { headers: navigate });
    expect(auth.status).toBe(302);
    const setCookie = auth.headers.getSetCookie().join('\n');
    expect(setCookie).toMatch(/__Host-ac_content=.*Secure.*HttpOnly.*SameSite=None.*Partitioned/);
    const cookie = `__Host-ac_content=${cookieFrom(auth, '__Host-ac_content')}`;

    const reused = await h.fetch(authUrl, { headers: navigate });
    expect(reused.status).toBe(403);

    const check = await h.fetch(contentUrl(id, auth.headers.get('location')!), { headers: { ...navigate, cookie } });
    expect(check.headers.get('location')).toBe('/');
    const blocked = await h.fetch(contentUrl(id, auth.headers.get('location')!), { headers: navigate });
    expect(blocked.headers.get('location')).toBe(`${APP}/open/${id}?path=%2F&cookies=blocked`);

    const page = await h.fetch(contentUrl(id), { headers: { ...navigate, cookie } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(`<head><script src="/_artc/e1.js" data-app="${APP}" async></script><title>T</title>`);
    expect(page.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(page.headers.get('content-security-policy')).toBe(`frame-ancestors 'self' ${APP}`);
    expect(page.headers.get('cache-control')).toBe('private, no-cache');
    expect(page.headers.get('access-control-allow-origin')).toBeNull();

    const script = await h.fetch(contentUrl(id, '/app.js'), {
      headers: { cookie, 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script', 'sec-fetch-site': 'same-origin' },
    });
    expect(script.status).toBe(200);
    expect(await script.text()).toBe('console.log(1)');
  });

  it('keeps cookies scoped to one artifact and one version host, and refuses sibling requests', async () => {
    const a = (await publish(h, token, site)).body.artifactId;
    const b = (await publish(h, token, { ...site, 'index.html': 'b' })).body.artifactId;
    const cookieA = (await openPrivate(h, web, a)) as string;
    expect(typeof cookieA).toBe('string');

    const onB = await h.fetch(contentUrl(b), { headers: { ...navigate, cookie: cookieA } });
    expect(onB.status).toBe(302);
    const onVersion = await h.fetch(contentUrl(a, '/', 1), { headers: { ...navigate, cookie: cookieA } });
    expect(onVersion.status).toBe(302);

    // A page on a sibling subdomain loading this artifact's script with the cookie attached (same-site request).
    const fromSibling = await h.fetch(contentUrl(a, '/app.js'), {
      headers: {
        cookie: cookieA,
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'script',
        'sec-fetch-site': 'same-site',
      },
    });
    expect(fromSibling.status).toBe(403);
  });

  it('invalidates cookies when access is narrowed', async () => {
    const { body } = await publish(h, token, site, { shares: ['friend@team.example'] });
    const id = body.artifactId;
    const friendWeb = await signIn(h, 'friend@team.example');
    const cookie = (await openPrivate(h, friendWeb, id)) as string;
    expect(typeof cookie).toBe('string');
    expect((await h.fetch(contentUrl(id), { headers: { ...navigate, cookie } })).status).toBe(200);

    const removed = await h.fetch(`${APP}/api/v1/artifacts/${id}/shares`, {
      method: 'POST',
      headers: asWeb(),
      body: JSON.stringify({ remove: ['friend@team.example'] }),
    });
    expect(removed.status).toBe(200);
    expect((await h.fetch(contentUrl(id), { headers: { ...navigate, cookie } })).status).toBe(302);
    const again = await openPrivate(h, friendWeb, id);
    expect((again as Response).status).toBe(403);
  });

  it('shows who owns an artifact to people without access, and sends embeds to a sign-in button', async () => {
    const { body } = await publish(h, token, site);
    const strangerWeb = await signIn(h, 'stranger@team.example');
    const denied = await h.fetch(`${APP}/open/${body.artifactId}`, { headers: { cookie: strangerWeb } });
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain('owner@team.example');
    const embed = await h.fetch(`${APP}/embed/${body.artifactId}`);
    expect(embed.status).toBe(401);
    expect(embed.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    const frame = await h.fetch(contentUrl(body.artifactId), { headers: { ...navigate, 'sec-fetch-dest': 'iframe' } });
    expect(frame.headers.get('location')).toBe(`${APP}/embed/${body.artifactId}?path=%2F`);
  });
});

describe('link artifacts', () => {
  it('serves the latest version publicly and keeps older versions private', async () => {
    const first = await publish(h, token, site);
    const id = first.body.artifactId;
    const widened = await h.fetch(`${APP}/api/v1/artifacts/${id}`, {
      method: 'PATCH',
      headers: asWeb(),
      body: JSON.stringify({ visibility: 'link' }),
    });
    expect(widened.status).toBe(200);
    await publish(h, token, { ...site, 'index.html': '<p>v2</p>' }, { artifactId: id });
    const latest = await h.fetch(contentUrl(id), { headers: navigate });
    expect(latest.status).toBe(200);
    expect(latest.headers.get('access-control-allow-origin')).toBe('*');
    expect(latest.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(await latest.text()).toContain('v2');
    expect((await h.fetch(contentUrl(id, '/', 1), { headers: navigate })).status).toBe(302);
    expect((await h.fetch(contentUrl(id, '/', 9), { headers: navigate })).status).toBe(404);
  });
});

describe('serving', () => {
  it('resolves directories, SPA routes, single files and ranges', async () => {
    const { body } = await publish(h, token, {
      'index.html': 'home',
      'docs/index.html': 'docs',
      '404.html': 'missing',
    });
    const cookie = (await openPrivate(h, web, body.artifactId)) as string;
    const get = (path: string, extra: Record<string, string> = {}) =>
      h.fetch(contentUrl(body.artifactId, path), { headers: { ...navigate, cookie, ...extra } });
    expect((await get('/docs')).headers.get('location')).toBe('/docs/');
    expect(await (await get('/docs/')).text()).toBe(`<script src="/_artc/e1.js" data-app="${APP}" async></script>docs`);
    const missing = await get('/nope');
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain('missing');
    // The URL parser resolves dot segments itself; encoded separators reach the gateway and must be refused.
    expect((await get('/%2e%2e/etc')).status).toBe(404);
    expect((await get('/docs%2findex.html')).status).toBe(400);
    expect((await get('/docs%5cindex.html')).status).toBe(400);

    const spa = await publish(h, token, { 'index.html': 'spa', 'assets/a.js': 'x' }, { routing: 'spa' });
    const spaCookie = (await openPrivate(h, web, spa.body.artifactId)) as string;
    const route = await h.fetch(contentUrl(spa.body.artifactId, '/settings/profile'), {
      headers: { ...navigate, cookie: spaCookie },
    });
    expect(await route.text()).toContain('spa');
    const asset = await h.fetch(contentUrl(spa.body.artifactId, '/assets/missing.js'), {
      headers: { cookie: spaCookie, 'sec-fetch-mode': 'no-cors', 'sec-fetch-site': 'same-origin' },
    });
    expect(asset.status).toBe(404);

    const file = await publish(h, token, { 'notes 1.txt': '0123456789' }, { kind: 'file' });
    const fileCookie = (await openPrivate(h, web, file.body.artifactId)) as string;
    const root = await h.fetch(contentUrl(file.body.artifactId), { headers: { ...navigate, cookie: fileCookie } });
    expect(root.headers.get('location')).toBe('/notes%201.txt');
    const ranged = await h.fetch(contentUrl(file.body.artifactId, '/notes%201.txt'), {
      headers: { ...navigate, cookie: fileCookie, range: 'bytes=2-5' },
    });
    expect(ranged.status).toBe(206);
    expect(await ranged.text()).toBe('2345');
    expect(ranged.headers.get('content-disposition')).toMatch(/^attachment; filename="notes 1.txt"/);
  });

  it('refuses service workers, writes and unknown hosts', async () => {
    const { body } = await publish(h, token, site);
    const cookie = (await openPrivate(h, web, body.artifactId)) as string;
    const sw = await h.fetch(contentUrl(body.artifactId, '/app.js'), {
      headers: { cookie, 'service-worker': 'script' },
    });
    expect(sw.status).toBe(403);
    const post = await h.fetch(contentUrl(body.artifactId), { method: 'POST', headers: { cookie } });
    expect(post.status).toBe(405);
    expect((await h.fetch('http://evil.example/')).status).toBe(404);
    expect((await h.fetch('http://x.abc.localhost:8787/')).status).toBe(404);
    const apex = await h.fetch(`http://localhost:8787/api/v1/me`);
    expect(apex.status).toBe(200);
  });

  it('answers deleted and blocked artifacts with 410 and 451', async () => {
    const adminWeb = await signIn(h, 'admin@example.com');
    const one = (await publish(h, token, site)).body.artifactId;
    const two = (await publish(h, token, site)).body.artifactId;
    await h.fetch(`${APP}/api/v1/artifacts/${one}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
    });
    expect((await h.fetch(contentUrl(one), { headers: navigate })).status).toBe(410);
    const block = await h.fetch(`${APP}/api/v1/admin/artifacts/${two}/block`, {
      method: 'POST',
      headers: { cookie: adminWeb, origin: APP, 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'test' }),
    });
    expect(block.status).toBe(200);
    const blocked = await h.fetch(contentUrl(two), { headers: navigate });
    expect(blocked.status).toBe(451);
    expect(blocked.headers.get('content-security-policy')).toContain('sandbox');
  });
});

describe('cron', () => {
  it('requires the cron secret and cleans up expired sessions', async () => {
    expect((await h.fetch(`${APP}/api/cron/hourly`)).status).toBe(401);
    h.advance(25 * 60 * 60 * 1000);
    const res = await h.fetch(`${APP}/api/cron/hourly`, { headers: { authorization: 'Bearer cron-secret' } });
    expect(res.status).toBe(200);
    expect((await res.json()) as any).toMatchObject({ ok: true, uploads: expect.any(Number) });
  });
});

describe('server timing and the file cache', () => {
  async function pageTiming(env: Record<string, string>, requests: number): Promise<string[]> {
    const h = await createHarness(env);
    try {
      const token = await cliToken(h, await signIn(h, 'timing@team.example'));
      const { body } = await publish(
        h,
        token,
        { 'index.html': '<!doctype html><title>T</title>' },
        { visibility: 'link' },
      );
      const timings: string[] = [];
      for (let i = 0; i < requests; i += 1) {
        const response = await h.fetch(contentUrl(body.artifactId, '/'), { headers: navigate });
        expect(response.status).toBe(200);
        expect(await response.text()).toContain('<title>T</title>');
        timings.push(response.headers.get('server-timing') ?? '');
      }
      timings.push((await h.fetch(`${h.appUrl}/healthz`)).headers.get('server-timing') ?? '');
      return timings;
    } finally {
      await h.close();
    }
  }

  it('reports the time spent in the app, the database and storage', async () => {
    const [page, health] = await pageTiming({ BLOB_CACHE_MB: '0' }, 1);
    expect(page).toMatch(/^app;dur=\d+\.\d/);
    expect(page).toMatch(/db;dur=\d+\.\d/);
    expect(page).toMatch(/storage;dur=\d+\.\d/);
    expect(health).toMatch(/^app;dur=/);
  });

  it('serves small files again from memory', async () => {
    const [first, second] = await pageTiming({}, 2);
    expect(second).not.toMatch(/storage;/);
    expect(first).toMatch(/^app;dur=/);
  });
});
