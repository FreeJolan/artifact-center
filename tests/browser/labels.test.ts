// Descriptions and tags in the web app: shown in the list, edited in the details, used to filter and search.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('edits descriptions and tags, and filters the list by tag and by text', async () => {
  await s.publish(
    { 'index.html': '<!doctype html><title>Launch</title><p>launch</p>' },
    { title: 'Launch plan', description: 'Everything for the March launch', tags: ['launch'] },
  );
  await s.publish({ 'index.html': '<!doctype html><title>Hiring</title><p>hiring</p>' }, { title: 'Hiring plan' });
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/`);
  const launchRow = page.locator('.row:has-text("Launch plan")');
  await expect(launchRow.locator('.row-desc').textContent()).resolves.toBe('Everything for the March launch');
  await expect(launchRow.locator('.chip-tag').textContent()).resolves.toBe('#launch');

  // Describe and tag the other one in its details.
  await page.click('.row:has-text("Hiring plan")');
  await page.fill('#detail-description', 'Roles we open in Q2');
  await page.fill('#detail-tags', 'People, launch');
  await page.click('.detail-about button:has-text("Save")');
  await page.waitForSelector('.row:has-text("Hiring plan") .chip-tag:has-text("#people")');
  await page.screenshot({ path: '/tmp/ac-shot-labels.png' });

  // A tag in the details filters the list.
  await page.click('.detail-about a.chip-tag:has-text("#people")');
  await page.waitForURL(`${s.appUrl}/?tag=people`);
  await page.waitForSelector('.chip-tag.is-filter');
  await page.waitForFunction(() => document.querySelectorAll('.row').length === 1);
  await page.click('.chip-clear');
  await page.waitForURL(`${s.appUrl}/`);
  await page.waitForFunction(() => document.querySelectorAll('.row').length === 2);

  // Search: words match titles and descriptions; #tag filters.
  await page.fill('#artifact-search', 'march');
  await page.waitForFunction(() => document.querySelectorAll('.row').length === 1);
  await expect(page.locator('.row .row-title').textContent()).resolves.toBe('Launch plan');
  await page.fill('#artifact-search', '#launch');
  await page.waitForFunction(() => document.querySelectorAll('.row').length === 2);
  await page.fill('#artifact-search', '#launch roles');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.row').length === 1 &&
      document.querySelector('.row-title')?.textContent === 'Hiring plan',
  );
  await page.fill('#artifact-search', 'nothing-like-this');
  await page.waitForSelector('.list-empty');
  await page.close();
});
