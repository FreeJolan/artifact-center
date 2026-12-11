// Previews of single-file artifacts on the platform page. File content is untrusted: text is inserted as text nodes,
// and Markdown and highlighted code go through DOMPurify with narrow allowlists and come back as DOM fragments.
import { t } from './i18n.js';
import { fill, formatBytes, formatDateTime, h, icon } from './lib.js';

let kitPromise = null;
/** marked, DOMPurify and highlight.js, bundled into one module loaded on demand. */
export function loadKit() {
  kitPromise ??= import('./vendor/preview-kit.js');
  return kitPromise;
}

const HIGHLIGHT_LIMIT = 512 * 1024;
/** Guessing the language of unlabeled code is slow (seconds for hundreds of KiB): only guess for short snippets. */
const AUTO_DETECT_LIMIT = 32 * 1024;
const TABLE_ROW_LIMIT = 2000;
const TABLE_COLUMN_LIMIT = 100;
/** Rows are cut further for wide tables so that no table has more cells than this. */
const TABLE_CELL_LIMIT = 50_000;
const JSON_TREE_LIMIT = 256 * 1024;

const MARKDOWN_TAGS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'a',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'em',
  'strong',
  'del',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'hr',
  'br',
  'img',
  'input',
  'span',
  'sup',
  'sub',
  'details',
  'summary',
];
const MARKDOWN_ATTRS = [
  'href',
  'title',
  'src',
  'alt',
  'type',
  'checked',
  'disabled',
  'colspan',
  'rowspan',
  'align',
  'class',
];

function sanitizeMarkdown(kit, html) {
  const { DOMPurify } = kit;
  const purifier = DOMPurify(window);
  purifier.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? '';
      if (/^(https?:|mailto:)/i.test(href)) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      } else if (!href.startsWith('#')) node.removeAttribute('href');
    }
    // Images may only be embedded data: loading anything else would let the file call other sites as the viewer.
    if (node.tagName === 'IMG' && !/^data:image\/(png|jpe?g|gif|webp);/i.test(node.getAttribute('src') ?? '')) {
      node.removeAttribute('src');
    }
    if (node.tagName === 'INPUT') {
      if (node.getAttribute('type') !== 'checkbox') node.remove();
      else node.setAttribute('disabled', '');
    }
    // Only the language of fenced code survives. Any other class would let the file use the app's own styles, for
    // example to draw a fake dialog over the page.
    if (
      node.hasAttribute('class') &&
      !(node.tagName === 'CODE' && /^language-[\w-]+$/.test(node.getAttribute('class') ?? ''))
    )
      node.removeAttribute('class');
  });
  const fragment = purifier.sanitize(html, {
    ALLOWED_TAGS: MARKDOWN_TAGS,
    ALLOWED_ATTR: MARKDOWN_ATTRS,
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  for (const img of fragment.querySelectorAll('img:not([src])')) {
    const alt = img.getAttribute('alt');
    img.replaceWith(document.createTextNode(alt ? `[${alt}]` : ''));
  }
  addHeadingIds(fragment);
  return fragment;
}

/** GitHub-style anchor names, so that `[link](#some-heading)` works. */
function slug(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/**
 * Gives headings ids for fragment links. The ids are made here, never taken from the file, and carry a prefix so
 * that they cannot clobber names the page's own code uses.
 */
function addHeadingIds(fragment) {
  const used = new Map();
  for (const heading of fragment.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const base = slug(heading.textContent ?? '') || 'section';
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    heading.id = `user-content-${count ? `${base}-${count}` : base}`;
  }
}

/** Fragment links scroll within the preview instead of changing the page address. */
function followFragmentLinks(container) {
  container.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
    if (!link) return;
    event.preventDefault();
    let name;
    try {
      name = decodeURIComponent(link.getAttribute('href').slice(1)).toLowerCase();
    } catch {
      return;
    }
    if (!name) return;
    container.querySelector(`#${CSS.escape(`user-content-${name}`)}`)?.scrollIntoView({ block: 'start' });
  });
}

function highlighted(kit, code, language) {
  const { hljs, DOMPurify } = kit;
  if (code.length > HIGHLIGHT_LIMIT) return document.createTextNode(code);
  if (language ? !hljs.getLanguage(language) : code.length > AUTO_DETECT_LIMIT) return document.createTextNode(code);
  let html;
  try {
    html = language ? hljs.highlight(code, { language, ignoreIllegals: true }).value : hljs.highlightAuto(code).value;
  } catch {
    return document.createTextNode(code);
  }
  return DOMPurify(window).sanitize(html, {
    ALLOWED_TAGS: ['span'],
    ALLOWED_ATTR: ['class'],
    RETURN_DOM_FRAGMENT: true,
  });
}

function codeView(content, text) {
  const lines = text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
  const gutter = h(
    'pre',
    { class: 'code-gutter', 'aria-hidden': 'true' },
    Array.from({ length: Math.max(lines, 1) }, (_, i) => `${i + 1}\n`).join(''),
  );
  return h(
    'div',
    { class: 'code-view' },
    gutter,
    h('pre', { class: 'code-body' }, h('code', { class: 'hljs' }, content)),
  );
}

function jsonNode(value, key, depth) {
  const label = key === undefined ? null : h('span', { class: 'json-key' }, `${JSON.stringify(key)}: `);
  if (value === null || typeof value !== 'object') {
    const cls = value === null ? 'json-null' : `json-${typeof value}`;
    return h('div', { class: 'json-leaf' }, label, h('span', { class: cls }, JSON.stringify(value)));
  }
  const isArray = Array.isArray(value);
  const entries = isArray ? value.map((v, i) => [i, v]) : Object.entries(value);
  const open = isArray ? '[' : '{';
  const close = isArray ? ']' : '}';
  const details = h(
    'details',
    { class: 'json-branch', open: depth < 2 },
    h(
      'summary',
      {},
      label,
      `${open} `,
      h('span', { class: 'muted' }, t(isArray ? 'preview.items' : 'preview.keys', { count: entries.length })),
      ` ${close}`,
    ),
    h(
      'div',
      { class: 'json-children' },
      entries.map(([k, v]) => jsonNode(v, isArray ? undefined : k, depth + 1)),
    ),
  );
  return details;
}

/**
 * Parses CSV or TSV with quoted fields, up to `maxRows` rows of `maxColumns` cells. Reports whether rows or columns
 * were left out.
 */
export function parseDelimited(
  text,
  delimiter,
  { maxRows = TABLE_ROW_LIMIT + 1, maxColumns = TABLE_COLUMN_LIMIT } = {},
) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let rowsTruncated = false;
  let columnsTruncated = false;
  const endCell = () => {
    if (row.length < maxColumns) row.push(cell);
    else columnsTruncated = true;
    cell = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) endCell();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      endCell();
      rows.push(row);
      row = [];
      if (rows.length >= maxRows) {
        rowsTruncated = i + 1 < text.length;
        return { rows, rowsTruncated, columnsTruncated };
      }
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) {
    endCell();
    rows.push(row);
  }
  return { rows, rowsTruncated, columnsTruncated };
}

function guessDelimiter(path, text) {
  if (/\.tsv$/i.test(path)) return '\t';
  const first = text.slice(0, text.indexOf('\n') === -1 ? text.length : text.indexOf('\n'));
  const counts = [',', ';', '\t'].map((d) => [d, first.split(d).length]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 1 ? counts[0][0] : ',';
}

function tableView(data) {
  const { rows, rowsTruncated, columnsTruncated } = parseDelimited(data.text, guessDelimiter(data.path, data.text));
  if (rows.length === 0) return h('p', { class: 'muted' }, t('preview.empty'));
  const [head, ...body] = rows;
  const width = Math.max(1, ...rows.slice(0, 50).map((row) => row.length));
  const shown = body.slice(0, Math.min(TABLE_ROW_LIMIT, Math.floor(TABLE_CELL_LIMIT / width)));
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'data-table' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          head.map((cell) => h('th', { scope: 'col' }, cell)),
        ),
      ),
      h(
        'tbody',
        {},
        shown.map((cells) =>
          h(
            'tr',
            {},
            cells.map((cell) => h('td', {}, cell)),
          ),
        ),
      ),
    ),
    rowsTruncated || body.length > shown.length
      ? h('p', { class: 'hint' }, t('preview.rowsTruncated', { count: shown.length }))
      : null,
    columnsTruncated ? h('p', { class: 'hint' }, t('preview.columnsTruncated', { count: TABLE_COLUMN_LIMIT })) : null,
  );
}

function zipView(data) {
  const entries = [...data.entries].sort((a, b) => (a.path < b.path ? -1 : 1));
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'data-table zip-table' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', { scope: 'col' }, t('preview.zipName')),
          h('th', { scope: 'col', class: 'num' }, t('preview.zipSize')),
          h('th', { scope: 'col' }, t('preview.zipModified')),
        ),
      ),
      h(
        'tbody',
        {},
        entries.map((entry) =>
          h(
            'tr',
            { class: entry.dir ? 'is-dir' : '' },
            h('td', {}, entry.dir ? `${entry.path}/` : entry.path),
            h('td', { class: 'num' }, entry.dir ? '' : formatBytes(entry.size)),
            h('td', {}, entry.modified ? formatDateTime(entry.modified) : ''),
          ),
        ),
      ),
    ),
    data.truncated
      ? h('p', { class: 'hint' }, t('preview.zipTruncated', { shown: entries.length, total: data.total }))
      : null,
  );
}

function frame(data, directUrl, content, extraNote) {
  const notes = [];
  if (data.truncated)
    notes.push(t('preview.truncated', { size: formatBytes(data.bytes ?? 0), total: formatBytes(data.size) }));
  if (data.encoding && data.encoding !== 'utf-8')
    notes.push(t('preview.encoding', { encoding: data.encoding.toUpperCase() }));
  if (extraNote) notes.push(extraNote);
  return h(
    'article',
    { class: 'preview' },
    h(
      'header',
      { class: 'preview-head' },
      h('span', { class: 'preview-name' }, data.path),
      h('span', { class: 'muted' }, formatBytes(data.size)),
      h(
        'a',
        { class: 'button button-small', href: directUrl, rel: 'noopener noreferrer' },
        icon('download'),
        t('viewer.download'),
      ),
    ),
    notes.length ? h('p', { class: 'notice' }, notes.join(' ')) : null,
    content,
  );
}

export async function renderPreview(kind, data, directUrl) {
  if (kind === 'zip') return frame(data, directUrl, zipView(data));
  if (data.binary) return frame(data, directUrl, h('p', { class: 'muted' }, t('preview.binary')));
  if (kind === 'markdown') {
    const kit = await loadKit();
    const fragment = sanitizeMarkdown(kit, kit.marked.parse(data.text, { gfm: true, breaks: false, async: false }));
    for (const block of fragment.querySelectorAll('pre > code')) {
      const language = /language-([\w-]+)/.exec(block.className)?.[1];
      fill(block, highlighted(kit, block.textContent ?? '', language));
      block.classList.add('hljs');
    }
    const body = h('div', { class: 'markdown' }, fragment);
    followFragmentLinks(body);
    return frame(data, directUrl, body);
  }
  if (kind === 'code') {
    const kit = await loadKit();
    return frame(data, directUrl, codeView(highlighted(kit, data.text, data.language), data.text));
  }
  if (kind === 'json') {
    let parsed;
    let note = null;
    try {
      parsed = JSON.parse(data.text);
    } catch (error) {
      note = data.truncated ? null : t('preview.jsonInvalid', { message: String(error.message ?? error) });
    }
    if (parsed !== undefined && data.text.length <= JSON_TREE_LIMIT)
      return frame(data, directUrl, h('div', { class: 'json-tree' }, jsonNode(parsed, undefined, 0)));
    const text = parsed !== undefined ? JSON.stringify(parsed, null, 2) : data.text;
    return frame(data, directUrl, codeView(document.createTextNode(text), text), note);
  }
  if (kind === 'table') return frame(data, directUrl, tableView(data));
  return frame(data, directUrl, h('pre', { class: 'plain-text' }, data.text));
}

const COMMENT_TAGS = [
  'p',
  'br',
  'em',
  'strong',
  'del',
  's',
  'code',
  'pre',
  'ul',
  'ol',
  'li',
  'blockquote',
  'a',
  'h1',
  'h2',
  'h3',
  'h4',
  'hr',
  'img',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
];

/** Images comments may show: the ones uploaded to this platform's comments, never other sites (see comment-images). */
export const COMMENT_IMAGE_RE = /^\/api\/v1\/comment-images\/[0-9a-z]{20}$/;

export function commentImagePath(src) {
  let path = src ?? '';
  if (path.startsWith(`${location.origin}/`)) path = path.slice(location.origin.length);
  return COMMENT_IMAGE_RE.test(path) ? path : null;
}

/**
 * A comment body: Markdown as sanitized DOM. Links open in a new tab. Images show only when they were uploaded to
 * comments here and the server found them in the body (`images`, the ids it checked); others become their description,
 * so reading a comment never calls another site or shows an image the server did not check.
 */
export async function renderCommentBody(text, images = []) {
  const checked = new Set(images);
  const kit = await loadKit();
  const purifier = kit.DOMPurify(window);
  purifier.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? '';
      if (/^(https?:|mailto:)/i.test(href)) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      } else node.removeAttribute('href');
    }
    if (node.tagName === 'IMG') {
      const path = commentImagePath(node.getAttribute('src'));
      if (path && checked.has(path.slice(path.lastIndexOf('/') + 1))) node.setAttribute('src', path);
      else node.removeAttribute('src');
    }
  });
  const fragment = purifier.sanitize(kit.marked.parse(text, { gfm: true, breaks: true, async: false }), {
    ALLOWED_TAGS: COMMENT_TAGS,
    ALLOWED_ATTR: ['href', 'src', 'alt'],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  for (const img of fragment.querySelectorAll('img')) {
    if (!img.hasAttribute('src')) {
      const alt = img.getAttribute('alt');
      img.replaceWith(document.createTextNode(alt ? `[${alt}]` : ''));
      continue;
    }
    img.setAttribute('loading', 'lazy');
    img.setAttribute('tabindex', '0');
    img.setAttribute('role', 'button');
    img.classList.add('comment-image');
  }
  for (const table of fragment.querySelectorAll('table')) {
    const wrap = document.createElement('div');
    wrap.className = 'comment-table';
    table.replaceWith(wrap);
    wrap.append(table);
  }
  return fragment;
}
