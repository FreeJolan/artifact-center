import { t } from '../i18n.js';
import { api, h, showError } from '../lib.js';
import { render, state } from '../shell.js';

/** Only same-site relative paths are accepted as a destination after sign-in. */
export function safeNext(value) {
  if (!value?.startsWith('/') || value.startsWith('//') || /[\s\\]/.test(value)) return '/';
  return value;
}

const ERRORS = {
  SIGN_IN_NOT_ALLOWED: 'login.error.notAllowed',
  EMAIL_NOT_VERIFIED: 'login.error.unverified',
  email_not_verified: 'login.error.unverified',
  INVALID_TOKEN: 'login.error.linkExpired',
  EXPIRED_TOKEN: 'login.error.linkExpired',
};

export async function loginPage() {
  const params = new URLSearchParams(location.search);
  const next = safeNext(params.get('next'));
  if (state.me?.user) {
    location.replace(next);
    return;
  }
  const errorCode = params.get('error');
  const methods = state.config?.signIn ?? {};
  const callbackURL = next;
  const errorCallbackURL = `/login?next=${encodeURIComponent(next)}`;

  const startSocial = async (provider) => {
    try {
      const result = await api('/sign-in/social', {
        method: 'POST',
        base: '/api/auth',
        body: { provider, callbackURL, errorCallbackURL },
      });
      if (result.url) location.href = result.url;
    } catch (error) {
      showError(error);
    }
  };
  const startOidc = async () => {
    try {
      const result = await api('/sign-in/oauth2', {
        method: 'POST',
        base: '/api/auth',
        body: { providerId: 'oidc', callbackURL, errorCallbackURL },
      });
      if (result.url) location.href = result.url;
    } catch (error) {
      showError(error);
    }
  };

  const buttons = [];
  if (methods.github)
    buttons.push(
      h(
        'button',
        { class: 'button button-provider', type: 'button', onclick: () => startSocial('github') },
        t('login.github'),
      ),
    );
  if (methods.google)
    buttons.push(
      h(
        'button',
        { class: 'button button-provider', type: 'button', onclick: () => startSocial('google') },
        t('login.google'),
      ),
    );
  if (methods.oidc)
    buttons.push(
      h(
        'button',
        { class: 'button button-provider', type: 'button', onclick: startOidc },
        t('login.oidc', { name: methods.oidc.name }),
      ),
    );

  let emailForm = null;
  if (methods.email) {
    const input = h('input', {
      class: 'input',
      type: 'email',
      id: 'login-email',
      name: 'email',
      required: true,
      autocomplete: 'email',
      placeholder: 'you@example.com',
    });
    const status = h('p', { class: 'form-status', role: 'status' });
    const submit = h('button', { class: 'button button-primary', type: 'submit' }, t('login.emailSend'));
    emailForm = h(
      'form',
      {
        class: 'login-email',
        onsubmit: async (event) => {
          event.preventDefault();
          submit.disabled = true;
          try {
            await api('/sign-in/magic-link', {
              method: 'POST',
              base: '/api/auth',
              body: { email: input.value.trim(), callbackURL, errorCallbackURL },
            });
            status.textContent = t('login.emailSent', { email: input.value.trim() });
            status.className = 'form-status is-success';
          } catch (error) {
            showError(error);
          } finally {
            submit.disabled = false;
          }
        },
      },
      h('label', { class: 'label', for: 'login-email' }, t('login.emailLabel')),
      h('div', { class: 'field-row' }, input, submit),
      status,
    );
  }

  render(
    'login',
    h(
      'section',
      { class: 'auth-card' },
      h('h1', { class: 'auth-title' }, t('login.title')),
      h('p', { class: 'muted' }, t('login.subtitle')),
      errorCode
        ? h('p', { class: 'notice notice-error', role: 'alert' }, t(ERRORS[errorCode] ?? 'login.error.generic'))
        : null,
      buttons.length ? h('div', { class: 'auth-buttons' }, buttons) : null,
      buttons.length && emailForm ? h('div', { class: 'divider' }, h('span', {}, t('login.or'))) : null,
      emailForm,
      !buttons.length && !emailForm ? h('p', { class: 'notice' }, t('login.noMethods')) : null,
      h('p', { class: 'auth-footnote muted' }, t('login.invited')),
    ),
  );
}
