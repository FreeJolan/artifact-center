import { locale, t } from '../i18n.js';
import { ApiError, api, copyText, dialog, fill, formatBytes, h, icon, routeLink, showError } from '../lib.js';
import { render, signInUrl, state } from '../shell.js';
import { visibilityChip } from './home.js';

const FRAME_KINDS = new Set(['pdf', 'image', 'audio', 'video']);
const TEXT_KINDS = new Set(['text', 'code', 'json', 'markdown', 'table']);
const SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';
/** How long the artifact's address must stay put before the viewer's own URL follows it. */
const PATH_SETTLE_MS = 400;

/** Listeners of the page currently shown; replaced on every mount so they never pile up. */
let mounted = null;

function contentOrigin(id, version, lang = null) {
  const label = version ? `${id}-v${version}` : lang ? `${id}-${lang}` : id;
  return `${location.protocol}//${label}.${state.config.contentDomain}`;
}

/** A language's name in the reader's language, e.g. "中文" or "Chinese". */
function languageName(lang) {
  try {
    return new Intl.DisplayNames([locale()], { type: 'language' }).of(lang.replace('-hant', '-Hant')) ?? lang;
  } catch {
    return lang;
  }
}

function samePath(value) {
  if (!value?.startsWith('/') || value.startsWith('//') || /[\s\\]/.test(value)) return '/';
  return value;
}

function downloadUrl(url) {
  const target = new URL(url);
  target.searchParams.set('download', '1');
  return target.href;
}

function problem(titleKey, bodyKey, action) {
  render(
    'viewer',
    h('section', { class: 'empty' }, h('h1', {}, t(titleKey)), h('p', { class: 'muted' }, t(bodyKey)), action ?? null),
  );
}

export async function viewerPage(id) {
  mounted?.abort();
  const controller = new AbortController();
  mounted = controller;
  const { signal } = controller;
  // Leaving the viewer for another page ends this mount.
  window.addEventListener('artc:leave', () => controller.abort(), { once: true, signal });

  const params = new URLSearchParams(location.search);
  const requested = params.get('v');
  let path = samePath(params.get('path'));
  let artifact;
  try {
    artifact = (await api(`/artifacts/${id}`)).artifact;
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof ApiError && error.status === 404) {
      if (!state.me?.user)
        problem(
          'viewer.signIn.title',
          'viewer.signIn.body',
          h('a', { class: 'button button-primary', href: signInUrl() }, t('nav.signIn')),
        );
      else
        problem('viewer.missing.title', 'viewer.missing.body', routeLink('/', { class: 'button' }, t('notFound.home')));
    } else showError(error);
    return;
  }
  if (signal.aborted) return;
  const version =
    requested &&
    Number(requested) !== artifact.latestVersion &&
    artifact.versions.some((v) => String(v.number) === requested)
      ? Number(requested)
      : null;
  // Language lines: `?lang=` picks one; without it, the reader's language when the artifact has it (and its main line is
  // known to be another language). A pinned version shows that version, whatever its language.
  const languages = artifact.languages ?? [];
  const requestedLang = params.get('lang');
  const pickLang = () => {
    if (version || languages.length === 0) return null;
    const known = (code) => languages.some((entry) => entry.lang === code);
    if (requestedLang) return known(requestedLang) ? requestedLang : null;
    const reader = locale();
    return artifact.lang && artifact.lang !== reader && known(reader) ? reader : null;
  };
  const lang = pickLang();
  const line = lang ? languages.find((entry) => entry.lang === lang) : null;
  const shownVersion = version ?? line?.latestVersion ?? artifact.latestVersion;
  // Each version of a file artifact may hold a different kind of file.
  const file = version
    ? (artifact.versions.find((v) => v.number === version)?.file ?? null)
    : line
      ? line.file
      : artifact.file;
  const languageSelect =
    languages.length > 0
      ? h(
          'select',
          {
            class: 'select select-small',
            'aria-label': t('viewer.language'),
            onchange: (event) => {
              setQuery({ lang: event.target.value || null, v: null, path: null });
              viewerPage(id);
            },
          },
          h(
            'option',
            { value: artifact.lang ?? '', selected: !lang },
            artifact.lang ? languageName(artifact.lang) : t('viewer.mainLanguage'),
          ),
          languages.map((entry) =>
            h('option', { value: entry.lang, selected: entry.lang === lang }, languageName(entry.lang)),
          ),
        )
      : null;

  const setQuery = (changes) => {
    const query = new URLSearchParams(location.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '/') query.delete(key);
      else query.set(key, value);
    }
    const search = query.toString();
    const next = `${location.pathname}${search ? `?${search}` : ''}${location.hash}`;
    if (next !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(null, '', next);
  };

  const versionSelect =
    artifact.canSeeHistory && artifact.versions.length > 1
      ? h(
          'select',
          {
            class: 'select select-small',
            'aria-label': t('viewer.version'),
            onchange: (event) => {
              const value = Number(event.target.value);
              setQuery({ v: value === artifact.latestVersion ? null : String(value), path: null });
              viewerPage(id);
            },
          },
          artifact.versions.map((v) =>
            h(
              'option',
              { value: v.number, selected: v.number === shownVersion },
              v.number === artifact.latestVersion ? t('viewer.latestVersion', { number: v.number }) : `v${v.number}`,
            ),
          ),
        )
      : h('span', { class: 'chip chip-quiet' }, `v${shownVersion}`);

  const directUrl = version
    ? artifact.versions.find((v) => v.number === version)?.versionUrl
    : line
      ? line.url
      : artifact.url;
  // Comments need a sign-in; the button shows the number of open threads.
  const commentCount = h('span', { class: 'count-badge', hidden: true });
  let comments = null;
  const commentsButton = state.me?.user
    ? h(
        'button',
        { class: 'button button-small', type: 'button', onclick: () => comments?.toggle() },
        icon('comment'),
        h('span', { class: 'hide-narrow' }, t('comments.title')),
        commentCount,
      )
    : null;
  const onCount = (n) => {
    commentCount.textContent = String(n);
    commentCount.hidden = n === 0;
  };
  const isFile = artifact.kind === 'file';
  const toolbar = h(
    'div',
    { class: 'viewer-bar' },
    state.me?.user
      ? routeLink(
          artifact.team ? `/teams/${artifact.team.slug}#${id}` : artifact.isOwner ? `/#${id}` : '/shared',
          { class: 'icon-button', 'aria-label': t('viewer.back'), title: t('viewer.back') },
          icon('back'),
        )
      : null,
    h(
      'div',
      { class: 'viewer-title' },
      h('h1', {}, line?.title ?? artifact.title),
      artifact.owner?.name ? h('span', { class: 'muted viewer-owner' }, artifact.owner.name) : null,
    ),
    visibilityChip(artifact),
    languageSelect,
    versionSelect,
    h(
      'div',
      { class: 'viewer-actions' },
      h(
        'button',
        { class: 'button button-small', type: 'button', onclick: () => copyText(location.href) },
        icon('copy'),
        h('span', { class: 'hide-narrow' }, t('viewer.copyLink')),
      ),
      isFile
        ? h(
            'a',
            { class: 'button button-small', href: downloadUrl(directUrl), rel: 'noopener noreferrer' },
            icon('download'),
            h('span', { class: 'hide-narrow' }, t('viewer.download')),
          )
        : null,
      h(
        'a',
        { class: 'button button-small', href: directUrl, target: '_blank', rel: 'noopener noreferrer' },
        icon('external'),
        h('span', { class: 'hide-narrow' }, t('viewer.openDirect')),
      ),
      commentsButton,
      artifact.canManage
        ? routeLink(
            artifact.team ? `/teams/${artifact.team.slug}#${id}` : `/#${id}`,
            { class: 'button button-small' },
            t('viewer.manage'),
          )
        : null,
    ),
  );

  const stage = h('div', { class: 'viewer-stage' });
  const viewerBody = h('div', { class: 'viewer-body' }, stage);
  render('viewer', h('div', { class: 'viewer' }, toolbar, viewerBody));
  // Counts as a view (the frame below is not counted by the content host).
  api(`/artifacts/${id}/viewed`, { method: 'POST', body: version ? { version } : {} }).catch(() => {});
  // The page within the artifact that comments attach to (path with its query, and the hash separately).
  let livePath = path;
  const place = () => {
    if (artifact.kind !== 'site') return { path: `/${file?.path ?? ''}`, hash: null };
    const at = livePath.indexOf('#');
    return at === -1 ? { path: livePath, hash: null } : { path: livePath.slice(0, at), hash: livePath.slice(at) };
  };
  const startComments = async (options) => {
    if (!state.me?.user || signal.aborted) return;
    const { attachComments } = await import('./comments.js');
    if (signal.aborted) return;
    comments = attachComments({
      artifact,
      version: shownVersion,
      body: viewerBody,
      stage,
      place,
      onCount,
      signal,
      ...options,
    });
  };

  const kind = artifact.kind === 'site' ? 'site' : (file?.previewKind ?? (file?.maybeText ? 'text' : null));
  if (kind === 'site' || FRAME_KINDS.has(kind)) {
    let settle = 0;
    signal.addEventListener('abort', () => clearTimeout(settle));
    const frame = mountFrame(stage, artifact, version, lang, kind, kind === 'site' ? path : '/', signal, {
      onNavigate: (newPath) => {
        livePath = samePath(newPath);
        // Pages may change their address many times a second (scroll spies, maps); browsers throttle history
        // updates, so follow only the address the page settles on.
        clearTimeout(settle);
        settle = setTimeout(() => {
          const next = samePath(newPath);
          if (next === path) return;
          path = next;
          setQuery({ path });
        }, PATH_SETTLE_MS);
      },
      onMessage: (data) => comments?.onFrameMessage(data),
    });
    const origin = contentOrigin(artifact.id, version, lang);
    await startComments(kind === 'site' ? { frame, origin } : {});
    // The page may have finished its handshake before comments were ready: ask again, so they start.
    if (kind === 'site') frame.contentWindow?.postMessage({ ns: 'artc', type: 'hello' }, origin);
  } else if (TEXT_KINDS.has(kind) || kind === 'zip') {
    stage.classList.add('viewer-stage-doc');
    stage.append(h('p', { class: 'muted panel-loading' }, t('loading')));
    try {
      const { renderPreview } = await import('../preview.js');
      const data = await api(
        `/artifacts/${id}/preview?mode=${kind === 'zip' ? 'zip' : 'text'}${version ? `&v=${version}` : ''}${lang ? `&lang=${lang}` : ''}`,
      );
      if (signal.aborted) return;
      fill(stage, await renderPreview(data.kind ?? kind, data, downloadUrl(directUrl)));
      const previewRoot = stage.querySelector('.markdown, .code-body, .plain-text, .json-tree, .data-table');
      await startComments(previewRoot ? { previewRoot } : {});
    } catch (error) {
      if (signal.aborted) return;
      fill(stage, downloadCard(artifact, file, directUrl));
      if (!(error instanceof ApiError && error.code === 'NOT_TEXT')) showError(error);
    }
  } else {
    stage.classList.add('viewer-stage-doc');
    stage.append(downloadCard(artifact, file, directUrl));
    await startComments({});
  }
}

function downloadCard(artifact, file, url) {
  return h(
    'div',
    { class: 'download-card' },
    h(
      'span',
      { class: 'kind kind-file kind-large' },
      (/\.([a-z0-9]{1,6})$/i.exec(file?.path ?? '')?.[1] ?? 'FILE').toUpperCase(),
    ),
    h('p', { class: 'download-name' }, file?.path ?? artifact.title),
    h('p', { class: 'muted' }, t('viewer.noPreview')),
    h(
      'a',
      { class: 'button button-primary', href: downloadUrl(url), rel: 'noopener noreferrer' },
      icon('download'),
      t('viewer.download'),
    ),
  );
}

/** A file name from an artifact, reduced to a plain name. */
function safeFileName(name) {
  const base = String(name ?? '')
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 200);
  return base && base !== '.' && base !== '..' ? base : 'download';
}

let downloadPrompt = false;

/**
 * Saves a file the embedded page handed over (see e1.js). Without a recent user action in the page, which a page
 * could fake by sending the message itself, the viewer asks first; it never shows more than one such question.
 */
function saveDownload(name, blob) {
  const file = safeFileName(name);
  const save = () => {
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
    const link = h('a', { href: url, download: file, hidden: true });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  if (navigator.userActivation?.isActive) {
    save();
    return;
  }
  if (downloadPrompt) return;
  downloadPrompt = true;
  dialog({
    title: t('viewer.download.title'),
    body: h('p', {}, t('viewer.download.body', { name: file, size: formatBytes(blob.size) })),
    buttons: [
      { label: t('cancel'), value: false, kind: 'plain' },
      { label: t('viewer.download'), value: true, kind: 'primary' },
    ],
  }).then((confirmed) => {
    downloadPrompt = false;
    if (confirmed) save();
  });
}

/**
 * Embeds the artifact from its own origin. Public latest versions load directly; everything else goes through the
 * platform's /embed page, which checks access and hands the content host a one-time token.
 */
function mountFrame(stage, artifact, version, lang, kind, path, signal, { onNavigate, onMessage }) {
  const origin = contentOrigin(artifact.id, version, lang);
  const isPublic = artifact.visibility === 'link' && version === null;
  const query = new URLSearchParams({ path });
  if (version) query.set('v', String(version));
  if (lang) query.set('lang', lang);
  const src = isPublic ? `${origin}${path}` : `/embed/${artifact.id}?${query}`;
  const frame = document.createElement('iframe');
  frame.className = 'viewer-frame';
  frame.title = artifact.title;
  // Browsers refuse to run their PDF viewer in a sandboxed frame. A PDF file is served as application/pdf with
  // nosniff from its own origin, and cannot navigate this page, so it goes without the sandbox; everything else
  // (sites, images that may be SVG, media) keeps it.
  if (kind !== 'pdf') frame.setAttribute('sandbox', SANDBOX);
  frame.setAttribute('allow', 'clipboard-write; fullscreen');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.src = src;
  stage.append(frame);

  const hello = () => frame.contentWindow?.postMessage({ ns: 'artc', type: 'hello' }, origin);
  frame.addEventListener('load', hello, { signal });
  window.addEventListener(
    'message',
    (event) => {
      if (event.source !== frame.contentWindow || event.origin !== origin) return;
      const data = event.data;
      if (data?.ns !== 'artc') return;
      if (data.type === 'loaded') hello();
      if ((data.type === 'ready' || data.type === 'location') && typeof data.path === 'string') onNavigate(data.path);
      if (data.type === 'download' && data.blob instanceof Blob) saveDownload(data.name, data.blob);
      // Comments: selections, which anchors the page found, clicks on highlights, and page changes.
      if (['select', 'anchors-found', 'anchor-click', 'ready', 'location'].includes(data.type)) onMessage(data);
    },
    { signal },
  );
  return frame;
}
