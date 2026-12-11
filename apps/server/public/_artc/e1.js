// Artifact Center entry script. The gateway adds it to HTML pages of published sites. It does nothing unless the page
// is embedded in the Artifact Center viewer and the viewer completes a handshake from the platform origin. Then it
// reports the page's path and title, opens links that would leave the frame in a new tab (the viewer's frame may not
// navigate the top window), and hands files the user downloads to the viewer, because Firefox and Safari refuse
// downloads from frames of another site. When the viewer turns comments on, it reports the text the user selects and
// highlights the passages comments point at (the viewer sends quotes, never comment bodies). When the viewer draws
// heading navigation, it reports the page's headings (their text, level and anchor) and which one is in view, and
// scrolls to the one the reader picks. A link to a section whose heading has no id (see `headingAnchors`) is followed
// once the heading appears. It sends nothing else from the page.
(() => {
  const script = document.currentScript;
  const app = script?.dataset.app;
  if (!app || window.parent === window) return;
  let connected = false;

  const send = (message) => {
    try {
      window.parent.postMessage({ ns: 'artc', ...message }, app);
    } catch {
      // The parent may have navigated away.
    }
  };
  const state = () => ({ path: location.pathname + location.search + location.hash, title: document.title });
  const report = () => {
    if (connected) send({ type: 'location', ...state() });
  };

  // Comments: loaded from this origin only when the viewer turns them on.
  let anchors = null;
  let commenting = false;
  let marked = new Map();
  const loadAnchors = async () => {
    if (anchors) return anchors;
    anchors = await import(new URL('/_artc/anchors.js', location.origin).href);
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(anchors.HIGHLIGHT_CSS);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } catch {
      // Without constructable style sheets the highlights are not drawn; comments still work.
    }
    return anchors;
  };
  const place = () => ({ path: location.pathname + location.search, hash: location.hash });
  let selectionTimer = 0;
  const reportSelection = () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(async () => {
      if (!commenting || !document.body) return;
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        send({ type: 'select', quote: null });
        return;
      }
      const lib = await loadAnchors();
      const range = selection.getRangeAt(0);
      const quote = lib.quoteFromRange(lib.textIndex(document.body), range);
      const box = range.getBoundingClientRect();
      send({
        type: 'select',
        quote,
        rect: { x: box.left, y: box.top, width: box.width, height: box.height },
        ...place(),
      });
    }, 200);
  };
  const showAnchors = async (list) => {
    const lib = await loadAnchors();
    const index = lib.textIndex(document.body);
    marked = new Map();
    for (const item of Array.isArray(list) ? list.slice(0, 500) : []) {
      const span = lib.locate(index, item);
      if (span && typeof item.id === 'string') marked.set(item.id, lib.rangeOf(index, span));
    }
    lib.highlight('artc-comment', [...marked.values()]);
    send({ type: 'anchors-found', found: [...marked.keys()], ...place() });
  };

  window.addEventListener('message', (event) => {
    if (event.origin !== app || event.source !== window.parent) return;
    const data = event.data;
    if (data?.ns !== 'artc') return;
    if (data.type === 'hello') {
      connected = true;
      send({ type: 'ready', ...state() });
      if (data.toc === true) toc.start();
    } else if (connected && data.type === 'toc-go') {
      toc.go(data.i, data.t);
    } else if (connected && data.type === 'comments') {
      commenting = data.on === true;
      if (!commenting) {
        marked = new Map();
        anchors?.highlight('artc-comment', []);
        anchors?.highlight('artc-comment-active', []);
      }
    } else if (connected && commenting && data.type === 'anchors') {
      showAnchors(data.anchors).catch(() => {});
    } else if (connected && commenting && data.type === 'focus') {
      const range = marked.get(data.id);
      if (!range) return;
      anchors?.highlight('artc-comment-active', [range]);
      (range.startContainer.parentElement ?? document.body).scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  });
  document.addEventListener('selectionchange', reportSelection);

  // ---- Headings: anchors for section links, and the viewer's heading navigation ----
  const HEADINGS = 'h1, h2, h3';
  const MAX_ITEMS = 300;
  /** Hash routes (`#/…`, `#!…`) belong to the page's router: no section anchors then. */
  const hashRouted = () => /^#[!/]/.test(location.hash);
  /** GitHub-style anchor names, the same rule as the platform's Markdown preview. */
  const slugify = (text) =>
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const INLINE = new Set(['inline', 'contents']);
  /** A heading's text, with a space where a part stands apart (a number in its own box), without hidden parts. */
  const headingText = (heading) => {
    let out = '';
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) out += child.data;
        else if (child instanceof Element) {
          if (child.getAttribute('aria-hidden') === 'true' || child.hidden) continue;
          if (/^(svg|img|script|style|template)$/i.test(child.tagName)) continue;
          const style = getComputedStyle(child);
          if (style.display === 'none') continue;
          const apart =
            !INLINE.has(style.display) ||
            Number.parseFloat(style.marginLeft) + Number.parseFloat(style.paddingRight) > 0 ||
            Number.parseFloat(style.marginRight) + Number.parseFloat(style.paddingLeft) > 0;
          if (apart) out += ' ';
          walk(child);
          if (apart) out += ' ';
        }
      }
    };
    walk(heading);
    // Anchor marks next to headings are not part of their text.
    return out
      .replace(/\s+/g, ' ')
      .replace(/^[#¶§]\s*|\s*[#¶§]$/g, '')
      .trim();
  };
  /**
   * An anchor for every h1–h3, in document order: the heading's id, an id (or `<a name>`) inside it, the id of a
   * section or article it opens, or one made from its text (suffixed when taken). Returns [{ el, a, g }], `g` when made.
   */
  const headingAnchors = () => {
    const all = [...document.querySelectorAll(HEADINGS)];
    const taken = new Set([...document.querySelectorAll('[id]')].map((el) => el.id));
    for (const named of document.querySelectorAll('a[name]')) taken.add(named.getAttribute('name'));
    const made = new Set();
    return all.map((el) => {
      const inner = el.querySelector('[id], a[name]');
      const box = el.closest('section[id], article[id]');
      const own =
        el.id || inner?.id || inner?.getAttribute('name') || (box && box.querySelector(HEADINGS) === el ? box.id : '');
      if (own) return { el, a: own, g: false };
      const base = slugify(headingText(el)) || 'section';
      let name = base;
      for (let n = 1; taken.has(name) || made.has(name); n += 1) name = `${base}-${n}`;
      made.add(name);
      return { el, a: name, g: true };
    });
  };
  const decodedHash = () => {
    try {
      return decodeURIComponent(location.hash.slice(1));
    } catch {
      return location.hash.slice(1);
    }
  };
  /**
   * A link to a section whose heading has no id: once that heading appears (pages often draw it with a script), scroll
   * to it. Stops when the reader scrolls, clicks or types, when the viewer moves the page, or after 10 seconds.
   */
  const followHash = () => {
    const name = decodedHash();
    if (!name || hashRouted() || document.getElementById(name) || document.getElementsByName(name).length) return;
    let done = false;
    const stop = () => {
      done = true;
      observer.disconnect();
      clearTimeout(timer);
      for (const type of ['wheel', 'touchstart', 'keydown', 'mousedown']) removeEventListener(type, stop, true);
    };
    const look = () => {
      if (done) return;
      const hit = headingAnchors().find((entry) => entry.a === name);
      if (!hit) return;
      hit.el.scrollIntoView({ block: 'start' });
      stop();
    };
    const observer = new MutationObserver(() => requestAnimationFrame(look));
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    const timer = setTimeout(stop, 10_000);
    for (const type of ['wheel', 'touchstart', 'keydown', 'mousedown']) addEventListener(type, stop, true);
    look();
    addEventListener('load', look, { once: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', followHash, { once: true });
  else followHash();

  /** Whether the page keeps its own contents on screen: 3+ links to its headings in a fixed or sticky box. */
  const ownContents = (entries) => {
    const targets = new Map();
    for (const { el, a } of entries) targets.set(a, el);
    const pinned = (el) => {
      for (let node = el; node && node !== document.body; node = node.parentElement) {
        const position = getComputedStyle(node).position;
        if (position === 'fixed' || position === 'sticky') return true;
      }
      return false;
    };
    const found = new Set();
    for (const link of document.querySelectorAll('a[href^="#"]')) {
      let name = link.getAttribute('href').slice(1);
      try {
        name = decodeURIComponent(name);
      } catch {}
      const target = targets.get(name) ?? (name && document.getElementById(name)?.querySelector(HEADINGS));
      if (target && visible(link) && pinned(link)) found.add(target);
      if (found.size >= 3) return true;
    }
    return false;
  };

  const toc = (() => {
    const doc = Math.random().toString(36).slice(2);
    let on = false;
    let items = [];
    let last = '';
    let at = -1;
    let timer = 0;
    const collect = () => {
      const entries = headingAnchors().filter(({ el }) => !el.closest('nav, aside, [role="navigation"]'));
      const shown = entries.filter(({ el }) => visible(el) && headingText(el));
      items = shown.length >= 3 ? shown.slice(0, MAX_ITEMS) : [];
      const top = Math.min(...items.map(({ el }) => Number(el.tagName[1])));
      const routed = hashRouted();
      const list = items.map(({ el, a, g }) => ({
        t: headingText(el).slice(0, 200),
        l: Number(el.tagName[1]) - top,
        a: routed ? '' : a,
        g,
      }));
      const message = { type: 'toc', doc, items: list, own: list.length > 0 && ownContents(shown) };
      const key = JSON.stringify(message);
      if (key !== last) {
        last = key;
        at = -1;
        send(message);
      }
      spy();
    };
    /** The heading in view: the last one above a line near the top, or the first. */
    const spy = () => {
      if (!on || items.length === 0) return;
      let index = 0;
      for (let i = 0; i < items.length; i += 1) {
        if (items[i].el.getBoundingClientRect().top <= 96) index = i;
        else break;
      }
      // At the end of the page the last headings cannot reach the top: the last one is the one in view.
      const page = document.scrollingElement;
      if (page && page.scrollTop > 0 && page.scrollTop + page.clientHeight >= page.scrollHeight - 2) {
        index = items.length - 1;
      }
      if (index !== at) {
        at = index;
        send({ type: 'toc-at', doc, i: index });
      }
    };
    let frame = 0;
    const onScroll = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          spy();
        });
    };
    return {
      start() {
        if (on) {
          last = '';
          collect();
          return;
        }
        on = true;
        const begin = () => {
          collect();
          new MutationObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(collect, 600);
          }).observe(document.body, { childList: true, subtree: true, characterData: true });
          document.addEventListener('scroll', onScroll, { capture: true, passive: true });
          addEventListener('resize', onScroll, { passive: true });
        };
        if (document.body) begin();
        else document.addEventListener('DOMContentLoaded', begin, { once: true });
      },
      go(index, text) {
        if (!on || typeof index !== 'number') return;
        let entry = items[index];
        if (!entry || headingText(entry.el).slice(0, 200) !== text) {
          entry = items.find(({ el }) => headingText(el).slice(0, 200) === text) ?? entry;
        }
        entry?.el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      },
    };
  })();

  window.addEventListener('hashchange', report);
  window.addEventListener('popstate', report);
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method];
    history[method] = function patched(...args) {
      const result = original.apply(this, args);
      report();
      return result;
    };
  }
  const watchTitle = () => {
    const title = document.querySelector('title');
    if (title) new MutationObserver(report).observe(title, { childList: true, characterData: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchTitle, { once: true });
  else watchTitle();

  // A link with `download` to a file this page can read (its own files, blob: and data: URLs): fetch the file here
  // and let the viewer save it. Other links keep the browser's behaviour.
  const handOver = (link) => {
    const href = link.getAttribute('href') ?? link.getAttribute('xlink:href');
    if (href == null) return false;
    let url;
    try {
      url = new URL(href, document.baseURI);
    } catch {
      return false;
    }
    if (!(url.protocol === 'blob:' || url.protocol === 'data:' || url.origin === location.origin)) return false;
    let name = link.getAttribute('download') || '';
    if (!name) {
      try {
        name = decodeURIComponent(url.pathname.split('/').pop() || '');
      } catch {
        name = '';
      }
    }
    fetch(url.href, { credentials: 'same-origin' })
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error(String(response.status)))))
      .then((blob) => send({ type: 'download', name, blob }))
      .catch(() => {});
    return true;
  };
  const isDownload = (link) => link instanceof Element && link.closest('a')?.hasAttribute('download');

  // Pages often start downloads with a link they never add to the document (`a.click()` or a dispatched click).
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function patchedClick() {
    if (connected && !this.isConnected && this.hasAttribute('download') && handOver(this)) return;
    return click.call(this);
  };
  const dispatch = HTMLAnchorElement.prototype.dispatchEvent;
  HTMLAnchorElement.prototype.dispatchEvent = function patchedDispatch(event) {
    if (connected && !this.isConnected && event.type === 'click' && this.hasAttribute('download') && handOver(this))
      return false;
    return dispatch.call(this, event);
  };

  document.addEventListener(
    'click',
    (event) => {
      if (commenting && marked.size > 0 && anchors) {
        const id = anchors.hitTest(document, event.clientX, event.clientY, marked);
        if (id) {
          anchors.highlight('artc-comment-active', [marked.get(id)]);
          send({ type: 'anchor-click', id });
        }
      }
      if (!connected || event.defaultPrevented || event.button !== 0) return;
      if (isDownload(event.target) && handOver(event.target.closest('a'))) {
        event.preventDefault();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      // HTML and SVG links; an SVG link's `href` is an object, so read the attribute.
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      const href = link?.getAttribute('href') ?? link?.getAttribute('xlink:href');
      if (!link || href == null || link.hasAttribute('download')) return;
      let url;
      try {
        url = new URL(href, document.baseURI);
      } catch {
        return;
      }
      if (!/^https?:$/.test(url.protocol)) return;
      const target = (
        link.getAttribute('target') ||
        document.querySelector('base[target]')?.getAttribute('target') ||
        ''
      ).toLowerCase();
      if (url.origin !== location.origin || target === '_top' || target === '_parent') {
        event.preventDefault();
        window.open(url.href, '_blank', 'noopener,noreferrer');
      }
    },
    true,
  );

  send({ type: 'loaded' });
})();
