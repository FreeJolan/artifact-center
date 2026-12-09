// Cleanup policies in the web app: a person's rules with a preview, "Keep" on one artifact, the instance's rules.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('previews and saves cleanup rules, and keeps an artifact', async () => {
  const id = await s.publish({ 'index.html': '<!doctype html><title>One</title><p>1</p>' }, { title: 'Draft' });
  await s.publish({ 'index.html': '<!doctype html><title>Two</title><p>2</p>' }, { artifactId: id });
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/settings`);
  await page.waitForSelector('#cleanup-keepVersions');
  await expect(page.locator('.cleanup .hint').first().textContent()).resolves.toContain('no cleanup');
  await page.fill('#cleanup-keepVersions', '1');
  await page.click('.cleanup button:has-text("What would it remove?")');
  // Versions younger than a day are kept, so nothing goes yet.
  await page.waitForSelector('.cleanup p:has-text("delete 0 version(s)")');
  await page.click('.cleanup button:has-text("Save")');
  await page.waitForSelector('.cleanup p:has-text("These rules replace")');
  await page.screenshot({ path: '/tmp/ac-shot-cleanup.png', fullPage: true });
  await page.reload();
  await expect(page.locator('#cleanup-keepVersions').inputValue()).resolves.toBe('1');
  await page.click('.cleanup button:has-text("Use the instance")');
  await page.waitForSelector('.cleanup p:has-text("You follow the instance")');

  await page.goto(`${s.appUrl}/#${id}`);
  const keep = page.locator('.keep-row input');
  await keep.check();
  await page.waitForSelector('.toast');
  await page.reload();
  await expect(page.locator('.keep-row input').isChecked()).resolves.toBe(true);

  const admin = await s.context('admin@example.com');
  const adminPage = await admin.newPage();
  await adminPage.goto(`${s.appUrl}/admin?tab=storage`);
  await adminPage.fill('#trash-days', '30');
  await adminPage.click('.card:has(#trash-days) button:has-text("Save")');
  await adminPage.waitForSelector('.toast');
  await adminPage.fill('#cleanup-unusedDays', '90');
  await adminPage.click('.cleanup button:has-text("Save")');
  await adminPage.waitForFunction(() => document.querySelectorAll('.toast').length > 0);
  await page.goto(`${s.appUrl}/settings`);
  await page.waitForSelector('.cleanup p:has-text("trash after 90 days unopened")');
  await admin.close();
  await page.close();
});
