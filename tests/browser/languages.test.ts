// Language versions in the viewer page: the switch, the language in the address, and private language hosts.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let s: BrowserServer;
beforeAll(async () => {
  s = await startBrowserServer();
});
afterAll(async () => {
  await s?.close();
});

const page = (text: string) => ({ 'index.html': `<!doctype html><title>${text}</title><p id="m">${text}</p>` });

it('switches between languages, for public and private artifacts, and remembers the choice', async () => {
  for (const visibility of ['link', 'private'] as const) {
    const id = await s.publish(page('Hello'), { lang: 'en', visibility, title: 'Report' });
    await s.publish(page('你好'), { artifactId: id, lang: 'zh', title: '报告', explicitTitle: true });
    const viewer = await s.owner.newPage();
    await viewer.goto(`${s.appUrl}/v/${id}`);
    const frameText = () => viewer.frameLocator('iframe.viewer-frame').locator('#m').textContent({ timeout: 15_000 });
    await expect(frameText()).resolves.toBe('Hello');
    // The choice is kept in the account, not in the address: it applies to every artifact.
    await viewer.selectOption('select[aria-label="Language"]', 'zh');
    await expect.poll(frameText, { timeout: 15_000 }).toBe('你好');
    expect(new URL(viewer.url()).searchParams.get('lang')).toBeNull();
    await expect(viewer.locator('.viewer-title h1').textContent()).resolves.toBe('报告');
    await viewer.reload();
    await expect.poll(frameText, { timeout: 15_000 }).toBe('你好');
    if (visibility === 'link') await viewer.screenshot({ path: '/tmp/ac-shot-languages.png' });
    await viewer.selectOption('select[aria-label="Language"]', 'en');
    await expect.poll(frameText, { timeout: 15_000 }).toBe('Hello');
    await viewer.close();
  }
});
