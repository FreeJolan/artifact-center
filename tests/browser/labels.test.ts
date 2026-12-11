// Descriptions and tags in the web app: shown in the list with their colors, edited in the details, used to filter
// (several at once, or untagged), to group the list, and changed on many artifacts at once.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
  await s.publish(
    { 'index.html': '<!doctype html><title>Launch</title><p>launch</p>' },
    { title: 'Launch plan', description: 'Everything for the March launch', tags: ['launch'] },
  );
  await s.publish({ 'index.html': '<!doctype html><title>Hiring</title><p>hiring</p>' }, { title: 'Hiring plan' });
  await s.publish(
    { 'index.html': '<!doctype html><title>Q3</title><p>q3</p>' },
    { title: 'Q3 launch review', tags: ['launch', 'q3'] },
  );
  await s.publish({ 'budget.csv': 'item,cost\nads,10\n' }, { kind: 'file', title: 'Budget', tags: ['finance'] });
});
afterAll(async () => {
  await s?.close();
});

const rows = (page: import('playwright').Page) => page.locator('.list .row');

it('shows tags with their colors and types by kind, and filters by several tags or none', async () => {
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/`);
  const launchRow = page.locator('.row:has-text("Launch plan")');
  await expect(launchRow.locator('.row-desc').textContent()).resolves.toBe('Everything for the March launch');
  await expect(launchRow.locator('.tag-chip').textContent()).resolves.toBe('launch');
  expect(await launchRow.locator('.tag-chip .tag-dot').getAttribute('class')).toMatch(/tone-[0-7]/);
  const budget = page.locator('.row:has-text("Budget") .ftype');
  await expect(budget.textContent()).resolves.toBe('CSV');
  expect(await budget.getAttribute('class')).toContain('t-sheet');
  await expect(launchRow.locator('.ftype').textContent()).resolves.toBe('HTML');
  // Time groups.
  await expect(page.locator('.group-label').first().textContent()).resolves.toBe('Today');

  // The tag bar: all, the tags (latest update first), untagged.
  const bar = page.locator('.tag-bar').first();
  await expect(bar.locator('.filter-chip .chip-name').allTextContents()).resolves.toEqual([
    'All',
    'finance',
    'launch',
    'q3',
    'Untagged',
  ]);
  await bar.locator('.filter-chip:has-text("launch")').click();
  await page.waitForURL(`${s.appUrl}/?tag=launch`);
  await page.waitForFunction(() => document.querySelectorAll('.list .row').length === 2);
  // The tag filtered by is not repeated in each row; the second row narrows further.
  expect(await page.locator('.list .tag-chip:has-text("launch")').count()).toBe(0);
  const refine = page.locator('.tag-refine');
  await expect(refine.locator('.chip-name').allTextContents()).resolves.toEqual(['All “launch”', 'q3']);
  await refine.locator('.filter-chip:has-text("q3")').click();
  await page.waitForURL(`${s.appUrl}/?tag=launch&tag=q3`);
  await page.waitForFunction(() => document.querySelectorAll('.list .row').length === 1);
  await expect(rows(page).locator('.row-title').textContent()).resolves.toBe('Q3 launch review');

  // Untagged, with the request to copy for an agent.
  await page.locator('.tag-bar .filter-chip.is-untagged').click();
  await page.waitForURL(`${s.appUrl}/?untagged=1`);
  await page.waitForSelector('.tag-refine .filter-chip:has-text("Ask your agent to tag these")');
  // The rows load after the tag bar.
  await page.waitForFunction(
    () => [...document.querySelectorAll('.list .row-title')].map((node) => node.textContent).join() === 'Hiring plan',
  );
  await page.close();
});

it('edits descriptions and tags in the details, and searches', async () => {
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/`);
  await page.click('.row:has-text("Hiring plan")');
  await page.fill('#detail-description', 'Roles we open in Q2');
  await page.fill('#detail-tags', 'People, launch');
  await page.click('.detail-about button:has-text("Save")');
  await page.waitForSelector('.row:has-text("Hiring plan") .tag-chip:has-text("people")');

  // A tag in the details filters the list.
  await page.click('.detail-about a.tag-chip:has-text("people")');
  await page.waitForURL(/\/\?tag=people/);
  await page.waitForFunction(() => document.querySelectorAll('.list .row').length === 1);
  await page.click('.tag-bar:not(.tag-refine) .filter-chip:has-text("All")');
  await page.waitForFunction(() => document.querySelectorAll('.list .row').length === 4);

  // Search: words match titles and descriptions; #tag filters.
  await page.fill('#artifact-search', 'march');
  await page.waitForFunction(() => document.querySelectorAll('.list .row').length === 1);
  await expect(page.locator('.row .row-title').textContent()).resolves.toBe('Launch plan');
  await page.fill('#artifact-search', '#launch');
  await page.waitForFunction(() => document.querySelectorAll('.list .row').length === 3);
  await page.fill('#artifact-search', '#launch roles');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.list .row').length === 1 &&
      document.querySelector('.row-title')?.textContent === 'Hiring plan',
  );
  await page.fill('#artifact-search', 'nothing-like-this');
  await page.waitForSelector('.list-empty');
  await page.close();
});

it('selects artifacts, adds and removes a tag on all of them, and undoes it', async () => {
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/`);
  await page.waitForFunction(() => document.querySelectorAll('.list .row').length === 4);
  // Editing the tags of "Hiring plan" earlier did not count as an update: the list kept its order.
  await expect(page.locator('.list .row-title').allTextContents()).resolves.toEqual([
    'Budget',
    'Q3 launch review',
    'Hiring plan',
    'Launch plan',
  ]);
  // The checkbox is over the type badge: shown on hover, and reachable by keyboard.
  await page.hover('.row:has-text("Budget")');
  await page.click('.row:has-text("Budget") .pick-box');
  await page.click('.row:has-text("Hiring plan") .pick-box', { modifiers: ['Shift'] });
  await expect(page.locator('.sel-count').textContent()).resolves.toBe('3 selected');
  expect(await page.locator('.filters').isHidden()).toBe(true);

  await page.click('.sel-bar button:has-text("Add tag")');
  await page.fill('.menu-search input', 'Review');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.toast-visible:has-text("Added “review” to 3 artifact(s)")');
  await page.waitForFunction(() => document.querySelectorAll('.list .tag-chip .tag-name').length > 0);
  expect(await page.locator('.list .tag-chip:has-text("review")').count()).toBe(3);
  await page.click('.toast-action');
  await page.waitForFunction(
    () => ![...document.querySelectorAll('.list .tag-name')].some((n) => n.textContent === 'review'),
  );

  // Remove tag offers the tags the selection has; Escape lets go of the selection.
  await page.click('.sel-bar button:has-text("Remove tag")');
  await expect(page.locator('.sel-bar .menu .menu-text').allTextContents()).resolves.toContain('launch');
  await page.keyboard.press('Escape');
  expect(await page.locator('.sel-bar').isVisible()).toBe(true);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sel-bar', { state: 'hidden' });
  await page.screenshot({ path: '/tmp/ac-shot-labels-list.png' });
  await page.close();
});

it('groups the list by tag and switches the display, remembering both', async () => {
  await s.publish({ 'notes.md': '# Notes\n' }, { kind: 'file', title: 'Notes' });
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/`);
  await page.click('.list-tools button:has-text("By tag")');
  await page.waitForSelector('.tag-group');
  const groups = await page.locator('.tag-group .group-name').allTextContents();
  expect(groups).toContain('launch');
  expect(groups[groups.length - 1]).toBe('Untagged');
  // An artifact with two tags is in both groups.
  expect(await page.locator('.list .row:has-text("Q3 launch review")').count()).toBe(2);

  await page.click('.list-tools button[aria-label="Grid"]');
  await page.waitForSelector('.list.view-grid .card-thumb .ftype-large');
  await page.reload();
  await page.waitForSelector('.list.view-grid .tag-group');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: '/tmp/ac-shot-labels-grid-dark.png' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.click('.list-tools button[aria-label="Compact"]');
  await page.click('.list-tools button:has-text("By time")');
  await page.waitForSelector('.list.view-compact .group-label:not(.tag-group)');
  await page.screenshot({ path: '/tmp/ac-shot-labels-compact.png' });
  await page.close();
});

it('renames a tag, merging it into one in use, and removes a tag everywhere', async () => {
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/?tag=q3`);
  await page.click('.chip-split .chip-caret');
  await page.click('.menu-item:has-text("Rename…")');
  await expect(page.locator('.dialog .hint').textContent()).resolves.toBe(
    'This changes 1 artifact(s): 1 in your personal space.',
  );
  await page.fill('#rename-tag', 'launch');
  await page.waitForSelector('.dialog .button-primary:has-text("Merge")');
  await page.click('.dialog .button-primary');
  await page.waitForURL(`${s.appUrl}/?tag=launch`);
  await page.waitForSelector('.toast-visible:has-text("Renamed on 1 artifact(s)")');
  await page.waitForSelector('.tag-bar .filter-chip.is-active:has-text("launch")');
  await expect(page.locator('.tag-bar .chip-name').allTextContents()).resolves.not.toContain('q3');

  await page.click('.chip-split .chip-caret');
  await page.click('.menu-item:has-text("Remove from all artifacts")');
  await expect(page.locator('.dialog-title').textContent()).resolves.toBe('Remove “launch” from all artifacts?');
  await page.click('.dialog .button-danger');
  await page.waitForURL(`${s.appUrl}/`);
  await page.waitForSelector('.toast-visible:has-text("Removed from 3 artifact(s)")');
  await page.waitForSelector('.tag-bar:not(.tag-refine) .filter-chip.is-active:has-text("All")');
  await expect(page.locator('.tag-bar .chip-name').allTextContents()).resolves.not.toContain('launch');
  await page.close();
});

it('gives the shared list its tag bar, without selecting or changing tags', async () => {
  const id = await s.publish(
    { 'index.html': '<!doctype html><title>Shared</title><p>shared</p>' },
    { title: 'Shared roadmap', tags: ['roadmap'], shares: ['reader@team.example'] },
  );
  const reader = await s.context('reader@team.example');
  const page = await reader.newPage();
  await page.goto(`${s.appUrl}/shared?tag=roadmap`);
  await page.waitForSelector(`.list .row[data-id="${id}"]`);
  await expect(page.locator('.tag-bar .filter-chip.is-active .chip-name').textContent()).resolves.toBe('roadmap');
  expect(await page.locator('.pick-box').count()).toBe(0);
  expect(await page.locator('.chip-caret').count()).toBe(0);
  await reader.close();
});
