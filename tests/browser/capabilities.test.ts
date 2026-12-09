// What a published site may do (design section 13): each capability works inside the viewer page and opened
// directly, for a private artifact.
import type { FrameLocator, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

// A 1x1 PNG.
const DOT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const PAGE = `<!doctype html><title>Capabilities</title><link rel="stylesheet" href="/assets/style.css">
<h1 id="h">Capabilities</h1><a id="dl" href="#">Download</a><pre id="out">pending</pre>
<script type="module">
const r = {};
try { localStorage.setItem('k', 'v'); r.localStorage = localStorage.getItem('k') === 'v'; } catch { r.localStorage = false; }
r.indexedDB = await new Promise((resolve) => {
  const open = indexedDB.open('caps', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('s');
  open.onerror = () => resolve(false);
  open.onsuccess = () => {
    const tx = open.result.transaction('s', 'readwrite');
    tx.objectStore('s').put('v', 'k');
    tx.onerror = () => resolve(false);
    tx.oncomplete = () => {
      const get = open.result.transaction('s').objectStore('s').get('k');
      get.onsuccess = () => resolve(get.result === 'v');
      get.onerror = () => resolve(false);
    };
  };
});
r.worker = await new Promise((resolve) => {
  setTimeout(() => resolve(false), 5000);
  try {
    const worker = new Worker('/worker.mjs', { type: 'module' });
    worker.onmessage = (event) => resolve(event.data === 'pong');
    worker.onerror = () => resolve(false);
    worker.postMessage('ping');
  } catch { resolve(false); }
});
r.canvas = await new Promise((resolve) => {
  const img = new Image();
  img.onerror = () => resolve(false);
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    canvas.getContext('2d').drawImage(img, 0, 0);
    try { resolve(canvas.toDataURL('image/png').startsWith('data:image/png')); } catch { resolve(false); }
  };
  img.src = '/assets/dot.png';
});
// Module scripts do not wait for style sheets in every engine: wait for it before reading the style.
const sheet = document.querySelector('link[rel=stylesheet]');
if (!sheet.sheet) await new Promise((resolve) => { sheet.addEventListener('load', resolve); sheet.addEventListener('error', resolve); setTimeout(resolve, 5000); });
r.rootRelativeCss = getComputedStyle(document.getElementById('h')).color === 'rgb(1, 2, 3)';
const third = document.createElement('iframe');
third.id = 'third';
third.src = 'https://example.com/embedded';
document.body.append(third);
document.getElementById('dl').addEventListener('click', (event) => {
  event.preventDefault();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['hello'], { type: 'text/plain' }));
  a.download = 'hello.txt';
  document.body.append(a);
  a.click();
});
document.getElementById('out').textContent = JSON.stringify(r);
</script>`;

let s: BrowserServer;
let site: string;
let spa: string;

beforeAll(async () => {
  s = await startBrowserServer();
  await s.owner.route('https://example.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p id="third-party">third party</p>' }),
  );
  site = await s.publish({
    'index.html': PAGE,
    'assets/style.css': 'h1 { color: rgb(1, 2, 3); }',
    'assets/dot.png': DOT,
    'worker.mjs': 'self.onmessage = (event) => self.postMessage(event.data === "ping" ? "pong" : "no");',
  });
  spa = await s.publish(
    {
      'index.html':
        '<!doctype html><title>SPA</title><p id="route"></p><script>document.getElementById("route").textContent = location.pathname</script>',
    },
    { routing: 'spa' },
  );
});
afterAll(async () => {
  await s?.close();
});

const modes: [string, (page: Page, id: string, path?: string) => Promise<Page | FrameLocator>][] = [
  [
    'in the viewer',
    async (page, id, path = '/') => {
      await page.goto(`${s.appUrl}/v/${id}${path === '/' ? '' : `?path=${encodeURIComponent(path)}`}`);
      return page.frameLocator('iframe.viewer-frame');
    },
  ],
  [
    'opened directly',
    async (page, id, path = '/') => {
      await page.goto(s.contentUrl(id, path));
      return page;
    },
  ],
];

describe.each(modes)('a private site %s', (_name, open) => {
  it('has storage, workers, canvas export, root-relative assets and third-party frames', async () => {
    const page = await s.owner.newPage();
    const target = await open(page, site);
    const out = target.locator('#out').filter({ hasNotText: 'pending' });
    const result = JSON.parse((await out.textContent({ timeout: 20_000 })) ?? '{}');
    expect(result).toEqual({ localStorage: true, indexedDB: true, worker: true, canvas: true, rootRelativeCss: true });
    await expect(target.frameLocator('#third').locator('#third-party').textContent({ timeout: 10_000 })).resolves.toBe(
      'third party',
    );
    await page.close();
  });

  it('can start downloads', async () => {
    const page = await s.owner.newPage();
    const target = await open(page, site);
    await target.locator('#out').filter({ hasNotText: 'pending' }).waitFor({ timeout: 20_000 });
    const [download] = await Promise.all([page.waitForEvent('download'), target.locator('#dl').click()]);
    expect(download.suggestedFilename()).toBe('hello.txt');
    await page.close();
  });

  it('serves its app shell for deep links when it routes in the browser', async () => {
    const page = await s.owner.newPage();
    const target = await open(page, spa, '/app/settings');
    await expect(target.locator('#route').textContent({ timeout: 20_000 })).resolves.toBe('/app/settings');
    await page.close();
  });
});
