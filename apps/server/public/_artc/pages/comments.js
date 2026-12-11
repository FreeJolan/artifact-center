// Comments in the viewer page: the panel, the "Comment" button that appears over selected text, and the highlights.
// For sites the entry script (e1.js) in the artifact's frame reports selections and highlights quotes; for previews
// drawn by the platform (Markdown, text, code) this module does it itself with the same anchors.
import * as anchors from '../anchors.js';
import { t } from '../i18n.js';
import { api, apiUpload, dialog, fill, formatDateTime, formatTime, h, icon, showError, toast } from '../lib.js';
import { commentImagePath, renderCommentBody } from '../preview.js';

const REFRESH_MS = 30_000;
const MAX_LENGTH = 5000;

let editorKit = null;
/** The rich editor (ProseMirror); null when it cannot load, and then comments are written in a plain text box. */
function loadEditorKit() {
  editorKit ??= import('../vendor/comment-kit.js').catch(() => null);
  return editorKit;
}

/** GFM tables are shown but not edited in the rich editor: comments with one are edited as Markdown text. */
const HAS_TABLE = /^\s*\|?.*\|.*\n\s*\|?\s*:?-{3,}/m;

/**
 * An input for a comment: the rich editor with an image button, or a plain text box when the editor is unavailable
 * (or the comment has a table). The same input is kept across redraws of the panel, so text, cursor and undo stay.
 */
function commentInput(kit, { artifactId, placeholder, initial = '', onSubmit, onCancel }) {
  const handlers = { onSubmit, onCancel };
  if (!kit || HAS_TABLE.test(initial)) {
    const area = h('textarea', {
      class: 'input comment-input',
      rows: 3,
      maxlength: MAX_LENGTH,
      placeholder,
      'aria-label': placeholder,
    });
    area.value = initial;
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) handlers.onSubmit?.();
      if (event.key === 'Escape' && handlers.onCancel) handlers.onCancel();
    });
    return {
      el: area,
      handlers,
      markdown: () => area.value.trim(),
      isEmpty: () => !area.value.trim(),
      isUploading: () => false,
      takeFailures: () => 0,
      whenUploaded: async () => {},
      focus: () => area.focus(),
      destroy: () => {},
    };
  }
  let destroyed = false;
  const editor = kit.createEditor({
    initial,
    placeholder,
    label: placeholder,
    upload: async (file) => {
      const result = await apiUpload(`/artifacts/${artifactId}/comment-images`, file);
      if (destroyed) throw new Error('closed');
      return result.url;
    },
    isAllowedImage: (src) => commentImagePath(src) !== null,
    onError: (error) => {
      if (!destroyed && error?.message !== 'closed') showError(error);
    },
    onSubmit: () => handlers.onSubmit?.(),
    onCancel: handlers.onCancel ? () => handlers.onCancel?.() : undefined,
  });
  const el = h(
    'div',
    { class: 'comment-input-box' },
    editor.dom,
    h(
      'div',
      { class: 'comment-input-tools' },
      h(
        'button',
        {
          class: 'icon-button icon-button-small',
          type: 'button',
          'aria-label': t('comments.addImage'),
          title: t('comments.addImage'),
          onclick: () => editor.pickImage(),
        },
        icon('image'),
      ),
      h('span', { class: 'hint' }, t('comments.markdownHint')),
    ),
  );
  return {
    el,
    handlers,
    markdown: () => editor.markdown(),
    isEmpty: () => editor.isEmpty(),
    isUploading: () => editor.isUploading(),
    takeFailures: () => editor.takeFailures(),
    whenUploaded: () => editor.whenUploaded(),
    focus: () => editor.focus(),
    destroy: () => {
      destroyed = true;
      editor.destroy();
    },
  };
}

/** Shows a comment's images over the page; arrows go through the images of the same comment. */
function openImage(images, start) {
  let index = start;
  const previous = document.activeElement;
  const picture = h('img', { class: 'lightbox-image', alt: '' });
  const counter = h('span', { class: 'lightbox-count' });
  const original = h(
    'a',
    {
      class: 'icon-button',
      target: '_blank',
      rel: 'noopener',
      'aria-label': t('comments.imageOriginal'),
      title: t('comments.imageOriginal'),
    },
    icon('external'),
  );
  const show = () => {
    const img = images[index];
    picture.src = img.getAttribute('src');
    picture.alt = img.alt;
    picture.classList.remove('is-full');
    original.href = img.getAttribute('src');
    counter.textContent = images.length > 1 ? `${index + 1} / ${images.length}` : '';
  };
  const step = (delta) => {
    index = (index + delta + images.length) % images.length;
    show();
  };
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('artc:leave', close);
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') close();
    else if (event.key === 'ArrowLeft' && images.length > 1) step(-1);
    else if (event.key === 'ArrowRight' && images.length > 1) step(1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const navButton = (delta, name, label) =>
    images.length > 1
      ? h(
          'button',
          { class: `lightbox-nav lightbox-${name}`, type: 'button', 'aria-label': label, onclick: () => step(delta) },
          icon(delta < 0 ? 'back' : 'forward'),
        )
      : null;
  // A picture larger than the window opens fitted; a click shows it at full size, scrollable.
  picture.addEventListener('click', () => picture.classList.toggle('is-full'));
  const closeButton = h(
    'button',
    { class: 'icon-button', type: 'button', 'aria-label': t('close'), onclick: close },
    icon('close'),
  );
  const overlay = h(
    'div',
    {
      class: 'lightbox',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('comments.image'),
      onclick: (event) => {
        if (event.target === overlay || event.target.classList.contains('lightbox-stage')) close();
      },
    },
    h('div', { class: 'lightbox-bar' }, counter, original, closeButton),
    h('div', { class: 'lightbox-stage' }, picture),
    navButton(-1, 'prev', t('comments.imagePrevious')),
    navButton(1, 'next', t('comments.imageNext')),
  );
  document.body.append(overlay);
  document.addEventListener('keydown', onKey, true);
  // Leaving the page (for example with Back) closes it: it lives outside the app's own content.
  window.addEventListener('artc:leave', close, { once: true });
  show();
  closeButton.focus();
}

/** Comment images open over the page, by click or by Enter / Space on a focused image. */
function wireImages(container) {
  const images = () => [...container.querySelectorAll('img.comment-image')];
  container.addEventListener('click', (event) => {
    const img = event.target instanceof Element ? event.target.closest('img.comment-image') : null;
    if (!img) return;
    event.stopPropagation();
    openImage(images(), images().indexOf(img));
  });
  container.addEventListener('keydown', (event) => {
    const img = event.target instanceof Element ? event.target.closest('img.comment-image') : null;
    if (!img || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    openImage(images(), images().indexOf(img));
  });
}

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
export function attachComments({
  artifact,
  version,
  body,
  stage,
  frame,
  origin,
  previewRoot,
  place,
  onCount,
  signal,
  beforeOpen,
}) {
  let threads = [];
  let status = 'open';
  let found = new Set();
  let localRanges = new Map();
  let pending = null;
  let open = false;
  /** The thread last focused (from the panel or by clicking its highlight); it stays marked across redraws. */
  let active = null;
  /** Inputs by what they are for (`new:<quote>`, `page`, `reply:<thread>`, `edit:<comment>`), kept across redraws. */
  const inputs = new Map();
  /** Comments being edited. */
  const editing = new Set();
  let kit = null;
  loadEditorKit().then((loaded) => {
    kit = loaded;
    if (signal?.aborted) return;
    // Inputs made before the editor arrived are plain text boxes: the empty ones are swapped for editors.
    for (const [key, input] of inputs) {
      if (input.isEmpty() && !input.el.matches(':focus-within')) {
        input.destroy();
        inputs.delete(key);
      }
    }
    draw();
  });
  const inputFor = (key, options) => {
    let input = inputs.get(key);
    if (!input) {
      input = commentInput(kit, { artifactId: artifact.id, ...options });
      inputs.set(key, input);
    }
    input.handlers.onSubmit = options.onSubmit;
    input.handlers.onCancel = options.onCancel;
    return input;
  };
  const dropInput = (key) => {
    inputs.get(key)?.destroy();
    inputs.delete(key);
  };
  /** Waits for images still uploading, then the Markdown to send, or null when there is nothing to send. */
  const textOf = async (input) => {
    if (input.isUploading()) {
      input.takeFailures();
      toast(t('comments.waitImages'));
      await input.whenUploaded();
      // An image that failed while we waited was taken out of the text: let the writer see that before sending.
      if (input.takeFailures() > 0) return null;
    }
    const text = input.markdown();
    if (!text) return null;
    if (text.length > MAX_LENGTH) {
      toast(t('comments.tooLong', { count: MAX_LENGTH }), 'error');
      return null;
    }
    return text;
  };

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
    if (pending?.anchor) inputs.get(`new:${pending.anchor.exact}`)?.focus();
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
  const act = async (fn, message, onSuccess) => {
    try {
      await fn();
      onSuccess?.();
      if (message) toast(message);
      await load();
    } catch (error) {
      showError(error);
    }
  };

  // ---- Drawing the panel ----
  let posting = false;
  const composer = (anchor, onDone) => {
    const key = anchor ? `new:${anchor.exact}` : 'page';
    // Selecting another passage keeps what was written and quotes the new passage.
    if (anchor && !inputs.has(key)) {
      const earlier = [...inputs.keys()].find((other) => other.startsWith('new:'));
      if (earlier) {
        inputs.set(key, inputs.get(earlier));
        inputs.delete(earlier);
      }
    }
    const post = async () => {
      if (posting) return;
      posting = true;
      try {
        const text = await textOf(input);
        if (!text) return;
        const where = anchor ? pending : here();
        await act(
          () =>
            api(`/artifacts/${artifact.id}/comments`, {
              method: 'POST',
              body: {
                body: text,
                version,
                path: where.path,
                hash: where.hash || undefined,
                anchor: anchor ?? undefined,
              },
            }),
          t('comments.posted'),
          () => {
            dropInput(key);
            pending = null;
            onDone?.();
          },
        );
      } finally {
        posting = false;
      }
    };
    const cancel = anchor
      ? () => {
          dropInput(key);
          pending = null;
          draw();
        }
      : null;
    const input = inputFor(key, {
      placeholder: t(anchor ? 'comments.placeholderQuote' : 'comments.placeholderPage'),
      onSubmit: post,
      onCancel: cancel,
    });
    return h(
      'div',
      { class: `composer${anchor ? ' composer-anchor' : ''}`, dataset: { input: key } },
      anchor ? h('blockquote', { class: 'comment-quote' }, anchor.exact) : null,
      input.el,
      h(
        'div',
        { class: 'composer-actions' },
        cancel
          ? h('button', { class: 'button button-small button-plain', type: 'button', onclick: cancel }, t('cancel'))
          : null,
        h('button', { class: 'button button-small button-primary', type: 'button', onclick: post }, t('comments.post')),
      ),
    );
  };

  const commentView = (comment, thread) => {
    const bodyEl = h('div', { class: 'comment-body' });
    const key = `edit:${comment.id}`;
    if (editing.has(comment.id)) {
      const cancel = () => {
        editing.delete(comment.id);
        dropInput(key);
        draw();
      };
      const save = async () => {
        if (posting) return;
        posting = true;
        try {
          const text = await textOf(input);
          if (!text) return;
          await act(
            () => api(`/comments/${comment.id}`, { method: 'PATCH', body: { body: text } }),
            t('saved'),
            () => {
              editing.delete(comment.id);
              dropInput(key);
            },
          );
        } finally {
          posting = false;
        }
      };
      const input = inputFor(key, { placeholder: '', initial: comment.body, onSubmit: save, onCancel: cancel });
      fill(
        bodyEl,
        input.el,
        h(
          'div',
          { class: 'composer-actions' },
          h('button', { class: 'button button-small button-plain', type: 'button', onclick: cancel }, t('cancel')),
          h('button', { class: 'button button-small button-primary', type: 'button', onclick: save }, t('save')),
        ),
      );
      bodyEl.dataset.input = key;
    } else {
      renderCommentBody(comment.body, comment.images ?? []).then((fragment) => fill(bodyEl, fragment));
      wireImages(bodyEl);
    }
    const actions = [];
    if (comment.canEdit && !editing.has(comment.id)) {
      actions.push(
        h(
          'button',
          {
            class: 'link-button',
            type: 'button',
            onclick: () => {
              editing.add(comment.id);
              draw();
              inputs.get(key)?.focus();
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
    const key = `reply:${thread.id}`;
    const sendReply = async () => {
      if (posting) return;
      posting = true;
      try {
        const text = await textOf(replyInput);
        if (!text) return;
        await act(
          () => api(`/comments/${thread.id}/replies`, { method: 'POST', body: { body: text } }),
          t('comments.posted'),
          () => dropInput(key),
        );
      } finally {
        posting = false;
      }
    };
    const replyInput = inputFor(key, { placeholder: t('comments.placeholderReply'), onSubmit: sendReply });
    const missing = thread.anchor && onThisPage(thread) && !found.has(thread.id);
    return h(
      'article',
      {
        class: `thread${thread.resolved ? ' is-resolved' : ''}`,
        dataset: { thread: thread.id },
        onclick: (event) => {
          if (event.target.closest('button, textarea, a, .comment-input-box, img')) return;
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
        { class: 'thread-foot', dataset: { input: key } },
        replyInput.el,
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
    // Inputs are kept across redraws; the one being typed in gets the focus back.
    const typingIn = document.activeElement?.closest?.('[data-input]')?.dataset.input ?? null;
    const scroll = panel.scrollTop;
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
      h(
        'details',
        { class: 'page-comment', open: inputs.has('page') && !inputs.get('page').isEmpty() },
        h('summary', {}, t('comments.onWholePage')),
        composer(null),
      ),
    );
    panel.scrollTop = scroll;
    markActive();
    if (typingIn && panel.contains(document.activeElement) === false) inputs.get(typingIn)?.focus();
  };

  const setOpen = (value) => {
    if (value && !open) beforeOpen?.();
    open = value;
    panel.hidden = !open;
    body.classList.toggle('has-comments', open);
    if (!open) floating.hidden = true;
    sendAnchors();
    if (open) draw();
  };

  load();
  // Not while someone is typing in the panel: a redraw would interrupt an input method's composition.
  const timer = setInterval(() => {
    const typing = panel.contains(document.activeElement) && document.activeElement.closest('[data-input]');
    if (open && !typing) load();
  }, REFRESH_MS);
  signal?.addEventListener('abort', () => {
    clearInterval(timer);
    for (const input of inputs.values()) input.destroy();
    anchors.highlight('artc-comment', []);
    anchors.highlight('artc-comment-active', []);
  });

  /** Something written and not sent yet (text in an input, or an image still uploading). */
  const hasDraft = () => [...inputs.values()].some((input) => !input.isEmpty() || input.isUploading());

  return { toggle: () => setOpen(!open), open: () => setOpen(true), onFrameMessage, isOpen: () => open, hasDraft };
}
