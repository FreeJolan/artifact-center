// Comments in the viewer page: the panel, the "Comment" button that appears over selected text, and the highlights.
// For sites the entry script (e1.js) in the artifact's frame reports selections and highlights quotes; for previews
// drawn by the platform (Markdown, text, code) this module does it itself with the same anchors.
import * as anchors from '../anchors.js';
import { t } from '../i18n.js';
import { api, dialog, fill, formatDateTime, formatTime, h, icon, showError, toast } from '../lib.js';
import { renderCommentBody } from '../preview.js';

const REFRESH_MS = 30_000;

function authorName(comment) {
  const person = comment.author?.name || comment.author?.email || t('comments.someone');
  return comment.via === 'agent' && comment.agentName
    ? t('comments.agentFor', { agent: comment.agentName, name: person })
    : person;
}

/**
 * Wires comments into a viewer page.
 * - `frame` and `origin`: the site frame (messages go through `onFrameMessage`), or
 * - `previewRoot`: the element holding a preview's text.
 * `place()` returns the current page ({ path, hash }); `onCount(n)` shows the open-thread count on the toolbar button.
 */
export function attachComments({ artifact, version, body, stage, frame, origin, previewRoot, place, onCount, signal }) {
  let threads = [];
  let status = 'open';
  let found = new Set();
  let localRanges = new Map();
  let pending = null;
  let open = false;
  /** The thread last focused (from the panel or by clicking its highlight); it stays marked across redraws. */
  let active = null;

  const panel = h('aside', { class: 'comments', hidden: true, 'aria-label': t('comments.title') });
  body.append(panel);
  const floating = h(
    'button',
    { class: 'button button-primary button-small comment-float', type: 'button', hidden: true },
    icon('comment'),
    t('comments.add'),
  );
  stage.append(floating);

  const toFrame = (message) => {
    try {
      frame?.contentWindow?.postMessage({ ns: 'artc', ...message }, origin);
    } catch {
      // The frame navigated away.
    }
  };
  const here = () => place();
  const onThisPage = (thread) => thread.path === here().path;

  // ---- Highlights ----
  const sendAnchors = () => {
    const list = threads.filter((th) => th.anchor && onThisPage(th)).map((th) => ({ id: th.id, ...th.anchor }));
    if (frame) {
      // Selections are always reported (the Comment button); highlights show while the panel is open.
      toFrame({ type: 'comments', on: true });
      toFrame({ type: 'anchors', anchors: open ? list : [] });
      return;
    }
    if (!previewRoot) return;
    if (!open) {
      anchors.highlight('artc-comment', []);
      anchors.highlight('artc-comment-active', []);
      return;
    }
    const index = anchors.textIndex(previewRoot);
    localRanges = new Map();
    for (const item of list) {
      const span = anchors.locate(index, item);
      if (span) localRanges.set(item.id, anchors.rangeOf(index, span));
    }
    anchors.highlight('artc-comment', [...localRanges.values()]);
    found = new Set(localRanges.keys());
    draw();
  };

  const markActive = () => {
    for (const el of panel.querySelectorAll('.thread.is-active')) el.classList.remove('is-active');
    if (active) panel.querySelector(`[data-thread="${CSS.escape(active)}"]`)?.classList.add('is-active');
  };
  const focusThread = (id) => {
    active = id;
    markActive();
    panel.querySelector(`[data-thread="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const showInPage = (id) => {
    if (frame) toFrame({ type: 'focus', id });
    else if (localRanges.has(id)) {
      const range = localRanges.get(id);
      anchors.highlight('artc-comment-active', [range]);
      range.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  };

  // ---- The floating button over a selection ----
  const showFloating = (quote, rect, frameBox) => {
    if (!quote) {
      floating.hidden = true;
      pending = null;
      return;
    }
    const stageBox = stage.getBoundingClientRect();
    const left = (frameBox ? frameBox.left : 0) + rect.x + rect.width / 2 - stageBox.left;
    const top = (frameBox ? frameBox.top : 0) + rect.y + rect.height - stageBox.top + stage.scrollTop + 6;
    floating.style.left = `${Math.max(8, Math.min(left - 50, stage.clientWidth - 120))}px`;
    floating.style.top = `${Math.max(8, top)}px`;
    floating.hidden = false;
  };
  floating.addEventListener('mousedown', (event) => event.preventDefault());
  floating.addEventListener('click', () => {
    floating.hidden = true;
    setOpen(true);
    draw();
    panel.querySelector('.composer-anchor textarea')?.focus();
  });

  /** Messages from the site frame (forwarded by the viewer page after its origin checks). */
  const onFrameMessage = (data) => {
    if (data.type === 'select') {
      if (!data.quote) {
        showFloating(null);
        return;
      }
      pending = {
        anchor: data.quote,
        path: typeof data.path === 'string' ? data.path : here().path,
        hash: typeof data.hash === 'string' ? data.hash : null,
      };
      if (data.rect) showFloating(data.quote, data.rect, frame.getBoundingClientRect());
    } else if (data.type === 'anchors-found' && Array.isArray(data.found)) {
      found = new Set(data.found.filter((id) => typeof id === 'string'));
      draw();
    } else if (data.type === 'anchor-click' && typeof data.id === 'string') {
      if (!open) setOpen(true);
      focusThread(data.id);
    } else if (data.type === 'ready' || data.type === 'location') {
      found = new Set();
      sendAnchors();
    }
  };

  // Previews: selections inside the preview element of this page.
  if (previewRoot) {
    let timer = 0;
    document.addEventListener(
      'selectionchange',
      () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const selection = document.getSelection();
          if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
            if (!floating.matches(':hover')) showFloating(null);
            return;
          }
          const range = selection.getRangeAt(0);
          if (!previewRoot.contains(range.commonAncestorContainer)) return;
          const quote = anchors.quoteFromRange(anchors.textIndex(previewRoot), range);
          if (!quote) return;
          const box = range.getBoundingClientRect();
          pending = { anchor: quote, ...here() };
          showFloating(quote, { x: box.left, y: box.top, width: box.width, height: box.height });
        }, 150);
      },
      { signal },
    );
    previewRoot.addEventListener(
      'click',
      (event) => {
        const id = anchors.hitTest(document, event.clientX, event.clientY, localRanges);
        if (!id) return;
        anchors.highlight('artc-comment-active', [localRanges.get(id)]);
        if (!open) setOpen(true);
        focusThread(id);
      },
      { signal },
    );
  }

  // ---- Talking to the API ----
  const load = async () => {
    try {
      const result = await api(`/artifacts/${artifact.id}/comments?status=${status}`);
      threads = result.threads;
      onCount(threads.filter((th) => !th.resolved).length);
      draw();
      sendAnchors();
    } catch (error) {
      showError(error);
    }
  };
  const act = async (fn, message) => {
    try {
      await fn();
      if (message) toast(message);
      await load();
    } catch (error) {
      showError(error);
    }
  };

  // ---- Drawing the panel ----
  const textarea = (placeholder) =>
    h('textarea', { class: 'input comment-input', rows: 3, maxlength: 5000, placeholder, 'aria-label': placeholder });

  const composer = (anchor, onDone) => {
    const input = textarea(t(anchor ? 'comments.placeholderQuote' : 'comments.placeholderPage'));
    const post = async () => {
      const text = input.value.trim();
      if (!text) return;
      const where = anchor ? pending : here();
      await act(
        () =>
          api(`/artifacts/${artifact.id}/comments`, {
            method: 'POST',
            body: { body: text, version, path: where.path, hash: where.hash || undefined, anchor: anchor ?? undefined },
          }),
        t('comments.posted'),
      );
      pending = null;
      onDone?.();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) post();
    });
    return h(
      'div',
      { class: `composer${anchor ? ' composer-anchor' : ''}` },
      anchor ? h('blockquote', { class: 'comment-quote' }, anchor.exact) : null,
      input,
      h(
        'div',
        { class: 'composer-actions' },
        anchor
          ? h(
              'button',
              {
                class: 'button button-small button-plain',
                type: 'button',
                onclick: () => {
                  pending = null;
                  draw();
                },
              },
              t('cancel'),
            )
          : null,
        h('button', { class: 'button button-small button-primary', type: 'button', onclick: post }, t('comments.post')),
      ),
    );
  };

  const commentView = (comment, thread) => {
    const bodyEl = h('div', { class: 'comment-body' });
    renderCommentBody(comment.body).then((fragment) => fill(bodyEl, fragment));
    const actions = [];
    if (comment.canEdit) {
      actions.push(
        h(
          'button',
          {
            class: 'link-button',
            type: 'button',
            onclick: () => {
              const input = textarea('');
              input.value = comment.body;
              fill(
                bodyEl,
                input,
                h(
                  'div',
                  { class: 'composer-actions' },
                  h(
                    'button',
                    { class: 'button button-small button-plain', type: 'button', onclick: () => draw() },
                    t('cancel'),
                  ),
                  h(
                    'button',
                    {
                      class: 'button button-small button-primary',
                      type: 'button',
                      onclick: () =>
                        act(
                          () => api(`/comments/${comment.id}`, { method: 'PATCH', body: { body: input.value } }),
                          t('saved'),
                        ),
                    },
                    t('save'),
                  ),
                ),
              );
              input.focus();
            },
          },
          t('comments.edit'),
        ),
      );
    }
    if (comment.canDelete) {
      actions.push(
        h(
          'button',
          {
            class: 'link-button',
            type: 'button',
            onclick: async () => {
              const ok = await dialog({
                title: t(thread ? 'comments.deleteThreadTitle' : 'comments.deleteTitle'),
                body: h('p', {}, t(thread ? 'comments.deleteThreadBody' : 'comments.deleteBody')),
                buttons: [
                  { label: t('cancel'), value: false },
                  { label: t('comments.delete'), value: true, kind: 'danger' },
                ],
              });
              if (ok) await act(() => api(`/comments/${comment.id}`, { method: 'DELETE' }), t('comments.deleted'));
            },
          },
          t('comments.delete'),
        ),
      );
    }
    return h(
      'div',
      { class: 'comment' },
      h(
        'div',
        { class: 'comment-meta' },
        h('span', { class: 'comment-author' }, authorName(comment)),
        h(
          'time',
          { datetime: comment.createdAt, title: formatDateTime(comment.createdAt) },
          formatTime(comment.createdAt),
        ),
        comment.editedAt ? h('span', { class: 'muted' }, t('comments.edited')) : null,
      ),
      bodyEl,
      actions.length ? h('div', { class: 'comment-actions' }, actions) : null,
    );
  };

  const threadView = (thread) => {
    const replyInput = textarea(t('comments.placeholderReply'));
    const sendReply = () => {
      const text = replyInput.value.trim();
      if (!text) return;
      act(() => api(`/comments/${thread.id}/replies`, { method: 'POST', body: { body: text } }), t('comments.posted'));
    };
    replyInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) sendReply();
    });
    const missing = thread.anchor && onThisPage(thread) && !found.has(thread.id);
    return h(
      'article',
      {
        class: `thread${thread.resolved ? ' is-resolved' : ''}`,
        dataset: { thread: thread.id },
        onclick: (event) => {
          if (event.target.closest('button, textarea, a')) return;
          focusThread(thread.id);
          showInPage(thread.id);
        },
      },
      thread.anchor ? h('blockquote', { class: 'comment-quote' }, thread.anchor.exact) : null,
      missing ? h('p', { class: 'hint thread-missing' }, t('comments.missing')) : null,
      !onThisPage(thread) ? h('p', { class: 'hint' }, t('comments.onPage', { path: thread.path })) : null,
      thread.version !== version
        ? h('p', { class: 'hint' }, t('comments.fromVersion', { number: thread.version }))
        : null,
      commentView(thread, true),
      thread.replies.map((reply) => h('div', { class: 'reply' }, commentView(reply, false))),
      h(
        'div',
        { class: 'thread-foot' },
        replyInput,
        h(
          'div',
          { class: 'composer-actions' },
          thread.canResolve
            ? h(
                'button',
                {
                  class: 'button button-small button-plain',
                  type: 'button',
                  onclick: () =>
                    act(
                      () => api(`/comments/${thread.id}`, { method: 'PATCH', body: { resolved: !thread.resolved } }),
                      t(thread.resolved ? 'comments.reopened' : 'comments.resolvedToast'),
                    ),
                },
                t(thread.resolved ? 'comments.reopen' : 'comments.resolve'),
              )
            : null,
          h('button', { class: 'button button-small', type: 'button', onclick: sendReply }, t('comments.reply')),
        ),
      ),
    );
  };

  const draw = () => {
    if (!open) return;
    // Keep what someone is typing.
    const typing = panel.contains(document.activeElement) && document.activeElement?.value;
    if (typing) return;
    const mine = threads.filter(onThisPage);
    const others = threads.filter((th) => !onThisPage(th));
    fill(
      panel,
      h(
        'div',
        { class: 'comments-head' },
        h('h2', { class: 'comments-title' }, t('comments.title')),
        h(
          'select',
          {
            class: 'select select-small',
            'aria-label': t('comments.show'),
            onchange: (event) => {
              status = event.target.value;
              load();
            },
          },
          h('option', { value: 'open', selected: status === 'open' }, t('comments.showOpen')),
          h('option', { value: 'all', selected: status === 'all' }, t('comments.showAll')),
        ),
        h(
          'button',
          { class: 'icon-button', type: 'button', 'aria-label': t('close'), onclick: () => setOpen(false) },
          icon('close'),
        ),
      ),
      pending?.anchor ? composer(pending.anchor, () => {}) : null,
      h('p', { class: 'hint' }, t('comments.selectHint')),
      mine.length === 0 && others.length === 0 ? h('p', { class: 'muted' }, t('comments.none')) : null,
      mine.map(threadView),
      others.length ? h('h3', { class: 'section-title' }, t('comments.otherPages', { count: others.length })) : null,
      others.map(threadView),
      h('details', { class: 'page-comment' }, h('summary', {}, t('comments.onWholePage')), composer(null)),
    );
    markActive();
  };

  const setOpen = (value) => {
    open = value;
    panel.hidden = !open;
    body.classList.toggle('has-comments', open);
    if (!open) floating.hidden = true;
    sendAnchors();
    if (open) draw();
  };

  load();
  const timer = setInterval(() => {
    if (open && !(panel.contains(document.activeElement) && document.activeElement?.value)) load();
  }, REFRESH_MS);
  signal?.addEventListener('abort', () => {
    clearInterval(timer);
    anchors.highlight('artc-comment', []);
    anchors.highlight('artc-comment-active', []);
  });

  return { toggle: () => setOpen(!open), onFrameMessage, isOpen: () => open };
}
