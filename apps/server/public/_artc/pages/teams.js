// Team pages: the list of my teams (and creating one), and a team's settings (members, invitations, roles).
import { t } from '../i18n.js';
import {
  ApiError,
  api,
  dialog,
  fill,
  formatTime,
  h,
  navigate,
  routeLink,
  showError,
  storageMeter,
  toast,
} from '../lib.js';
import { render, signInUrl, state } from '../shell.js';
import { cleanupForm } from './cleanup.js';
import { webhookForm } from './webhook.js';

const ROLES = ['admin', 'member', 'viewer'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A team ID suggested from its name: lowercase letters, digits and hyphens. */
export function slugify(name) {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
}

function requireSignIn() {
  if (state.me?.user) return true;
  location.replace(signInUrl());
  return false;
}

function notFound() {
  render(
    'teams',
    h(
      'section',
      { class: 'empty' },
      h('h1', {}, t('teams.missing.title')),
      h('p', { class: 'muted' }, t('teams.missing.body')),
      routeLink('/teams', { class: 'button' }, t('nav.teams')),
    ),
  );
}

export async function teamsPage() {
  if (!requireSignIn()) return;
  const listBody = h('div', { class: 'section-body' }, h('p', { class: 'muted' }, t('loading')));
  const canCreate = state.me.user.role === 'admin' || state.me.user.role === 'member';
  const name = h('input', { class: 'input', id: 'team-name', maxlength: 80, required: true, autocomplete: 'off' });
  const slug = h('input', {
    class: 'input mono',
    id: 'team-slug',
    maxlength: 32,
    required: true,
    autocomplete: 'off',
    pattern: '[a-z0-9][a-z0-9-]{1,30}[a-z0-9]',
  });
  let slugEdited = false;
  name.addEventListener('input', () => {
    if (!slugEdited) slug.value = slugify(name.value);
  });
  slug.addEventListener('input', () => {
    slugEdited = true;
  });
  const create = async (event) => {
    event.preventDefault();
    try {
      const { team } = await api('/teams', {
        method: 'POST',
        body: { name: name.value.trim(), slug: slug.value.trim() },
      });
      toast(t('teams.created'));
      navigate(`/teams/${team.slug}/settings`);
    } catch (error) {
      showError(error);
    }
  };

  render(
    'teams',
    h(
      'div',
      { class: 'page-narrow' },
      h('h1', { class: 'page-title' }, t('nav.teams')),
      h('p', { class: 'hint' }, t('teams.intro')),
      h('section', { class: 'card' }, h('h2', { class: 'card-title' }, t('teams.mine')), listBody),
      canCreate
        ? h(
            'section',
            { class: 'card' },
            h('h2', { class: 'card-title' }, t('teams.create')),
            h(
              'form',
              { class: 'form-stack', onsubmit: create },
              h('label', { class: 'label', for: 'team-name' }, t('teams.name')),
              name,
              h('label', { class: 'label', for: 'team-slug' }, t('teams.slug')),
              slug,
              h('p', { class: 'hint' }, t('teams.slugHint')),
              h('div', {}, h('button', { class: 'button button-primary', type: 'submit' }, t('teams.createButton'))),
            ),
          )
        : null,
    ),
  );

  try {
    const { teams } = await api('/teams');
    fill(
      listBody,
      teams.length === 0
        ? h('p', { class: 'muted' }, t('teams.none'))
        : h(
            'ul',
            { class: 'team-list' },
            teams.map((team) =>
              h(
                'li',
                {},
                routeLink(
                  `/teams/${team.slug}`,
                  { class: 'team-link' },
                  h('span', { class: 'team-name' }, team.name),
                  h(
                    'span',
                    { class: 'muted team-meta' },
                    `${team.slug} · ${t(`teams.role.${team.role}`)} · ${t('teams.counts', {
                      members: team.members,
                      artifacts: team.artifacts,
                    })}`,
                  ),
                ),
              ),
            ),
          ),
    );
  } catch (error) {
    fill(listBody, null);
    showError(error);
  }
}

export async function teamSettingsPage(slug) {
  if (!requireSignIn()) return;
  let team;
  try {
    team = (await api(`/teams/${slug}`)).team;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    else showError(error);
    return;
  }
  const admin = team.role === 'admin';
  const me = state.me.user.id;
  const reload = () => teamSettingsPage(slug);
  const act = async (fn, message) => {
    try {
      await fn();
      if (message) toast(message);
      await reload();
    } catch (error) {
      showError(error);
    }
  };

  const nameInput = h('input', { class: 'input', id: 'team-rename', value: team.name, maxlength: 80 });
  const rename = admin
    ? h(
        'div',
        { class: 'field-row' },
        nameInput,
        h(
          'button',
          {
            class: 'button button-small',
            type: 'button',
            onclick: () =>
              act(() => api(`/teams/${slug}`, { method: 'PATCH', body: { name: nameInput.value.trim() } }), t('saved')),
          },
          t('save'),
        ),
      )
    : null;

  const roleCell = (member) => {
    if (!admin) return t(`teams.role.${member.role}`);
    return h(
      'select',
      {
        class: 'select select-small',
        'aria-label': t('teams.roleOf', { email: member.email }),
        onchange: (event) =>
          act(
            () =>
              api(`/teams/${slug}/members/${member.userId}`, { method: 'PATCH', body: { role: event.target.value } }),
            t('saved'),
          ),
      },
      ROLES.map((role) => h('option', { value: role, selected: role === member.role }, t(`teams.role.${role}`))),
    );
  };

  const members = h(
    'table',
    { class: 'data-table team-members' },
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        h('th', { scope: 'col' }, t('teams.person')),
        h('th', { scope: 'col' }, t('teams.roleColumn')),
        h('th', { scope: 'col' }, ''),
      ),
    ),
    h(
      'tbody',
      {},
      team.members.map((member) =>
        h(
          'tr',
          {},
          h(
            'td',
            {},
            h('span', { class: 'member-name' }, member.name || member.email),
            member.name ? h('span', { class: 'muted member-email' }, member.email) : null,
          ),
          h('td', {}, roleCell(member)),
          h(
            'td',
            { class: 'num' },
            admin && member.userId !== me
              ? h(
                  'button',
                  {
                    class: 'button button-small button-danger-quiet',
                    type: 'button',
                    onclick: () =>
                      act(
                        () => api(`/teams/${slug}/members/${member.userId}`, { method: 'DELETE' }),
                        t('teams.removed'),
                      ),
                  },
                  t('teams.remove'),
                )
              : null,
          ),
        ),
      ),
    ),
  );

  const invites =
    admin && team.invites.length > 0
      ? h(
          'div',
          { class: 'section' },
          h('h3', { class: 'section-title' }, t('teams.invites')),
          h('p', { class: 'hint' }, t('teams.invitesHint')),
          h(
            'ul',
            { class: 'link-list' },
            team.invites.map((invite) =>
              h(
                'li',
                { class: 'link-item is-active' },
                h(
                  'div',
                  { class: 'link-main' },
                  h('span', { class: 'link-label' }, invite.email),
                  h(
                    'span',
                    { class: 'muted link-meta' },
                    `${t(`teams.role.${invite.role}`)} · ${t('teams.invited', { time: formatTime(invite.createdAt) })}`,
                  ),
                ),
                h(
                  'button',
                  {
                    class: 'button button-small button-danger-quiet',
                    type: 'button',
                    onclick: () =>
                      act(
                        () => api(`/teams/${slug}/invites/${encodeURIComponent(invite.email)}`, { method: 'DELETE' }),
                        t('saved'),
                      ),
                  },
                  t('teams.revokeInvite'),
                ),
              ),
            ),
          ),
        )
      : null;

  const emails = h('input', {
    class: 'input',
    id: 'team-invite',
    placeholder: 'name@example.com, …',
    'aria-label': t('teams.inviteEmails'),
  });
  const inviteRole = h(
    'select',
    { class: 'select select-small', 'aria-label': t('teams.roleColumn') },
    ROLES.map((role) => h('option', { value: role, selected: role === 'member' }, t(`teams.role.${role}`))),
  );
  const invite = async () => {
    const list = emails.value
      .split(/[\s,;]+/)
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    const invalid = list.filter((value) => !EMAIL_RE.test(value));
    if (list.length === 0) return;
    if (invalid.length) {
      toast(t('detail.shareInvalid', { emails: invalid.join(', ') }), 'error');
      return;
    }
    try {
      const result = await api(`/teams/${slug}/members`, {
        method: 'POST',
        body: { invite: list.map((email) => ({ email, role: inviteRole.value })) },
      });
      emails.value = '';
      toast(t('teams.inviteDone', { added: result.added.length, invited: result.invited.length }));
      await reload();
    } catch (error) {
      showError(error);
    }
  };

  const leave = async () => {
    const ok = await dialog({
      title: t('teams.leaveTitle', { name: team.name }),
      body: h('p', {}, t('teams.leaveBody')),
      buttons: [
        { label: t('cancel'), value: false },
        { label: t('teams.leave'), value: true, kind: 'danger' },
      ],
    });
    if (!ok) return;
    try {
      await api(`/teams/${slug}/members/${me}`, { method: 'DELETE' });
      toast(t('teams.left'));
      navigate('/teams');
    } catch (error) {
      showError(error);
    }
  };
  const remove = async () => {
    const ok = await dialog({
      title: t('teams.deleteTitle', { name: team.name }),
      body: h('p', {}, t('teams.deleteBody')),
      buttons: [
        { label: t('cancel'), value: false },
        { label: t('teams.delete'), value: true, kind: 'danger' },
      ],
    });
    if (!ok) return;
    try {
      await api(`/teams/${slug}`, { method: 'DELETE' });
      toast(t('teams.deleted'));
      navigate('/teams');
    } catch (error) {
      showError(error);
    }
  };

  render(
    'teams',
    h(
      'div',
      { class: 'page-narrow' },
      h(
        'div',
        { class: 'page-head' },
        h('h1', { class: 'page-title' }, team.name),
        routeLink(`/teams/${slug}`, { class: 'button button-small' }, t('teams.space')),
      ),
      h('p', { class: 'muted' }, `${team.slug} · ${t(`teams.role.${team.role}`)}`),
      admin ? h('section', { class: 'card' }, h('h2', { class: 'card-title' }, t('teams.name')), rename) : null,
      admin
        ? h(
            'section',
            { class: 'card' },
            h('h2', { class: 'card-title' }, t('viewer.tocSetting')),
            h(
              'label',
              { class: 'check-row' },
              h('input', {
                type: 'checkbox',
                checked: team.toc !== false,
                onchange: (event) =>
                  act(
                    () => api(`/teams/${slug}`, { method: 'PATCH', body: { toc: event.target.checked } }),
                    t('saved'),
                  ),
              }),
              t('teams.toc'),
            ),
            h('p', { class: 'hint' }, t('settings.tocHint')),
          )
        : null,
      team.storage
        ? h(
            'section',
            { class: 'card' },
            h('h2', { class: 'card-title' }, t('storage.title')),
            storageMeter(team.storage),
            h('p', { class: 'hint' }, t('storage.teamHint')),
          )
        : null,
      h(
        'section',
        { class: 'card' },
        h('h2', { class: 'card-title' }, t('teams.members', { count: team.members.length })),
        h('p', { class: 'hint' }, t('teams.rolesHint')),
        h('div', { class: 'table-wrap' }, members),
        invites,
        admin
          ? h(
              'div',
              { class: 'section' },
              h('h3', { class: 'section-title' }, t('teams.invite')),
              h(
                'div',
                { class: 'field-row link-form' },
                emails,
                inviteRole,
                h('button', { class: 'button button-small', type: 'button', onclick: invite }, t('teams.inviteButton')),
              ),
            )
          : null,
      ),
      admin
        ? h(
            'section',
            { class: 'card' },
            h('h2', { class: 'card-title' }, t('policy.title')),
            h('p', { class: 'hint' }, t('policy.teamHint')),
            cleanupForm({
              load: () => api(`/teams/${slug}/cleanup`),
              save: (body) => api(`/teams/${slug}/cleanup`, { method: 'PUT', body }),
            }),
          )
        : null,
      admin
        ? h(
            'section',
            { class: 'card' },
            h('h2', { class: 'card-title' }, t('teams.webhook')),
            h('p', { class: 'hint' }, t('teams.webhookHint')),
            webhookForm({
              load: async () => (await api(`/teams/${slug}/webhook`)).webhook,
              save: (value) => api(`/teams/${slug}/webhook`, { method: 'PUT', body: value ?? { url: null } }),
              test: () => api(`/teams/${slug}/webhook/test`, { method: 'POST' }),
            }),
          )
        : null,
      h(
        'section',
        { class: 'card section-danger' },
        h(
          'div',
          { class: 'link-actions' },
          h('button', { class: 'button button-danger-quiet', type: 'button', onclick: leave }, t('teams.leave')),
          admin
            ? h('button', { class: 'button button-danger', type: 'button', onclick: remove }, t('teams.delete'))
            : null,
        ),
        admin ? h('p', { class: 'hint' }, t('teams.deleteHint')) : null,
      ),
    ),
  );
}
