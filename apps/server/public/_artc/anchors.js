// Text anchors for comments, like the W3C TextQuoteSelector: the quoted text with a little context before and after.
// Used by the viewer page on its own previews, and by the entry script (e1.js) inside published pages, which loads
// this file from its own origin. Whitespace is collapsed, so quotes survive reformatting.

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'IFRAME', 'OBJECT']);
export const MAX_QUOTE = 300;
export const CONTEXT = 32;

/** The visible text under `root`, whitespace collapsed, with the DOM position of every character. */
export function textIndex(root) {
  const doc = root.ownerDocument ?? document;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      for (let el = node.parentElement; el && el !== root.parentElement; el = el.parentElement) {
        if (SKIP.has(el.tagName)) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let text = '';
  const nodes = [];
  const offsets = [];
  const first = new Map();
  let space = true;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue ?? '';
    first.set(node, nodes.length);
    for (let i = 0; i < value.length; i += 1) {
      const blank = /\s/.test(value[i]);
      if (blank && space) continue;
      text += blank ? ' ' : value[i];
      space = blank;
      nodes.push(node);
      offsets.push(i);
    }
  }
  return { root, text, nodes, offsets, first };
}

/** The index of the first character at or after a DOM boundary point. */
function positionOf(index, node, offset) {
  if (node.nodeType === Node.TEXT_NODE) {
    let i = index.first.get(node);
    if (i === undefined) return null;
    while (i < index.nodes.length && index.nodes[i] === node && index.offsets[i] < offset) i += 1;
    return i;
  }
  // An element boundary: the first indexed text at or after child `offset`.
  const doc = index.root.ownerDocument ?? document;
  const range = doc.createRange();
  range.setStart(node, offset);
  for (let i = 0; i < index.nodes.length; i += 1) {
    const text = index.nodes[i];
    if (range.comparePoint(text, index.offsets[i]) >= 0) return i;
  }
  return index.nodes.length;
}

/** The anchor for a selected range, or null when it holds no indexed text. */
export function quoteFromRange(index, range) {
  let start = positionOf(index, range.startContainer, range.startOffset);
  let end = positionOf(index, range.endContainer, range.endOffset);
  if (start === null || end === null || end <= start) return null;
  while (start < end && index.text[start] === ' ') start += 1;
  while (end > start && index.text[end - 1] === ' ') end -= 1;
  if (end <= start) return null;
  end = Math.min(end, start + MAX_QUOTE);
  return {
    exact: index.text.slice(start, end),
    prefix: index.text.slice(Math.max(0, start - CONTEXT), start),
    suffix: index.text.slice(end, end + CONTEXT),
  };
}

function sameFromEnd(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n += 1;
  return n;
}

function sameFromStart(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return n;
}

/** Where an anchor is in the text: the occurrence of its quote whose context matches best, or null. */
export function locate(index, anchor) {
  if (!anchor?.exact) return null;
  let best = null;
  let bestScore = -1;
  for (let at = index.text.indexOf(anchor.exact), seen = 0; at !== -1 && seen < 1000; seen += 1) {
    const end = at + anchor.exact.length;
    const score =
      sameFromEnd(index.text.slice(Math.max(0, at - CONTEXT), at), anchor.prefix ?? '') +
      sameFromStart(index.text.slice(end, end + CONTEXT), anchor.suffix ?? '');
    if (score > bestScore) {
      best = { start: at, end };
      bestScore = score;
    }
    at = index.text.indexOf(anchor.exact, at + 1);
  }
  return best;
}

/** A DOM range for a span of the indexed text. */
export function rangeOf(index, span) {
  const doc = index.root.ownerDocument ?? document;
  const range = doc.createRange();
  range.setStart(index.nodes[span.start], index.offsets[span.start]);
  range.setEnd(index.nodes[span.end - 1], index.offsets[span.end - 1] + 1);
  return range;
}

/** Highlights ranges with the CSS Custom Highlight API (the page's DOM is not changed). */
export function highlight(name, ranges) {
  if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return false;
  if (ranges.length === 0) CSS.highlights.delete(name);
  else CSS.highlights.set(name, new Highlight(...ranges));
  return true;
}

/** Which of the ranges (by id) contains the point, if any. */
export function hitTest(doc, x, y, ranges) {
  let node = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y);
    node = position?.offsetNode ?? null;
    offset = position?.offset ?? 0;
  } else if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y);
    node = range?.startContainer ?? null;
    offset = range?.startOffset ?? 0;
  }
  if (!node) return null;
  for (const [id, range] of ranges) {
    try {
      if (range.isPointInRange(node, offset)) return id;
    } catch {
      // A node from another document.
    }
  }
  return null;
}

/** The style the highlights need, for documents that do not have it (published pages). */
export const HIGHLIGHT_CSS =
  '::highlight(artc-comment){background-color:rgba(250,204,21,.35)}::highlight(artc-comment-active){background-color:rgba(245,158,11,.6)}';
