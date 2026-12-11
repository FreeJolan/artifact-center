import { languagePreference, locale, setLanguage, t } from '../i18n.js';
import { api, copyText, dialog, fill, formatDateTime, formatTime, h, showError, storageMeter, toast } from '../lib.js';
import { render, setTheme, signInUrl, state, storedTheme } from '../shell.js';
import { cleanupForm } from './cleanup.js';
import { themePicker } from './theme.js';
import { webhookForm } from './webhook.js';

function choice(name, current, options, onChange) {
  return h(
    'div',
    { class: 'segmented', role: 'radiogroup' },
    options.map(([value, label]) =>
      h(
        'label',
        { class: `segment${current === value ? ' is-active' : ''}` },
        h('input', { type: 'radio', name, value, checked: current === value, onchange: () => onChange(value) }),
        label,
      ),
    ),
  );
}

/** Languages an artifact can have versions in (the same list as the server's). */
export const CONTENT_LANGUAGES = ['en', 'zh', 'zh-hant', 'ja', 'ko', 'fr', 'de', 'es', 'pt', 'ru', 'it'];

function languageName(lang) {
  try {
    return new Intl.DisplayNames([locale()], { type: 'language' }).of(lang.replace('-hant', '-Hant')) ?? lang;
  } catch {
    return lang;
  }
}

/** Which language version to read, and heading navigation in the viewer for one's own artifacts. */
function readingSettings() {
  const preferences = state.me?.preferences ?? { toc: true, contentLang: null };
  const save = async (change, input) => {
    input.disabled = true;
    try {
      const result = await api('/settings/preferences', { method: 'PUT', body: change });
      state.me.preferences = result.preferences;
      toast(t('saved'));
    } catch (error) {
      showError(error);
    } finally {
      input.disabled = false;
    }
  };
  const langSelect = h(
    'select',
    {
      class: 'select',
      id: 'content-lang',
      onchange: () => save({ contentLang: langSelect.value }, langSelect),
    },
    h('option', { value: 'auto', selected: !preferences.contentLang }, t('viewer.followLanguage')),
    CONTENT_LANGUAGES.map((lang) =>
      h('option', { value: lang, selected: preferences.contentLang === lang }, languageName(lang)),
    ),
  );
  const toc = h('input', {
    type: 'checkbox',
    id: 'own-toc',
    checked: preferences.toc,
    onchange: () => save({ toc: toc.checked }, toc),
  });
  return [
    h(
      'div',
      { class: 'setting' },
      h('label', { class: 'label', for: 'content-lang' }, t('settings.contentLanguage')),
      h('div', {}, langSelect, h('p', { class: 'hint' }, t('settings.contentLanguageHint'))),
    ),
    h(
      'div',
      { class: 'setting' },
      h('span', { class: 'label' }, t('viewer.tocSetting')),
      h(
        'div',
        {},
        h('label', { class: 'check-row', for: 'own-toc' }, toc, t('settings.toc')),
        h('p', { class: 'hint' }, t('settings.tocHint')),
      ),
    ),
  ];
}

export async function settingsPage() {
  if (!state.me?.user) {
    location.replace(signInUrl());
    return;
  }
  const tokens = h('div', { class: 'section-body' });
  const sessions = h('div', { class: 'section-body' });

  // The color theme: the person's own, or the instance default.
  const colors = h('div', {}, h('p', { class: 'muted' }, t('loading')));
  api('/settings/theme')
    .then((data) =>
      fill(
        colors,
        themePicker({
          value: data.theme,
          allowDefault: true,
          save: (theme) => api('/settings/theme', { method: 'PUT', body: { theme } }),
        }),
      ),
    )
    .catch(() => fill(colors, null));
  const appearance = h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, t('settings.appearance')),
    h(
      'div',
      { class: 'setting' },
      h('span', { class: 'label' }, t('settings.language')),
      choice(
        'language',
        languagePreference(),
        [
          ['auto', t('settings.followBrowser')],
          ['en', 'English'],
          ['zh', '中文'],
        ],
        (value) => setLanguage(value),
      ),
    ),
    h(
      'div',
      { class: 'setting' },
      h('span', { class: 'label' }, t('settings.theme')),
      choice(
        'theme',
        storedTheme(),
        [
          ['system', t('settings.system')],
          ['light', t('settings.light')],
          ['dark', t('settings.dark')],
        ],
        (value) => {
          setTheme(value);
          settingsPage();
        },
      ),
    ),
    h('div', { class: 'setting' }, h('span', { class: 'label' }, t('theme.color')), colors),
    readingSettings(),
  );

  const createToken = async () => {
    const name = h('input', { class: 'input', id: 'token-name', maxlength: 60, placeholder: 'GitHub Actions' });
    const days = h(
      'select',
      { class: 'select', id: 'token-days' },
      [7, 30, 90, 180, 365].map((d) => h('option', { value: d, selected: d === 90 }, t('settings.days', { count: d }))),
    );
    const result = await dialog({
      title: t('settings.tokenNew'),
      body: [
        h('label', { class: 'label', for: 'token-name' }, t('settings.tokenName')),
        name,
        h('label', { class: 'label', for: 'token-days' }, t('settings.tokenExpiry')),
        days,
      ],
      buttons: [
        { label: t('cancel'), value: null },
        {
          label: t('settings.tokenCreate'),
          value: () => ({ name: name.value.trim(), expiresInDays: Number(days.value) }),
          kind: 'primary',
        },
      ],
    });
    if (!result) return;
    try {
      const { token } = await api('/tokens', { method: 'POST', body: result });
      await dialog({
        title: t('settings.tokenCreated'),
        body: [
          h('p', {}, t('settings.tokenOnce')),
          h('div', { class: 'command' }, h('code', { class: 'command-text' }, token.key)),
          h('p', { class: 'hint' }, t('settings.tokenUse')),
          h('p', { class: 'hint' }, t('settings.mcpUse')),
          h('div', { class: 'command' }, h('code', { class: 'command-text' }, mcpCommand(token.key))),
        ],
        buttons: [{ label: t('copy'), value: null, kind: 'primary' }],
        onOpen: (_box, footer) => footer.querySelector('button')?.addEventListener('click', () => copyText(token.key)),
      });
      await loadTokens();
    } catch (error) {
      showError(error);
    }
  };

  const loadTokens = async () => {
    const { tokens: list } = await api('/tokens');
    fill(
      tokens,
      list.length === 0
        ? h('p', { class: 'muted' }, t('settings.tokensEmpty'))
        : h(
            'ul',
            { class: 'rows' },
            list.map((token) =>
              h(
                'li',
                { class: 'item-row' },
                h(
                  'span',
                  { class: 'item-main' },
                  h('strong', {}, token.name || t('settings.unnamed')),
                  h('span', { class: 'muted' }, ` ${token.start ?? ''}…`),
                ),
                h(
                  'span',
                  { class: 'muted' },
                  token.expiresAt ? t('settings.expires', { date: formatDateTime(token.expiresAt) }) : '',
                ),
                h(
                  'span',
                  { class: 'muted' },
                  token.lastRequest
                    ? t('settings.lastUsed', { time: formatTime(token.lastRequest) })
                    : t('settings.neverUsed'),
                ),
                h(
                  'button',
                  {
                    class: 'button button-small button-danger-quiet',
                    type: 'button',
                    onclick: async () => {
                      try {
                        await api(`/tokens/${token.id}`, { method: 'DELETE' });
                        toast(t('settings.revoked'));
                        await loadTokens();
                      } catch (error) {
                        showError(error);
                      }
                    },
                  },
                  t('settings.revoke'),
                ),
              ),
            ),
          ),
      state.me.canPublish
        ? h('button', { class: 'button button-small', type: 'button', onclick: createToken }, t('settings.tokenNew'))
        : h('p', { class: 'hint' }, t('settings.tokensViewer')),
    );
  };

  const loadSessions = async () => {
    const { sessions: list } = await api('/sessions');
    fill(
      sessions,
      h(
        'ul',
        { class: 'rows' },
        list.map((session) =>
          h(
            'li',
            { class: 'item-row' },
            h(
              'span',
              { class: 'item-main' },
              h(
                'strong',
                {},
                session.kind === 'cli' ? t('settings.cliOn', { host: session.hostname }) : t('settings.browser'),
              ),
              session.current ? h('span', { class: 'chip chip-quiet' }, t('settings.current')) : null,
            ),
            h('span', { class: 'muted' }, t('settings.signedIn', { time: formatTime(session.createdAt) })),
            session.current
              ? h('span', {})
              : h(
                  'button',
                  {
                    class: 'button button-small button-danger-quiet',
                    type: 'button',
                    onclick: async () => {
                      try {
                        await api(`/sessions/${session.id}`, { method: 'DELETE' });
                        toast(t('settings.signedOutDevice'));
                        await loadSessions();
                      } catch (error) {
                        showError(error);
                      }
                    },
                  },
                  t('settings.signOutDevice'),
                ),
          ),
        ),
      ),
    );
  };

  render(
    'settings',
    h(
      'div',
      { class: 'page-narrow' },
      h('h1', { class: 'page-title' }, t('nav.settings')),
      appearance,
      state.me.storage
        ? h(
            'section',
            { class: 'card' },
            h('h2', { class: 'card-title' }, t('storage.title')),
            storageMeter(state.me.storage),
            h('p', { class: 'hint' }, t('storage.hint')),
          )
        : null,
      state.me.canPublish
        ? h(
            'section',
            { class: 'card' },
            h('h2', { class: 'card-title' }, t('policy.title')),
            h('p', { class: 'hint' }, t('policy.hint')),
            cleanupForm({
              load: () => api('/settings/cleanup'),
              save: (body) => api('/settings/cleanup', { method: 'PUT', body }),
            }),
          )
        : null,
      h(
        'section',
        { class: 'card' },
        h('h2', { class: 'card-title' }, t('settings.tokens')),
        h('p', { class: 'hint' }, t('settings.tokensHint')),
        h('p', { class: 'hint' }, t('settings.mcpHint', { url: `${location.origin}/mcp` })),
        tokens,
      ),
      h('section', { class: 'card' }, h('h2', { class: 'card-title' }, t('settings.sessions')), sessions),
      notificationsCard(),
    ),
  );
  await Promise.all([loadTokens(), loadSessions()]).catch(showError);
}

/** The command that connects Claude Code to this instance's MCP server with a token. */
function mcpCommand(key) {
  return `claude mcp add --transport http artifact-center ${location.origin}/mcp --header "Authorization: Bearer ${key}"`;
}

const KINDS = ['share.added', 'comment.created', 'comment.replied', 'team.invited', 'cleanup.trashed'];

/** Which emails to get, and a webhook for everything. */
function notificationsCard() {
  const emails = h('div', { class: 'section-body' }, h('p', { class: 'muted' }, t('loading')));
  let settings = null;
  const load = async () => {
    settings = await api('/settings/notifications');
    return settings.webhook;
  };
  const drawEmails = () => {
    fill(
      emails,
      settings.emailAvailable ? null : h('p', { class: 'hint' }, t('notifications.noEmail')),
      KINDS.map((kind) =>
        h(
          'label',
          { class: 'check-row' },
          h('input', {
            type: 'checkbox',
            checked: settings.email[kind],
            disabled: !settings.emailAvailable,
            onchange: async (event) => {
              try {
                settings = await api('/settings/notifications', {
                  method: 'PUT',
                  body: { email: { [kind]: event.target.checked } },
                });
                toast(t('saved'));
              } catch (error) {
                showError(error);
                drawEmails();
              }
            },
          }),
          t(`notifications.email.${kind}`),
        ),
      ),
    );
  };
  const webhook = webhookForm({
    load: async () => {
      const hook = await load();
      drawEmails();
      return hook;
    },
    save: async (value) => {
      const result = await api('/settings/notifications', { method: 'PUT', body: { webhook: value } });
      settings = result;
      return result;
    },
    test: () => api('/settings/notifications/test', { method: 'POST' }),
  });
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, t('notifications.title')),
    h('p', { class: 'hint' }, t('notifications.hint')),
    h('h3', { class: 'section-title' }, t('notifications.emailTitle')),
    emails,
    h('h3', { class: 'section-title' }, t('notifications.webhookTitle')),
    webhook,
  );
}
