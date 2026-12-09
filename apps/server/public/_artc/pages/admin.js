import { t } from '../i18n.js';
import { api, dialog, fill, formatTime, h, routeLink, showError, toast } from '../lib.js';
import { render, state } from '../shell.js';

export async function adminPage() {
  if (state.me?.user?.role !== 'admin') {
    render(
      'admin',
      h(
        'section',
        { class: 'empty' },
        h('h1', {}, t('admin.only')),
        routeLink('/', { class: 'button' }, t('notFound.home')),
      ),
    );
    return;
  }
  const rules = h('div', { class: 'section-body' });
  const users = h('div', { class: 'section-body' });
  const search = h('input', {
    class: 'input',
    type: 'search',
    id: 'user-search',
    placeholder: t('admin.userSearch'),
    'aria-label': t('admin.userSearch'),
  });

  const loadRules = async () => {
    const data = await api('/admin/signup-rules');
    const ruleInput = h('input', {
      class: 'input',
      id: 'rule-value',
      placeholder: t('admin.rulePlaceholder'),
      'aria-label': t('admin.ruleAdd'),
    });
    const add = async () => {
      const value = ruleInput.value.trim().toLowerCase();
      if (!value) return;
      try {
        await api('/admin/signup-rules', {
          method: 'POST',
          body: { kind: value.includes('@') && !value.startsWith('@') ? 'email' : 'domain', value },
        });
        toast(t('saved'));
        await loadRules();
      } catch (error) {
        showError(error);
      }
    };
    ruleInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      add();
    });
    const env = data.fromEnvironment;
    fill(
      rules,
      h('p', { class: 'hint' }, t('admin.rulesHint')),
      h(
        'ul',
        { class: 'chips' },
        env.admins.map((v) =>
          h('li', { class: 'chip chip-quiet', title: t('admin.fromEnv') }, `${v} · ${t('admin.roleAdmin')}`),
        ),
        env.emails.map((v) => h('li', { class: 'chip chip-quiet', title: t('admin.fromEnv') }, v)),
        env.domains.map((v) => h('li', { class: 'chip chip-quiet', title: t('admin.fromEnv') }, `@${v}`)),
        data.rules.map((rule) =>
          h(
            'li',
            { class: 'chip chip-person' },
            rule.kind === 'domain' ? `@${rule.value}` : rule.value,
            h(
              'button',
              {
                class: 'chip-remove',
                type: 'button',
                'aria-label': t('admin.ruleRemove', { value: rule.value }),
                onclick: async () => {
                  try {
                    const result = await api('/admin/signup-rules', {
                      method: 'DELETE',
                      body: { kind: rule.kind, value: rule.value },
                    });
                    toast(result.changed ? t('admin.ruleRemovedUsers', { count: result.changed }) : t('saved'));
                    await loadRules();
                    await loadUsers();
                  } catch (error) {
                    showError(error);
                  }
                },
              },
              '×',
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'field-row' },
        ruleInput,
        h('button', { class: 'button button-small', type: 'button', onclick: add }, t('admin.ruleAdd')),
      ),
    );
  };

  const setUser = async (id, body) => {
    try {
      await api(`/admin/users/${id}`, { method: 'PATCH', body });
      toast(t('saved'));
      await loadUsers();
    } catch (error) {
      showError(error);
    }
  };

  const loadUsers = async () => {
    const q = search.value.trim();
    const data = await api(`/admin/users${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    fill(
      users,
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'data-table' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              [t('admin.user'), t('admin.role'), t('admin.joined'), ''].map((label) =>
                h('th', { scope: 'col' }, label),
              ),
            ),
          ),
          h(
            'tbody',
            {},
            data.users.map((user) => {
              const role = h(
                'select',
                {
                  class: 'select select-small',
                  'aria-label': t('admin.role'),
                  onchange: (event) => setUser(user.id, { role: event.target.value }),
                },
                [
                  ['auto', t('admin.roleAuto', { role: t(`admin.role.${user.role}`) })],
                  ['admin', t('admin.roleAdmin')],
                  ['member', t('admin.roleMember')],
                  ['viewer', t('admin.roleViewer')],
                ].map(([value, label]) =>
                  h('option', { value, selected: (user.roleSource === 'auto' ? 'auto' : user.role) === value }, label),
                ),
              );
              return h(
                'tr',
                { class: user.disabledAt ? 'is-disabled' : '' },
                h('td', {}, h('div', {}, user.name), h('div', { class: 'muted' }, user.email)),
                h('td', {}, role),
                h('td', { class: 'muted' }, formatTime(user.createdAt)),
                h(
                  'td',
                  {},
                  user.id === state.me.user.id
                    ? ''
                    : h(
                        'button',
                        {
                          class: `button button-small ${user.disabledAt ? '' : 'button-danger-quiet'}`,
                          type: 'button',
                          onclick: () => setUser(user.id, { disabled: !user.disabledAt }),
                        },
                        user.disabledAt ? t('admin.enable') : t('admin.disable'),
                      ),
                ),
              );
            }),
          ),
        ),
      ),
    );
  };

  const takeDown = async () => {
    const id = h('input', { class: 'input', id: 'block-id', placeholder: 'k3x9abcd1234' });
    const reason = h('input', { class: 'input', id: 'block-reason', maxlength: 500 });
    const result = await dialog({
      title: t('admin.blockTitle'),
      body: [
        h('p', { class: 'hint' }, t('admin.blockHint')),
        h('label', { class: 'label', for: 'block-id' }, t('admin.blockId')),
        id,
        h('label', { class: 'label', for: 'block-reason' }, t('admin.blockReason')),
        reason,
      ],
      buttons: [
        { label: t('cancel'), value: null },
        { label: t('admin.unblock'), value: () => ({ action: 'unblock', id: extractId(id.value) }) },
        {
          label: t('admin.block'),
          value: () => ({ action: 'block', id: extractId(id.value), reason: reason.value.trim() }),
          kind: 'danger',
        },
      ],
    });
    if (!result) return;
    try {
      await api(`/admin/artifacts/${result.id}/${result.action}`, {
        method: 'POST',
        body: result.action === 'block' ? { reason: result.reason } : {},
      });
      toast(t(result.action === 'block' ? 'admin.blocked' : 'admin.unblocked'));
    } catch (error) {
      showError(error);
    }
  };

  search.addEventListener('input', () => {
    clearTimeout(search.timer);
    search.timer = setTimeout(() => loadUsers().catch(showError), 250);
  });

  render(
    'admin',
    h(
      'div',
      { class: 'page-narrow' },
      h('h1', { class: 'page-title' }, t('nav.admin')),
      h('section', { class: 'card' }, h('h2', { class: 'card-title' }, t('admin.rules')), rules),
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, t('admin.users')), search),
        users,
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', { class: 'card-title' }, t('admin.takedown')),
        h('p', { class: 'hint' }, t('admin.takedownHint')),
        h('button', { class: 'button button-small', type: 'button', onclick: takeDown }, t('admin.blockTitle')),
      ),
    ),
  );
  await Promise.all([loadRules(), loadUsers()]).catch(showError);
}

/** Accepts an artifact ID or any link to it. */
function extractId(value) {
  const text = value.trim();
  const match = /([0-9a-hjkmnp-tv-z]{12})/.exec(text);
  return match ? match[1] : text;
}
