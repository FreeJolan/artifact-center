// The webhook form, for a person (settings) and for a team (team settings).
import { t } from '../i18n.js';
import { copyText, fill, formatTime, h, showError, toast } from '../lib.js';

/**
 * `load()` returns the webhook or null; `save(value)` stores { url, format, secret? } or removes it with null and
 * returns { webhook, secret }; `test()` sends a test and returns { ok, status }.
 */
export function webhookForm({ load, save, test }) {
  const box = h('div', { class: 'webhook' }, h('p', { class: 'muted' }, t('loading')));
  const draw = (hook, newSecret = null) => {
    const url = h('input', {
      class: 'input',
      type: 'url',
      placeholder: 'https://hooks.example.com/…',
      value: hook?.url ?? '',
      'aria-label': t('webhook.url'),
    });
    const format = h(
      'select',
      { class: 'select select-small', 'aria-label': t('webhook.format') },
      ['json', 'slack', 'feishu'].map((value) =>
        h('option', { value, selected: (hook?.format ?? 'json') === value }, t(`webhook.format.${value}`)),
      ),
    );
    const secret = h('input', {
      class: 'input',
      placeholder: hook?.hasSecret ? t('webhook.secretKeep') : t('webhook.secretNew'),
      'aria-label': t('webhook.secret'),
      autocomplete: 'off',
    });
    const submit = async () => {
      try {
        const value = { url: url.value.trim(), format: format.value };
        if (secret.value.trim()) value.secret = secret.value.trim();
        const result = await save(value);
        toast(t('saved'));
        draw(result.webhook, result.secret);
      } catch (error) {
        showError(error);
      }
    };
    fill(
      box,
      h('p', { class: 'hint' }, t('webhook.hint')),
      h('label', { class: 'label' }, t('webhook.url')),
      url,
      h('div', { class: 'field-row link-form' }, format, secret),
      h('p', { class: 'hint' }, t('webhook.secretHint')),
      newSecret
        ? h(
            'div',
            { class: 'link-created' },
            h('p', { class: 'hint' }, t('webhook.secretCreated')),
            h(
              'div',
              { class: 'field-row' },
              h('input', { class: 'input mono', readonly: true, value: newSecret }),
              h(
                'button',
                { class: 'button button-small', type: 'button', onclick: () => copyText(newSecret) },
                t('copy'),
              ),
            ),
          )
        : null,
      hook?.lastAt
        ? h(
            'p',
            { class: `hint ${hook.lastStatus?.startsWith('ok') ? '' : 'thread-missing'}` },
            t('webhook.last', { status: hook.lastStatus, time: formatTime(hook.lastAt) }),
          )
        : null,
      h(
        'div',
        { class: 'link-actions' },
        h('button', { class: 'button button-small button-primary', type: 'button', onclick: submit }, t('save')),
        hook
          ? h(
              'button',
              {
                class: 'button button-small',
                type: 'button',
                onclick: async () => {
                  try {
                    const result = await test();
                    toast(
                      result.ok ? t('webhook.testOk') : t('webhook.testFailed', { status: result.status }),
                      result.ok ? 'info' : 'error',
                    );
                    draw(result.webhook ?? (await load()));
                  } catch (error) {
                    showError(error);
                  }
                },
              },
              t('webhook.test'),
            )
          : null,
        hook
          ? h(
              'button',
              {
                class: 'button button-small button-danger-quiet',
                type: 'button',
                onclick: async () => {
                  try {
                    await save(null);
                    toast(t('webhook.removed'));
                    draw(null);
                  } catch (error) {
                    showError(error);
                  }
                },
              },
              t('webhook.remove'),
            )
          : null,
      ),
    );
  };
  load()
    .then((hook) => draw(hook))
    .catch((error) => {
      fill(box, null);
      showError(error);
    });
  return box;
}
