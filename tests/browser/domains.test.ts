// Custom domains in the details panel: the records to create, the check, and the active domain.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { useResolver } from '../../apps/server/src/services/domains';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
const txt = new Map<string, string[]>();
beforeAll(async () => {
  useResolver({
    txt: async (name) => txt.get(name) ?? [],
    cname: async (name) => (name === 'docs.example.org' ? ['edge.example.net.'] : []),
    addresses: async () => [],
  });
  s = await startBrowserServer({ CUSTOM_DOMAINS: 'true', CUSTOM_DOMAIN_TARGET: 'edge.example.net' });
});
afterAll(async () => {
  await s?.close();
});

it('connects a domain after its DNS records check out', async () => {
  const id = await s.publish({ 'index.html': '<!doctype html><title>Docs</title><p>d</p>' }, { visibility: 'link' });
  const page = await s.owner.newPage();
  await page.goto(`${s.appUrl}/#${id}`);
  await page.fill('#domain-input', 'docs.example.org');
  await page.click('.domains button:has-text("Connect")');
  const record = page.locator('.dns-record:has-text("TXT") .dns-value');
  await record.waitFor();
  const value = (await record.textContent())!;
  expect(value).toMatch(/^artifact-center-verify=/);
  await page.click('.domains button:has-text("Check DNS")');
  await page.waitForSelector('.domains .hint:has-text("TXT record")');
  txt.set('_artifact-center.docs.example.org', [value]);
  await page.click('.domains button:has-text("Check DNS")');
  await page.waitForSelector('.domains .chip:has-text("Active")');
  await expect(page.locator('.domains a').getAttribute('href')).resolves.toBe('https://docs.example.org/');
  await page.locator('.domains').scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/tmp/ac-shot-domains.png' });
  await page.click('.domains button:has-text("Disconnect")');
  await page.waitForSelector('#domain-input');
  await page.close();
});
