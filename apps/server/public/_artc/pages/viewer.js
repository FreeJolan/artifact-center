import { t } from '../i18n.js';
import { ApiError, api, copyText, fill, h, icon, routeLink, showError } from '../lib.js';
import { render, signInUrl, state } from '../shell.js';
import { visibilityChip } from './home.js';

const FRAME_KINDS = new Set(['pdf', 'image', 'audio', 'video']);
const TEXT_KINDS = new Set(['text', 'code', 'json', 'markdown', 'table']);
const SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';

function contentOrigin(id, version) {
  const label = version ? `${id}-v${version}` : id;
  return `${location.protocol}//${label}.${state.config.contentDomain}`;
}

function samePath(value) {
  if (!value?.startsWith('/') || value.startsWith('//') || /[\s\\]/.test(value)) return '/';
  return value;
}

function problem(titleKey, bodyKey, action) {
  render(
    'viewer',
    h('section', { class: 'empty' }, h('h1', {}, t(titleKey)), h('p', { class: 'muted' }, t(bodyKey)), action ?? null),
  );
}

export async function viewerPage(id) {
  const params = new URLSearchParams(location.search);
  const requested = params.get('v');
  let path = samePath(params.get('path'));
  let artifact;
  try {
    artifact = (await api(`/artifacts/${id}`)).artifact;
  } catch (error) {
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
  const version =
    requested &&
    Number(requested) !== artifact.latestVersion &&
    artifact.versions.some((v) => String(v.number) === requested)
      ? Number(requested)
      : null;
  const shownVersion = version ?? artifact.latestVersion;

  const setQuery = (changes) => {
    const query = new URLSearchParams(location.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '/') query.delete(key);
      else query.set(key, value);
    }
    const search = query.toString();
    history.replaceState(null, '', `${location.pathname}${search ? `?${search}` : ''}${location.hash}`);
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

  const directUrl = version ? artifact.versions.find((v) => v.number === version)?.versionUrl : artifact.url;
  const toolbar = h(
    'div',
    { class: 'viewer-bar' },
    state.me?.user
      ? routeLink(
          artifact.isOwner ? `/#${id}` : '/shared',
          { class: 'icon-button', 'aria-label': t('viewer.back'), title: t('viewer.back') },
          icon('back'),
        )
      : null,
    h(
      'div',
      { class: 'viewer-title' },
      h('h1', {}, artifact.title),
      artifact.owner?.name ? h('span', { class: 'muted viewer-owner' }, artifact.owner.name) : null,
    ),
    visibilityChip(artifact),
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
      h(
        'a',
        { class: 'button button-small', href: directUrl, target: '_blank', rel: 'noopener noreferrer' },
        icon('external'),
        h('span', { class: 'hide-narrow' }, t('viewer.openDirect')),
      ),
      artifact.isOwner ? routeLink(`/#${id}`, { class: 'button button-small' }, t('viewer.manage')) : null,
    ),
  );

  const stage = h('div', { class: 'viewer-stage' });
  render('viewer', h('div', { class: 'viewer' }, toolbar, stage));

  const kind =
    artifact.kind === 'site' ? 'site' : (artifact.file?.previewKind ?? (artifact.file?.maybeText ? 'text' : null));
  if (kind === 'site' || FRAME_KINDS.has(kind)) {
    mountFrame(stage, artifact, version, artifact.kind === 'site' ? path : '/', (newPath) => {
      path = samePath(newPath);
      setQuery({ path });
    });
  } else if (TEXT_KINDS.has(kind) || kind === 'zip') {
    stage.classList.add('viewer-stage-doc');
    stage.append(h('p', { class: 'muted panel-loading' }, t('loading')));
    try {
      const { renderPreview } = await import('../preview.js');
      const data = await api(
        `/artifacts/${id}/preview?mode=${kind === 'zip' ? 'zip' : 'text'}${version ? `&v=${version}` : ''}`,
      );
      fill(stage, await renderPreview(kind, data, directUrl));
    } catch (error) {
      fill(stage, downloadCard(artifact, directUrl));
      if (!(error instanceof ApiError && error.code === 'NOT_TEXT')) showError(error);
    }
  } else {
    stage.classList.add('viewer-stage-doc');
    stage.append(downloadCard(artifact, directUrl));
  }
}

function downloadCard(artifact, url) {
  return h(
    'div',
    { class: 'download-card' },
    h(
      'span',
      { class: 'kind kind-file kind-large' },
      (/\.([a-z0-9]{1,6})$/i.exec(artifact.file?.path ?? '')?.[1] ?? 'FILE').toUpperCase(),
    ),
    h('p', { class: 'download-name' }, artifact.file?.path ?? artifact.title),
    h('p', { class: 'muted' }, t('viewer.noPreview')),
    h(
      'a',
      { class: 'button button-primary', href: url, rel: 'noopener noreferrer' },
      icon('download'),
      t('viewer.download'),
    ),
  );
}

/**
 * Embeds the artifact from its own origin. Public latest versions load directly; everything else goes through the
 * platform's /embed page, which checks access and hands the content host a one-time token.
 */
function mountFrame(stage, artifact, version, path, onNavigate) {
  const origin = contentOrigin(artifact.id, version);
  const isPublic = artifact.visibility === 'link' && version === null;
  const query = new URLSearchParams({ path });
  if (version) query.set('v', String(version));
  const src = isPublic ? `${origin}${path}` : `/embed/${artifact.id}?${query}`;
  const frame = document.createElement('iframe');
  frame.className = 'viewer-frame';
  frame.title = artifact.title;
  frame.setAttribute('sandbox', SANDBOX);
  frame.setAttribute('allow', 'clipboard-write; fullscreen');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.src = src;
  stage.append(frame);

  const hello = () => frame.contentWindow?.postMessage({ ns: 'artc', type: 'hello' }, origin);
  frame.addEventListener('load', hello);
  const onMessage = (event) => {
    if (event.source !== frame.contentWindow || event.origin !== origin) return;
    const data = event.data;
    if (data?.ns !== 'artc') return;
    if (data.type === 'loaded') hello();
    if ((data.type === 'ready' || data.type === 'location') && typeof data.path === 'string') onNavigate(data.path);
  };
  window.addEventListener('message', onMessage);
  window.addEventListener('popstate', () => window.removeEventListener('message', onMessage), { once: true });
}
