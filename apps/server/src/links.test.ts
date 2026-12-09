// Temporary links (design phase 2, section 1).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, contentUrl, cookieFrom, createHarness, type Harness, navigate, publish, signIn } from './testing';

let h: Harness;
let web: string;
let token: string;
let other: string;

beforeAll(async () => {
  h = await createHarness();
  web = await signIn(h, 'owner@team.example');
  token = await cliToken(h, web);
  other = await signIn(h, 'other@team.example');
});
afterAll(async () => {
  await h?.close();
});

const asWeb = (cookie: string) => ({
  cookie,
  origin: h.appUrl,
  'sec-fetch-site': 'same-origin',
  'content-type': 'application/json',
});

async function createLink(id: string, body: Record<string, unknown> = {}, cookie = web) {
  const response = await h.fetch(`${h.appUrl}/api/v1/artifacts/${id}/links`, {
    method: 'POST',
    headers: asWeb(cookie),
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

/** Opens a temporary link like a browser without an account. Returns the final response and the content cookie. */
async function follow(url: string): Promise<{ response: Response; cookie: string | null }> {
  const first = await h.fetch(url, { headers: navigate });
  const value = cookieFrom(first, '__Host-ac_content');
  if (first.status !== 302 || !value) return { response: first, cookie: null };
  const cookie = `__Host-ac_content=${value}`;
  const response = await h.fetch(new URL(first.headers.get('location')!, url).href, {
    headers: { ...navigate, cookie },
  });
  return { response, cookie };
}

const site = (marker: string) => ({ 'index.html': `<!doctype html><title>T</title><p>${marker}</p>` });

describe('temporary links', () => {
  it('open a private artifact without an account, and say when they no longer work', async () => {
    const { body } = await publish(h, token, site('secret-page'));
    const created = await createLink(body.artifactId, { expiresIn: '1d', label: 'For Bob' });
    expect(created.status).toBe(200);
    expect(created.body.url).toBe(contentUrl(body.artifactId, `/_artc/t/${created.body.url.split('/_artc/t/')[1]}`));
    expect(created.body.url).toMatch(/\/_artc\/t\/[A-Za-z0-9_-]{43}$/);
    expect(created.body.link).toMatchObject({ label: 'For Bob', status: 'active', version: null, uses: 0 });

    const opened = await follow(created.body.url);
    expect(opened.response.status).toBe(200);
    expect(await opened.response.text()).toContain('secret-page');

    // The cookie works for the rest of the site, and only for this artifact.
    const again = await h.fetch(contentUrl(body.artifactId, '/'), { headers: { ...navigate, cookie: opened.cookie! } });
    expect(again.status).toBe(200);
    const elsewhere = await publish(h, token, site('elsewhere'));
    const blocked = await h.fetch(contentUrl(elsewhere.body.artifactId, '/'), {
      headers: { ...navigate, cookie: opened.cookie! },
    });
    expect(blocked.status).toBe(302);

    const list = (await (
      await h.fetch(`${h.appUrl}/api/v1/artifacts/${body.artifactId}/links`, {
        headers: { authorization: `Bearer ${token}` },
      })
    ).json()) as any;
    expect(list.links[0]).toMatchObject({ id: created.body.link.id, uses: 1, createdBy: 'owner@team.example' });

    // Revoking (allowed from the CLI) ends it at once, for new visits and for the cookie already issued.
    const revoked = await h.fetch(`${h.appUrl}/api/v1/artifacts/${body.artifactId}/links/${created.body.link.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(revoked.status).toBe(200);
    const after = await h.fetch(contentUrl(body.artifactId, '/'), { headers: { ...navigate, cookie: opened.cookie! } });
    expect(after.status).toBe(410);
    const reopened = await h.fetch(created.body.url, { headers: navigate });
    expect(reopened.status).toBe(410);
    expect(await reopened.text()).toContain('no longer works');
  });

  it('expire, and the content cookie never outlives the link', async () => {
    const { body } = await publish(h, token, site('short-lived'));
    const created = await createLink(body.artifactId, { expiresIn: '1h' });
    const first = await h.fetch(created.body.url, { headers: navigate });
    const maxAge = Number(/Max-Age=(\d+)/i.exec(first.headers.get('set-cookie') ?? '')?.[1]);
    expect(maxAge).toBeLessThanOrEqual(3600);
    expect(maxAge).toBeGreaterThan(3500);

    h.advance(2 * 60 * 60 * 1000);
    expect((await h.fetch(created.body.url, { headers: navigate })).status).toBe(410);
    h.advance(-2 * 60 * 60 * 1000);
  });

  it('can be pinned to one version', async () => {
    const v1 = await publish(h, token, site('version-one'));
    await publish(h, token, site('version-two'), { artifactId: v1.body.artifactId });
    const created = await createLink(v1.body.artifactId, { version: 1 });
    const opened = await follow(created.body.url);
    expect(await opened.response.text()).toContain('version-one');
    // That cookie does not open the latest-version host.
    const latest = await h.fetch(contentUrl(v1.body.artifactId, '/'), {
      headers: { ...navigate, cookie: opened.cookie! },
    });
    expect(latest.status).toBe(302);
    expect((await createLink(v1.body.artifactId, { version: 9 })).body.error.code).toBe('INVALID_VERSION');
  });

  it('are created only in the web app, by people who manage the artifact, up to 20 at a time', async () => {
    const { body } = await publish(h, token, site('limits'));
    const fromCli = await h.fetch(`${h.appUrl}/api/v1/artifacts/${body.artifactId}/links`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(fromCli.status).toBe(403);
    expect((await createLink(body.artifactId, {}, other)).status).toBe(404);
    const otherList = await h.fetch(`${h.appUrl}/api/v1/artifacts/${body.artifactId}/links`, {
      headers: { cookie: other },
    });
    expect(otherList.status).toBe(404);
    expect((await createLink(body.artifactId, { expiresIn: '2w' })).body.error.code).toBe('INVALID_EXPIRY');

    for (let i = 0; i < 20; i += 1) expect((await createLink(body.artifactId)).status).toBe(200);
    expect((await createLink(body.artifactId)).body.error.code).toBe('TOO_MANY_LINKS');
  });

  it('stop working when the artifact is deleted', async () => {
    const { body } = await publish(h, token, site('deleted'));
    const created = await createLink(body.artifactId);
    await h.fetch(`${h.appUrl}/api/v1/artifacts/${body.artifactId}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
    });
    expect((await h.fetch(created.body.url, { headers: navigate })).status).toBe(410);
    expect(
      (await h.fetch(contentUrl(body.artifactId, '/_artc/t/not-a-real-token'), { headers: navigate })).status,
    ).toBe(410);
    // A link only works on its own artifact's host.
    const elsewhere = await publish(h, token, site('elsewhere'));
    const live = await createLink(elsewhere.body.artifactId);
    const moved = live.body.url.replace(elsewhere.body.artifactId, body.artifactId);
    expect((await h.fetch(moved, { headers: navigate })).status).toBe(410);
  });
});
