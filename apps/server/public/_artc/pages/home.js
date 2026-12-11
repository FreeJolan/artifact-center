import { fileType } from '../file-types.js';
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
import {
  firstWithPicked,
  normalizeTagList,
  refineOptions,
  shownTags,
  TOP_TAGS,
  tagsOfItems,
  tagTone,
  timeGroup,
} from '../tags.js';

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

const VIEWS = ['compact', 'comfortable', 'grid'];
const GROUPINGS = ['time', 'tag'];
const VIEW_KEY = 'artc.listView';
const GROUP_KEY = 'artc.listGroup';
/** Grid cards are at least this wide, this far apart (app.css: .list.view-grid). */
const CARD_MIN = 220;
const CARD_GAP = 14;
const ARTIFACT_ID_RE = /^[0-9a-hjkmnp-tv-z]{12}$/;

function loadChoice(key, allowed, fallback) {
  try {
    const value = localStorage.getItem(key);
    return allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function saveChoice(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Only this page keeps the choice then.
  }
}

/** A tag's colored dot: the same color for the same tag everywhere. */
/** A tag's color, from its name (the same everywhere). */
export function tagDot(tag) {
  return h('span', { class: `tag-dot tone-${tagTone(tag)}`, 'aria-hidden': 'true' });
}

/** The type of an artifact (HTML, PDF, MD…) in the color of its kind. `size`: 'text', '' or 'large'. */
function typeBadge(item, size = '') {
  const type = fileType(item);
  return h(
    'span',
    {
      class: `ftype t-${type.group}${size ? ` ftype-${size}` : ''}`,
      title: item.kind === 'site' ? t('kind.siteTitle') : type.name || type.label,
    },
    type.label,
  );
}

export function visibilityChip(item) {
  if (item.blocked) return h('span', { class: 'chip chip-danger' }, t('visibility.blocked'));
  if (item.visibility === 'link') return h('span', { class: 'chip chip-link' }, icon('globe'), t('visibility.link'));
  return h('span', { class: 'chip' }, icon('lock'), t('visibility.private'));
}

/** A row's tags, without the ones the list is filtered by. Clicking one shows only it. `limit`: the rest are "+N". */
function tagChips(tags, { hide = [], limit = Number.POSITIVE_INFINITY, onTag }) {
  const shown = shownTags(tags, hide);
  if (shown.length === 0) return null;
  const rest = shown.slice(limit);
  return h(
    'span',
    { class: 'row-tags' },
    shown.slice(0, limit).map((tag) =>
      h(
        'button',
        {
          class: 'tag-chip',
          type: 'button',
          title: t('tags.filterBy', { tag }),
          onclick: (event) => {
            event.stopPropagation();
            onTag(tag);
          },
        },
        tagDot(tag),
        h('span', { class: 'tag-name' }, tag),
      ),
    ),
    rest.length > 0 ? h('span', { class: 'tag-more', title: rest.join(', ') }, `+${rest.length}`) : null,
  );
}

/** A button that opens a menu under it. The menu closes on a choice, a click elsewhere, or Escape. */
function dropdown(trigger, build, { label, align = 'start' } = {}) {
  const wrapper = h('span', { class: 'dropdown' }, trigger);
  let menu = null;
  const close = () => {
    if (!menu) return;
    menu.remove();
    menu = null;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', outside);
    document.removeEventListener('keydown', onKey, true);
  };
  const outside = (event) => {
    if (!wrapper.contains(event.target)) close();
  };
  const onKey = (event) => {
    if (event.key !== 'Escape') return;
    // Escape closes the menu only, not what the page would do with it.
    event.preventDefault();
    event.stopPropagation();
    close();
    trigger.focus();
  };
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    if (menu) {
      close();
      return;
    }
    menu = h('div', { class: `menu menu-${align}`, role: 'menu', 'aria-label': label }, build(close));
    wrapper.append(menu);
    trigger.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', onKey, true);
    (menu.querySelector('input') ?? menu.querySelector('.menu-item'))?.focus();
  });
  return wrapper;
}

function menuItem({ label, count, dot, onClick, close }) {
  return h(
    'button',
    {
      class: 'menu-item',
      type: 'button',
      role: 'menuitem',
      onclick: () => {
        close?.();
        onClick();
      },
    },
    dot ? tagDot(dot) : null,
    h('span', { class: 'menu-text' }, label),
    count === undefined ? null : h('span', { class: 'menu-count' }, String(count)),
  );
}

/** Up and down arrows move between the items of a menu; up from the first goes back to `input`. */
function arrowKeys(options, input) {
  options.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...options.querySelectorAll('.menu-item')];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowUp' && index <= 0) input?.focus();
    else items[Math.min(items.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))]?.focus();
  });
}

/** Buttons of which one is on, such as the display modes. Options with an icon show only it, named in a tooltip. */
function segmented(options, value, onChange, label) {
  return h(
    'div',
    { class: 'seg', role: 'group', 'aria-label': label },
    options.map((option) =>
      h(
        'button',
        {
          class: `seg-button${option.value === value ? ' is-active' : ''}`,
          type: 'button',
          'aria-pressed': String(option.value === value),
          title: option.icon ? option.label : null,
          'aria-label': option.icon ? option.label : null,
          onclick: () => option.value !== value && onChange(option.value),
        },
        option.icon ? icon(option.icon) : option.label,
      ),
    ),
  );
}

function filterChip({ label, count, active = false, dot, onclick, extra = '' }) {
  return h(
    'button',
    {
      class: `filter-chip${active ? ' is-active' : ''}${extra ? ` ${extra}` : ''}`,
      type: 'button',
      'aria-pressed': String(active),
      onclick,
    },
    dot ? tagDot(dot) : null,
    h('span', { class: 'chip-name' }, label),
    count === undefined ? null : h('span', { class: 'chip-count' }, String(count)),
  );
}

/**
 * One artifact in the list. `view`: compact (one line), comfortable (title, description and tags) or grid (a card).
 * `hide`: tags not repeated in the row. With `pick`, a checkbox over the type badge selects it for bulk changes.
 */
function artifactRow(item, { view, hide, owner, selected, pick, onSelect, onTag }) {
  const box = pick
    ? h('input', {
        type: 'checkbox',
        class: 'pick-box',
        checked: pick.checked,
        'aria-label': t('pick.select', { title: item.title }),
        onclick: (event) => {
          event.stopPropagation();
          pick.onChange(event.currentTarget.checked, event.shiftKey);
        },
      })
    : null;
  const title = h(
    'button',
    {
      class: 'row-title',
      type: 'button',
      onclick: (event) => {
        event.stopPropagation();
        onSelect();
      },
    },
    item.title,
  );
  const time = h(
    'time',
    { class: 'row-meta row-time', datetime: item.updatedAt, title: formatDateTime(item.updatedAt) },
    formatTime(item.updatedAt),
  );
  const by =
    owner && item.owner
      ? h('span', { class: 'row-sub' }, t('list.by', { name: item.owner.name || item.owner.email }))
      : null;
  const likes =
    item.likes > 0
      ? h(
          'span',
          { class: 'row-meta row-likes', title: t('likes.count', { count: item.likes }) },
          icon('like'),
          String(item.likes),
        )
      : null;
  // Private is the usual case: compact rows and cards only point out the others.
  const notPrivate = item.blocked || item.visibility !== 'private' ? visibilityChip(item) : null;
  const row = h('div', {
    class: `row${selected ? ' is-selected' : ''}${pick?.checked ? ' is-picked' : ''}`,
    role: 'listitem',
    dataset: { id: item.id },
    onclick: (event) => {
      if (event.target instanceof Element && event.target.closest('.pick-box, .card-pick, .tag-chip, a')) return;
      onSelect();
    },
  });
  if (view === 'grid') {
    const type = fileType(item);
    return fill(
      row,
      h(
        'div',
        { class: 'card-thumb' },
        typeBadge(item, 'large'),
        type.name && type.name !== item.title ? h('span', { class: 'card-file' }, type.name) : null,
      ),
      box ? h('span', { class: 'card-pick' }, box) : null,
      h(
        'div',
        { class: 'card-body' },
        title,
        by,
        h('div', { class: 'card-meta' }, tagChips(item.tags, { hide, limit: 2, onTag }), notPrivate, likes, time),
      ),
    );
  }
  const lead = h('span', { class: 'pick' }, typeBadge(item, view === 'compact' ? 'text' : ''), box);
  if (view === 'compact') {
    return fill(
      row,
      lead,
      title,
      tagChips(item.tags, { hide, limit: 2, onTag }) ?? h('span', { class: 'row-tags' }),
      notPrivate,
      time,
    );
  }
  return fill(
    row,
    lead,
    h(
      'span',
      { class: 'row-main' },
      title,
      item.description ? h('span', { class: 'row-sub row-desc' }, item.description) : null,
      by,
      tagChips(item.tags, { hide, onTag }),
    ),
    h('span', { class: 'row-badges' }, likes, visibilityChip(item)),
    h('span', { class: 'row-meta' }, `v${item.latestVersion}`),
    time,
  );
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
  // The tag filter in the address: the first tag was picked in the tag bar, the others in its second row.
  const urlTags = normalizeTagList(params.getAll('tag'));
  const untagged = urlTags.length === 0 && params.get('untagged') === '1';
  // People who manage this list's artifacts select them to change their tags, and rename or remove tags.
  const tidy = Boolean(manager) && scope !== 'shared' && !showDeleted;
  const model = {
    items: [],
    nextCursor: null,
    /** In the grouped view: the tags with their latest artifacts (GET /tags?per=). */
    groups: null,
    /** The tags of the whole list, and those among the artifacts with the tags filtered by. */
    tagBar: null,
    refine: null,
    view: loadChoice(VIEW_KEY, VIEWS, 'comfortable'),
    grouping: loadChoice(GROUP_KEY, GROUPINGS, 'time'),
    /** Selected artifacts, and the row clicked last (Shift-click selects from there). */
    picked: new Set(),
    lastPick: null,
    /** The rows as drawn, in order: an artifact with several tags has a row in each of its groups. */
    slots: [],
  };

  const list = h('div', { class: 'list', role: 'list' });
  const panel = h('aside', { class: 'panel', 'aria-label': t('detail.label'), hidden: true });
  const search = h('input', {
    class: 'input search-input',
    type: 'search',
    id: 'artifact-search',
    placeholder: t('list.search'),
    'aria-label': t('list.search'),
  });
  const tagBar = h('div', { class: 'tag-bar', role: 'group', 'aria-label': t('tags.bar') });
  const refineRow = h('div', { class: 'tag-bar tag-refine', role: 'group', hidden: true });
  const tools = h('div', { class: 'list-tools' });
  const filtersBox = h('div', { class: 'filters' }, h('div', { class: 'filters-main' }, tagBar, tools), refineRow);
  const selBar = h('div', { class: 'sel-bar', role: 'toolbar', 'aria-label': t('pick.label'), hidden: true });
  const more = h('button', { class: 'button button-plain list-more', type: 'button', hidden: true }, t('list.more'));
  const leave = new AbortController();
  window.addEventListener('artc:leave', () => leave.abort(), { once: true });

  /** Tags from the address and `#tag` words in the search box, and the other words. */
  const filters = () => {
    const words = search.value.trim().split(/\s+/).filter(Boolean);
    const hashTags = words.filter((word) => word.startsWith('#') && word.length > 1);
    return {
      tags: normalizeTagList([...urlTags, ...hashTags]),
      q: words.filter((word) => !word.startsWith('#')).join(' '),
    };
  };
  /** This list's address with another tag filter. The deleted tab and the open artifact stay. */
  const listUrl = ({ tags = [], none = false } = {}) => {
    const next = new URLSearchParams();
    if (showDeleted) next.set('deleted', '1');
    for (const tag of tags) next.append('tag', tag);
    if (none) next.set('untagged', '1');
    const query = next.toString();
    return `${basePath}${query ? `?${query}` : ''}${location.hash}`;
  };
  const go = (options) => navigate(listUrl(options));
  /** A tag clicked in a row: show only it (or everything, when it is what the list shows). */
  const onTag = (tag) => go({ tags: urlTags.length === 1 && urlTags[0] === tag ? [] : [tag] });
  const scopeQuery = () => {
    const query = new URLSearchParams(
      scope === 'shared' ? { scope: 'shared' } : scope === 'team' ? { team: teamSlug } : { scope: 'mine' },
    );
    if (showDeleted) query.set('deleted', '1');
    return query;
  };
  /** Grouped by tag: when chosen, the list has tags, and it is not filtered by tag. */
  const grouped = () =>
    model.grouping === 'tag' && !untagged && filters().tags.length === 0 && (model.tagBar?.tags.length ?? 0) > 0;
  /** How many artifacts each group shows: a few rows, or one row of cards. */
  const perGroup = () =>
    model.view === 'compact'
      ? 5
      : model.view === 'grid'
        ? Math.max(1, Math.floor((list.clientWidth + CARD_GAP) / (CARD_MIN + CARD_GAP)))
        : 3;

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
        filtersBox,
        selBar,
        list,
        more,
      ),
      panel,
    ),
  );

  // ---------- Loading ----------

  let loads = 0;
  /** Loads the list (a page of it, or the groups), dropping answers to searches typed over since. */
  const load = async (cursor) => {
    const run = cursor ? loads : ++loads;
    const { tags, q } = filters();
    const query = scopeQuery();
    if (q) query.set('q', q);
    if (grouped()) {
      query.set('per', String(perGroup()));
      const result = await api(`/tags?${query}`);
      if (run !== loads) return;
      Object.assign(model, { groups: result, items: [], nextCursor: null });
    } else {
      for (const tag of tags) query.append('tag', tag);
      if (untagged) query.set('untagged', '1');
      if (cursor) query.set('cursor', cursor);
      const result = await api(`/artifacts?${query}`);
      if (run !== loads) return;
      model.groups = null;
      model.items = cursor ? [...model.items, ...result.artifacts] : result.artifacts;
      model.nextCursor = result.nextCursor;
    }
    more.hidden = !model.nextCursor;
    draw();
  };

  /** The tag bar: the list's tags, and with a tag filter the tags among the artifacts that have it. */
  const loadTags = async () => {
    const within = scopeQuery();
    for (const tag of urlTags) within.append('tag', tag);
    const [all, refine] = await Promise.all([
      api(`/tags?${scopeQuery()}`),
      urlTags.length > 0 ? api(`/tags?${within}`) : null,
    ]);
    model.tagBar = all;
    model.refine = refine;
    drawFilters();
  };

  // ---------- The tag bar and the toolbar ----------

  const drawFilters = () => {
    const inUse = model.tagBar?.tags ?? [];
    const top = urlTags[0] ?? null;
    const tagChip = (entry) => {
      const active = entry.tag === top;
      const chip = filterChip({
        label: entry.tag,
        dot: entry.tag,
        count: entry.count,
        active,
        onclick: () => go(active ? {} : { tags: [entry.tag] }),
      });
      if (!active || !tidy || !inUse.some((other) => other.tag === entry.tag)) return chip;
      // The tag the list shows: rename it, or remove it, everywhere.
      const caret = h(
        'button',
        {
          class: 'filter-chip is-active chip-caret',
          type: 'button',
          title: t('tags.manage', { tag: entry.tag }),
          'aria-label': t('tags.manage', { tag: entry.tag }),
        },
        icon('chevron'),
      );
      return h(
        'span',
        { class: 'chip-split' },
        chip,
        dropdown(
          caret,
          (close) => [
            menuItem({ label: t('tags.rename'), onClick: () => renameTagDialog(entry.tag), close }),
            menuItem({ label: t('tags.remove'), onClick: () => removeTagDialog(entry.tag), close }),
          ],
          { label: t('tags.manage', { tag: entry.tag }) },
        ),
      );
    };
    if (inUse.length === 0 && !top && !untagged) {
      fill(tagBar);
    } else {
      const { shown, rest } = firstWithPicked(inUse, TOP_TAGS, top ? [top] : []);
      // A tag in the address that no artifact here has: still shown, so it can be cleared.
      if (top && !inUse.some((entry) => entry.tag === top)) shown.push({ tag: top, count: 0 });
      const untaggedCount = model.tagBar?.untagged.count ?? 0;
      fill(
        tagBar,
        filterChip({
          label: t('tags.all'),
          count: model.tagBar?.total ?? 0,
          active: !top && !untagged,
          onclick: () => go({}),
        }),
        shown.map(tagChip),
        rest.length > 0
          ? dropdown(
              h(
                'button',
                { class: 'filter-chip', type: 'button' },
                h('span', { class: 'chip-name' }, t('tags.more')),
                h('span', { class: 'chip-count' }, String(rest.length)),
                icon('chevron'),
              ),
              (close) =>
                rest.map((entry) =>
                  menuItem({
                    label: entry.tag,
                    dot: entry.tag,
                    count: entry.count,
                    onClick: () => go({ tags: [entry.tag] }),
                    close,
                  }),
                ),
              { label: t('tags.more') },
            )
          : null,
        // Untagged: when the list has both tagged and untagged artifacts.
        (untaggedCount > 0 && inUse.length > 0) || untagged
          ? filterChip({
              label: t('tags.untagged'),
              count: untaggedCount,
              active: untagged,
              extra: 'is-untagged',
              onclick: () => go(untagged ? {} : { none: true }),
            })
          : null,
      );
    }

    // The second row: within the tag picked, the other tags of those artifacts, with how many have each.
    const picked = urlTags.slice(1);
    const options = top && model.refine ? refineOptions(model.refine, urlTags) : [];
    if (untagged && tidy && (model.tagBar?.untagged.count ?? 0) > 0) {
      refineRow.hidden = false;
      fill(refineRow, h('button', { class: 'filter-chip', type: 'button', onclick: copyTidyRequest }, t('tags.tidy')));
    } else if (top && (options.length > 0 || picked.length > 0)) {
      refineRow.hidden = false;
      const toggle = (tag) =>
        go({ tags: picked.includes(tag) ? urlTags.filter((other) => other !== tag) : [...urlTags, tag] });
      const { shown, rest } = firstWithPicked(options, TOP_TAGS, picked);
      fill(
        refineRow,
        filterChip({
          label: t('tags.allIn', { tag: top }),
          count: inUse.find((entry) => entry.tag === top)?.count,
          active: picked.length === 0,
          onclick: () => go({ tags: [top] }),
        }),
        shown.map((entry) =>
          filterChip({
            label: entry.tag,
            dot: entry.tag,
            count: entry.count,
            active: picked.includes(entry.tag),
            onclick: () => toggle(entry.tag),
          }),
        ),
        rest.length > 0
          ? dropdown(
              h(
                'button',
                { class: 'filter-chip', type: 'button' },
                h('span', { class: 'chip-name' }, t('tags.more')),
                h('span', { class: 'chip-count' }, String(rest.length)),
                icon('chevron'),
              ),
              (close) =>
                rest.map((entry) =>
                  menuItem({
                    label: entry.tag,
                    dot: entry.tag,
                    count: entry.count,
                    onClick: () => toggle(entry.tag),
                    close,
                  }),
                ),
              { label: t('tags.more') },
            )
          : null,
      );
    } else {
      refineRow.hidden = true;
    }

    fill(
      tools,
      (model.tagBar?.tags.length ?? 0) > 0
        ? segmented(
            [
              { value: 'time', label: t('list.byTime') },
              { value: 'tag', label: t('list.byTag') },
            ],
            model.grouping,
            (value) => {
              model.grouping = value;
              saveChoice(GROUP_KEY, value);
              drawFilters();
              load().catch(showError);
            },
            t('list.grouping'),
          )
        : null,
      segmented(
        [
          { value: 'compact', icon: 'lines', label: t('list.viewCompact') },
          { value: 'comfortable', icon: 'rows', label: t('list.viewComfortable') },
          { value: 'grid', icon: 'grid', label: t('list.viewGrid') },
        ],
        model.view,
        (value) => {
          model.view = value;
          saveChoice(VIEW_KEY, value);
          drawFilters();
          // Groups show as many artifacts as fit the view.
          if (grouped()) load().catch(showError);
          else draw();
        },
        t('list.view'),
      ),
    );
  };

  const copyTidyRequest = async () => {
    const text = t('tags.tidyRequest');
    try {
      await navigator.clipboard.writeText(text);
      toast(t('tags.tidyCopied'));
    } catch {
      await copyText(text);
    }
  };

  // ---------- The list ----------

  const draw = () => {
    list.className = `list view-${model.view}`;
    clear(list);
    const { tags, q } = filters();
    const selected = location.hash.slice(1);
    const slots = [];
    const place = (item, key, hide) => {
      slots.push({ key, item });
      list.append(
        artifactRow(item, {
          view: model.view,
          hide,
          owner: scope !== 'mine',
          selected: item.id === selected,
          pick: tidy
            ? { checked: model.picked.has(item.id), onChange: (on, shift) => pickRow(key, item.id, on, shift) }
            : null,
          onSelect: () => select(item.id),
          onTag,
        }),
      );
    };
    const empty = () =>
      list.append(
        tags.length > 0 || q || untagged
          ? h('p', { class: 'muted list-empty' }, t('list.noMatch'))
          : emptyState(scope, showDeleted, team),
      );
    if (model.groups) {
      const groupHead = ({ tag, label, count, latestAt, shown, open }) =>
        h(
          'div',
          { class: 'group-label tag-group', role: 'presentation' },
          h(
            'button',
            { class: 'group-name', type: 'button', title: tag ? t('tags.filterBy', { tag }) : null, onclick: open },
            tag ? tagDot(tag) : null,
            label,
          ),
          h(
            'span',
            { class: 'group-meta' },
            t('tags.groupCount', { n: count }),
            latestAt ? ` · ${t('tags.groupUpdated', { time: formatTime(latestAt) })}` : '',
          ),
          count > shown
            ? h(
                'button',
                { class: 'group-all', type: 'button', onclick: open },
                t('tags.groupAll', { n: count }),
                icon('right'),
              )
            : null,
        );
      for (const group of model.groups.tags) {
        if (!group.artifacts?.length) continue;
        list.append(
          groupHead({
            ...group,
            label: group.tag,
            shown: group.artifacts.length,
            open: () => go({ tags: [group.tag] }),
          }),
        );
        for (const item of group.artifacts) place(item, `${group.tag}|${item.id}`, [group.tag]);
      }
      const none = model.groups.untagged;
      if (none.artifacts?.length) {
        list.append(
          groupHead({
            ...none,
            label: t('tags.untagged'),
            shown: none.artifacts.length,
            open: () => go({ none: true }),
          }),
        );
        // No tag has this character, so the keys never clash.
        for (const item of none.artifacts) place(item, `\u0000|${item.id}`, []);
      }
      if (slots.length === 0) empty();
    } else if (model.items.length === 0) {
      empty();
    } else {
      const labels = {
        today: t('list.today'),
        yesterday: t('list.yesterday'),
        week: t('list.lastWeek'),
        month: t('list.lastMonth'),
        older: t('list.earlier'),
      };
      const now = new Date();
      let current = null;
      for (const item of model.items) {
        const group = timeGroup(item.updatedAt, now);
        if (group !== current) {
          current = group;
          list.append(h('div', { class: 'group-label', role: 'presentation' }, labels[group]));
        }
        place(item, `|${item.id}`, tags);
      }
    }
    model.slots = slots;
    // Selected artifacts that left the list (another filter, a tag added in the untagged view) are no longer selected.
    for (const id of [...model.picked]) if (!slots.some((slot) => slot.item.id === id)) model.picked.delete(id);
    drawPicking();
  };

  /** Whether an artifact still belongs in the list as filtered. */
  const matches = (item) => {
    const { tags } = filters();
    if (untagged) return item.tags.length === 0;
    return tags.every((tag) => item.tags.includes(tag));
  };

  /** After artifacts changed: the tag bar and the groups are loaded again, the rows are redrawn. */
  const refresh = () => {
    loadTags().catch(() => {});
    if (grouped()) load().catch(showError);
    else draw();
  };

  // Applies a change made in the detail panel to the loaded rows, keeping pages loaded with "Show more".
  const applyChange = (id, next) => {
    const index = model.items.findIndex((item) => item.id === id);
    // The row stays when the artifact still belongs to this list (deleted or not, in this space, with the tags).
    const inSpace = scope === 'mine' ? !next?.team : scope === 'team' ? next?.team?.slug === teamSlug : true;
    const belongs = next && Boolean(next.deletedAt) === showDeleted && inSpace && matches(next);
    if (index !== -1 && !belongs) model.items.splice(index, 1);
    else if (index !== -1) model.items[index] = { ...model.items[index], ...next };
    else if (belongs) model.items.unshift(next);
    model.items.sort((a, b) =>
      a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1,
    );
    refresh();
  };

  // ---------- Selecting artifacts and changing their tags ----------

  const setPick = (id, on) => {
    if (on) model.picked.add(id);
    else model.picked.delete(id);
    for (const node of list.querySelectorAll(`.row[data-id="${id}"]`)) {
      node.classList.toggle('is-picked', on);
      const box = node.querySelector('.pick-box');
      if (box) box.checked = on;
    }
  };

  /** A checkbox clicked: with Shift, every row from the one clicked last to this one changes the same way. */
  const pickRow = (key, id, on, shift) => {
    const from = shift && model.lastPick ? model.slots.findIndex((slot) => slot.key === model.lastPick) : -1;
    const to = model.slots.findIndex((slot) => slot.key === key);
    if (from >= 0 && to >= 0) {
      for (const slot of model.slots.slice(Math.min(from, to), Math.max(from, to) + 1)) setPick(slot.item.id, on);
    }
    setPick(id, on);
    model.lastPick = key;
    drawPicking();
  };

  const clearPicks = () => {
    for (const id of [...model.picked]) setPick(id, false);
    model.lastPick = null;
    drawPicking();
  };

  const pickedItems = () => {
    const byId = new Map(model.slots.map((slot) => [slot.item.id, slot.item]));
    return [...model.picked].map((id) => byId.get(id)).filter(Boolean);
  };

  /** With artifacts selected, the filters give way to "N selected · Add tag · Remove tag · Cancel". */
  const drawPicking = () => {
    const on = model.picked.size > 0;
    list.classList.toggle('is-picking', on);
    filtersBox.hidden = on;
    selBar.hidden = !on;
    if (!on) return;
    const ids = [...new Set(model.slots.map((slot) => slot.item.id))];
    const all = ids.every((id) => model.picked.has(id));
    const selectAll = h('input', {
      type: 'checkbox',
      class: 'sel-all',
      checked: all,
      title: all ? t('pick.none') : t('pick.all'),
      'aria-label': all ? t('pick.none') : t('pick.all'),
      onclick: () => {
        if (all) clearPicks();
        else {
          for (const id of ids) setPick(id, true);
          drawPicking();
        }
      },
    });
    selectAll.indeterminate = !all;
    const items = pickedItems();
    const removable = tagsOfItems(items);
    fill(
      selBar,
      selectAll,
      h('span', { class: 'sel-count' }, t('pick.count', { n: model.picked.size })),
      addTagMenu(items),
      removable.length > 0
        ? dropdown(
            h('button', { class: 'button button-small', type: 'button' }, t('pick.removeTag'), icon('chevron')),
            (close) =>
              removable.map((entry) =>
                menuItem({
                  label: entry.tag,
                  dot: entry.tag,
                  count: entry.count,
                  onClick: () => bulk({ remove: [entry.tag] }),
                  close,
                }),
              ),
            { label: t('pick.removeTag') },
          )
        : null,
      h('span', { class: 'sel-grow' }),
      h('button', { class: 'button button-small button-plain', type: 'button', onclick: clearPicks }, t('cancel')),
    );
  };

  /** "Add tag": type to find a tag in use, or a new one; Enter adds what was typed. */
  const addTagMenu = (items) =>
    dropdown(
      h(
        'button',
        { class: 'button button-small button-primary', type: 'button' },
        icon('plus'),
        t('pick.addTag'),
        icon('chevron'),
      ),
      (close) => {
        const inUse = (model.tagBar?.tags ?? []).map((entry) => entry.tag);
        // Tags every selected artifact has already are not offered.
        const known = inUse.filter((tag) => !items.every((item) => item.tags.includes(tag)));
        const input = h('input', {
          class: 'input',
          type: 'text',
          maxlength: 32,
          autocomplete: 'off',
          placeholder: t('pick.find'),
          'aria-label': t('pick.addTag'),
        });
        const options = h('div', { class: 'menu-options' });
        const apply = (tag) => {
          close();
          bulk({ add: [tag] });
        };
        const typed = () => input.value.trim().replace(/^#/, '').toLowerCase();
        const drawOptions = () => {
          const text = typed();
          const found = known.filter((tag) => !text || tag.includes(text)).slice(0, 12);
          fill(
            options,
            text && !inUse.includes(text)
              ? menuItem({ label: t('pick.newTag', { tag: text }), onClick: () => apply(text) })
              : null,
            found.map((tag) => menuItem({ label: tag, dot: tag, onClick: () => apply(tag) })),
            !text && found.length === 0 ? h('p', { class: 'menu-hint' }, t('pick.typeTag')) : null,
          );
        };
        input.addEventListener('input', drawOptions);
        input.addEventListener('keydown', (event) => {
          if (event.isComposing) return;
          if (event.key === 'Enter' && typed()) {
            event.preventDefault();
            apply(typed());
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            options.querySelector('.menu-item')?.focus();
          }
        });
        arrowKeys(options, input);
        drawOptions();
        return [h('div', { class: 'menu-search' }, input), options];
      },
      { label: t('pick.addTag') },
    );

  /** Adds or removes a tag on the selected artifacts. The toast offers to undo what actually changed. */
  const bulk = async ({ add = [], remove = [] }, ids = [...model.picked], undo = true) => {
    let result;
    try {
      result = await api('/artifacts/tags', { method: 'POST', body: { ids, add, remove } });
    } catch (error) {
      showError(error);
      return;
    }
    const byId = new Map(result.updated.map((entry) => [entry.id, entry.tags]));
    const retag = (item) => (byId.has(item.id) ? { ...item, tags: byId.get(item.id) } : item);
    model.items = model.items.map(retag).filter(matches);
    if (model.groups) {
      for (const group of [...model.groups.tags, model.groups.untagged]) group.artifacts = group.artifacts?.map(retag);
    }
    const changed = result.updated.filter((entry) => entry.changed).map((entry) => entry.id);
    // The detail panel shows the tags too; load it again so that saving it does not undo this.
    if (panel.dataset.artifact && changed.includes(panel.dataset.artifact)) select(panel.dataset.artifact);
    refresh();
    if (result.failed.length > 0) {
      toast(t('pick.failed', { n: result.failed.length, reason: result.failed[0].message }), 'error');
      return;
    }
    const tag = add[0] ?? remove[0];
    toast(
      add.length > 0 ? t('pick.added', { tag, n: changed.length }) : t('pick.removed', { tag, n: changed.length }),
      'info',
      undo && changed.length > 0
        ? {
            label: t('pick.undo'),
            onClick: () => bulk(add.length > 0 ? { remove: add } : { add: remove }, changed, false),
          }
        : null,
    );
  };

  // ---------- Renaming and removing a tag everywhere ----------

  /** "3 in your personal space, 2 in “Design”": the spaces a change of a tag touches. */
  const spacesText = (spaces) =>
    spaces
      .map((space) =>
        space.team
          ? t('tags.inTeam', { n: space.count, name: space.team.name })
          : t('tags.inPersonal', { n: space.count }),
      )
      .join(t('tags.separator'));
  const impactOf = async (tag) => {
    const preview = await api('/tags/remove', { method: 'POST', body: { tag, dryRun: true } });
    return t('tags.impact', { n: preview.removed, spaces: spacesText(preview.spaces) });
  };

  const renameTagDialog = async (tag) => {
    let impact;
    try {
      impact = await impactOf(tag);
    } catch (error) {
      showError(error);
      return;
    }
    const input = h('input', {
      class: 'input',
      id: 'rename-tag',
      value: tag,
      maxlength: 32,
      autocomplete: 'off',
      list: 'rename-tag-options',
    });
    const note = h('p', { class: 'hint' }, impact);
    let submit = null;
    let timer = 0;
    let checks = 0;
    const next = () => input.value.trim().replace(/^#/, '').toLowerCase();
    // Renaming to a tag in use merges the two: the button and the note say so.
    const check = () => {
      if (!submit) return;
      clearTimeout(timer);
      const run = ++checks;
      submit.disabled = !next() || next() === tag;
      submit.textContent = t('tags.renameButton');
      fill(note, impact);
      if (submit.disabled) return;
      timer = setTimeout(async () => {
        try {
          const preview = await api('/tags/rename', { method: 'POST', body: { from: tag, to: next(), dryRun: true } });
          if (run !== checks) return;
          submit.textContent = preview.merge ? t('tags.mergeButton') : t('tags.renameButton');
          fill(note, preview.merge ? `${t('tags.mergeNote', { tag: preview.to })} ` : '', impact);
        } catch (error) {
          if (run !== checks) return;
          submit.disabled = true;
          fill(note, error instanceof ApiError ? error.message : t('error.generic'));
        }
      }, 250);
    };
    input.addEventListener('input', check);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing && submit && !submit.disabled) submit.click();
    });
    const known = (model.tagBar?.tags ?? []).map((entry) => entry.tag).filter((other) => other !== tag);
    const to = await dialog({
      title: t('tags.renameTitle', { tag }),
      body: [
        h('label', { class: 'label', for: 'rename-tag' }, t('tags.newName')),
        input,
        h(
          'datalist',
          { id: 'rename-tag-options' },
          known.map((other) => h('option', { value: other })),
        ),
        note,
      ],
      buttons: [
        { label: t('cancel'), value: null },
        { label: t('tags.renameButton'), value: () => next(), kind: 'primary', disabled: true },
      ],
      onOpen: (_box, footer) => {
        submit = footer.querySelector('.button-primary');
      },
    });
    clearTimeout(timer);
    if (!to) return;
    try {
      const result = await api('/tags/rename', { method: 'POST', body: { from: tag, to } });
      toast(t('tags.renamed', { n: result.renamed }));
      go({ tags: [result.to, ...urlTags.slice(1).filter((other) => other !== result.to)] });
    } catch (error) {
      showError(error);
    }
  };

  const removeTagDialog = async (tag) => {
    let impact;
    try {
      impact = await impactOf(tag);
    } catch (error) {
      showError(error);
      return;
    }
    const ok = await dialog({
      title: t('tags.removeTitle', { tag }),
      body: h('p', {}, impact),
      buttons: [
        { label: t('cancel'), value: false },
        { label: t('tags.removeButton'), value: true, kind: 'danger' },
      ],
    });
    if (!ok) return;
    try {
      const result = await api('/tags/remove', { method: 'POST', body: { tag } });
      toast(t('tags.removed', { n: result.removed }));
      go({});
    } catch (error) {
      showError(error);
    }
  };

  // ---------- The detail panel ----------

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

  // Back and forward between /#<id> entries change only the fragment.
  window.addEventListener(
    'hashchange',
    () => {
      const id = location.hash.slice(1);
      if (ARTIFACT_ID_RE.test(id)) select(id);
      else if (!id) closePanel();
    },
    { signal: leave.signal },
  );
  // Escape lets go of the selection (menus and dialogs handle their own Escape first).
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || model.picked.size === 0) return;
      if (document.querySelector('.overlay')) return;
      if (event.target instanceof Element && event.target.closest('textarea, select, input:not([type="checkbox"])'))
        return;
      clearPicks();
    },
    { signal: leave.signal },
  );

  let searchTimer = 0;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => load().catch(showError), 250);
  });
  more.addEventListener('click', () => load(model.nextCursor).catch(showError));
  try {
    await loadTags();
    await load();
  } catch (error) {
    showError(error);
  }
  const initial = location.hash.slice(1);
  if (ARTIFACT_ID_RE.test(initial)) select(initial);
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
      routeLink(
        `${tagBase(artifact)}?tag=${encodeURIComponent(tag)}`,
        { class: 'tag-chip', title: t('tags.filterBy', { tag }) },
        tagDot(tag),
        h('span', { class: 'tag-name' }, tag),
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
