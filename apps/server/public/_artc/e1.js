// Artifact Center entry script. The gateway adds it to HTML pages of published sites. It does nothing unless the page
// is embedded in the Artifact Center viewer and the viewer completes a handshake from the platform origin. Then it
// reports the page's path and title, and opens links that would leave the frame in a new tab (the viewer's frame may
// not navigate the top window). It never reads or sends page content.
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

  document.addEventListener(
    'click',
    (event) => {
      if (!connected || event.defaultPrevented || event.button !== 0) return;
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
