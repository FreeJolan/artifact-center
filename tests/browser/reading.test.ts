// The viewer's reading features in a real browser: heading navigation built from a page in another origin, links to
// sections, bars that hide, the notice of a newer version, likes, and images in comments.
import { deflateSync } from 'node:zlib';
import type { Frame, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

const filler = '<p>Lorem ipsum dolor sit amet.</p>'.repeat(40);
const report = `<!doctype html><title>Report</title><h1>Report</h1>
<h2 id="intro">Introduction</h2>${filler}
<h2>Findings and data</h2>${filler}
<h2>Next steps</h2>${filler}`;

async function artifactFrame(page: Page): Promise<Frame> {
  const handle = await page.waitForSelector('iframe.viewer-frame');
  const frame = (await handle.contentFrame())!;
  await frame.waitForSelector('h1', { timeout: 15_000 });
  return frame;
}

/** Where a heading is in the frame's viewport. */
const headingTop = (frame: Frame, text: string) =>
  frame.evaluate(
    (t) => [...document.querySelectorAll('h2')].find((h) => h.textContent === t)!.getBoundingClientRect().top,
    text,
  );

function png(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (data: Buffer) => {
    let c = 0xffffffff;
    for (const byte of data) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([head, Buffer.from(type), data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0);
  header.writeUInt32BE(8, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array(24).fill(200)])));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('heading navigation', () => {
  it('lists the page’s headings, jumps to them, and copies links that open at the section', async () => {
    const id = await s.publish({ 'index.html': report });
    const page = await s.owner.newPage();
    await page.goto(`${s.appUrl}/v/${id}`);
    const frame = await artifactFrame(page);
    await page.waitForSelector('.vtoc-row');
    expect(await page.$$eval('.vtoc-row', (rows) => rows.map((row) => row.textContent))).toEqual([
      'Report',
      'Introduction',
      'Findings and data',
      'Next steps',
    ]);

    await page.click('.vtoc-link:has-text("Next steps")');
    await frame.waitForFunction(
      () => Math.abs([...document.querySelectorAll('h2')].at(-1)!.getBoundingClientRect().top) < 5,
    );
    await page.waitForSelector('.vtoc-row.is-active:has-text("Next steps")');

    // The heading has no id: the link carries one made from its text, which the page follows when it opens.
    await page.evaluate(() => {
      (window as any).copied = null;
      navigator.clipboard.writeText = async (text: string) => {
        (window as any).copied = text;
      };
    });
    await page.hover('.vtoc-row:has-text("Findings and data")');
    await page.click('.vtoc-row:has-text("Findings and data") .vtoc-copy');
    const link = (await page.evaluate(() => (window as any).copied)) as string;
    expect(link).toBe(`${s.appUrl}/v/${id}?path=%2F%23findings-and-data`);

    const other = await s.owner.newPage();
    await other.goto(link);
    const opened = await artifactFrame(other);
    await opened.waitForFunction(
      () =>
        Math.abs(
          [...document.querySelectorAll('h2')]
            .find((h) => h.textContent === 'Findings and data')!
            .getBoundingClientRect().top,
        ) < 5,
    );
    expect(Math.abs(await headingTop(opened, 'Findings and data'))).toBeLessThan(5);
    await other.close();

    // Closed by the reader, it stays closed for this artifact.
    await page.click('.vtoc-head button');
    await page.waitForSelector('.vtoc-tab:not([hidden])');
    await page.reload();
    await artifactFrame(page);
    await page.waitForSelector('.vtoc-tab:not([hidden])');
    expect(await page.isHidden('.vtoc')).toBe(true);
    await page.close();
  });

  it('is left out when the artifact turns it off', async () => {
    const id = await s.publish({ 'index.html': report });
    await s.h.fetch(`${s.appUrl}/api/v1/artifacts/${id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ toc: false }),
    });
    const page = await s.owner.newPage();
    await page.goto(`${s.appUrl}/v/${id}`);
    await artifactFrame(page);
    await page.waitForTimeout(1000);
    expect(await page.locator('.vtoc, .vtoc-tab').count()).toBe(0);
    await page.close();
  });
});

describe('the viewer', () => {
  it('hides its bars for the reader, and remembers it', async () => {
    const id = await s.publish({ 'index.html': report });
    const page = await s.owner.newPage();
    await page.goto(`${s.appUrl}/v/${id}`);
    await artifactFrame(page);
    await page.click(`.viewer-actions button[aria-label="Hide the bars"]`);
    await page.waitForSelector('.vhandle:not([hidden])');
    expect(await page.isHidden('.topbar')).toBe(true);
    const area = await page.$eval('.viewer', (el) => el.getBoundingClientRect().height);
    expect(area).toBe(await page.evaluate(() => window.innerHeight));
    await page.reload();
    await page.waitForSelector('.vhandle:not([hidden])');
    await page.click('.vhandle');
    await page.waitForSelector('.topbar');
    expect(await page.isHidden('.vhandle')).toBe(true);
    await page.close();
  });

  it('says when a newer version is published, and refreshes to it', async () => {
    const id = await s.publish({ 'index.html': report });
    const page = await s.owner.newPage();
    await page.goto(`${s.appUrl}/v/${id}`);
    await artifactFrame(page);
    await s.publish(
      { 'index.html': report.replace('<h1>Report</h1>', '<h1>Report, revised</h1>') },
      { artifactId: id },
    );
    await page.waitForTimeout(5100);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForSelector('.vupdate:not([hidden]):has-text("Version 2 is out")');
    await page.click('.vupdate button:has-text("Refresh")');
    const frame = await artifactFrame(page);
    await frame.waitForSelector('h1:has-text("Report, revised")');
    await page.close();
  });

  it('takes likes and shows who liked it', async () => {
    const id = await s.publish({ 'index.html': report });
    const page = await s.owner.newPage();
    await page.goto(`${s.appUrl}/v/${id}`);
    await artifactFrame(page);
    await page.click('.like-button');
    await page.waitForSelector('.like-button.is-on .like-count:has-text("1")');
    await page.click('.like-faces');
    await page.waitForSelector('.like-people li');
    await page.reload();
    await page.waitForSelector('.like-button.is-on');
    await page.close();
  });
});

describe('comments with images', () => {
  it('upload an image while writing, show it, and open it large', async () => {
    const id = await s.publish({ 'index.html': report });
    const page = await s.owner.newPage();
    await page.goto(`${s.appUrl}/v/${id}`);
    await artifactFrame(page);
    await page.click('.viewer-actions button:has-text("Comments")');
    await page.click('.page-comment summary');
    const editor = page.locator('.page-comment [contenteditable]');
    await editor.click();
    await page.keyboard.type('See **this** ');
    await page.setInputFiles('.page-comment input[type="file"]', {
      name: 'shot.png',
      mimeType: 'image/png',
      buffer: png(),
    });
    await page.waitForSelector('.page-comment .comment-editor-body img[src^="/api/v1/comment-images/"]');
    expect(await page.innerHTML('.page-comment .comment-editor-body')).toContain('<strong>this</strong>');
    await page.click('.page-comment button:has-text("Comment")');
    await page.waitForSelector('.thread .comment-body img.comment-image');
    await page.click('.thread .comment-body img.comment-image');
    await page.waitForSelector('.lightbox img.lightbox-image');
    await page.keyboard.press('Escape');
    expect(await page.locator('.lightbox').count()).toBe(0);
    await page.close();
  });
});
