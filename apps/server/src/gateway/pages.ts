import type { Locale, Messages } from '@artifact-center/core';

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f5;--fg:#1c2320;--muted:#5a6560;--accent:#0e6a5a;--line:#dde2de}
@media (prefers-color-scheme:dark){:root{--bg:#121614;--fg:#e4e9e6;--muted:#9ba7a1;--accent:#55c2a8;--line:#2b322e}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);
font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;padding:24px}
main{max-width:30rem;display:grid;gap:12px}h1{font-size:20px;margin:0}p{margin:0;color:var(--muted)}
a.button{justify-self:start;display:inline-block;padding:8px 14px;border-radius:8px;background:var(--accent);color:#fff;text-decoration:none;font-weight:600}
a.link{color:var(--accent)}`;

/** A static page shown on content hosts (no script, sandboxed by CSP). Both languages, since the host has no settings. */
export function gatewayPage(title: Messages, body: Messages): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title.en)}</title><style>${STYLE}</style></head><body><main>
<h1>${escapeHtml(title.en)}</h1><p>${escapeHtml(body.en)}</p>
<h1 lang="zh">${escapeHtml(title.zh)}</h1><p lang="zh">${escapeHtml(body.zh)}</p>
</main></body></html>`;
}

export interface PlatformPageAction {
  label: Messages;
  href: string;
  /**
   * Open in a new tab. Used inside the viewer's iframe, whose sandbox allows popups but not navigating the top window.
   */
  newTab?: boolean;
}

/** A static page on the platform host in the viewer's language. */
export function platformPage(locale: Locale, title: Messages, body: Messages, action?: PlatformPageAction): string {
  const button = action
    ? `<a class="button" href="${escapeHtml(action.href)}"${action.newTab ? ' target="_blank" rel="noopener"' : ''}>${escapeHtml(action.label[locale])}</a>`
    : '';
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title[locale])} · Artifact Center</title><style>${STYLE}</style></head><body><main>
<h1>${escapeHtml(title[locale])}</h1><p>${escapeHtml(body[locale])}</p>${button}
</main></body></html>`;
}
