// Malicious artifacts (design section 13): every attempt to reach another artifact, the viewer page or the platform
// must fail.
import type { Frame, FrameLocator, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BrowserServer, CONTENT_DOMAIN, ENGINE, startBrowserServer } from './server';

let s: BrowserServer;
/** A private artifact the owner has opened, so its content cookie exists in the browser. */
let victim: string;

beforeAll(async () => {
  s = await startBrowserServer();
  victim = await s.publish({
    'index.html': '<!doctype html><title>Victim</title><p id="ok">victim page</p>',
    'pixel.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
    'data.js': 'window.__victimSecret = "secret";',
  });
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/v/${victim}`);
  await page.frameLocator('iframe.viewer-frame').locator('#ok').waitFor({ timeout: 20_000 });
  await page.close();
});
afterAll(async () => {
  await s?.close();
});

/** A link-visible page that runs `script` and writes a JSON result into #out. */
async function attacker(script: string, extra: Record<string, string> = {}): Promise<string> {
  return s.publish(
    {
      'index.html': `<!doctype html><title>Attacker</title><pre id="out">pending</pre>
<script type="module">
const report = (value) => { document.getElementById('out').textContent = JSON.stringify(value); };
${script}
</script>`,
      ...extra,
    },
    { visibility: 'link' },
  );
}

async function result(target: Page | Frame | FrameLocator): Promise<any> {
  const out = target.locator('#out').filter({ hasNotText: 'pending' });
  return JSON.parse((await out.textContent({ timeout: 20_000 })) ?? 'null');
}

async function inViewer(id: string): Promise<{ page: Page; frame: FrameLocator }> {
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/v/${id}`);
  return { page, frame: page.frameLocator('iframe.viewer-frame') };
}

describe('reaching another artifact', () => {
  it('cannot load its private files as images, scripts or fetches', async () => {
    const target = (path: string) => JSON.stringify(s.contentUrl(victim, path));
    const id = await attacker(`
const load = (tag, src) => new Promise((resolve) => {
  const el = document.createElement(tag);
  el.onload = () => resolve('loaded');
  el.onerror = () => resolve('blocked');
  el.src = src;
  document.head.append(el);
});
const img = await load('img', ${target('/pixel.svg')});
const script = await load('script', ${target('/data.js')});
const opaque = await fetch(${target('/')}, { credentials: 'include', mode: 'no-cors' }).then((r) => r.type, () => 'blocked');
const cors = await fetch(${target('/')}, { credentials: 'include' }).then(() => 'read', () => 'blocked');
report({ img, script, secret: window.__victimSecret ?? null, opaque, cors });
`);
    const { page, frame } = await inViewer(id);
    const value = await result(frame);
    expect(value.img).toBe('blocked');
    expect(value.script).toBe('blocked');
    expect(value.secret).toBeNull();
    // A no-cors fetch never exposes the body; the server must also refuse it, which shows up as an error.
    expect(['blocked', 'opaque']).toContain(value.opaque);
    expect(value.cors).toBe('blocked');
    await page.close();
  });

  it('cannot frame its private pages', async () => {
    const id = await s.publish(
      {
        'index.html': `<!doctype html><title>Framer</title><iframe src=${JSON.stringify(s.contentUrl(victim, '/'))}></iframe>`,
      },
      { visibility: 'link' },
    );
    const page = await s.owner.newPage();
    // Firefox never fires `load` for a page whose frame was refused, so do not wait for it.
    await page.goto(s.contentUrl(id, '/'), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    const settled = (count: Promise<number>) =>
      Promise.race([count.catch(() => 0), new Promise<number>((resolve) => setTimeout(() => resolve(0), 3000))]);
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      expect(await settled(frame.locator('#ok').count())).toBe(0);
    }
    await page.close();
  });

  it('cannot use cookies to break into or break another artifact', async () => {
    const id = await attacker(`
document.cookie = '__Host-ac_content=forged; Path=/; Secure; SameSite=None';
document.cookie = '__Host-ac_content=forged; Domain=${CONTENT_DOMAIN}; Path=/; Secure; SameSite=None';
document.cookie = 'ac_content=forged; Domain=${CONTENT_DOMAIN}; Path=/; Secure; SameSite=None';
report({ done: true });
`);
    // A stranger who ran the attacker page still cannot open the victim.
    const stranger = await s.context();
    const page = await stranger.newPage();
    await page.goto(s.contentUrl(id, '/'));
    await result(page);
    await page.goto(s.contentUrl(victim, '/'));
    await page.waitForLoadState();
    expect(await page.locator('#ok').count()).toBe(0);
    await stranger.close();

    // The owner, after running it, still opens the victim normally.
    const own = await s.owner.newPage();
    await own.goto(s.contentUrl(id, '/'));
    await result(own);
    await own.close();
    const { page: viewer, frame } = await inViewer(victim);
    await frame.locator('#ok').waitFor({ timeout: 20_000 });
    await viewer.close();
  });
});

describe('reaching the viewer page and the platform', () => {
  it('cannot navigate the viewer page away', async () => {
    const id = await attacker(`
let outcome = 'navigated';
try { top.location.href = location.origin + '/escaped.html'; } catch { outcome = 'blocked'; }
report({ outcome });
`);
    const { page, frame } = await inViewer(id);
    const viewerUrl = page.url();
    await result(frame);
    await page.waitForTimeout(1500);
    expect(page.url()).toBe(viewerUrl);
    await page.close();
  });

  it('cannot send writes to the platform with the viewer’s session', async () => {
    const api = `https://${new URL(s.appUrl).host}/api/v1/artifacts/${victim}`;
    const id = await attacker(`
const send = (url, init) => fetch(url, { credentials: 'include', ...init }).then((r) => r.type === 'opaque' ? 'opaque' : r.status, () => 'blocked');
const del = await send(${JSON.stringify(api)}, { method: 'DELETE' });
const share = await send(${JSON.stringify(`${api}/shares`)}, { method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ add: ['attacker@evil.example'] }) });
const purge = await send(${JSON.stringify(`${api}/purge`)}, { method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ confirm: ${JSON.stringify(victim)} }) });
report({ del, share, purge });
`);
    // Opened top-level by the signed-in owner, and inside the viewer.
    const direct = await s.owner.newPage();
    await direct.goto(s.contentUrl(id, '/'));
    await result(direct);
    await direct.close();
    const { page, frame } = await inViewer(id);
    await result(frame);
    await page.close();

    const detail = await s.h.fetch(`${s.appUrl}/api/v1/artifacts/${victim}`, {
      headers: { authorization: `Bearer ${s.token}` },
    });
    const { artifact } = (await detail.json()) as any;
    expect(artifact.deletedAt).toBeNull();
    expect(artifact.shares).toEqual([]);
    expect(artifact.visibility).toBe('private');
  });

  it('cannot make the viewer save files without the user', async () => {
    // The page sends the message e1.js would send, without any click. The test does not touch the page until the
    // message has arrived: Playwright's own reads count as user actions in Chromium.
    const id = await attacker(`
setTimeout(() => {
  window.parent.postMessage({ ns: 'artc', type: 'download', name: '../../evil.exe', blob: new Blob(['MZ']) }, ${JSON.stringify(s.appUrl)});
  report({ sent: true });
}, 1000);
`);
    const page = await s.owner.newPage();
    const downloads: string[] = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    await page.goto(`${s.appUrl}/v/${id}`, { waitUntil: 'commit' });
    await page.waitForTimeout(4000);
    expect(downloads).toEqual([]);
    const prompt = page.locator('.dialog');
    await expect(prompt.textContent({ timeout: 5000 })).resolves.toContain('evil.exe');
    expect(await prompt.textContent()).not.toContain('../');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      prompt.locator('button', { hasText: 'Download' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('evil.exe');
    await page.close();
  });

  // Firefox and WebKit refuse service workers over the test certificate whatever the server does, so only Chromium
  // (launched to ignore certificate errors) shows the server's refusal.
  it.skipIf(ENGINE !== 'chromium')('cannot install a service worker', async () => {
    const id = await attacker(
      `
const outcome = await navigator.serviceWorker.register('/sw.js').then(() => 'registered', () => 'refused');
report({ outcome });
`,
      { 'sw.js': 'self.addEventListener("fetch", () => {});' },
    );
    const direct = await s.owner.newPage();
    await direct.goto(s.contentUrl(id, '/'));
    expect((await result(direct)).outcome).toBe('refused');
    await direct.close();
    const { page, frame } = await inViewer(id);
    expect((await result(frame)).outcome).toBe('refused');
    await page.close();
  });
});
