import { locale, t } from '../i18n.js';
import {
  ApiError,
  api,
  avatar,
  copyText,
  dialog,
  fill,
  formatBytes,
  formatDateTime,
  formatTime,
  h,
  icon,
  routeLink,
  showError,
} from '../lib.js';
import { render, signInUrl, state } from '../shell.js';
import { tagDot, visibilityChip } from './home.js';

const FRAME_KINDS = new Set(['pdf', 'image', 'audio', 'video']);
const TEXT_KINDS = new Set(['text', 'code', 'json', 'markdown', 'table']);
const SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';
/** How long the artifact's address must stay put before the viewer's own URL follows it. */
const PATH_SETTLE_MS = 400;
/** How often the viewer asks whether a newer version is out, while the tab is in front. */
const LATEST_POLL_MS = 30_000;
/** `?lang=original`: the artifact's main line, whatever the reader's preference. */
const MAIN = 'original';
/** Below this width the contents float over the artifact and start closed. */
const NARROW = '(max-width: 760px)';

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

/** Per-browser memory (the viewer's bars, the contents column): it may be unavailable, then nothing is remembered. */
function stored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Not remembered then.
  }
}
export const headerKey = (id) => `artc.header.${id}`;
const tocKey = (id) => `artc.toc.${id}`;

/** The language version a reader wants: their account's choice, this browser's when signed out, else 'auto'. */
function contentLangPreference() {
  if (state.me?.user) return state.me.preferences?.contentLang ?? 'auto';
  return stored('artc.contentLang') ?? 'auto';
}

async function saveContentLang(value) {
  if (state.me?.user) {
    await api('/settings/preferences', { method: 'PUT', body: { contentLang: value } });
    state.me.preferences = { ...state.me.preferences, contentLang: value === 'auto' ? null : value };
  } else store('artc.contentLang', value === 'auto' ? null : value);
}

/** Anchors go into the `path` parameter: only characters that would break the address are encoded. */
function encodeAnchor(anchor) {
  return anchor.replace(/[\s%#"'<>`]/g, (c) => encodeURIComponent(c));
}

function problem(titleKey, bodyKey, action) {
  render(
    'viewer',
    h('section', { class: 'empty' }, h('h1', {}, t(titleKey)), h('p', { class: 'muted' }, t(bodyKey)), action ?? null),
  );
}

/** A small popover anchored to a button; closes on Escape and on clicks elsewhere (including into the frame). */
function popover(button, panel, { onOpen } = {}) {
  panel.hidden = true;
  const close = () => {
    if (panel.hidden) return;
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', onBlur);
  };
  const outside = (event) => {
    if (!panel.contains(event.target) && !button.contains(event.target)) close();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') {
      close();
      button.focus();
    }
  };
  // A click into the artifact's frame does not reach this page; the window losing focus to the frame does.
  const onBlur = () =>
    setTimeout(() => {
      if (document.activeElement?.tagName === 'IFRAME') close();
    }, 0);
  const open = () => {
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    onOpen?.();
  };
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', () => (panel.hidden ? open() : close()));
  return { open, close };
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
  const rawPath = params.get('path');
  let path = samePath(rawPath);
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

  // ---- Which language line ----
  // `?lang=` picks one (shared links keep it); otherwise the reader's preference: a language they chose, or, when they
  // follow the interface language, that language if the artifact has it and its main line is known to be another.
  // A pinned version shows that version, whatever its language.
  const languages = artifact.languages ?? [];
  const requestedLang = params.get('lang');
  const known = (code) => languages.some((entry) => entry.lang === code);
  const preference = contentLangPreference();
  const pickLang = () => {
    if (version || languages.length === 0 || requestedLang === MAIN) return null;
    if (requestedLang) return known(requestedLang) ? requestedLang : null;
    if (preference !== 'auto') {
      if (preference === artifact.lang) return null;
      if (known(preference)) return preference;
      // Not in the language they chose: as if they followed the interface language.
    }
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
  const kind = artifact.kind === 'site' ? 'site' : (file?.previewKind ?? (file?.maybeText ? 'text' : null));
  /** Shown in the page (not just offered as a download): only these get bars that hide, fullscreen and likes. */
  const previewable = kind === 'site' || FRAME_KINDS.has(kind) || TEXT_KINDS.has(kind) || kind === 'zip';
  // A link to a section of a Markdown preview carries only the fragment (`?path=#anchor`).
  const docAnchor = kind === 'markdown' && rawPath?.startsWith('#') ? rawPath.slice(1) : null;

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

  const mainValue = artifact.lang ?? MAIN;
  const languageSelect =
    languages.length > 0
      ? h(
          'select',
          {
            class: 'select select-small',
            'aria-label': t('viewer.language'),
            onchange: async (event) => {
              const value = event.target.value;
              // The main line of unknown language is a choice for this link only; the others are remembered.
              if (value !== MAIN) {
                try {
                  await saveContentLang(value);
                } catch (error) {
                  showError(error);
                }
              }
              setQuery({ lang: value === MAIN ? MAIN : null, v: null, path: null });
              viewerPage(id);
            },
          },
          h('option', { value: 'auto', selected: !requestedLang && preference === 'auto' }, t('viewer.followLanguage')),
          h(
            'option',
            {
              value: mainValue,
              selected: (requestedLang || preference !== 'auto') && !lang,
            },
            artifact.lang ? languageName(artifact.lang) : t('viewer.mainLanguage'),
          ),
          languages.map((entry) =>
            h(
              'option',
              { value: entry.lang, selected: (requestedLang || preference !== 'auto') && entry.lang === lang },
              languageName(entry.lang),
            ),
          ),
        )
      : null;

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
  const manageHref = artifact.team ? `/teams/${artifact.team.slug}#${id}` : `/#${id}`;

  // ---- Layout: the bar, then the contents column, the artifact area and the comments ----
  const stage = h('div', { class: 'viewer-stage' });
  const varea = h('div', { class: 'varea' }, stage);
  const viewerBody = h('div', { class: 'viewer-body' }, varea);

  // Comments need a sign-in; the button shows the number of open threads, and so does the handle of hidden bars.
  const commentCount = h('span', { class: 'count-badge', hidden: true });
  const handleCount = h('span', { class: 'count-badge', hidden: true });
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
    for (const badge of [commentCount, handleCount]) {
      badge.textContent = String(n);
      badge.hidden = n === 0;
    }
  };

  // ---- Bars hidden, and fullscreen ----
  const storedHeader = stored(headerKey(id));
  let collapsed = previewable && (storedHeader ? storedHeader === '0' : artifact.collapseHeader === true);
  const collapseButton = previewable
    ? h(
        'button',
        {
          class: 'icon-button',
          type: 'button',
          'aria-label': t('viewer.hideBars'),
          title: t('viewer.hideBars'),
          onclick: () => setCollapsed(true),
        },
        icon('collapse'),
      )
    : null;
  const handle = h(
    'button',
    {
      class: 'vhandle',
      type: 'button',
      hidden: true,
      'aria-label': t('viewer.showBars'),
      title: t('viewer.showBars'),
      onclick: () => setCollapsed(false),
    },
    icon('expand'),
    handleCount,
  );
  varea.append(handle);
  const setCollapsed = (value, { remember = true, focus = true } = {}) => {
    collapsed = value;
    document.documentElement.classList.toggle('viewer-bars-hidden', collapsed);
    handle.hidden = !collapsed;
    if (remember) store(headerKey(id), collapsed ? '0' : '1');
    if (focus) (collapsed ? handle : collapseButton)?.focus();
  };
  signal.addEventListener('abort', () => document.documentElement.classList.remove('viewer-bars-hidden'));
  const fullscreenButton =
    previewable && document.fullscreenEnabled
      ? h(
          'button',
          {
            class: 'icon-button',
            type: 'button',
            'aria-label': t('viewer.fullscreen'),
            title: t('viewer.fullscreen'),
            onclick: () => stage.requestFullscreen?.().catch(() => {}),
          },
          icon('fullscreen'),
        )
      : null;

  // ---- Likes ----
  const likes = previewable ? likesControl(artifact, signal) : null;

  // ---- The title, and the card about the artifact ----
  const title = line?.title ?? artifact.title;
  const titleButton = h(
    'button',
    { class: 'viewer-title-button', type: 'button', 'aria-haspopup': 'dialog', title: t('viewer.about') },
    h('span', { class: 'viewer-title-text' }, title),
    icon('caret'),
  );
  const infoCard = h('div', { class: 'vinfo', role: 'dialog', 'aria-label': t('viewer.about') });
  let infoDrawn = false;
  const info = popover(titleButton, infoCard, {
    onOpen: () => {
      if (!infoDrawn) {
        infoDrawn = true;
        drawInfo(infoCard, artifact, { title, manageHref, onSettings: () => viewerPage(id) });
      }
      infoCard.querySelector('a, button, input')?.focus();
    },
  });
  signal.addEventListener('abort', () => info.close());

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
      h('h1', {}, titleButton),
      artifact.owner?.name ? h('span', { class: 'muted viewer-owner' }, artifact.owner.name) : null,
    ),
    infoCard,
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
      likes?.el ?? null,
      commentsButton,
      artifact.canManage ? routeLink(manageHref, { class: 'button button-small' }, t('viewer.manage')) : null,
      fullscreenButton,
      collapseButton,
    ),
  );

  render('viewer', h('div', { class: 'viewer' }, toolbar, viewerBody));
  if (collapsed) setCollapsed(true, { remember: false, focus: false });
  // Counts as a view (the frame below is not counted by the content host).
  api(`/artifacts/${id}/viewed`, { method: 'POST', body: version ? { version } : {} }).catch(() => {});

  // ---- Heading navigation ----
  const toc =
    artifact.toc && (kind === 'site' || kind === 'markdown')
      ? contentsColumn({
          id,
          body: viewerBody,
          area: varea,
          signal,
          linkFor: (item) => sectionLink(item),
        })
      : null;

  // The page within the artifact that comments attach to (path with its query, and the hash separately).
  let livePath = path;
  const place = () => {
    if (artifact.kind !== 'site') return { path: `/${file?.path ?? ''}`, hash: null };
    const at = livePath.indexOf('#');
    return at === -1 ? { path: livePath, hash: null } : { path: livePath.slice(0, at), hash: livePath.slice(at) };
  };
  /** A link to the viewer at one section of the page shown. */
  const sectionLink = (item) => {
    const url = new URL(`/v/${id}`, location.origin);
    if (version) url.searchParams.set('v', String(version));
    const page = kind === 'site' ? livePath.split('#')[0] : '';
    url.searchParams.set('path', `${page}#${encodeAnchor(item.a)}`);
    // An anchor made from the heading's text exists only in this language: the link keeps it.
    if (item.g && languages.length > 0 && !version) url.searchParams.set('lang', lang ?? mainValue);
    return url.href;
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
      // The panel is outside the fullscreen element: leave fullscreen to show it.
      beforeOpen: () => {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      },
      ...options,
    });
    // After a refresh for a newer version, the comments stay open.
    if (location.hash === '#comments') {
      comments.open();
      history.replaceState(null, '', location.pathname + location.search);
    }
  };

  if (!version) watchLatest({ id, lang, shownVersion, area: varea, signal, comments: () => comments });

  if (kind === 'site' || FRAME_KINDS.has(kind)) {
    let settle = 0;
    signal.addEventListener('abort', () => clearTimeout(settle));
    const frame = mountFrame(stage, artifact, version, lang, kind, kind === 'site' ? path : '/', signal, {
      toc: Boolean(toc),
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
      onToc: (data) => toc?.fromFrame(data),
      onLoad: () => toc?.pageLoading(),
    });
    toc?.useFrame(frame, contentOrigin(artifact.id, version, lang));
    const origin = contentOrigin(artifact.id, version, lang);
    await startComments(kind === 'site' ? { frame, origin } : {});
    // The page may have finished its handshake before comments were ready: ask again, so they start.
    if (kind === 'site') frame.contentWindow?.postMessage({ ns: 'artc', type: 'hello', toc: Boolean(toc) }, origin);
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
      const markdown = stage.querySelector('.markdown');
      if (markdown && toc) toc.fromDocument(markdown, stage);
      if (markdown && docAnchor) {
        let name = docAnchor;
        try {
          name = decodeURIComponent(docAnchor);
        } catch {}
        markdown
          .querySelector(`#${CSS.escape(`user-content-${name.toLowerCase()}`)}`)
          ?.scrollIntoView({ block: 'start' });
      }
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

/** The card behind the title: the whole title, description, tags, and for people who manage it, more. */
function drawInfo(card, artifact, { title, manageHref, onSettings }) {
  const manage = artifact.canManage;
  const tagHref = (tag) => `${artifact.team ? `/teams/${artifact.team.slug}` : '/'}?tag=${encodeURIComponent(tag)}`;
  const tags = artifact.tags ?? [];
  const related = h('div', { class: 'vinfo-related' });
  fill(
    card,
    h('h2', { class: 'vinfo-title' }, title),
    h(
      'p',
      { class: 'muted vinfo-meta' },
      [artifact.team?.name ?? artifact.owner?.name, t('viewer.updated', { time: formatTime(artifact.updatedAt) })]
        .filter(Boolean)
        .join(' · '),
    ),
    artifact.description ? h('p', { class: 'vinfo-description' }, artifact.description) : null,
    tags.length
      ? h(
          'div',
          { class: 'row-tags' },
          tags.map((tag) =>
            manage
              ? routeLink(tagHref(tag), { class: 'tag-chip' }, tagDot(tag), h('span', { class: 'tag-name' }, tag))
              : h('span', { class: 'tag-chip' }, tagDot(tag), h('span', { class: 'tag-name' }, tag)),
          ),
        )
      : null,
    !artifact.description && tags.length === 0 ? h('p', { class: 'muted' }, t('viewer.noAbout')) : null,
    manage ? related : null,
    manage ? viewerSettings(artifact, onSettings) : null,
    manage
      ? routeLink(
          manageHref,
          { class: 'button button-small vinfo-edit' },
          t(artifact.description || tags.length ? 'viewer.editAbout' : 'viewer.addAbout'),
        )
      : null,
  );
  if (!manage || tags.length === 0) return;
  related.append(h('p', { class: 'muted' }, t('loading')));
  api(`/artifacts/${artifact.id}/related`)
    .then(({ groups }) => {
      fill(
        related,
        groups.map((group) =>
          h(
            'section',
            { class: 'vinfo-group' },
            h(
              'div',
              { class: 'vinfo-group-head' },
              h('span', { class: 'tag-chip' }, tagDot(group.tag), h('span', { class: 'tag-name' }, group.tag)),
              group.count > group.artifacts.length + 1
                ? routeLink(tagHref(group.tag), { class: 'link-button' }, t('viewer.allTagged', { count: group.count }))
                : null,
            ),
            h(
              'ul',
              { class: 'vinfo-list' },
              group.artifacts.map((item) =>
                h(
                  'li',
                  {},
                  routeLink(`/v/${item.id}`, {}, item.title),
                  h('span', { class: 'muted' }, formatTime(item.updatedAt)),
                ),
              ),
            ),
          ),
        ),
      );
    })
    .catch(() => {
      related.replaceChildren();
    });
}

/** How the viewer shows this artifact to everyone: bars hidden at first, and heading navigation. */
function viewerSettings(artifact, onSaved) {
  const save = async (change, input) => {
    input.disabled = true;
    try {
      await api(`/artifacts/${artifact.id}`, { method: 'PATCH', body: change });
      // The one who changed the default sees it at once, not the bars they last hid or showed themselves.
      if ('collapseHeader' in change) store(headerKey(artifact.id), null);
      onSaved();
    } catch (error) {
      input.checked = !input.checked;
      input.disabled = false;
      showError(error);
    }
  };
  const check = (label, checked, onchange, { disabled = false, hint = null } = {}) => {
    const input = h('input', { type: 'checkbox', checked, disabled, onchange: () => onchange(input) });
    return h(
      'label',
      { class: `vinfo-check${disabled ? ' is-disabled' : ''}` },
      input,
      h('span', {}, label, hint ? h('span', { class: 'hint' }, hint) : null),
    );
  };
  const tocSetting = artifact.tocSetting ?? { artifact: true, space: true };
  return h(
    'fieldset',
    { class: 'vinfo-settings' },
    h('legend', { class: 'label' }, t('viewer.settings')),
    check(t('viewer.collapseByDefault'), artifact.collapseHeader === true, (input) =>
      save({ collapseHeader: input.checked }, input),
    ),
    check(
      t('viewer.tocSetting'),
      tocSetting.artifact && tocSetting.space,
      (input) => save({ toc: input.checked }, input),
      {
        disabled: !tocSetting.space,
        hint: tocSetting.space ? null : t('viewer.tocSpaceOff'),
      },
    ),
  );
}

/** The like button, with the faces of the last people to like it and the full list behind them. */
function likesControl(artifact, signal) {
  let summary = artifact.likes ?? { count: 0, liked: false, recent: [] };
  const signedIn = Boolean(state.me?.user);
  const count = h('span', { class: 'like-count' });
  const button = h(
    'button',
    { class: 'button button-small like-button', type: 'button', title: t('likes.like') },
    icon('like'),
    h('span', { class: 'hide-narrow' }, t('likes.like')),
    count,
  );
  const faces = h('button', { class: 'like-faces', type: 'button', 'aria-label': t('likes.who') });
  const list = h('div', { class: 'vinfo like-list', role: 'dialog', 'aria-label': t('likes.who') });
  const wrapper = h('div', { class: 'likes' }, button, faces, list);
  const draw = () => {
    count.textContent = summary.count > 0 ? String(summary.count) : '';
    button.classList.toggle('is-on', summary.liked);
    button.setAttribute('aria-pressed', String(summary.liked));
    fill(
      faces,
      summary.recent.map((person) => avatar({ name: person.name, image: person.image }, 'xs')),
    );
    faces.hidden = !signedIn || summary.recent.length === 0;
  };
  const people = popover(faces, list, {
    onOpen: async () => {
      fill(list, h('p', { class: 'muted' }, t('loading')));
      try {
        const { people } = await api(`/artifacts/${artifact.id}/likes`);
        fill(
          list,
          h('h2', { class: 'vinfo-title' }, t('likes.who')),
          h(
            'ul',
            { class: 'like-people' },
            people.map((person) =>
              h(
                'li',
                {},
                avatar({ name: person.name, image: person.image }, 'sm'),
                h('span', {}, person.name || t('comments.someone')),
                h(
                  'time',
                  { class: 'muted', datetime: person.at, title: formatDateTime(person.at) },
                  formatTime(person.at),
                ),
              ),
            ),
          ),
        );
      } catch (error) {
        people.close();
        showError(error);
      }
    },
  });
  signal.addEventListener('abort', () => people.close());
  button.addEventListener('click', async () => {
    if (!signedIn) {
      location.assign(signInUrl());
      return;
    }
    const before = summary;
    const liked = !summary.liked;
    // Shown at once; put back if the server says no.
    summary = { ...summary, liked, count: Math.max(0, summary.count + (liked ? 1 : -1)) };
    draw();
    if (liked) {
      button.classList.remove('is-popping');
      void button.offsetWidth;
      button.classList.add('is-popping');
    }
    try {
      const result = await api(`/artifacts/${artifact.id}/like`, { method: 'POST', body: { liked } });
      summary = { count: result.count, liked: result.liked, recent: result.recent };
    } catch (error) {
      summary = before;
      showError(error);
    }
    draw();
  });
  draw();
  return { el: wrapper };
}

/**
 * While a latest version is shown, asks every 30 seconds (in front), and when the tab or window comes back, whether a
 * newer one is out; then offers to refresh. Stops when the artifact is gone or no longer readable.
 */
function watchLatest({ id, lang, shownVersion, area, signal, comments }) {
  const dismissedKey = `artc.dismissed.${id}`;
  const dismissed = () => {
    try {
      return Number(sessionStorage.getItem(dismissedKey) ?? 0);
    } catch {
      return 0;
    }
  };
  const pill = h('div', { class: 'vupdate', role: 'status', hidden: true });
  area.append(pill);
  let stopped = false;
  let asked = 0;
  const refresh = async () => {
    const panel = comments();
    if (panel?.hasDraft()) {
      const ok = await dialog({
        title: t('viewer.newVersion.confirmTitle'),
        body: h('p', {}, t('viewer.newVersion.confirmBody')),
        buttons: [
          { label: t('cancel'), value: false, kind: 'plain' },
          { label: t('viewer.newVersion.refresh'), value: true, kind: 'primary' },
        ],
      });
      if (!ok) return;
    }
    if (panel?.isOpen()) history.replaceState(null, '', `${location.pathname}${location.search}#comments`);
    location.reload();
  };
  const show = (latest) => {
    fill(
      pill,
      h('span', { class: 'vupdate-dot', 'aria-hidden': 'true' }),
      h('span', {}, t('viewer.newVersion', { number: latest })),
      h('button', { class: 'link-button', type: 'button', onclick: refresh }, t('viewer.newVersion.refresh')),
      h(
        'button',
        {
          class: 'icon-button icon-button-small',
          type: 'button',
          'aria-label': t('close'),
          onclick: () => {
            pill.hidden = true;
            try {
              sessionStorage.setItem(dismissedKey, String(latest));
            } catch {}
          },
        },
        icon('close'),
      ),
    );
    pill.hidden = false;
  };
  const ask = async () => {
    if (stopped || signal.aborted || document.visibilityState !== 'visible' || Date.now() - asked < 5000) return;
    asked = Date.now();
    try {
      const data = await api(`/artifacts/${id}/latest`);
      if (signal.aborted) return;
      const latest = lang ? data.languages?.[lang] : data.latestVersion;
      if (typeof latest === 'number' && latest > shownVersion && latest !== dismissed()) show(latest);
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404, 410].includes(error.status)) stopped = true;
    }
  };
  const timer = setInterval(ask, LATEST_POLL_MS);
  signal.addEventListener('abort', () => clearInterval(timer));
  document.addEventListener('visibilitychange', ask, { signal });
  window.addEventListener('focus', ask, { signal });
}

/**
 * The contents column left of the artifact: its h1–h3 headings, reported by the entry script for sites, or read from
 * the platform's Markdown preview. Open by default unless the page keeps contents of its own on screen; a reader's
 * choice is remembered per artifact in this browser. On narrow screens it floats over the artifact and starts closed.
 */
function contentsColumn({ id, body, area, signal, linkFor }) {
  const narrow = window.matchMedia(NARROW);
  let items = [];
  let own = false;
  let active = -1;
  let doc = null;
  let go = () => {};
  let clearTimer = 0;
  const list = h('ol', { class: 'vtoc-list' });
  const column = h(
    'nav',
    { class: 'vtoc', hidden: true, 'aria-label': t('toc.title') },
    h(
      'div',
      { class: 'vtoc-head' },
      h('h2', { class: 'vtoc-title' }, t('toc.title')),
      h(
        'button',
        {
          class: 'icon-button icon-button-small',
          type: 'button',
          'aria-label': t('toc.close'),
          onclick: () => setOpen(false, true),
        },
        icon('close'),
      ),
    ),
    list,
  );
  const tab = h(
    'button',
    { class: 'vtoc-tab', type: 'button', hidden: true, onclick: () => setOpen(true, true) },
    icon('toc'),
    h('span', {}, t('toc.title')),
  );
  body.prepend(column);
  area.append(tab);

  let open = false;
  const wanted = () => {
    if (narrow.matches) return false;
    const remembered = stored(tocKey(id));
    return remembered ? remembered === '1' : !own;
  };
  const setOpen = (value, byReader = false) => {
    open = value;
    if (byReader && !narrow.matches) store(tocKey(id), open ? '1' : '0');
    column.hidden = !open || items.length === 0;
    tab.hidden = open || items.length === 0;
    if (byReader && open) (list.querySelector('.is-active button') ?? list.querySelector('button'))?.focus();
    if (byReader && !open) tab.focus();
  };
  narrow.addEventListener('change', () => setOpen(wanted()), { signal });

  const draw = () => {
    fill(
      list,
      items.map((item, index) =>
        h(
          'li',
          { class: `vtoc-row level-${Math.min(item.l, 2)}${index === active ? ' is-active' : ''}` },
          h(
            'button',
            {
              class: 'vtoc-link',
              type: 'button',
              title: item.t,
              onclick: () => {
                go(index, item);
                setActive(index);
                if (narrow.matches) setOpen(false);
              },
            },
            item.t,
          ),
          item.a
            ? h(
                'button',
                {
                  class: 'vtoc-copy',
                  type: 'button',
                  'aria-label': t('toc.copyLink', { title: item.t }),
                  title: t('toc.copyLink.short'),
                  onclick: () => copyText(linkFor(item)),
                },
                icon('link'),
              )
            : null,
        ),
      ),
    );
    setOpen(open && items.length > 0 ? open : wanted());
  };
  const setActive = (index) => {
    if (index === active) return;
    active = index;
    for (const [i, row] of [...list.children].entries()) row.classList.toggle('is-active', i === active);
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  };
  const setItems = (next, ownContents) => {
    clearTimeout(clearTimer);
    const changed = JSON.stringify(next) !== JSON.stringify(items) || ownContents !== own;
    items = next;
    own = ownContents;
    if (changed) {
      active = -1;
      draw();
    }
  };
  signal.addEventListener('abort', () => clearTimeout(clearTimer));

  return {
    /** Sites: the frame's entry script reports headings; this sends the reader's picks back. */
    useFrame(frame, origin) {
      go = (index, item) =>
        frame.contentWindow?.postMessage({ ns: 'artc', type: 'toc-go', i: index, t: item.t }, origin);
    },
    fromFrame(data) {
      if (data.type === 'toc' && Array.isArray(data.items)) {
        doc = typeof data.doc === 'string' ? data.doc : null;
        const clean = data.items.slice(0, 300).flatMap((item) =>
          item && typeof item.t === 'string' && item.t
            ? [
                {
                  t: item.t.slice(0, 200),
                  l: Number.isInteger(item.l) ? Math.max(0, Math.min(item.l, 2)) : 0,
                  a: typeof item.a === 'string' ? item.a.slice(0, 200) : '',
                  g: item.g === true,
                },
              ]
            : [],
        );
        setItems(clean, data.own === true);
      } else if (data.type === 'toc-at' && data.doc === doc && Number.isInteger(data.i)) setActive(data.i);
    },
    /** A new page is loading in the frame: its headings come with its handshake, or there are none. */
    pageLoading() {
      clearTimeout(clearTimer);
      clearTimer = setTimeout(() => setItems([], false), 3000);
    },
    /** Markdown previews: headings of the rendered document; `scroller` is the element that scrolls. */
    fromDocument(root, scroller) {
      const headings = [...root.querySelectorAll('h1, h2, h3')].filter((el) => el.textContent?.trim());
      if (headings.length < 3) return;
      const top = Math.min(...headings.map((el) => Number(el.tagName[1])));
      const targets = new Set(headings.map((el) => el.id));
      const decoded = (value) => {
        try {
          return decodeURIComponent(value);
        } catch {
          return value;
        }
      };
      const linked = new Set(
        [...root.querySelectorAll('a[href^="#"]')]
          .map((a) => `user-content-${decoded(a.getAttribute('href').slice(1)).toLowerCase()}`)
          .filter((target) => targets.has(target)),
      );
      go = (index) => headings[index]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      setItems(
        headings.map((el) => ({
          t: el.textContent.trim().slice(0, 200),
          l: Number(el.tagName[1]) - top,
          a: el.id.replace(/^user-content-/, ''),
          g: true,
        })),
        linked.size >= 3,
      );
      const spy = () => {
        const limit = scroller.getBoundingClientRect().top + 96;
        let index = 0;
        for (let i = 0; i < headings.length; i += 1) {
          if (headings[i].getBoundingClientRect().top <= limit) index = i;
          else break;
        }
        // At the end of the document the last headings cannot reach the top: the last one is the one in view.
        if (scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
          index = headings.length - 1;
        }
        setActive(index);
      };
      scroller.addEventListener('scroll', spy, { passive: true, signal });
      spy();
    },
  };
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
function mountFrame(stage, artifact, version, lang, kind, path, signal, { toc, onNavigate, onMessage, onToc, onLoad }) {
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

  // `toc`: the viewer draws the page's heading navigation, so the entry script reports headings.
  const hello = () => frame.contentWindow?.postMessage({ ns: 'artc', type: 'hello', toc }, origin);
  frame.addEventListener(
    'load',
    () => {
      onLoad?.();
      hello();
    },
    { signal },
  );
  window.addEventListener(
    'message',
    (event) => {
      if (event.source !== frame.contentWindow || event.origin !== origin) return;
      const data = event.data;
      if (data?.ns !== 'artc') return;
      if (data.type === 'loaded') hello();
      if ((data.type === 'ready' || data.type === 'location') && typeof data.path === 'string') onNavigate(data.path);
      if (data.type === 'download' && data.blob instanceof Blob) saveDownload(data.name, data.blob);
      if (data.type === 'toc' || data.type === 'toc-at') onToc?.(data);
      // Comments: selections, which anchors the page found, clicks on highlights, and page changes.
      if (['select', 'anchors-found', 'anchor-click', 'ready', 'location'].includes(data.type)) onMessage(data);
    },
    { signal },
  );
  return frame;
}
