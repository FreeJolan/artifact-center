// Comments in the viewer page: on text in a published site (through the entry script) and in a Markdown preview.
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

/** Selects `text` inside the element matched by `selector`, as a person dragging over it would. */
async function select(target: Page | Frame, selector: string, text: string) {
  await target.evaluate(
    ([sel, quote]) => {
      const el = document.querySelector(sel)!;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.nodeValue!.indexOf(quote);
        if (at === -1) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + quote.length);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      throw new Error(`text not found: ${quote}`);
    },
    [selector, text] as const,
  );
}

async function siteFrame(page: Page): Promise<Frame> {
  const handle = await page.waitForSelector('iframe.viewer-frame');
  const frame = (await handle.contentFrame())!;
  await frame.waitForSelector('#t', { timeout: 15_000 });
  return frame;
}

async function comment(page: Page, text: string) {
  await page.click('.comment-float');
  // The rich editor (contenteditable), or the plain text box when it could not load.
  await page.locator('.composer-anchor [contenteditable], .composer-anchor textarea').first().fill(text);
  await page.click('.composer-anchor button:has-text("Comment")');
  await page.waitForSelector(`.thread:has-text("${text}")`);
}

describe('comments', () => {
  it('anchor to selected text in a site, highlight it, and follow it into later versions', async () => {
    const id = await s.publish({
      'index.html': '<!doctype html><title>Report</title><p id="t">The quarterly revenue grew by 12 percent.</p>',
    });
    const page = await s.owner.newPage();
    await page.goto(`${s.appUrl}/v/${id}`);
    let frame = await siteFrame(page);
    await page.waitForTimeout(500);

    await select(frame, '#t', 'quarterly revenue');
    await page.waitForSelector('.comment-float:not([hidden])', { timeout: 10_000 });
    await comment(page, 'Which quarter?');
    await expect(page.locator('.thread .comment-quote').first().textContent()).resolves.toBe('quarterly revenue');
    await expect(page.locator('.viewer-actions .count-badge').textContent()).resolves.toBe('1');
    // The page highlights the passage (without changing its DOM).
    await frame.waitForFunction(() => (CSS as any).highlights?.get('artc-comment')?.size === 1, null, {
      timeout: 10_000,
    });
    expect(await frame.$$eval('mark', (marks) => marks.length)).toBe(0);

    // Clicking the highlight focuses its thread.
    await page.click('.thread', { position: { x: 5, y: 5 } });
    const box = await frame.evaluate(() => {
      const range = [...(CSS as any).highlights.get('artc-comment')][0] as Range;
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    const frameBox = (await (await page.$('iframe.viewer-frame'))!.boundingBox())!;
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('.thread.is-active')) el.classList.remove('is-active');
    });
    await page.mouse.click(frameBox.x + box.x, frameBox.y + box.y);
    await page.waitForSelector('.thread.is-active');

    // A reply, then a new version without that passage: the thread says so.
    await page.locator('.thread-foot [contenteditable]').fill('Q3.');
    await page.click('.thread-foot button:has-text("Reply")');
    await page.waitForSelector('.reply:has-text("Q3.")');
    await s.publish(
      { 'index.html': '<!doctype html><title>Report</title><p id="t">Costs fell.</p>' },
      { artifactId: id },
    );
    await page.reload();
    frame = await siteFrame(page);
    await page.click('.viewer-actions button:has-text("Comments")');
    await page.waitForSelector('.thread-missing', { timeout: 10_000 });
    await expect(page.locator('.thread').textContent()).resolves.toContain('From version 1');
    await page.close();
  });

  it('anchor to text in a Markdown preview, and resolve', async () => {
    const id = await s.publish(
      { 'notes.md': '# Notes\n\nShip the **beta** on Friday after the review.\n' },
      { kind: 'file' },
    );
    const page = await s.owner.newPage();
    await page.goto(`${s.appUrl}/v/${id}`);
    await page.waitForSelector('.markdown');
    await page.waitForTimeout(300);
    await select(page, '.markdown', 'on Friday');
    await page.waitForSelector('.comment-float:not([hidden])', { timeout: 10_000 });
    await comment(page, 'Too early?');
    await page.waitForFunction(() => (CSS as any).highlights?.get('artc-comment')?.size === 1, null, {
      timeout: 10_000,
    });
    await page.click('.thread-foot button:has-text("Resolve")');
    await page.waitForSelector('.comments p.muted:has-text("No comments yet.")');
    await page.selectOption('.comments-head select', 'all');
    await page.waitForSelector('.thread.is-resolved');
    await page.close();
  });
});
