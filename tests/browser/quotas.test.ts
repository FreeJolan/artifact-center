// Storage in the web app: people see what they use, administrators set limits for everyone, one person or one team.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('shows storage in settings, and lets administrators change limits', async () => {
  await s.publish({ 'index.html': '<!doctype html><title>Big</title><p>big</p>' }, { title: 'Big' });
  const owner = await s.owner.newPage();
  await owner.goto(`${s.appUrl}/settings`);
  const meter = owner.locator('.storage-meter');
  await expect(meter.locator('.hint').textContent()).resolves.toMatch(/ of 2(\.0)? GiB$/);
  // A few bytes of 2 GiB: the bar is (almost) empty.
  const width = await meter.locator('.meter-fill').evaluate((el) => el.getBoundingClientRect().width);
  expect(width).toBeLessThan(2);

  const admin = await s.context('admin@example.com');
  const page = await admin.newPage();
  await page.goto(`${s.appUrl}/admin?tab=storage`);
  await page.fill('#default-user-storage', '500');
  await page.click('button:has-text("Save")');
  await page.waitForSelector('.toast');
  await owner.reload();
  await expect(meter.locator('.hint').textContent()).resolves.toMatch(/ of 500(\.0)? MiB$/);

  // One person's limit, from the People tab.
  await page.goto(`${s.appUrl}/admin`);
  const row = page.locator('tr:has-text("owner@team.example")');
  await row.locator('button:has-text("Change")').click();
  await page.fill('#storage-limit', '0');
  await page.click('.dialog button:has-text("Save")');
  await row.locator('.chip:has-text("Custom")').waitFor();
  await owner.reload();
  await expect(meter.locator('.hint').textContent()).resolves.toMatch(/ of 0 B$/);
  await page.screenshot({ path: '/tmp/ac-shot-admin.png' });

  // Teams tab.
  await page.goto(`${s.appUrl}/admin?tab=teams`);
  await page.waitForSelector('text=No teams yet.');
  await admin.close();
  await owner.close();
});
