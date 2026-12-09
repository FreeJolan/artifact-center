// Temporary links from the details panel, opened by someone without an account.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('creates a temporary link that opens the artifact without an account, until it is revoked', async () => {
  const id = await s.publish(
    { 'index.html': '<!doctype html><title>Plan</title><p id="m">quarterly plan</p>' },
    { title: 'Quarterly plan' },
  );
  const owner = await s.owner.newPage();
  await owner.goto(`${s.appUrl}/#${id}`);
  await owner.waitForSelector('.link-form');
  await owner.fill('.link-form .input', 'For the auditors');
  await owner.click('.link-form button:has-text("Create link")');
  const url = await owner.locator('.link-created input').inputValue({ timeout: 10_000 });
  expect(url).toBe(s.contentUrl(id, `/_artc/t/${url.split('/_artc/t/')[1]}`));
  await expect(owner.locator('.link-item.is-active .link-label').textContent()).resolves.toBe('For the auditors');

  const stranger = await s.context();
  const visit = await stranger.newPage();
  await visit.goto(url);
  await expect(visit.locator('#m').textContent({ timeout: 15_000 })).resolves.toBe('quarterly plan');

  await owner.click('.link-item.is-active button:has-text("Revoke")');
  await owner.waitForSelector('.link-item.is-revoked');
  await visit.reload();
  await expect(visit.locator('h1').first().textContent()).resolves.toContain('no longer works');
  await stranger.close();
  await owner.close();
});
