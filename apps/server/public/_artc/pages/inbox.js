// The inbox: what people were told about (shares, comments, answers, team invitations).
import { t } from '../i18n.js';
import { api, fill, formatDateTime, formatTime, h, icon, navigate, showError } from '../lib.js';
import { refreshUnread, render, signInUrl, state } from '../shell.js';

const ICON = {
  'share.added': 'users',
  'comment.created': 'comment',
  'comment.replied': 'comment',
  'team.invited': 'users',
  'cleanup.trashed': 'trash',
};

function target(item) {
  if (item.kind === 'team.invited' && item.data.teamSlug) return `/teams/${item.data.teamSlug}`;
  if (item.kind === 'cleanup.trashed')
    return item.data.teamSlug ? `/teams/${item.data.teamSlug}?deleted=1` : '/?deleted=1';
  if (item.artifactId) return `/v/${item.artifactId}`;
  return '/';
}

export async function inboxPage() {
  if (!state.me?.user) {
    location.replace(signInUrl());
    return;
  }
  const list = h('div', { class: 'section-body' }, h('p', { class: 'muted' }, t('loading')));
  let before = null;
  let items = [];
  const more = h('button', { class: 'button button-plain list-more', type: 'button', hidden: true }, t('list.more'));

  const draw = () => {
    fill(
      list,
      items.length === 0
        ? h('p', { class: 'muted' }, t('inbox.empty'))
        : h(
            'ul',
            { class: 'inbox' },
            items.map((item) =>
              h(
                'li',
                {},
                h(
                  'a',
                  {
                    class: `inbox-item${item.read ? '' : ' is-unread'}`,
                    href: target(item),
                    onclick: async (event) => {
                      event.preventDefault();
                      if (!item.read) {
                        await api('/notifications/read', { method: 'POST', body: { ids: [item.id] } }).catch(() => {});
                        refreshUnread();
                      }
                      navigate(target(item));
                    },
                  },
                  h('span', { class: 'inbox-icon' }, icon(ICON[item.kind] ?? 'comment')),
                  h(
                    'span',
                    { class: 'inbox-main' },
                    h('span', { class: 'inbox-text' }, t(`inbox.${item.kind}`, item.data)),
                    item.data.quote ? h('span', { class: 'comment-quote' }, item.data.quote) : null,
                    item.data.excerpt ? h('span', { class: 'muted inbox-excerpt' }, item.data.excerpt) : null,
                  ),
                  h(
                    'time',
                    { class: 'row-meta', datetime: item.createdAt, title: formatDateTime(item.createdAt) },
                    formatTime(item.createdAt),
                  ),
                ),
              ),
            ),
          ),
    );
  };
  const load = async () => {
    try {
      const result = await api(`/notifications${before ? `?before=${encodeURIComponent(before)}` : ''}`);
      items = [...items, ...result.notifications];
      before = result.next;
      more.hidden = !before;
      draw();
    } catch (error) {
      showError(error);
    }
  };
  more.addEventListener('click', load);
  const markAll = async () => {
    try {
      await api('/notifications/read', { method: 'POST', body: { all: true } });
      items = items.map((item) => ({ ...item, read: true }));
      draw();
      refreshUnread();
    } catch (error) {
      showError(error);
    }
  };

  render(
    'inbox',
    h(
      'div',
      { class: 'page-narrow' },
      h(
        'div',
        { class: 'page-head' },
        h('h1', { class: 'page-title' }, t('nav.inbox')),
        h('button', { class: 'button button-small', type: 'button', onclick: markAll }, t('inbox.markAll')),
      ),
      h('section', { class: 'card' }, list, more),
    ),
  );
  await load();
}
