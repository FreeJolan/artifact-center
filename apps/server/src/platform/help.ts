// The built-in guide at /help: how to install the skill, publish, share, comment and tidy up, written for this
// instance (its address, sign-in methods, limits and storage). Server-rendered in English or Chinese, without
// scripts, like /privacy. The content is in help-pages.ts.
import { DEFAULT_LIMITS, type Locale, type Messages } from '@artifact-center/core';
import type { Context } from 'hono';
import type { AppContext } from '../context';
import { escapeHtml } from '../gateway/pages';
import type { Env } from '../lib/http';
import { getInstanceSettings } from '../services/quotas';
import {
  type Block,
  GROUPS,
  type Group,
  type GuideFacts,
  type GuidePage,
  guidePages,
  type Section,
  type Step,
} from './help-pages';
import { inline } from './markup';
import { signInMethods } from './privacy';

const MiB = 1024 * 1024;

/** The methods as one phrase: "A, B or C" / "A、B 或 C" (in Chinese, a space only next to Latin text). */
function either(items: string[], locale: Locale): string {
  if (items.length < 2) return items.join('');
  const last = items.at(-1)!;
  if (locale === 'en') return `${items.slice(0, -1).join(', ')} or ${last}`;
  const head = items.slice(0, -1).join('、');
  const latin = /[A-Za-z0-9]/;
  return `${head}${latin.test(head.at(-1)!) ? ' ' : ''}或${latin.test(last[0]!) ? ' ' : ''}${last}`;
}

export async function guideFacts(ctx: AppContext): Promise<GuideFacts> {
  const { config } = ctx;
  const settings = await getInstanceSettings(ctx);
  const methods = signInMethods(config);
  return {
    appUrl: config.appUrl,
    appHost: config.appHost,
    scheme: config.scheme,
    filesDomain: config.filesDomain,
    signIn: {
      en: either(
        methods.map((m) => m.en),
        'en',
      ),
      zh: either(
        methods.map((m) => m.zh),
        'zh',
      ),
    },
    email: Boolean(config.email),
    customDomainTarget: config.customDomains?.target ?? null,
    // The command-line tool checks the default limits before it uploads, so a higher server limit does not apply.
    maxFiles: Math.min(config.limits.maxFiles, DEFAULT_LIMITS.maxFiles),
    maxFileBytes: Math.min(config.limits.maxFileBytes, DEFAULT_LIMITS.maxFileBytes),
    maxTotalBytes: Math.min(config.limits.maxTotalBytes, DEFAULT_LIMITS.maxTotalBytes),
    userStorageBytes: settings.userStorageMb !== null ? settings.userStorageMb * MiB : config.userStorageLimitBytes,
    teamStorageBytes: settings.teamStorageMb !== null ? settings.teamStorageMb * MiB : config.teamStorageLimitBytes,
    trashDays: settings.trashDays,
    accessLogDays: config.accessLogDays,
  };
}

/** Renders pages for one language. `keepLang` adds `?lang=` to the guide's own links, so a chosen language sticks. */
class Renderer {
  constructor(
    readonly locale: Locale,
    readonly keepLang: boolean,
  ) {}

  t(messages: Messages): string {
    return messages[this.locale];
  }

  /** A same-site link, with the language when it was chosen in the address. */
  href = (target: string): string => {
    if (!this.keepLang || !target.startsWith('/help')) return target;
    const hash = target.indexOf('#');
    const path = hash === -1 ? target : target.slice(0, hash);
    const fragment = hash === -1 ? '' : target.slice(hash);
    return `${path}?lang=${this.locale}${fragment}`;
  };

  text(messages: Messages): string {
    return inline(this.t(messages), this.href);
  }

  code(source: string): string {
    return `<pre><code>${escapeHtml(source)}</code></pre>`;
  }

  step(step: Step): string {
    if ('text' in step) return `<li>${this.text(step.text)}${this.code(step.code)}</li>`;
    return `<li>${this.text(step)}</li>`;
  }

  block(block: Block, pages: GuidePage[]): string {
    if ('p' in block) return `<p>${this.text(block.p)}</p>`;
    if ('list' in block) return `<ul>${block.list.map((item) => `<li>${this.text(item)}</li>`).join('')}</ul>`;
    if ('steps' in block) return `<ol class="steps">${block.steps.map((step) => this.step(step)).join('')}</ol>`;
    if ('code' in block) return this.code(block.code);
    if ('note' in block) return `<div class="note"><p>${this.text(block.note)}</p></div>`;
    if ('table' in block) {
      const head = block.table.head.map((cell) => `<th scope="col">${this.text(cell)}</th>`).join('');
      const rows = block.table.rows
        .map((row) => `<tr>${row.map((cell) => `<td>${this.text(cell)}</td>`).join('')}</tr>`)
        .join('');
      return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    const cards = pages
      .filter((page) => page.slug !== '')
      .map(
        (page) =>
          `<li><a href="${this.href(pathOf(page))}"><strong>${escapeHtml(this.t(page.nav))}</strong><span>${escapeHtml(this.t(page.summary))}</span></a></li>`,
      )
      .join('');
    return `<ul class="cards">${cards}</ul>`;
  }

  section(section: Section, pages: GuidePage[]): string {
    const blocks = section.blocks.map((block) => this.block(block, pages)).join('\n');
    return `<section aria-labelledby="${section.id}"><h2 id="${section.id}"><a href="#${section.id}">${escapeHtml(this.t(section.title))}</a></h2>\n${blocks}</section>`;
  }

  nav(pages: GuidePage[], current: GuidePage | null): string {
    const groups = (Object.keys(GROUPS) as Group[]).map((group) => {
      const links = pages
        .filter((page) => page.group === group)
        .map((page) => {
          const here = page === current ? ' aria-current="page"' : '';
          return `<li><a href="${this.href(pathOf(page))}"${here}>${escapeHtml(this.t(page.nav))}</a></li>`;
        })
        .join('');
      return `<div class="side-group"><div class="side-title">${escapeHtml(this.t(GROUPS[group]))}</div><ul>${links}</ul></div>`;
    });
    const label = this.locale === 'zh' ? '帮助文档' : 'Guide';
    return `<nav class="side" aria-label="${label}">${groups.join('')}</nav>`;
  }

  toc(page: GuidePage): string {
    const label = this.locale === 'zh' ? '本页内容' : 'On this page';
    const items = page.sections
      .map((section) => `<li><a href="#${section.id}">${escapeHtml(this.t(section.title))}</a></li>`)
      .join('');
    return `<nav class="toc" aria-label="${label}"><div class="toc-title">${label}</div><ul>${items}</ul></nav>`;
  }

  pager(pages: GuidePage[], page: GuidePage): string {
    const index = pages.indexOf(page);
    const link = (target: GuidePage | undefined, rel: 'prev' | 'next') => {
      if (!target) return '<span></span>';
      const label =
        rel === 'prev' ? (this.locale === 'zh' ? '上一页' : 'Previous') : this.locale === 'zh' ? '下一页' : 'Next';
      return `<a class="${rel}" rel="${rel}" href="${this.href(pathOf(target))}"><span>${label}</span>${escapeHtml(this.t(target.nav))}</a>`;
    };
    const label = this.locale === 'zh' ? '翻页' : 'Pages';
    return `<nav class="pager" aria-label="${label}">${link(pages[index - 1], 'prev')}${link(pages[index + 1], 'next')}</nav>`;
  }
}

function pathOf(page: GuidePage): string {
  return page.slug ? `/help/${page.slug}` : '/help';
}

function layout(
  ctx: AppContext,
  r: Renderer,
  pages: GuidePage[],
  page: GuidePage | null,
  title: string,
  main: string,
): string {
  const { locale } = r;
  const zh = locale === 'zh';
  const languages = (['en', 'zh'] as const)
    .map((code) => {
      const label = code === 'en' ? 'English' : '中文';
      return code === locale
        ? `<a href="?lang=${code}" lang="${code}" aria-current="true">${label}</a>`
        : `<a href="?lang=${code}" lang="${code}" hreflang="${code}">${label}</a>`;
    })
    .join('');
  const foot = zh
    ? `本文档根据 ${escapeHtml(ctx.config.appHost)} 的设置生成。`
    : `This guide is written from the settings of ${escapeHtml(ctx.config.appHost)}.`;
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="/_artc/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/_artc/help.css">
<link rel="stylesheet" href="/theme.css">
</head>
<body>
<a class="skip" href="#main">${zh ? '跳到正文' : 'Skip to content'}</a>
<header class="top"><div class="top-inner">
<a class="brand" href="${r.href('/help')}"><span class="brand-mark" aria-hidden="true"></span>Artifact Center<span class="brand-sub">${zh ? '帮助' : 'Help'}</span></a>
<nav class="languages" aria-label="${zh ? '语言' : 'Language'}">${languages}</nav>
<a class="open-app" href="/">${zh ? '打开 Artifact Center' : 'Open Artifact Center'}</a>
</div></header>
<div class="layout">
${r.nav(pages, page)}
<main class="doc" id="main">
${main}
<footer class="doc-foot">${foot} <a href="/">${zh ? '打开 Artifact Center' : 'Open Artifact Center'}</a> · <a href="/privacy">${zh ? '隐私政策' : 'Privacy policy'}</a> · ${escapeHtml(ctx.version)}</footer>
</main>
${page ? r.toc(page) : ''}
</div>
</body>
</html>`;
}

/** The page at /help/<slug> ('' for the overview) as HTML, or a "not found" page in the guide's frame. */
export async function helpPage(
  ctx: AppContext,
  slug: string,
  locale: Locale,
  keepLang = false,
): Promise<{ status: 200 | 404; html: string }> {
  const r = new Renderer(locale, keepLang);
  const pages = guidePages(await guideFacts(ctx));
  const page = pages.find((candidate) => candidate.slug === slug) ?? null;
  if (!page) {
    const zh = locale === 'zh';
    const main = `<h1>${zh ? '页面不存在' : 'Page not found'}</h1>
<p class="lead">${zh ? '帮助文档里没有这一页。' : 'The guide has no page at this address.'} <a href="${r.href('/help')}">${zh ? '回到概览' : 'Go to the overview'}</a></p>`;
    return {
      status: 404,
      html: layout(ctx, r, pages, null, zh ? '页面不存在 · Artifact Center' : 'Page not found · Artifact Center', main),
    };
  }
  const group = page.slug ? `<p class="eyebrow">${escapeHtml(r.t(GROUPS[page.group]))}</p>\n` : '';
  const main = `${group}<h1>${escapeHtml(r.t(page.title))}</h1>
<p class="lead">${r.text(page.lead)}</p>
${page.sections.map((section) => r.section(section, pages)).join('\n')}
${r.pager(pages, page)}`;
  const title = page.slug ? `${r.t(page.title)} · Artifact Center` : r.t(page.title);
  return { status: 200, html: layout(ctx, r, pages, page, title, main) };
}

/** GET /help and /help/<page>. `?lang=en|zh` picks the language, otherwise the language cookie or Accept-Language. */
export async function serveHelp(ctx: AppContext, c: Context<Env>, slug: string): Promise<Response> {
  const asked = c.req.query('lang');
  const chosen = asked === 'en' || asked === 'zh';
  const locale: Locale = chosen ? asked : c.get('locale');
  const { status, html } = await helpPage(ctx, slug, locale, chosen);
  return c.html(html, status, {
    'Cache-Control': 'no-cache',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    Vary: 'Accept-Language, Cookie',
  });
}
