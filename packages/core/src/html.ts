/** Only this many leading bytes are searched for the insertion point, so huge pages can still be streamed. */
export const INJECT_SCAN_BYTES = 64 * 1024;

/**
 * Where to insert a snippet into an HTML page: right after `<head>`, else after `<html>`, else after the doctype, else
 * at the start (after a UTF-8 BOM). Works on bytes so pages in any ASCII-compatible encoding are not re-encoded.
 * Returns -1 for UTF-16 pages, which are left untouched.
 */
export function injectionPoint(head: Uint8Array): number {
  if ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)) return -1;
  // latin1 maps each byte to one character, so string offsets are byte offsets.
  const text = Buffer.from(head.buffer, head.byteOffset, Math.min(head.byteLength, INJECT_SCAN_BYTES)).toString(
    'latin1',
  );
  const anchor = /<head\b[^>]*>/i.exec(text) ?? /<html\b[^>]*>/i.exec(text) ?? /<!doctype[^>]*>/i.exec(text);
  if (anchor) return anchor.index + anchor[0].length;
  return head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0;
}

/** Inserts `snippet` into a complete page. Returns the page unchanged when it should not be modified. */
export function injectIntoHtml(html: Uint8Array, snippet: string): Uint8Array {
  const at = snippet ? injectionPoint(html) : -1;
  if (at < 0) return html;
  return Buffer.concat([html.subarray(0, at), Buffer.from(snippet, 'utf8'), html.subarray(at)]);
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** The text of the first `<title>` in the first 64 KiB of a page, or null. */
export function extractTitle(html: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html.slice(0, INJECT_SCAN_BYTES));
  if (!match) return null;
  const title = decodeEntities(match[1]!).replace(/\s+/g, ' ').trim();
  return title || null;
}

/** Signs of a history-mode front-end router that survive minification. */
const HISTORY_ROUTER_MARKERS = [
  /\bcreateWebHistory\s*\(/,
  /\bcreateBrowserRouter\s*\(/,
  /\bcreateBrowserHistory\s*\(/,
  /<BrowserRouter\b/,
  /\bReactRouterDOM\.BrowserRouter\b/,
  /\bmode\s*:\s*(["'`])history\1/,
];
const HASH_ROUTER_MARKERS =
  /\bcreateWebHashHistory\b|\bHashRouter\b|\bcreateHashRouter\b|\bcreateHashHistory\b|\bmode\s*:\s*(["'`])hash\1/;

/** Returns the matched marker when a script uses a history-mode router (and no hash router), otherwise null. */
export function findHistoryRouter(script: string): string | null {
  if (HASH_ROUTER_MARKERS.test(script)) return null;
  for (const marker of HISTORY_ROUTER_MARKERS) {
    const match = marker.exec(script);
    if (match) return match[0].replace(/\s+/g, ' ');
  }
  return null;
}
