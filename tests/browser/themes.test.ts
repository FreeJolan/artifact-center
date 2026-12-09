// Color themes in the web app: picking one recolors the app at once and sticks.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('recolors the app when a theme is picked', async () => {
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/settings`);
  const accent = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  await page.waitForSelector('.theme-picker');
  expect(await accent()).toBe('#0e6a5a');
  await page.click('[data-theme-choice="indigo"]');
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() !== '#0e6a5a',
  );
  const indigo = await accent();
  expect(indigo).not.toBe('#0e6a5a');
  await page.screenshot({ path: '/tmp/ac-shot-theme.png' });
  await page.reload();
  await page.waitForSelector('.theme-picker');
  expect(await accent()).toBe(indigo);
  await expect(page.locator('[data-theme-choice="indigo"]').getAttribute('aria-checked')).resolves.toBe('true');
  await page.click('[data-theme-choice="default"]');
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#0e6a5a',
  );
  await page.close();
});
