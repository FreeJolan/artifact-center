// Small helpers for the server-rendered pages (/privacy, /help): text in both languages, and a tiny inline markup.
import type { Locale, Messages } from '@artifact-center/core';
import { escapeHtml } from '../gateway/pages';

export const both = (en: string, zh: string): Messages => ({ en, zh });

export function joinList(items: string[], locale: Locale): string {
  if (locale === 'zh') return items.join('、');
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

const LINK_RE = /\[([^\]]+)\]\(((?:https?:\/\/|mailto:|\/|#)[^)\s]*)\)/g;

/**
 * Escapes text, then turns `` `code` ``, `**bold**` and `[label](href)` into markup. Code spans are taken literally.
 * Hrefs are http(s), mailto, same-site paths or fragments; `href` may rewrite same-site ones (for example to keep a
 * language choice).
 */
export function inline(text: string, href: (target: string) => string = (target) => target): string {
  return text
    .split(/(`[^`]+`)/)
    .map((part, index) => {
      if (index % 2 === 1) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      return escapeHtml(part)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(LINK_RE, (_, label: string, target: string) => {
          const external = /^https?:/.test(target);
          const resolved = target.startsWith('/') ? href(target) : target;
          return `<a href="${resolved}"${external ? ' rel="noopener"' : ''}>${label}</a>`;
        });
    })
    .join('');
}
