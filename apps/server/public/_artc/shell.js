// The web app shell: session state, the header and the router. Pages import from here; app.js starts it.
import { applyLanguage, locale, setLanguage, t } from './i18n.js';
import { api, avatar, clear, h, icon, NAVIGATE, navigate, routeLink, showError } from './lib.js';

export const state = { me: null, config: null };

const THEMES = ['system', 'light', 'dark'];

export function storedTheme() {
  try {
    const value = localStorage.getItem('artc.theme');
    return THEMES.includes(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(theme = storedTheme()) {
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
}

export function setTheme(theme) {
  try {
    localStorage.setItem('artc.theme', theme);
  } catch {
    // The preference only lasts for this page then.
  }
  applyTheme(theme);
}

export async function refreshMe() {
  state.me = await api('/me');
  return state.me;
}

export function signInUrl(next = location.pathname + location.search + location.hash) {
  return `/login?next=${encodeURIComponent(next)}`;
}

export async function signOut() {
  try {
    await api('/sign-out', { method: 'POST', body: {}, base: '/api/auth' });
  } catch (error) {
    showError(error);
    return;
  }
  location.href = '/';
}

function accountMenu(user) {
  const menu = h('div', { class: 'menu', role: 'menu', hidden: true });
  const button = h(
    'button',
    {
      class: 'account-button',
      type: 'button',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      'aria-label': t('account.menu'),
    },
    avatar(user, 'sm'),
    h('span', { class: 'account-name' }, user.name || user.email),
  );
  const close = () => {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', outside);
  };
  const outside = (event) => {
    if (!wrapper.contains(event.target)) close();
  };
  button.addEventListener('click', () => {
    const opening = menu.hidden;
    menu.hidden = !opening;
    button.setAttribute('aria-expanded', String(opening));
    if (opening) document.addEventListener('mousedown', outside);
  });
  const item = (label, action) =>
    h(
      'button',
      {
        class: 'menu-item',
        type: 'button',
        role: 'menuitem',
        onclick: () => {
          close();
          action();
        },
      },
      label,
    );
  append(menu, [
    h(
      'div',
      { class: 'menu-header' },
      h('div', { class: 'menu-name' }, user.name),
      h('div', { class: 'menu-email' }, user.email),
    ),
    item(t('nav.settings'), () => navigate('/settings')),
    user.role === 'admin' ? item(t('nav.admin'), () => navigate('/admin')) : null,
    item(t('nav.privacy'), () => location.assign('/privacy')),
    item(t('nav.signOut'), signOut),
  ]);
  const wrapper = h('div', { class: 'account' }, button, menu);
  return wrapper;
}

function append(parent, children) {
  for (const child of children) if (child) parent.append(child);
}

export function header(active) {
  const user = state.me?.user;
  const nav = user
    ? h(
        'nav',
        { class: 'nav', 'aria-label': t('nav.label') },
        routeLink('/', { class: `nav-link${active === 'home' ? ' is-active' : ''}` }, t('nav.mine')),
        routeLink('/shared', { class: `nav-link${active === 'shared' ? ' is-active' : ''}` }, t('nav.shared')),
        routeLink('/teams', { class: `nav-link${active === 'teams' ? ' is-active' : ''}` }, t('nav.teams')),
      )
    : null;
  return h(
    'header',
    { class: 'topbar' },
    h(
      'div',
      { class: 'topbar-inner' },
      routeLink(
        '/',
        { class: 'brand', 'aria-label': 'Artifact Center' },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }),
        h('span', { class: 'brand-name' }, 'Artifact Center'),
      ),
      nav,
      h('div', { class: 'topbar-spacer' }),
      helpLink(),
      user ? bell(active) : null,
      user
        ? accountMenu(user)
        : h('a', { class: 'button button-primary button-small', href: signInUrl() }, t('nav.signIn')),
    ),
  );
}

// The guide at /help, in a new tab so the page at hand stays where it is.
function helpLink() {
  return h(
    'a',
    {
      class: 'icon-button',
      href: '/help',
      target: '_blank',
      rel: 'noopener',
      'aria-label': t('nav.help'),
      title: t('nav.help'),
    },
    icon('help'),
  );
}

// The inbox bell: the unread count, refreshed on navigation (at most every 10 seconds), every minute, when the tab
// comes back, and right after the inbox changes it.
const unreadBadge = h('span', { class: 'count-badge', hidden: true });
let unreadTimer = 0;
let unreadAt = 0;
export async function refreshUnread() {
  if (!state.me?.user) return;
  unreadAt = Date.now();
  try {
    const { unread } = await api('/notifications/unread');
    unreadBadge.textContent = unread > 99 ? '99+' : String(unread);
    unreadBadge.hidden = unread === 0;
  } catch {
    // Not important enough to report.
  }
}
function bell(active) {
  if (!unreadTimer) {
    unreadTimer = setInterval(refreshUnread, 60_000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshUnread();
    });
  }
  if (Date.now() - unreadAt > 10_000) refreshUnread();
  return routeLink(
    '/inbox',
    {
      class: `icon-button bell${active === 'inbox' ? ' is-active' : ''}`,
      'aria-label': t('nav.inbox'),
      title: t('nav.inbox'),
    },
    icon('bell'),
    unreadBadge,
  );
}

/** Replaces the page with a header and the given main content. */
export function render(active, main) {
  const root = clear(document.getElementById('app') ?? document.body.appendChild(h('div', { id: 'app' })));
  root.append(header(active), h('main', { class: `main main-${active}` }, main));
}

const ROUTES = [
  [/^\/$/, () => import('./pages/home.js').then((m) => m.homePage('mine'))],
  [/^\/shared$/, () => import('./pages/home.js').then((m) => m.homePage('shared'))],
  [/^\/teams$/, () => import('./pages/teams.js').then((m) => m.teamsPage())],
  [/^\/inbox$/, () => import('./pages/inbox.js').then((m) => m.inboxPage())],
  [/^\/teams\/([a-z0-9-]{3,32})$/, (slug) => import('./pages/home.js').then((m) => m.homePage('team', slug))],
  [
    /^\/teams\/([a-z0-9-]{3,32})\/settings$/,
    (slug) => import('./pages/teams.js').then((m) => m.teamSettingsPage(slug)),
  ],
  [/^\/v\/([0-9a-hjkmnp-tv-z]{12})$/, (id) => import('./pages/viewer.js').then((m) => m.viewerPage(id))],
  [/^\/login$/, () => import('./pages/login.js').then((m) => m.loginPage())],
  [/^\/device$/, () => import('./pages/device.js').then((m) => m.devicePage())],
  [/^\/settings$/, () => import('./pages/settings.js').then((m) => m.settingsPage())],
  [/^\/admin$/, () => import('./pages/admin.js').then((m) => m.adminPage())],
];

/** The page last rendered, as path and query. Changes of the fragment alone stay on the page. */
let routed = null;

async function route() {
  routed = location.pathname + location.search;
  window.dispatchEvent(new Event('artc:leave'));
  const path = location.pathname.replace(/\/+$/, '') || '/';
  for (const [pattern, load] of ROUTES) {
    const match = pattern.exec(path);
    if (match) {
      await load(...match.slice(1));
      return;
    }
  }
  render(
    'none',
    h(
      'section',
      { class: 'empty' },
      h('h1', {}, t('notFound.title')),
      h('p', {}, t('notFound.body')),
      routeLink('/', { class: 'button' }, t('notFound.home')),
    ),
  );
}

export async function start() {
  applyTheme();
  applyLanguage();
  try {
    [state.config, state.me] = await Promise.all([api('/config'), api('/me')]);
  } catch (error) {
    showError(error);
    state.me = { user: null };
    state.config = { signIn: {}, contentDomain: '' };
  }
  window.addEventListener('popstate', (event) => {
    // A fragment link (for example in a Markdown preview) changes only the hash: not a new page.
    if (event.state !== NAVIGATE && location.pathname + location.search === routed) return;
    route().catch(showError);
  });
  window.addEventListener('artc:language', () => route().catch(showError));
  await route();
}

export { icon, locale, setLanguage };
