// Shared helpers for the web app: API calls, DOM building, dialogs, toasts and formatting.
import { locale, t } from './i18n.js';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Calls the platform API. Writes send the Origin automatically (same-origin fetch); errors become ApiError. */
export async function api(path, { method = 'GET', body, base = '/api/v1' } = {}) {
  const headers = { accept: 'application/json', 'accept-language': locale() };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', t('error.network'));
  }
  return readResponse(response);
}

/** Posts a file as the request body (comment images); gives up after `timeoutMs`. */
export async function apiUpload(path, blob, { timeoutMs = 120_000 } = {}) {
  let response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'accept-language': locale(),
        'content-type': blob.type || 'application/octet-stream',
      },
      body: blob,
      credentials: 'same-origin',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', t('error.network'));
  }
  return readResponse(response);
}

async function readResponse(response) {
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok || data?.ok === false) {
    const error = data?.error ?? {};
    throw new ApiError(
      response.status,
      error.code ?? `HTTP_${response.status}`,
      error.message ?? data?.message ?? t('error.generic'),
      error.details,
    );
  }
  return data ?? {};
}

/**
 * Builds an element. `attrs` keys starting with `on` attach listeners; `class` sets className; other keys become
 * attributes (booleans toggle them). Children may be strings, nodes, arrays, or null. Text is never parsed as HTML.
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

export function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

/** Replaces an element's children, skipping null, undefined and false like h() does. */
export function fill(el, ...children) {
  el.replaceChildren();
  return append(el, children);
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

/** A small inline SVG icon from a fixed set (no user data). */
const ICONS = {
  copy: 'M8 8h11v11H8zM5 16H4V4h12v1',
  external: 'M14 4h6v6M20 4l-9 9M18 13v7H4V6h7',
  close: 'M6 6l12 12M18 6L6 18',
  back: 'M15 18l-6-6 6-6',
  forward: 'M9 6l6 6-6 6',
  search: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM20 20l-4-4',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  users: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 14c2 1 3 2.5 3 5',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  comment: 'M4 5h16v11H9l-5 4z',
  bell: 'M6 17V11a6 6 0 0 1 12 0v6l2 2H4zM10 21h4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  menu: 'M4 7h16M4 12h16M4 17h16',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  help: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.4 2.33c-.55.22-.9.75-.9 1.34V14M12 17.2v.1',
  caret: 'M8 10l4 4 4-4',
  collapse: 'M6 15l6-6 6 6',
  expand: 'M6 9l6 6 6-6',
  fullscreen: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  toc: 'M4 6h2M9 6h11M4 12h2M11 12h9M4 18h2M11 18h9',
  like: 'M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2.2 2.6L12.6 10H18a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 16.8 20H7',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9.5v.1',
  chevron: 'M7 10l5 5 5-5',
  right: 'M10 7l5 5-5 5',
  plus: 'M12 5v14M5 12h14',
  lines: 'M4 6h16M4 10h16M4 14h16M4 18h16',
  rows: 'M4 5h16v6H4zM4 13h16v6H4z',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
};

export function icon(name, label) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  if (label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
  } else svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] ?? '');
  svg.append(path);
  return svg;
}

let toastTimer;
/** A short message at the bottom of the page. `action` ({ label, onClick }) adds a button, such as "Undo". */
export function toast(message, kind = 'info', action = null) {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(el);
  }
  const hide = () => el.classList.remove('toast-visible');
  el.className = `toast toast-${kind} toast-visible${action ? ' has-action' : ''}`;
  el.textContent = message;
  if (action) {
    el.append(
      h(
        'button',
        {
          class: 'toast-action',
          type: 'button',
          onclick: () => {
            hide();
            action.onClick();
          },
        },
        action.label,
      ),
    );
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, kind === 'error' || action ? 6000 : 2800);
}

export function showError(error) {
  toast(error instanceof ApiError ? error.message : t('error.generic'), 'error');
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t('copied'));
  } catch {
    // Fall back to a selectable prompt-free dialog when the clipboard is unavailable.
    await dialog({
      title: t('copy.manual'),
      body: h('input', { class: 'input', value: text, readonly: true, onfocus: (e) => e.target.select() }),
    });
  }
}

/**
 * A modal dialog. Resolves with the value of the button clicked, or null when dismissed.
 * `buttons`: [{ label, value, kind: 'primary' | 'danger' | 'plain', disabled }]
 */
export function dialog({ title, body, buttons = [{ label: t('close'), value: null, kind: 'plain' }], onOpen }) {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const close = (value) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      if (previous instanceof HTMLElement) previous.focus();
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close(null);
    };
    const footer = h(
      'div',
      { class: 'dialog-actions' },
      buttons.map((button) =>
        h(
          'button',
          {
            class: `button button-${button.kind ?? 'plain'}`,
            type: 'button',
            disabled: button.disabled,
            onclick: () => close(typeof button.value === 'function' ? button.value() : button.value),
            dataset: { value: String(button.value ?? '') },
          },
          button.label,
        ),
      ),
    );
    const box = h(
      'div',
      { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dialog-title' },
      h('h2', { id: 'dialog-title', class: 'dialog-title' }, title),
      h('div', { class: 'dialog-body' }, body ?? null),
      footer,
    );
    const overlay = h(
      'div',
      { class: 'overlay', onmousedown: (event) => event.target === overlay && close(null) },
      box,
    );
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);
    onOpen?.(box, footer, close);
    (
      box.querySelector('input, textarea, select') ?? footer.querySelector('.button-primary, .button-danger, .button')
    )?.focus();
  });
}

/** Storage used of a limit, as a bar and a line of text. */
export function storageMeter(storage) {
  const ratio = storage.limit > 0 ? Math.min(1, storage.used / storage.limit) : 1;
  const bar = h('span', { class: `meter-fill${ratio >= 0.9 ? ' is-full' : ''}` });
  // Through the DOM: the content security policy refuses style attributes.
  bar.style.width = `${(ratio * 100).toFixed(1)}%`;
  return h(
    'div',
    { class: 'storage-meter' },
    h(
      'div',
      {
        class: 'meter',
        role: 'progressbar',
        'aria-valuemin': 0,
        'aria-valuemax': 100,
        'aria-valuenow': Math.round(ratio * 100),
        'aria-label': t('storage.title'),
      },
      bar,
    ),
    h(
      'p',
      { class: 'hint' },
      t('storage.usedOf', { used: formatBytes(storage.used), limit: formatBytes(storage.limit) }),
    ),
  );
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export function formatTime(iso) {
  const date = new Date(iso);
  const diff = (Date.now() - date.getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  if (diff < 60) return rtf.format(0, 'second');
  if (diff < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
  if (diff < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
  if (diff < 86400 * 7) return rtf.format(-Math.round(diff / 86400), 'day');
  return date.toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' });
}

/** A future moment relative to now ("in 3 days"), or the past one when it has passed. */
export function formatUntil(iso) {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  if (diff <= 0) return formatTime(iso);
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  if (diff < 3600) return rtf.format(Math.max(1, Math.round(diff / 60)), 'minute');
  if (diff < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}

export function formatDateTime(iso) {
  return new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
}

/** Marks the popstate event that navigate() sends, so the app renders even when only the fragment changed. */
export const NAVIGATE = 'artc:navigate';

export function navigate(path) {
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate', { state: NAVIGATE }));
}

/** Makes plain links navigate inside the app without a reload. */
export function routeLink(href, attrs, ...children) {
  return h(
    'a',
    {
      ...attrs,
      href,
      onclick: (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        navigate(href);
      },
    },
    ...children,
  );
}

export function initials(name, email) {
  const source = (name || email || '?').trim();
  return source.slice(0, 1).toUpperCase();
}

export function avatar(user, size = 'md') {
  const letter = h(
    'span',
    { class: `avatar avatar-${size}`, 'aria-hidden': 'true' },
    initials(user?.name, user?.email),
  );
  if (!user?.image) return letter;
  const img = h('img', {
    class: `avatar avatar-${size}`,
    src: user.image,
    alt: '',
    referrerpolicy: 'no-referrer',
    loading: 'lazy',
  });
  img.addEventListener('error', () => img.replaceWith(letter));
  return img;
}
