// Artifact Center entry script. The gateway adds it to HTML pages of published sites. It does nothing unless the page
// is embedded in the Artifact Center viewer and the viewer completes a handshake from the platform origin. Then it
// reports the page's path and title, opens links that would leave the frame in a new tab (the viewer's frame may not
// navigate the top window), and hands files the user downloads to the viewer, because Firefox and Safari refuse
// downloads from frames of another site. It sends nothing else from the page.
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

  window.addEventListener('message', (event) => {
    if (event.origin !== app || event.source !== window.parent) return;
    const data = event.data;
    if (data?.ns !== 'artc' || data.type !== 'hello') return;
    connected = true;
    send({ type: 'ready', ...state() });
  });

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
