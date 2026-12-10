// The guide at /help: reached from the web app, and styled within its own Content-Security-Policy.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;

beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('opens from the landing page, with its stylesheets and the language switch', async () => {
  const context = await s.context();
  const page = await context.newPage();
  const blocked: string[] = [];
  page.on('console', (message) => {
    if (/Content.Security.Policy/i.test(message.text())) blocked.push(message.text());
  });
  await page.goto(`${s.appUrl}/`);
  await page.click('.landing-actions a:has-text("Read the guide")');
  await page.waitForURL(`${s.appUrl}/help`);
  expect(await page.textContent('h1')).toBe('Artifact Center help');
  // help.css applies: the navigation is a sticky column beside the page.
  expect(await page.$eval('.side', (el) => getComputedStyle(el).position)).toBe('sticky');
  expect(blocked).toEqual([]);

  await page.click('.side a:has-text("Publish and update")');
  await page.waitForURL(`${s.appUrl}/help/publish`);
  await page.click('.languages a:has-text("中文")');
  await page.waitForURL(`${s.appUrl}/help/publish?lang=zh`);
  expect(await page.textContent('h1')).toBe('发布和更新');
  // The chosen language follows the guide's own links.
  await page.click('.pager .next');
  await page.waitForURL(`${s.appUrl}/help/sharing?lang=zh`);
  expect(await page.textContent('h1')).toBe('可见范围和分享');
  await context.close();
});

it('is in the top bar, in a new tab', async () => {
  const context = await s.context('owner@team.example');
  const page = await context.newPage();
  await page.goto(`${s.appUrl}/`);
  const link = page.locator('.topbar a[aria-label="Help"]');
  expect(await link.getAttribute('href')).toBe('/help');
  const [guide] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await guide.waitForURL(`${s.appUrl}/help`);
  expect(await guide.textContent('h1')).toBe('Artifact Center help');
  await context.close();
});
