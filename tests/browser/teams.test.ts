// Teams in the web app: create one, invite people, move an artifact in, and see it as a member and as a viewer.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

it('creates a team, invites people and shares an artifact through it', async () => {
  const owner = await s.owner.newPage();
  await owner.goto(`${s.appUrl}/teams`);
  await owner.fill('#team-name', 'Design Team');
  await expect(owner.inputValue('#team-slug')).resolves.toBe('design-team');
  await owner.click('button:has-text("Create team")');
  await owner.waitForURL(`${s.appUrl}/teams/design-team/settings`);

  // Invite two people who have no account yet: they join when they sign in.
  await owner.fill('#team-invite', 'bob@team.example');
  await owner.click('.link-form button:has-text("Add")');
  await owner.waitForSelector('.link-item:has-text("bob@team.example")');
  await owner.fill('#team-invite', 'carol@team.example');
  await owner.selectOption('.link-form select', 'viewer');
  await owner.click('.link-form button:has-text("Add")');
  await owner.waitForSelector('.link-item:has-text("carol@team.example")');

  // A personal artifact, moved into the team from its details.
  const id = await s.publish(
    { 'index.html': '<!doctype html><title>Roadmap</title><p id="m">roadmap</p>' },
    { title: 'Roadmap' },
  );
  await owner.goto(`${s.appUrl}/#${id}`);
  const move = owner.locator('.panel select[aria-label="Move to"]');
  await move.waitFor();
  await move.selectOption('design-team');
  await owner.click('.dialog button:has-text("Move")');
  await owner.waitForSelector('.panel a:has-text("Team Design Team")');
  // It left the personal list.
  await expect(owner.locator('.row:has-text("Roadmap")').count()).resolves.toBe(0);

  // Bob (member) sees it in the team space, opens it, and can manage it.
  const bob = await s.context('bob@team.example');
  const bobPage = await bob.newPage();
  await bobPage.goto(`${s.appUrl}/teams`);
  await bobPage.click('.team-link:has-text("Design Team")');
  await bobPage.click('.row:has-text("Roadmap")');
  await bobPage.waitForSelector('.panel fieldset.segmented');
  await bobPage.goto(`${s.appUrl}/v/${id}`);
  await expect(
    bobPage.frameLocator('iframe.viewer-frame').locator('#m').textContent({ timeout: 15_000 }),
  ).resolves.toBe('roadmap');

  // Carol (viewer) opens it too, but her panel has no controls.
  const carol = await s.context('carol@team.example');
  const carolPage = await carol.newPage();
  await carolPage.goto(`${s.appUrl}/teams/design-team#${id}`);
  await carolPage.waitForSelector('.panel');
  await carolPage.waitForSelector('.panel .version');
  expect(await carolPage.locator('.panel fieldset.segmented').count()).toBe(0);
  expect(await carolPage.locator('.panel button:has-text("Delete")').count()).toBe(0);
  await expect(carolPage.locator('#detail-title').isDisabled()).resolves.toBe(true);

  await bob.close();
  await carol.close();
  await owner.close();
});
