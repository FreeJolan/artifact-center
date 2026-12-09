import { t } from '../i18n.js';
import { api, fill, formatDateTime, h, showError } from '../lib.js';
import { render, signInUrl, state } from '../shell.js';

/** Confirms a sign-in started by the CLI on some machine. Shows that machine's details so people only confirm their own. */
export async function devicePage() {
  const params = new URLSearchParams(location.search);
  const userCode = (params.get('user_code') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!state.me?.user) {
    location.replace(signInUrl());
    return;
  }
  const card = h('section', { class: 'auth-card device-card' });
  render('device', card);
  const done = (titleKey, bodyKey, kind = 'success') => {
    fill(card, h('h1', { class: 'auth-title' }, t(titleKey)), h('p', { class: `notice notice-${kind}` }, t(bodyKey)));
  };
  if (!userCode) {
    done('device.missing.title', 'device.missing.body', 'error');
    return;
  }

  let info;
  try {
    // Claim the code for this browser session first; the approve step requires it.
    await api(`/device?user_code=${encodeURIComponent(userCode)}`, { base: '/api/auth' });
    info = await api(`/cli/logins/${encodeURIComponent(userCode)}`);
  } catch (error) {
    if (error.status === 404 || error.status === 400) done('device.expired.title', 'device.expired.body', 'error');
    else showError(error);
    return;
  }
  if (info.status !== 'pending') {
    done('device.used.title', 'device.used.body', 'error');
    return;
  }

  const row = (label, value) =>
    h('div', { class: 'facts-row' }, h('dt', {}, label), h('dd', {}, value ?? t('device.unknown')));
  const pretty = `${userCode.slice(0, 4)}-${userCode.slice(4)}`;
  const confirm = h('button', { class: 'button button-primary', type: 'button' }, t('device.confirm'));
  const deny = h('button', { class: 'button', type: 'button' }, t('device.deny'));
  const act = async (approve) => {
    confirm.disabled = deny.disabled = true;
    try {
      await api(approve ? '/device/approve' : '/device/deny', {
        method: 'POST',
        base: '/api/auth',
        body: { userCode },
      });
      if (approve) done('device.approved.title', 'device.approved.body');
      else done('device.denied.title', 'device.denied.body', 'info');
    } catch (error) {
      confirm.disabled = deny.disabled = false;
      showError(error);
    }
  };
  confirm.addEventListener('click', () => act(true));
  deny.addEventListener('click', () => act(false));

  fill(
    card,
    h('h1', { class: 'auth-title' }, t('device.title')),
    h('p', {}, t('device.intro', { email: state.me.user.email })),
    h(
      'dl',
      { class: 'facts' },
      row(t('device.code'), h('code', { class: 'code-pill' }, pretty)),
      row(t('device.host'), info.hostname),
      row(t('device.ip'), info.ip),
      row(t('device.client'), info.clientVersion ? `artifact-center-cli ${info.clientVersion}` : null),
      row(t('device.time'), info.createdAt ? formatDateTime(info.createdAt) : null),
    ),
    h('p', { class: 'notice notice-warning' }, t('device.warning')),
    h('div', { class: 'actions' }, confirm, deny),
  );
}
