// Private access over time (design section 13): expired content cookies are renewed through the platform, and
// narrowing access takes effect immediately for people already looking at an artifact.
import type { Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BrowserServer, ENGINE, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

const page = (marker: string) => ({
  'index.html': `<!doctype html><title>Access</title><p id="marker">${marker}</p>`,
});

async function owner(method: string, path: string, body?: unknown) {
  const response = await s.h.fetch(`${s.appUrl}/api/v1/artifacts${path}`, {
    method,
    headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
}

async function markerIn(target: Page, inViewer: boolean): Promise<string | null> {
  const locator = inViewer ? target.frameLocator('iframe.viewer-frame').locator('#marker') : target.locator('#marker');
  return locator.textContent({ timeout: 8000 }).catch(() => null);
}

describe('content cookies', () => {
  it('are renewed through the platform after they expire, in the viewer and opened directly', async () => {
    const id = await s.publish(page('renewed'));
    const viewer = await s.owner.newPage();
    await viewer.goto(`${s.appUrl}/v/${id}`);
    expect(await markerIn(viewer, true)).toBe('renewed');
    const direct = await s.owner.newPage();
    await direct.goto(s.contentUrl(id, '/'));
    expect(await markerIn(direct, false)).toBe('renewed');

    // Content cookies last four hours. The browser still sends them; the server must refuse and renew them.
    s.h.advance(5 * 60 * 60 * 1000);
    await viewer.reload();
    expect(await markerIn(viewer, true)).toBe('renewed');
    await direct.reload();
    expect(await markerIn(direct, false)).toBe('renewed');
    await viewer.close();
    await direct.close();
  });
});

describe('narrowing access', () => {
  it('locks out someone a share is removed from, on their next request', async () => {
    const friend = 'friend@outside.example';
    const id = await s.publish(page('shared'), { shares: [friend] });
    const context = await s.context(friend);
    const viewer = await context.newPage();
    await viewer.goto(`${s.appUrl}/v/${id}`);
    expect(await markerIn(viewer, true)).toBe('shared');
    const direct = await context.newPage();
    await direct.goto(s.contentUrl(id, '/'));
    expect(await markerIn(direct, false)).toBe('shared');

    await owner('POST', `/${id}/shares`, { remove: [friend] });
    await direct.reload();
    expect(await markerIn(direct, false)).toBeNull();
    await viewer.reload();
    expect(await markerIn(viewer, true)).toBeNull();
    await context.close();
  });

  it('locks out anonymous visitors when a link artifact becomes private', async () => {
    const id = await s.publish(page('public'), { visibility: 'link' });
    const context = await s.context();
    const visitor = await context.newPage();
    await visitor.goto(s.contentUrl(id, '/'));
    expect(await markerIn(visitor, false)).toBe('public');

    await owner('PATCH', `/${id}`, { visibility: 'private' });
    await visitor.reload();
    expect(await markerIn(visitor, false)).toBeNull();
    await context.close();
  });
});

describe('browsers that refuse the content cookie inside the viewer', () => {
  // A real refusal: Firefox set to block third-party cookies, as Safari 18.5 to 26.1 and WebKit on Linux do for
  // partitioned cookies. (Playwright cannot intercept the redirect that sets the cookie, so it cannot fake one.)
  it.skipIf(ENGINE !== 'firefox')('offer the artifact in a new tab, where it opens', async () => {
    const id = await s.publish(page('fallback'));
    const strict = await s.launch({ firefoxUserPrefs: { 'network.cookie.cookieBehavior': 1 } });
    const context = await s.context('owner@team.example', strict);
    const viewer = await context.newPage();
    await viewer.goto(`${s.appUrl}/v/${id}`);
    const button = viewer.frameLocator('iframe.viewer-frame').locator('a', { hasText: 'Open in new tab' });
    await button.waitFor({ timeout: 15_000 });
    const [tab] = await Promise.all([context.waitForEvent('page'), button.click()]);
    expect(await markerIn(tab, false)).toBe('fallback');
    await strict.close();
  });
});
