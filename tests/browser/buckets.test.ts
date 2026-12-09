// Buckets of one's own in the admin page: register one (checked with a test object) and assign it to a team.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { useBucketStoreFactory } from '../../apps/server/src/services/buckets';
import { LocalBlobStore } from '../../packages/storage/src/local';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), 'artifact-center-buckets-ui-'));
  useBucketStoreFactory((config) => new LocalBlobStore(join(root, config.bucket)));
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('registers a bucket and assigns it to a team', async () => {
  const owner = await s.owner.newPage();
  await owner.goto(`${s.appUrl}/teams`);
  await owner.fill('#team-name', 'Lab');
  await owner.click('button:has-text("Create team")');
  await owner.waitForURL(/\/teams\/lab\/settings/);

  const admin = await s.context('admin@example.com');
  const page = await admin.newPage();
  await page.goto(`${s.appUrl}/admin?tab=storage`);
  await page.click('summary:has-text("Add a bucket")');
  await page.fill('#bucket-name', 'Research');
  await page.fill('#bucket-region', 'auto');
  await page.fill('#bucket-bucket', 'research');
  await page.fill('#bucket-accessKeyId', 'key');
  await page.fill('#bucket-secretAccessKey', 'secret');
  await page.click('button:has-text("Check and save")');
  await page.waitForSelector('.views-list li:has-text("Research")');
  await page.goto(`${s.appUrl}/admin?tab=teams`);
  const select = page.locator('tr:has-text("Lab") select[aria-label="Bucket"]');
  await select.selectOption({ label: 'Research' });
  await page.waitForSelector('.toast');
  await page.reload();
  await expect(
    page.locator('tr:has-text("Lab") select[aria-label="Bucket"] option:checked').textContent(),
  ).resolves.toBe('Research');
  await admin.close();
  await owner.close();
});
