// Statistics for administrators in the web app.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('shows totals, daily activity with tooltips, and top lists', async () => {
  const id = await s.publish({ 'index.html': '<!doctype html><title>Report</title><p>r</p>' }, { title: 'Report' });
  await s.publish({ 'index.html': '<!doctype html><title>Report</title><p>r2</p>' }, { artifactId: id });
  const admin = await s.context('admin@example.com');
  const page = await admin.newPage();
  await page.setViewportSize({ width: 1100, height: 1400 });
  await page.goto(`${s.appUrl}/admin?tab=stats`);
  await page.waitForSelector('.stat-tile');
  await expect(page.locator('.stat-tile:has-text("Versions") .stat-value').textContent()).resolves.toBe('2');
  const bars = page.locator('.bar-chart').first().locator('.chart-bar');
  await expect(bars.count()).resolves.toBe(1);
  // Hovering the last day shows its count.
  await page.locator('.bar-chart').first().locator('.chart-target').last().hover();
  await expect(page.locator('.chart-tip').first().textContent()).resolves.toContain('2 versions');
  await page.screenshot({ path: '/tmp/ac-shot-stats.png', fullPage: true });
  await page.click('summary:has-text("Show as a table")');
  await expect(page.locator('.chart-table tbody tr').count()).resolves.toBe(30);
  await expect(page.locator('section:has-text("Largest artifacts") a').first().textContent()).resolves.toBe('Report');
  await admin.close();
});
