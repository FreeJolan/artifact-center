import { t } from '../i18n.js';
import {
  ApiError,
  api,
  clear,
  copyText,
  dialog,
  fill,
  formatBytes,
  formatDateTime,
  formatTime,
  formatUntil,
  h,
  icon,
  navigate,
  routeLink,
  showError,
  toast,
} from '../lib.js';
import { render, signInUrl, state } from '../shell.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function installCommand() {
  return `curl -fsSL ${location.origin}/skill/install.sh | sh`;
}

function commandBox(command) {
  return h(
    'div',
    { class: 'command' },
    h('code', { class: 'command-text' }, command),
    h(
      'button',
      {
        class: 'icon-button',
        type: 'button',
        'aria-label': t('copy'),
        title: t('copy'),
        onclick: () => copyText(command),
      },
      icon('copy'),
    ),
  );
}

function landing() {
  render(
    'home',
    h(
      'section',
      { class: 'landing' },
      h('h1', { class: 'landing-title' }, t('landing.title')),
      h('p', { class: 'landing-lede' }, t('landing.lede')),
      h(
        'ol',
        { class: 'steps' },
        h('li', {}, h('strong', {}, t('landing.step1')), commandBox(installCommand())),
        h('li', {}, h('strong', {}, t('landing.step2')), h('p', { class: 'quote' }, t('landing.prompt'))),
        h('li', {}, h('strong', {}, t('landing.step3')), h('p', { class: 'muted' }, t('landing.step3Body'))),
      ),
      h(
        'div',
        { class: 'landing-actions' },
        h('a', { class: 'button button-primary', href: signInUrl('/') }, t('nav.signIn')),
        h('a', { class: 'button', href: '/help' }, t('landing.guide')),
      ),
    ),
  );
}

function kindLabel(item) {
  if (item.kind === 'site') return t('kind.site');
  const name = item.title ?? '';
  const ext = /\.([a-z0-9]{1,6})$/i.exec(item.file?.path ?? name)?.[1];
  return ext ? ext.toUpperCase() : t('kind.file');
}

export function visibilityChip(item) {
  if (item.blocked) return h('span', { class: 'chip chip-danger' }, t('visibility.blocked'));
  if (item.visibility === 'link') return h('span', { class: 'chip chip-link' }, icon('globe'), t('visibility.link'));
  return h('span', { class: 'chip' }, icon('lock'), t('visibility.private'));
}

export async function homePage(scope, teamSlug = null) {
  if (!state.me?.user) {
    if (scope === 'mine') landing();
    else location.replace(signInUrl());
    return;
  }
  // A team space: its name and the viewer's role decide the title and whether deleted artifacts are shown.
  let team = null;
  if (scope === 'team') {
    try {
      team = (await api(`/teams/${teamSlug}`)).team;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        const { teamSettingsPage } = await import('./teams.js');
        await teamSettingsPage(teamSlug);
      } else showError(error);
      return;
    }
  }
  const manager = scope === 'mine' || (team && (team.role === 'admin' || team.role === 'member'));
  const basePath = scope === 'team' ? `/teams/${teamSlug}` : '/';
  const params = new URLSearchParams(location.search);
  const showDeleted = manager && scope !== 'shared' && params.get('deleted') === '1';
  const list = h('div', { class: 'list', role: 'list' });
  const panel = h('aside', { class: 'panel', 'aria-label': t('detail.label'), hidden: true });
  const search = h('input', {
    class: 'input search-input',
    type: 'search',
    id: 'artifact-search',
    placeholder: t('list.search'),
    'aria-label': t('list.search'),
  });
  let items = [];
  let nextCursor = null;
  const urlTag = params.get('tag');
  /** The tag (from the URL, or a `#tag` word in the search box) and the other words. */
  const filters = () => {
    const words = search.value.trim().split(/\s+/).filter(Boolean);
    const hashTag = words.find((word) => word.startsWith('#') && word.length > 1);
    return {
      tag: hashTag ? hashTag.slice(1).toLowerCase() : urlTag,
      q: words.filter((word) => !word.startsWith('#')).join(' '),
    };
  };
  const withTag = (tag) => {
    const next = new URLSearchParams(location.search);
    if (tag) next.set('tag', tag);
    else next.delete('tag');
    const query = next.toString();
    return `${basePath}${query ? `?${query}` : ''}`;
  };
  const tagChip = urlTag
    ? h(
        'div',
        { class: 'filter-row' },
        h(
          'span',
          { class: 'chip chip-tag is-filter' },
          `#${urlTag}`,
          h(
            'a',
            {
              class: 'chip-clear',
              href: withTag(null),
              'aria-label': t('list.clearTag'),
              title: t('list.clearTag'),
              onclick: (event) => {
                event.preventDefault();
                navigate(withTag(null));
              },
            },
            icon('close'),
          ),
        ),
      )
    : null;

  const tabs =
    manager && scope !== 'shared'
      ? h(
          'div',
          { class: 'tabs', role: 'tablist' },
          h(
            'a',
            {
              class: `tab${showDeleted ? '' : ' is-active'}`,
              href: basePath,
              role: 'tab',
              'aria-selected': String(!showDeleted),
              onclick: (e) => {
                e.preventDefault();
                navigate(basePath);
              },
            },
            t('list.current'),
          ),
          h(
            'a',
            {
              class: `tab${showDeleted ? ' is-active' : ''}`,
              href: `${basePath}?deleted=1`,
              role: 'tab',
              'aria-selected': String(showDeleted),
              onclick: (e) => {
                e.preventDefault();
                navigate(`${basePath}?deleted=1`);
              },
            },
            t('list.deleted'),
          ),
        )
      : null;

  const more = h('button', { class: 'button button-plain list-more', type: 'button', hidden: true }, t('list.more'));

  const title =
    scope === 'team'
      ? h(
          'div',
          { class: 'page-head' },
          h('h1', { class: 'page-title' }, team.name),
          routeLink(`/teams/${teamSlug}/settings`, { class: 'button button-small' }, t('teams.settings')),
        )
      : h('h1', { class: 'page-title' }, scope === 'mine' ? t('nav.mine') : t('nav.shared'));

  render(
    scope === 'mine' ? 'home' : scope === 'team' ? 'teams' : 'shared',
    h(
      'div',
      { class: 'workspace' },
      h(
        'section',
        { class: 'workspace-list' },
        h('div', { class: 'list-head' }, title, h('label', { class: 'search' }, icon('search'), search)),
        tabs,
        tagChip,
        list,
        more,
      ),
      panel,
    ),
  );

  const draw = () => {
    clear(list);
    const { tag, q } = filters();
    if (items.length === 0) {
      list.append(
        tag || q ? h('p', { class: 'muted list-empty' }, t('list.noMatch')) : emptyState(scope, showDeleted, team),
      );
      return;
    }
    const selected = location.hash.slice(1);
    for (const item of items) {
      const row = h(
        'button',
        {
          class: `row${item.id === selected ? ' is-selected' : ''}`,
          type: 'button',
          role: 'listitem',
          onclick: () => select(item.id),
        },
        h('span', { class: `kind kind-${item.kind}` }, kindLabel(item)),
        h(
          'span',
          { class: 'row-main' },
          h('span', { class: 'row-title' }, item.title),
          item.description ? h('span', { class: 'row-sub row-desc' }, item.description) : null,
          scope !== 'mine' && item.owner
            ? h('span', { class: 'row-sub' }, t('list.by', { name: item.owner.name || item.owner.email }))
            : null,
          item.tags?.length
            ? h(
                'span',
                { class: 'row-tags' },
                item.tags.map((tag) => h('span', { class: 'chip chip-tag' }, `#${tag}`)),
              )
            : null,
        ),
        visibilityChip(item),
        h('span', { class: 'row-meta' }, `v${item.latestVersion}`),
        h(
          'time',
          { class: 'row-meta row-time', datetime: item.updatedAt, title: formatDateTime(item.updatedAt) },
          formatTime(item.updatedAt),
        ),
      );
      list.append(row);
    }
  };

  const load = async (cursor) => {
    const query = new URLSearchParams(
      scope === 'shared'
        ? { scope: 'shared' }
        : scope === 'team'
          ? { team: teamSlug, ...(showDeleted ? { deleted: '1' } : {}) }
          : showDeleted
            ? { deleted: '1' }
            : { scope: 'mine' },
    );
    const { tag, q } = filters();
    if (tag) query.set('tag', tag);
    if (q) query.set('q', q);
    if (cursor) query.set('cursor', cursor);
    const requested = search.value;
    const result = await api(`/artifacts?${query}`);
    // A newer search started while this one was loading.
    if (search.value !== requested) return;
    items = cursor ? [...items, ...result.artifacts] : result.artifacts;
    nextCursor = result.nextCursor;
    more.hidden = !nextCursor;
    draw();
  };

  // Applies a change made in the detail panel to the loaded rows, keeping pages loaded with "Show more".
  const applyChange = (id, next) => {
    const index = items.findIndex((item) => item.id === id);
    // The row stays when the artifact still belongs to this list (deleted or not, and in this space).
    const inSpace = scope === 'mine' ? !next?.team : scope === 'team' ? next?.team?.slug === teamSlug : true;
    const belongs = next && Boolean(next.deletedAt) === showDeleted && inSpace;
    if (index !== -1 && !belongs) items.splice(index, 1);
    else if (index !== -1) items[index] = next;
    else if (belongs) items.unshift(next);
    items.sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1));
    draw();
  };

  const closePanel = () => {
    delete panel.dataset.artifact;
    panel.hidden = true;
    draw();
  };

  const select = (id) => {
    history.replaceState(null, '', `${location.pathname}${location.search}#${id}`);
    draw();
    openDetail(id, panel, {
      onChange: (next) => applyChange(id, next),
      onClose: () => {
        history.replaceState(null, '', `${location.pathname}${location.search}`);
        closePanel();
      },
    });
  };

  const leave = new AbortController();
  window.addEventListener('artc:leave', () => leave.abort(), { once: true });
  // Back and forward between /#<id> entries change only the fragment.
  window.addEventListener(
    'hashchange',
    () => {
      const id = location.hash.slice(1);
      if (/^[0-9a-hjkmnp-tv-z]{12}$/.test(id)) select(id);
      else if (!id) closePanel();
    },
    { signal: leave.signal },
  );

  let searchTimer = 0;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => load().catch(showError), 250);
  });
  more.addEventListener('click', () => load(nextCursor).catch(showError));
  try {
    await load();
  } catch (error) {
    showError(error);
  }
  const initial = location.hash.slice(1);
  if (/^[0-9a-hjkmnp-tv-z]{12}$/.test(initial)) select(initial);
}

function emptyState(scope, deleted, team) {
  if (scope === 'team')
    return h(
      'div',
      { class: 'empty' },
      h('h2', {}, t(deleted ? 'empty.deleted.title' : 'empty.team.title')),
      deleted ? null : h('p', { class: 'muted' }, t('empty.team.body')),
      deleted || !team.canPublish ? null : commandBox(`deploy <path> --team ${team.slug}`),
    );
  if (scope === 'shared')
    return h(
      'div',
      { class: 'empty' },
      h('h2', {}, t('empty.shared.title')),
      h('p', { class: 'muted' }, t('empty.shared.body')),
    );
  if (deleted) return h('div', { class: 'empty' }, h('h2', {}, t('empty.deleted.title')));
  return h(
    'div',
    { class: 'empty' },
    h('h2', {}, t('empty.mine.title')),
    h('p', { class: 'muted' }, t('empty.mine.body')),
    commandBox(installCommand()),
    h('p', { class: 'quote' }, t('landing.prompt')),
    h('a', { class: 'button', href: '/help' }, t('landing.guide')),
  );
}

/** A bar for each day: how many views. */
function viewsChart(perDay) {
  const ns = 'http://www.w3.org/2000/svg';
  const peak = Math.max(1, ...perDay.map((day) => day.views));
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${perDay.length * 4} 32`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'views-chart');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', t('views.chart'));
  perDay.forEach((day, index) => {
    const height = day.views === 0 ? 1 : Math.max(3, (day.views / peak) * 32);
    const bar = document.createElementNS(ns, 'rect');
    bar.setAttribute('x', String(index * 4 + 0.5));
    bar.setAttribute('y', String(32 - height));
    bar.setAttribute('width', '3');
    bar.setAttribute('height', String(height));
    bar.setAttribute('class', day.views === 0 ? 'views-bar is-empty' : 'views-bar');
    const title = document.createElementNS(ns, 'title');
    title.textContent = t('views.day', { day: day.day, n: day.views });
    bar.append(title);
    svg.append(bar);
  });
  return svg;
}

function viewsSummary(stats) {
  if (stats.views === 0) return h('p', { class: 'muted' }, t('views.none', { days: stats.days }));
  const shown = stats.people.slice(0, 10);
  return [
    h(
      'div',
      { class: 'views-totals' },
      h('span', {}, t('views.views'), ' ', h('strong', {}, String(stats.views))),
      h('span', {}, t('views.viewers'), ' ', h('strong', {}, String(stats.viewers))),
      h('span', { class: 'muted' }, t('views.period', { days: stats.days })),
    ),
    viewsChart(stats.perDay),
    shown.length
      ? h(
          'ul',
          { class: 'views-list' },
          shown.map((person) =>
            h(
              'li',
              {},
              h('span', { class: 'views-who' }, person.name || person.email),
              h('span', { class: 'row-meta' }, t('views.count', { n: person.views })),
              h(
                'time',
                { class: 'row-meta', datetime: person.lastAt, title: formatDateTime(person.lastAt) },
                formatTime(person.lastAt),
              ),
            ),
          ),
          stats.people.length > shown.length
            ? h('li', { class: 'muted' }, t('views.more', { n: stats.people.length - shown.length }))
            : null,
        )
      : null,
    stats.links.length
      ? h(
          'ul',
          { class: 'views-list' },
          stats.links.map((link) =>
            h(
              'li',
              {},
              h('span', { class: 'views-who' }, icon('link'), link.label || t('views.link')),
              h('span', { class: 'row-meta' }, t('views.count', { n: link.views })),
              h(
                'time',
                { class: 'row-meta', datetime: link.lastAt, title: formatDateTime(link.lastAt) },
                formatTime(link.lastAt),
              ),
            ),
          ),
        )
      : null,
    stats.anonymous.views
      ? h(
          'p',
          { class: 'hint' },
          t('views.anonymous', { views: stats.anonymous.views, viewers: stats.anonymous.viewers }),
        )
      : null,
  ];
}

/** The list a tag link filters: the artifact's team space, the shared list, or the personal list. */
function tagBase(artifact) {
  if (artifact.team) return `/teams/${artifact.team.slug}`;
  if (location.pathname === '/shared') return '/shared';
  return '/';
}

/** The detail panel for one artifact the user owns. */
async function openDetail(id, panel, { onChange, onClose }) {
  panel.hidden = false;
  panel.dataset.artifact = id;
  // Rows can be clicked faster than details load: only the latest selection may draw into the panel.
  const current = () => panel.dataset.artifact === id;
  fill(panel, h('p', { class: 'muted panel-loading' }, t('loading')));
  let artifact;
  try {
    artifact = (await api(`/artifacts/${id}`)).artifact;
  } catch (error) {
    if (!current()) return;
    showError(error);
    onClose();
    return;
  }
  if (!current()) return;
  const refresh = async (next) => {
    artifact = next ?? (await api(`/artifacts/${id}`)).artifact;
    onChange(artifact);
    if (current()) draw();
  };
  const run = async (fn, success) => {
    try {
      const result = await fn();
      if (success) toast(success);
      await refresh(result?.artifact);
    } catch (error) {
      showError(error);
    }
  };

  const draw = () => {
    const deleted = Boolean(artifact.deletedAt);
    // People who only read the artifact (shared with them, team viewers) get the panel without its controls.
    const manage = artifact.canManage ?? artifact.isOwner;
    const close = h(
      'button',
      { class: 'icon-button panel-close', type: 'button', 'aria-label': t('close'), onclick: onClose },
      icon('close'),
    );
    const titleInput = h('input', {
      class: 'input',
      id: 'detail-title',
      value: artifact.title,
      maxlength: 120,
      disabled: deleted || !manage,
    });
    const saveTitle = h('button', { class: 'button button-small', type: 'button', hidden: true }, t('save'));
    titleInput.addEventListener('input', () => {
      saveTitle.hidden = titleInput.value.trim() === artifact.title || !titleInput.value.trim();
    });
    saveTitle.addEventListener('click', () =>
      run(() => api(`/artifacts/${id}`, { method: 'PATCH', body: { title: titleInput.value.trim() } }), t('saved')),
    );

    // Description and tags: edited by people who manage the artifact, shown to everyone else when set.
    const tagLink = (tag) =>
      h(
        'a',
        {
          class: 'chip chip-tag',
          href: `${tagBase(artifact)}?tag=${encodeURIComponent(tag)}`,
          onclick: (event) => {
            event.preventDefault();
            navigate(`${tagBase(artifact)}?tag=${encodeURIComponent(tag)}`);
          },
        },
        `#${tag}`,
      );
    let about = null;
    if (manage && !deleted) {
      const descriptionInput = h('textarea', {
        class: 'input description-input',
        id: 'detail-description',
        rows: 2,
        maxlength: 500,
        placeholder: t('detail.descriptionPlaceholder'),
      });
      descriptionInput.value = artifact.description ?? '';
      const tagsInput = h('input', {
        class: 'input',
        id: 'detail-tags',
        value: (artifact.tags ?? []).join(', '),
        placeholder: t('detail.tagsPlaceholder'),
        autocomplete: 'off',
      });
      const saveAbout = h('button', { class: 'button button-small', type: 'button', hidden: true }, t('save'));
      const changed = () => {
        saveAbout.hidden =
          descriptionInput.value.trim() === (artifact.description ?? '') &&
          tagsInput.value.trim() === (artifact.tags ?? []).join(', ');
      };
      descriptionInput.addEventListener('input', changed);
      tagsInput.addEventListener('input', changed);
      saveAbout.addEventListener('click', () =>
        run(
          () =>
            api(`/artifacts/${id}`, {
              method: 'PATCH',
              body: { description: descriptionInput.value, tags: tagsInput.value },
            }),
          t('saved'),
        ),
      );
      about = h(
        'div',
        { class: 'detail-about' },
        h('label', { class: 'label', for: 'detail-description' }, t('detail.description')),
        descriptionInput,
        h('label', { class: 'label', for: 'detail-tags' }, t('detail.tags')),
        tagsInput,
        artifact.tags?.length ? h('div', { class: 'row-tags' }, artifact.tags.map(tagLink)) : null,
        h('div', { class: 'link-actions' }, saveAbout),
      );
    } else if (artifact.description || artifact.tags?.length) {
      about = h(
        'div',
        { class: 'detail-about' },
        artifact.description ? h('p', { class: 'detail-description' }, artifact.description) : null,
        artifact.tags?.length ? h('div', { class: 'row-tags' }, artifact.tags.map(tagLink)) : null,
      );
    }

    const links = h(
      'div',
      { class: 'link-actions' },
      h('a', { class: 'button button-primary button-small', href: artifact.viewUrl }, t('detail.open')),
      h(
        'button',
        { class: 'button button-small', type: 'button', onclick: () => copyText(artifact.viewUrl) },
        icon('copy'),
        t('detail.copyView'),
      ),
      h(
        'button',
        { class: 'button button-small', type: 'button', onclick: () => copyText(artifact.url) },
        icon('link'),
        t('detail.copyDirect'),
      ),
    );

    const visibility = h(
      'fieldset',
      { class: 'segmented', disabled: deleted },
      h('legend', { class: 'label' }, t('detail.visibility')),
      ...['private', 'link'].map((value) =>
        h(
          'label',
          { class: `segment${artifact.visibility === value ? ' is-active' : ''}` },
          h('input', {
            type: 'radio',
            name: 'visibility',
            value,
            checked: artifact.visibility === value,
            onchange: () => changeVisibility(value),
          }),
          value === 'private' ? t('visibility.private') : t('visibility.link'),
        ),
      ),
      h('p', { class: 'hint' }, t(artifact.visibility === 'link' ? 'detail.linkHint' : 'detail.privateHint')),
    );

    const changeVisibility = async (value) => {
      if (value === 'link') {
        const ok = await dialog({
          title: t('detail.widenTitle'),
          body: h('p', {}, t('detail.widenBody')),
          buttons: [
            { label: t('cancel'), value: false },
            { label: t('detail.widenConfirm'), value: true, kind: 'primary' },
          ],
        });
        if (!ok) {
          draw();
          return;
        }
      }
      await run(() => api(`/artifacts/${id}`, { method: 'PATCH', body: { visibility: value } }), t('saved'));
    };

    const shareInput = h('input', {
      class: 'input',
      type: 'email',
      id: 'share-email',
      placeholder: 'name@example.com',
      disabled: deleted,
      'aria-label': t('detail.shareAdd'),
    });
    const addShare = async () => {
      const emails = shareInput.value
        .split(/[\s,;]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const invalid = emails.filter((email) => !EMAIL_RE.test(email));
      if (emails.length === 0) return;
      if (invalid.length) {
        toast(t('detail.shareInvalid', { emails: invalid.join(', ') }), 'error');
        return;
      }
      shareInput.value = '';
      await run(() => api(`/artifacts/${id}/shares`, { method: 'POST', body: { add: emails } }), t('detail.shared'));
    };
    shareInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        addShare();
      }
    });
    const shares = h(
      'div',
      { class: 'section' },
      h('h3', { class: 'section-title' }, t('detail.shares')),
      h('p', { class: 'hint' }, t('detail.sharesHint')),
      h(
        'ul',
        { class: 'chips' },
        (artifact.shares ?? []).map((email) =>
          h(
            'li',
            { class: 'chip chip-person' },
            email,
            deleted
              ? null
              : h(
                  'button',
                  {
                    class: 'chip-remove',
                    type: 'button',
                    'aria-label': t('detail.shareRemove', { email }),
                    onclick: () =>
                      run(
                        () => api(`/artifacts/${id}/shares`, { method: 'POST', body: { remove: [email] } }),
                        t('saved'),
                      ),
                  },
                  icon('close'),
                ),
          ),
        ),
      ),
      deleted
        ? null
        : h(
            'div',
            { class: 'field-row' },
            shareInput,
            h('button', { class: 'button button-small', type: 'button', onclick: addShare }, t('detail.shareAdd')),
          ),
    );

    // Temporary links are loaded on their own: they are not part of the artifact.
    const linksBody = h('div', { class: 'links' }, h('p', { class: 'muted' }, t('loading')));
    const created = h('div', { class: 'link-created', hidden: true });
    const loadLinks = async () => {
      try {
        const { links } = await api(`/artifacts/${id}/links`);
        fill(linksBody, linkList(links));
      } catch (error) {
        fill(linksBody, null);
        showError(error);
      }
    };
    const linkList = (links) => {
      if (links.length === 0) return h('p', { class: 'muted' }, t('detail.linkNone'));
      return h(
        'ul',
        { class: 'link-list' },
        links.map((link) =>
          h(
            'li',
            { class: `link-item is-${link.status}` },
            h(
              'div',
              { class: 'link-main' },
              h('span', { class: 'link-label' }, link.label || t('detail.linkNoLabel')),
              h(
                'span',
                { class: 'muted link-meta' },
                [
                  link.version ? `v${link.version}` : t('detail.linkLatest'),
                  link.status === 'active'
                    ? t('detail.linkExpires', { time: formatUntil(link.expiresAt) })
                    : t(link.status === 'revoked' ? 'detail.linkRevoked' : 'detail.linkExpired'),
                  t('detail.linkUses', { count: link.uses }),
                ].join(' · '),
              ),
            ),
            link.status === 'active'
              ? h(
                  'button',
                  {
                    class: 'button button-small button-danger-quiet',
                    type: 'button',
                    onclick: async () => {
                      try {
                        await api(`/artifacts/${id}/links/${link.id}`, { method: 'DELETE' });
                        toast(t('detail.linkRevokedToast'));
                        await loadLinks();
                      } catch (error) {
                        showError(error);
                      }
                    },
                  },
                  t('detail.linkRevoke'),
                )
              : null,
          ),
        ),
      );
    };
    const expiry = h(
      'select',
      { class: 'select select-small', 'aria-label': t('detail.linkExpiry') },
      ['1h', '1d', '7d', '30d'].map((value) =>
        h('option', { value, selected: value === '7d' }, t(`detail.linkExpiry.${value}`)),
      ),
    );
    const linkVersion = h(
      'select',
      { class: 'select select-small', 'aria-label': t('detail.linkVersion') },
      h('option', { value: '' }, t('detail.linkLatest')),
      artifact.versions.map((v) => h('option', { value: String(v.number) }, `v${v.number}`)),
    );
    const label = h('input', {
      class: 'input',
      maxlength: 80,
      placeholder: t('detail.linkLabel'),
      'aria-label': t('detail.linkLabel'),
    });
    const createLink = async () => {
      try {
        const body = { expiresIn: expiry.value, label: label.value.trim() || undefined };
        if (linkVersion.value) body.version = Number(linkVersion.value);
        const result = await api(`/artifacts/${id}/links`, { method: 'POST', body });
        label.value = '';
        const field = h('input', { class: 'input mono', readonly: true, value: result.url });
        fill(
          created,
          h('p', { class: 'hint' }, t('detail.linkCreated')),
          h(
            'div',
            { class: 'field-row' },
            field,
            h(
              'button',
              { class: 'button button-small', type: 'button', onclick: () => copyText(result.url) },
              icon('copy'),
              t('copy'),
            ),
          ),
        );
        created.hidden = false;
        field.select();
        await loadLinks();
      } catch (error) {
        showError(error);
      }
    };
    const linksSection =
      deleted || !manage
        ? null
        : h(
            'div',
            { class: 'section' },
            h('h3', { class: 'section-title' }, t('detail.links')),
            h('p', { class: 'hint' }, t('detail.linksHint')),
            h(
              'div',
              { class: 'field-row link-form' },
              expiry,
              linkVersion,
              label,
              h(
                'button',
                { class: 'button button-small', type: 'button', onclick: createLink },
                t('detail.linkCreate'),
              ),
            ),
            created,
            linksBody,
          );
    if (linksSection) loadLinks();

    // Custom domains (when the instance has them), for people who manage a public artifact.
    const domainsBody = h('div', { class: 'domains' });
    const domainsSection =
      manage && !deleted && state.config.customDomains
        ? h('div', { class: 'section' }, h('h3', { class: 'section-title' }, t('domains.title')), domainsBody)
        : null;
    const drawDomains = (data) => {
      const input = h('input', { class: 'input', id: 'domain-input', placeholder: 'docs.example.com' });
      const add = async () => {
        try {
          await api(`/artifacts/${id}/domains`, { method: 'POST', body: { domain: input.value } });
          drawDomains(await api(`/artifacts/${id}/domains`));
        } catch (error) {
          showError(error);
        }
      };
      const act = (fn) => async () => {
        try {
          await fn();
          drawDomains(await api(`/artifacts/${id}/domains`));
        } catch (error) {
          showError(error);
        }
      };
      const record = (r) =>
        h(
          'div',
          { class: 'dns-record' },
          h('span', { class: 'chip chip-quiet' }, r.type),
          h('code', { class: 'mono' }, r.name),
          h('code', { class: 'mono dns-value' }, r.value),
          h(
            'button',
            { class: 'icon-button', type: 'button', 'aria-label': t('copy'), onclick: () => copyText(r.value) },
            icon('copy'),
          ),
        );
      fill(
        domainsBody,
        data.domains.map((domain) =>
          h(
            'div',
            { class: 'domain' },
            h(
              'div',
              { class: 'domain-head' },
              domain.status === 'active'
                ? h('a', { href: domain.url, target: '_blank', rel: 'noopener noreferrer' }, domain.domain)
                : h('strong', {}, domain.domain),
              h(
                'span',
                { class: `chip ${domain.status === 'active' ? 'chip-link' : 'chip-quiet'}` },
                t(`domains.status.${domain.status}`),
              ),
            ),
            domain.status === 'active'
              ? null
              : [
                  h('p', { class: 'hint' }, t('domains.records')),
                  record(domain.records.route),
                  record(domain.records.verify),
                  domain.lastError ? h('p', { class: 'hint thread-missing' }, domain.lastError) : null,
                ],
            h(
              'div',
              { class: 'link-actions' },
              domain.status === 'active'
                ? null
                : h(
                    'button',
                    {
                      class: 'button button-small',
                      type: 'button',
                      onclick: act(() => api(`/artifacts/${id}/domains/${domain.domain}/check`, { method: 'POST' })),
                    },
                    t('domains.check'),
                  ),
              h(
                'button',
                {
                  class: 'button button-small button-danger-quiet',
                  type: 'button',
                  onclick: act(() => api(`/artifacts/${id}/domains/${domain.domain}`, { method: 'DELETE' })),
                },
                t('domains.remove'),
              ),
            ),
          ),
        ),
        artifact.visibility === 'link'
          ? h(
              'div',
              { class: 'field-row' },
              input,
              h('button', { class: 'button button-small', type: 'button', onclick: add }, t('domains.add')),
            )
          : h('p', { class: 'hint' }, t('domains.needsPublic')),
      );
    };
    if (domainsSection) {
      api(`/artifacts/${id}/domains`)
        .then((data) => current() && drawDomains(data))
        .catch(() => fill(domainsBody, null));
    }

    // Views in the last 30 days, for people who manage the artifact.
    const viewsBody = h('div', { class: 'views' }, h('p', { class: 'muted' }, t('loading')));
    const viewsSection = manage
      ? h('div', { class: 'section' }, h('h3', { class: 'section-title' }, t('detail.views')), viewsBody)
      : null;
    if (viewsSection) {
      api(`/artifacts/${id}/views?days=30`)
        .then((stats) => {
          if (current()) fill(viewsBody, viewsSummary(stats));
        })
        .catch(() => fill(viewsBody, h('p', { class: 'muted' }, t('views.unavailable'))));
    }

    // The latest of the main line, or of a language line.
    const isLatest = (version) =>
      version.number === artifact.latestVersion ||
      (artifact.languages ?? []).some((entry) => entry.latestVersion === version.number);
    const languagesSection = artifact.languages?.length
      ? h(
          'div',
          { class: 'section' },
          h('h3', { class: 'section-title' }, t('detail.languages')),
          h(
            'ul',
            { class: 'views-list' },
            h(
              'li',
              {},
              h('span', { class: 'views-who' }, artifact.lang ?? t('viewer.mainLanguage')),
              h('span', { class: 'row-meta' }, `v${artifact.latestVersion}`),
              h('a', { class: 'button button-plain button-small', href: artifact.viewUrl }, t('detail.open')),
            ),
            artifact.languages.map((entry) =>
              h(
                'li',
                {},
                h(
                  'span',
                  { class: 'views-who' },
                  entry.lang,
                  entry.title ? h('span', { class: 'muted' }, entry.title) : null,
                ),
                h('span', { class: 'row-meta' }, `v${entry.latestVersion}`),
                h('a', { class: 'button button-plain button-small', href: entry.viewUrl }, t('detail.open')),
              ),
            ),
          ),
          manage ? h('p', { class: 'hint' }, t('detail.languagesHint')) : null,
        )
      : null;
    const versions = h(
      'div',
      { class: 'section' },
      h('h3', { class: 'section-title' }, t('detail.versions')),
      h(
        'ol',
        { class: 'versions' },
        artifact.versions.map((version) =>
          h(
            'li',
            { class: 'version' },
            h('span', { class: 'version-number' }, `v${version.number}`),
            h(
              'span',
              { class: 'version-meta' },
              h('time', { datetime: version.createdAt }, formatDateTime(version.createdAt)),
              ` · ${t('detail.files', { count: version.fileCount })} · ${formatBytes(version.totalBytes)}`,
              version.restoredFrom ? ` · ${t('detail.restoredFrom', { number: version.restoredFrom })}` : '',
              version.lang ? ` · ${version.lang}` : '',
            ),
            h(
              'span',
              { class: 'version-actions' },
              h(
                'button',
                {
                  class: 'icon-button',
                  type: 'button',
                  title: t('detail.copyVersion'),
                  'aria-label': t('detail.copyVersion'),
                  onclick: () => copyText(version.versionUrl),
                },
                icon('copy'),
              ),
              isLatest(version) || deleted || !manage
                ? h('span', { class: 'chip chip-quiet' }, isLatest(version) ? t('detail.latest') : '')
                : h(
                    'button',
                    {
                      class: 'button button-small button-plain',
                      type: 'button',
                      onclick: () =>
                        run(
                          () => api(`/artifacts/${id}/rollback`, { method: 'POST', body: { version: version.number } }),
                          t('detail.rolledBack'),
                        ),
                    },
                    t('detail.rollback'),
                  ),
            ),
          ),
        ),
      ),
    );

    // Where the artifact lives, and moving it between spaces.
    const personalLabel = artifact.isOwner
      ? t('detail.personalMine')
      : t('detail.personalOf', { name: artifact.owner?.name || artifact.owner?.email || '' });
    const moveSelect = h('select', { class: 'select select-small', 'aria-label': t('detail.move'), hidden: true });
    const canLeaveTeam = !artifact.team || artifact.isOwner || artifact.teamRole === 'admin';
    if (manage && !deleted) {
      api('/teams')
        .then(({ teams }) => {
          const targets = teams.filter((team) => team.canPublish);
          if (targets.length === 0 && !artifact.team) return;
          fill(
            moveSelect,
            canLeaveTeam ? h('option', { value: '', selected: !artifact.team }, personalLabel) : null,
            targets.map((team) =>
              h('option', { value: team.slug, selected: artifact.team?.slug === team.slug }, team.name),
            ),
          );
          moveSelect.hidden = false;
        })
        .catch(() => {});
    }
    moveSelect.addEventListener('change', async () => {
      const slug = moveSelect.value || null;
      if (slug) {
        const name = moveSelect.selectedOptions[0]?.textContent ?? slug;
        const ok = await dialog({
          title: t('detail.moveTitle', { name }),
          body: h('p', {}, t('detail.moveBody', { name })),
          buttons: [
            { label: t('cancel'), value: false },
            { label: t('detail.moveConfirm'), value: true, kind: 'primary' },
          ],
        });
        if (!ok) {
          draw();
          return;
        }
      }
      await run(() => api(`/artifacts/${id}/move`, { method: 'POST', body: { team: slug } }), t('detail.moved'));
    });
    const space = h(
      'div',
      { class: 'section' },
      h('h3', { class: 'section-title' }, t('detail.space')),
      h(
        'p',
        {},
        artifact.team
          ? routeLink(`/teams/${artifact.team.slug}`, {}, t('detail.inTeam', { name: artifact.team.name }))
          : personalLabel,
      ),
      manage ? moveSelect : null,
    );

    const danger = h(
      'div',
      { class: 'section section-danger' },
      deleted
        ? [
            h(
              'button',
              {
                class: 'button',
                type: 'button',
                onclick: () => run(() => api(`/artifacts/${id}/restore`, { method: 'POST' }), t('detail.restored')),
              },
              t('detail.restore'),
            ),
            artifact.canPurge
              ? h(
                  'button',
                  { class: 'button button-danger', type: 'button', onclick: () => purge() },
                  t('detail.purge'),
                )
              : null,
          ]
        : h(
            'button',
            { class: 'button button-danger-quiet', type: 'button', onclick: () => remove() },
            t('detail.delete'),
          ),
    );

    const remove = async () => {
      try {
        await api(`/artifacts/${id}`, { method: 'DELETE' });
        toast(t('detail.deleted'));
        onClose();
        onChange(null);
      } catch (error) {
        showError(error);
      }
    };
    const purge = async () => {
      const input = h('input', {
        class: 'input',
        id: 'purge-confirm',
        autocomplete: 'off',
        'aria-label': t('detail.purgeType', { id }),
      });
      const ok = await dialog({
        title: t('detail.purgeTitle'),
        body: [
          h('p', {}, t('detail.purgeBody')),
          h('label', { class: 'label', for: 'purge-confirm' }, t('detail.purgeType', { id })),
          input,
        ],
        buttons: [
          { label: t('cancel'), value: null },
          { label: t('detail.purge'), value: () => input.value.trim(), kind: 'danger' },
        ],
      });
      if (!ok) return;
      try {
        await api(`/artifacts/${id}/purge`, { method: 'POST', body: { confirm: ok } });
        toast(t('detail.purged'));
        onClose();
        onChange(null);
      } catch (error) {
        showError(error);
      }
    };

    fill(
      panel,
      h('div', { class: 'panel-head' }, h('label', { class: 'label', for: 'detail-title' }, t('detail.title')), close),
      h('div', { class: 'field-row' }, titleInput, saveTitle),
      about,
      deleted
        ? h(
            'p',
            { class: 'notice notice-warning' },
            t('detail.deletedNotice'),
            artifact.purgeAt ? ` ${t('detail.purgeAt', { date: formatDateTime(artifact.purgeAt) })}` : '',
          )
        : null,
      artifact.blocked ? h('p', { class: 'notice notice-error' }, t('detail.blockedNotice')) : null,
      deleted ? null : links,
      space,
      manage ? visibility : null,
      manage ? shares : null,
      linksSection,
      viewsSection,
      domainsSection,
      languagesSection,
      manage && !deleted
        ? h(
            'label',
            { class: 'check-row keep-row' },
            h('input', {
              type: 'checkbox',
              checked: artifact.keep,
              onchange: (event) =>
                run(
                  () => api(`/artifacts/${id}`, { method: 'PATCH', body: { keep: event.target.checked } }),
                  t('saved'),
                ),
            }),
            h('span', {}, h('strong', {}, t('detail.keep')), h('span', { class: 'hint' }, ` ${t('detail.keepHint')}`)),
          )
        : null,
      artifact.canSeeHistory ? versions : null,
      manage ? danger : null,
    );
  };
  draw();
}
