// The guide at /help: written from the instance's configuration and settings, in English and Chinese.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guideFacts, helpPage } from './platform/help';
import { type Block, guidePages, type Step } from './platform/help-pages';
import { createHarness, type Harness, signIn } from './testing';

let h: Harness;

beforeAll(async () => {
  h = await createHarness({ GITHUB_CLIENT_ID: 'gh-client', GITHUB_CLIENT_SECRET: 'gh-secret', ACCESS_LOG_DAYS: '60' });
});
afterAll(async () => {
  await h?.close();
});

async function page(path = '/help', headers: Record<string, string> = {}) {
  const response = await h.fetch(`${h.appUrl}${path}`, { headers, redirect: 'manual' });
  return { response, html: await response.text() };
}

const SLUGS = ['', 'install', 'publish', 'sharing', 'comments', 'teams', 'storage', 'cli'];
const pathOf = (slug: string) => (slug ? `/help/${slug}` : '/help');

describe('the guide', () => {
  it('describes this instance, in English by default, as pages without scripts', async () => {
    const { response, html } = await page();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(response.headers.get('content-security-policy')).toContain("style-src 'self'");
    expect(html).not.toContain('<script');
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<h1>Artifact Center help</h1>');
    expect(html).toContain(`This guide describes ${h.ctx.config.appHost}.`);
    // The install command for this instance, and the stylesheets.
    expect(html).toContain(`<code>curl -fsSL ${h.appUrl}/skill/install.sh | sh</code>`);
    expect(html).toContain('<link rel="stylesheet" href="/_artc/help.css">');
    expect(html).toContain('<link rel="stylesheet" href="/theme.css">');
    // Every page is in the navigation; the overview is the current one.
    for (const slug of SLUGS) expect(html).toContain(`href="${pathOf(slug)}"`);
    expect(html).toContain('<a href="/help" aria-current="page">Overview</a>');
    expect(existsSync(join(fileURLToPath(new URL('.', import.meta.url)), '../public/_artc/help.css'))).toBe(true);
  });

  it('serves every page in both languages', async () => {
    for (const slug of SLUGS) {
      const en = await page(`${pathOf(slug)}?lang=en`);
      const zh = await page(`${pathOf(slug)}?lang=zh`);
      expect(en.response.status).toBe(200);
      expect(zh.response.status).toBe(200);
      expect(en.html).toContain('<html lang="en">');
      expect(zh.html).toContain('<html lang="zh">');
      expect(en.html).toMatch(/<h1>[A-Za-z]/);
      expect(zh.html).toMatch(/<h1>[^<]*[一-鿿]/);
      expect(en.html).not.toContain('<script');
    }
  });

  it('follows the chosen language, and keeps one chosen in the address on its own links', async () => {
    const choices: Record<string, string>[] = [{ 'accept-language': 'zh-CN,zh;q=0.9' }, { cookie: 'artc_lang=zh' }];
    for (const headers of choices) {
      const { html } = await page('/help/publish', headers);
      expect(html).toContain('<h1>发布和更新</h1>');
      // Chosen by the browser, not the address: links stay plain.
      expect(html).toContain('href="/help/sharing"');
    }
    const { html } = await page('/help/publish?lang=zh', { cookie: 'artc_lang=en' });
    expect(html).toContain('<h1>发布和更新</h1>');
    expect(html).toContain('href="/help/sharing?lang=zh"');
    expect(html).toContain('href="/help/storage?lang=zh"');
    expect(html).not.toContain('href="/help/sharing"');
    // Links to sections keep the fragment after the language.
    expect((await page('/help/cli?lang=zh')).html).toContain('href="/help/publish?lang=zh#checks"');
  });

  it('links only to its own pages and sections that exist', async () => {
    const ids = new Map<string, Set<string>>();
    const htmls: string[] = [];
    for (const slug of SLUGS) {
      for (const lang of ['en', 'zh']) {
        const { html } = await page(`${pathOf(slug)}?lang=${lang}`);
        htmls.push(html);
        ids.set(pathOf(slug), new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!)));
      }
    }
    for (const html of htmls) {
      for (const [, target] of html.matchAll(/href="(\/help[^"]*)"/g)) {
        const url = new URL(target!, h.appUrl);
        expect(SLUGS.map(pathOf), target).toContain(url.pathname);
        if (url.hash) expect(ids.get(url.pathname)?.has(url.hash.slice(1)), target).toBe(true);
      }
    }
  });

  it('has the next and previous pages, and an index of the page', async () => {
    const { html } = await page('/help/publish');
    expect(html).toContain(
      '<a class="prev" rel="prev" href="/help/install"><span>Previous</span>Install the skill</a>',
    );
    expect(html).toContain('<a class="next" rel="next" href="/help/sharing"><span>Next</span>Sharing and access</a>');
    expect(html).toContain('<nav class="toc" aria-label="On this page">');
    expect(html).toContain('<li><a href="#checks">Limits and checks</a></li>');
  });

  it('answers 404 for a page it does not have, inside the guide', async () => {
    const missing = await page('/help/nothing-here');
    expect(missing.response.status).toBe(404);
    expect(missing.html).toContain('<h1>Page not found</h1>');
    expect(missing.html).toContain('<nav class="side"');
    const slash = await page('/help/');
    expect(slash.response.status).toBe(301);
    expect(slash.response.headers.get('location')).toBe('/help');
  });
});

describe('what the guide says about the instance', () => {
  it('names its sign-in methods, limits and retention', async () => {
    const { html } = await page('/help/sharing');
    expect(html).toContain('You sign in with GitHub or a link sent to your email address.');
    const zh = (await page('/help/sharing?lang=zh')).html;
    expect(zh).toContain('登录方式：GitHub 或发到你邮箱的登录链接。');
    const publish = (await page('/help/publish')).html;
    expect(publish).toContain('Up to 2000');
    expect(publish).toContain('Up to 200 MiB per file and 200 MiB in all');
    expect(publish).toContain(`<code>${h.appUrl}/v/&lt;id&gt;</code>`);
    expect(publish).toContain(`<code>${h.ctx.config.scheme}://&lt;id&gt;.${h.ctx.config.filesDomain}/</code>`);
    expect((await page('/help/comments')).html).toContain('Records are kept for 60 days.');
    expect((await page('/help/install')).html).toContain(`${h.appUrl}/mcp`);
  });

  it('follows the storage and trash settings', async () => {
    const admin = await signIn(h, 'admin@example.com');
    const set = (body: Record<string, unknown>) =>
      h.fetch(`${h.appUrl}/api/v1/admin/settings`, {
        method: 'PUT',
        headers: {
          cookie: admin,
          origin: h.appUrl,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    expect((await page('/help/storage')).html).toContain(
      'Each person’s personal space holds 2 GiB, and each team 10 GiB',
    );
    expect((await page('/help/storage')).html).toContain('stay in the trash until they are deleted permanently');
    expect((await set({ userStorageMb: 512, teamStorageMb: 3072, trashDays: 21 })).ok).toBe(true);
    const html = (await page('/help/storage')).html;
    expect(html).toContain('Each person’s personal space holds 512 MiB, and each team 3 GiB');
    expect(html).toContain('stay in the trash for 21 days, then are deleted permanently');
    await set({ userStorageMb: null, teamStorageMb: null, trashDays: null });
  });

  it('mentions email and custom domains only when the instance has them', async () => {
    const plain = await helpPage(h.ctx, 'comments', 'en');
    expect(plain.html).toContain('choose what is also emailed to you');
    expect((await helpPage(h.ctx, 'sharing', 'en')).html).not.toContain('Custom domains');

    const config = { ...h.ctx.config, email: null, customDomains: { target: 'cname.example.net' } };
    const ctx = { ...h.ctx, config };
    expect((await helpPage(ctx, 'comments', 'en')).html).toContain('This instance cannot send email');
    const sharing = await helpPage(ctx, 'sharing', 'en');
    expect(sharing.html).toContain('<h2 id="custom-domains"><a href="#custom-domains">Custom domains</a></h2>');
    expect(sharing.html).toContain('<code>cname.example.net</code>');
  });

  it('gives the command line’s limits when the server allows more', async () => {
    const config = {
      ...h.ctx.config,
      limits: { maxFiles: 5000, maxFileBytes: 500 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024 },
    };
    const facts = await guideFacts({ ...h.ctx, config });
    expect(facts.maxFiles).toBe(2000);
    expect(facts.maxFileBytes).toBe(200 * 1024 * 1024);
    expect(facts.maxTotalBytes).toBe(100 * 1024 * 1024);
  });

  it('has every text in both languages', async () => {
    const facts = await guideFacts({ ...h.ctx, config: { ...h.ctx.config, customDomains: { target: 'x.example' } } });
    const texts: { en: string; zh: string }[] = [];
    const step = (s: Step) => texts.push('text' in s ? s.text : s);
    const block = (b: Block) => {
      if ('p' in b) texts.push(b.p);
      else if ('note' in b) texts.push(b.note);
      else if ('list' in b) texts.push(...b.list);
      else if ('steps' in b) b.steps.forEach(step);
      else if ('table' in b) texts.push(...b.table.head, ...b.table.rows.flat());
    };
    for (const guide of guidePages(facts)) {
      texts.push(guide.nav, guide.title, guide.summary, guide.lead);
      for (const section of guide.sections) {
        texts.push(section.title);
        section.blocks.forEach(block);
      }
    }
    for (const text of texts) {
      expect(text.en.trim(), JSON.stringify(text)).not.toBe('');
      expect(text.zh.trim(), JSON.stringify(text)).not.toBe('');
      // Inline markup is balanced in both, so nothing renders half-formatted.
      for (const lang of ['en', 'zh'] as const) {
        expect(text[lang].split('`').length % 2, text[lang]).toBe(1);
        expect(text[lang].split('**').length % 2, text[lang]).toBe(1);
      }
    }
  });
});
