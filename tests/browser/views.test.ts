// Views in the web app: opening an artifact in the viewer page is counted, and its managers see who opened it.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('counts a view in the viewer page and shows it to the owner', async () => {
  const id = await s.publish(
    { 'index.html': '<!doctype html><title>Report</title><p id="m">report</p>' },
    { title: 'Weekly report', shares: ['reader@team.example'] },
  );
  const reader = await s.context('reader@team.example');
  const page = await reader.newPage();
  await page.goto(`${s.appUrl}/v/${id}`);
  await expect(page.frameLocator('iframe.viewer-frame').locator('#m').textContent({ timeout: 15_000 })).resolves.toBe(
    'report',
  );
  await s.h.settle();

  const owner = await s.owner.newPage();
  await owner.goto(`${s.appUrl}/#${id}`);
  const section = owner.locator('.views');
  await section.locator('.views-totals').waitFor();
  await expect(section.locator('.views-totals strong').first().textContent()).resolves.toBe('1');
  await expect(section.locator('.views-who').first().textContent()).resolves.toContain('reader');
  await expect(section.locator('.views-bar:not(.is-empty)').count()).resolves.toBe(1);
  await section.scrollIntoViewIfNeeded();
  await owner.screenshot({ path: '/tmp/ac-shot-views.png' });
  await reader.close();
  await owner.close();
});
