// Notifications in the web app: the bell counts what is new, the inbox lists it and marks it read.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('counts new notifications on the bell and lists them in the inbox', async () => {
  const reader = await s.context('reader@team.example');
  const page = await reader.newPage();
  await page.goto(`${s.appUrl}/`);
  // The badge shows the count, or is hidden (null) when nothing is new.
  const unread = (count: string | null) =>
    page.waitForFunction((count) => {
      const badge = document.querySelector<HTMLElement>('.bell .count-badge');
      return badge && (badge.hidden ? null : badge.textContent) === count;
    }, count);
  await unread(null);

  const id = await s.publish(
    { 'index.html': '<!doctype html><title>Plan</title><p id="m">plan</p>' },
    { title: 'Launch plan', shares: ['reader@team.example'] },
  );
  await s.h.settle();
  await page.goto(`${s.appUrl}/shared`);
  await unread('1');

  await page.click('.bell');
  await page.waitForURL(`${s.appUrl}/inbox`);
  const item = page.locator('.inbox-item.is-unread');
  await expect(item.textContent()).resolves.toContain('shared “Launch plan” with you');
  await item.click();
  await page.waitForURL(`${s.appUrl}/v/${id}`);
  await expect(page.frameLocator('iframe.viewer-frame').locator('#m').textContent({ timeout: 15_000 })).resolves.toBe(
    'plan',
  );
  await unread(null);

  // Mark all read.
  await s.publish({ 'index.html': '<!doctype html><p>two</p>' }, { title: 'Second', shares: ['reader@team.example'] });
  await s.h.settle();
  await page.goto(`${s.appUrl}/inbox`);
  await unread('1');
  await page.click('button:has-text("Mark all as read")');
  await unread(null);
  expect(await page.locator('.inbox-item.is-unread').count()).toBe(0);
  await reader.close();
});

it('saves email choices and a webhook in settings', async () => {
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/settings`);
  const comments = page.locator('.check-row:has-text("comments on my artifacts") input');
  await comments.waitFor();
  expect(await comments.isChecked()).toBe(false);
  await comments.check();
  await page.waitForSelector('.toast');
  await page.reload();
  await expect(page.locator('.check-row:has-text("comments on my artifacts") input').isChecked()).resolves.toBe(true);

  await page.fill('.webhook input[type="url"]', 'https://hooks.example.com/artifact-center');
  await page.click('.webhook button:has-text("Save")');
  // A new secret is shown once.
  await expect(page.locator('.webhook .link-created input').inputValue()).resolves.toMatch(/^[A-Za-z0-9_-]{32}$/);
  await page.reload();
  await expect(page.locator('.webhook input[type="url"]').inputValue()).resolves.toBe(
    'https://hooks.example.com/artifact-center',
  );
  await page.click('.webhook button:has-text("Remove")');
  await page.waitForFunction(() => document.querySelector('.webhook input[type="url"]')?.value === '');
  await page.close();
});
