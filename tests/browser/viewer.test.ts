// The web viewer and the content gateway in a real browser: previews of untrusted files, embedded sites, and the
// isolation between artifacts.
import type { Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

async function openViewer(id: string, query = ''): Promise<Page> {
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/v/${id}${query}`);
  return page;
}

describe('Markdown previews', () => {
  it('cannot use the app’s styles to draw over the page', async () => {
    const id = await s.publish(
      {
        'evil.md': [
          '# Report',
          '<span class="hljs overlay"><span class="hljs dialog"><span class="dialog-title">Your session has expired</span>',
          '<a href="https://evil.example/login" class="button button-primary">Sign in again</a></span></span>',
          '',
          '```js',
          'const answer = 42;',
          '```',
        ].join('\n'),
      },
      { kind: 'file' },
    );
    const page = await openViewer(id);
    await page.waitForSelector('.markdown');
    const classes = await page.$$eval('.markdown [class]', (nodes) =>
      nodes.map((node) => `${node.tagName.toLowerCase()}.${node.getAttribute('class')}`),
    );
    // Only fenced code keeps a class (its language, then highlighting adds hljs classes inside it).
    for (const entry of classes) expect(entry).toMatch(/^(code\.language-js hljs|span\.hljs-[\w-]+)$/);
    expect(await page.locator('.overlay, .dialog').count()).toBe(0);
    expect(await page.$eval('.markdown', (node) => getComputedStyle(node).contain)).toContain('paint');
    await page.close();
  });

  it('follows fragment links within the preview without reloading it', async () => {
    const filler = Array.from({ length: 80 }, (_, i) => `Paragraph ${i}.`).join('\n\n');
    const id = await s.publish(
      { 'guide.md': `# Guide\n\n[Jump to details](#details)\n\n${filler}\n\n## Details\n\nHere.\n\n${filler}\n` },
      { kind: 'file' },
    );
    const page = await openViewer(id);
    await page.waitForSelector('.markdown');
    const previews: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/preview')) previews.push(request.url());
    });
    const before = page.url();
    await page.click('text=Jump to details');
    await page.waitForTimeout(500);
    expect(previews).toEqual([]);
    expect(page.url()).toBe(before);
    const top = await page.$eval('#user-content-details', (node) => node.getBoundingClientRect().top);
    expect(top).toBeGreaterThanOrEqual(-1);
    expect(top).toBeLessThan(300);
    await page.close();
  });
});

describe('file previews', () => {
  it('shows each version with its own kind of file', async () => {
    const id = await s.publish({ 'data.csv': 'name,score\nalice,1\nbob,2\n' }, { kind: 'file' });
    await s.publish({ 'notes.md': '# Notes\n' }, { kind: 'file', artifactId: id });
    const page = await openViewer(id, '?v=1');
    await page.waitForSelector('.data-table');
    expect(await page.locator('.markdown').count()).toBe(0);
    expect(await page.locator('.data-table td').allTextContents()).toEqual(['alice', '1', 'bob', '2']);
    await page.close();
  });

  it('keeps wide and long tables bounded', async () => {
    const wide = await s.publish({ 'wide.csv': `${','.repeat(200_000)}\n1,2\n` }, { kind: 'file' });
    const started = Date.now();
    const page = await openViewer(wide);
    await page.waitForSelector('.data-table', { timeout: 15_000 });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await page.locator('.data-table th').count()).toBe(100);
    await expect(page.locator('.hint').allTextContents()).resolves.toContain('Showing the first 100 columns.');

    const rows = Array.from({ length: 2500 }, (_, i) => `${i},x`).join('\n');
    const long = await s.publish({ 'long.csv': `n,v\n${rows}\n` }, { kind: 'file' });
    await page.goto(`${s.appUrl}/v/${long}`);
    await page.waitForSelector('.data-table');
    expect(await page.locator('.data-table tbody tr').count()).toBe(2000);
    await expect(page.locator('.hint').allTextContents()).resolves.toContain('Showing the first 2000 rows.');
    await page.close();
  });

  it('shows PDFs in a frame the browser’s PDF viewer can run in, and keeps the sandbox for everything else', async () => {
    const pdf = await s.publish({ 'doc.pdf': '%PDF-1.4\n%%EOF\n' }, { kind: 'file' });
    const image = await s.publish({ 'pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' }, { kind: 'file' });
    const site = await s.publish({ 'index.html': '<!doctype html><title>Site</title>' });
    for (const [id, sandboxed] of [
      [pdf, false],
      [image, true],
      [site, true],
    ] as const) {
      const page = await openViewer(id);
      const frame = await page.waitForSelector('iframe.viewer-frame');
      expect(await frame.getAttribute('sandbox')).toEqual(sandboxed ? expect.stringContaining('allow-scripts') : null);
      await page.close();
    }
  });

  it('offers a download of the file shown', async () => {
    const id = await s.publish({ 'doc.pdf': '%PDF-1.4\n%%EOF\n' }, { kind: 'file', visibility: 'link' });
    const page = await openViewer(id);
    const href = await page.locator('.viewer-actions a', { hasText: 'Download' }).getAttribute('href');
    expect(href).toBe(s.contentUrl(id, '/?download=1'));
    const response = await page.request.get(href!);
    expect(response.headers()['content-disposition']).toMatch(/^attachment;/);
    await page.close();
  });
});

describe('sites in the viewer', () => {
  it('follows the address a page settles on, without flooding the history', async () => {
    const id = await s.publish(
      {
        'index.html':
          '<!doctype html><title>Flood</title><script>addEventListener("load",()=>setTimeout(()=>{for(let i=0;i<400;i++)history.replaceState(null,"","/#s"+i)},300))</script>',
      },
      { visibility: 'link' },
    );
    const page = await s.owner.newPage();
    await page.addInitScript(() => {
      if (window.top !== window) return;
      const original = history.replaceState;
      (window as any).__replaced = 0;
      history.replaceState = function (...args) {
        (window as any).__replaced += 1;
        return original.apply(this, args as Parameters<History['replaceState']>);
      };
    });
    await page.goto(`${s.appUrl}/v/${id}`);
    await page.waitForFunction(() => new URL(location.href).searchParams.get('path') === '/#s399', null, {
      timeout: 10_000,
    });
    expect(await page.evaluate(() => (window as any).__replaced)).toBeLessThanOrEqual(3);
    await page.close();
  });

  it('opens SVG links and links targeting the top window in a new tab', async () => {
    await s.owner.route('https://example.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: 'outside' }),
    );
    const id = await s.publish(
      {
        'index.html': `<!doctype html><title>Links</title>
<svg width="200" height="100"><a href="https://example.com/from-svg"><rect id="svg-link" width="200" height="100"/></a></svg>
<a id="local" href="/other.html" target="_top">Other page</a>`,
        'other.html': '<!doctype html><title>Other</title>',
      },
      { visibility: 'link' },
    );
    const page = await openViewer(id);
    const frame = page.frameLocator('iframe.viewer-frame');
    await frame.locator('#svg-link').waitFor();
    // Link handling starts after the handshake with the viewer.
    await page.waitForTimeout(500);
    const [svgTab] = await Promise.all([s.owner.waitForEvent('page'), frame.locator('#svg-link').click()]);
    expect(svgTab.url()).toBe('https://example.com/from-svg');
    await svgTab.close();
    const [topTab] = await Promise.all([s.owner.waitForEvent('page'), frame.locator('#local').click()]);
    await topTab.waitForLoadState();
    expect(topTab.url()).toBe(s.contentUrl(id, '/other.html'));
    await topTab.close();
    await page.close();
  });

  it('reopens a private hash-routed site on the same route', async () => {
    const id = await s.publish({
      'index.html':
        '<!doctype html><title>Hash app</title><p id="route"></p><script>document.getElementById("route").textContent=location.hash</script>',
    });
    const page = await openViewer(id, `?path=${encodeURIComponent('/#/settings')}`);
    const route = page.frameLocator('iframe.viewer-frame').locator('#route');
    await expect(route.textContent({ timeout: 15_000 })).resolves.toBe('#/settings');
    await page.close();
  });
});

describe('isolation between artifacts', () => {
  it('a page cannot load another artifact’s private files, even when the viewer can open them', async () => {
    const secret = await s.publish({
      'index.html': '<!doctype html><title>Secret</title><p id="ok">secret page</p>',
      'pixel.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
    });
    // Open the private artifact first, so that its content cookie exists in the platform's partition.
    const first = await openViewer(secret);
    await first.frameLocator('iframe.viewer-frame').locator('#ok').waitFor({ timeout: 15_000 });
    await first.close();

    const prober = await s.publish(
      {
        'index.html': `<!doctype html><title>Prober</title><p id="img">pending</p><p id="fetch">pending</p>
<script>
const target = ${JSON.stringify(s.contentUrl(secret, '/pixel.svg'))};
const img = new Image();
img.onload = () => { document.getElementById('img').textContent = 'loaded'; };
img.onerror = () => { document.getElementById('img').textContent = 'blocked'; };
img.src = target;
fetch(target, { credentials: 'include', mode: 'no-cors' })
  .then((r) => { document.getElementById('fetch').textContent = 'opaque:' + r.type; })
  .catch(() => { document.getElementById('fetch').textContent = 'blocked'; });
</script>`,
      },
      { visibility: 'link' },
    );
    const page = await openViewer(prober);
    const frame = page.frameLocator('iframe.viewer-frame');
    await expect(
      frame.locator('#img').filter({ hasNotText: 'pending' }).textContent({ timeout: 10_000 }),
    ).resolves.toBe('blocked');
    // A no-cors fetch never exposes the body; the server must also refuse it (CORP / Fetch Metadata).
    await expect(
      frame.locator('#fetch').filter({ hasNotText: 'pending' }).textContent({ timeout: 10_000 }),
    ).resolves.toMatch(/^(blocked|opaque:opaque)$/);
    await page.close();
  });

  it('a page cannot frame another artifact’s private pages', async () => {
    const victim = await s.publish({ 'index.html': '<!doctype html><title>Victim</title><p id="v">victim</p>' });
    const framer = await s.publish(
      {
        'index.html': `<!doctype html><title>Framer</title><iframe id="f" src=${JSON.stringify(s.contentUrl(victim, '/'))}></iframe>`,
      },
      { visibility: 'link' },
    );
    const page = await s.owner.newPage();
    await page.goto(s.contentUrl(framer, '/'));
    await page.waitForTimeout(1500);
    const inner = page.frames().find((frame) => frame.url().startsWith(s.contentUrl(victim, '/')));
    const text = inner
      ? await inner
          .locator('#v')
          .textContent({ timeout: 1000 })
          .catch(() => null)
      : null;
    expect(text).toBeNull();
    await page.close();
  });
});

describe('home page', () => {
  it('shows the row clicked last, even when an earlier one answers later, and updates rows in place', async () => {
    const page = await s.owner.newPage();
    const alpha = await s.publish({ 'index.html': '<!doctype html><title>Alpha</title>' }, { title: 'Alpha' });
    await s.publish({ 'index.html': '<!doctype html><title>Beta</title>' }, { title: 'Beta' });
    await page.route(`**/api/v1/artifacts/${alpha}`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 800));
      await route.continue();
    });
    await page.goto(`${s.appUrl}/`);
    await page.click('.row:has-text("Alpha")');
    await page.click('.row:has-text("Beta")');
    await page.waitForTimeout(1200);
    expect(await page.inputValue('#detail-title')).toBe('Beta');

    await page.fill('#detail-title', 'Beta renamed');
    await page.click('.panel button:has-text("Save")');
    await page.waitForSelector('.row:has-text("Beta renamed")');
    expect(await page.locator('.row').filter({ hasText: 'Alpha' }).count()).toBe(1);
    await page.close();
  });
});
