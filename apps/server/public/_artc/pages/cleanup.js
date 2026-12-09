// The cleanup policy form, for a person (settings), a team (team settings) and the instance (administration).
import { t } from '../i18n.js';
import { dialog, fill, h, showError, toast } from '../lib.js';

const RULES = [
  ['keepVersions', 1, 1000],
  ['versionDays', 1, 3650],
  ['unusedDays', 7, 3650],
];

function describePolicy(policy) {
  const parts = RULES.filter(([key]) => policy?.[key]).map(([key]) => t(`policy.short.${key}`, { n: policy[key] }));
  return parts.length ? parts.join(' · ') : t('policy.none');
}

/**
 * `load()` returns { policy, instance }: the owner's own policy (null when it follows the instance's) and the
 * instance's. `save(body)` sends { policy, dryRun? } or { policy: null } and returns { policy, wouldRemove }.
 * `instance`: this form edits the instance's own policy (no "follow" state).
 */
export function cleanupForm({ load, save, instance = false }) {
  const box = h('div', { class: 'cleanup' }, h('p', { class: 'muted' }, t('loading')));
  const draw = (data) => {
    const own = data.policy;
    const inputs = Object.fromEntries(
      RULES.map(([key, min, max]) => [
        key,
        h('input', {
          class: 'input input-number',
          id: `cleanup-${key}`,
          type: 'number',
          min,
          max,
          step: 1,
          value: own?.[key] ?? '',
          placeholder: t('policy.off'),
        }),
      ]),
    );
    const result = h('p', { class: 'hint', 'aria-live': 'polite' });
    const policy = () =>
      Object.fromEntries(RULES.map(([key]) => [key, inputs[key].value === '' ? null : Number(inputs[key].value)]));
    // Saving always looks first: when the rules would remove something now, people confirm the numbers.
    const send = async (dryRun) => {
      try {
        const preview = await save({ policy: policy(), dryRun: true });
        const { versions, artifacts } = preview.wouldRemove;
        if (dryRun) {
          result.textContent = t('policy.wouldRemove', { versions, artifacts });
          return;
        }
        if (versions + artifacts > 0) {
          const ok = await dialog({
            title: t('policy.confirmTitle'),
            body: [
              h('p', {}, t('policy.wouldRemove', { versions, artifacts })),
              h('p', { class: 'hint' }, t('policy.confirmHint')),
            ],
            buttons: [
              { label: t('cancel'), value: null },
              { label: t('policy.confirm'), value: true, kind: 'danger' },
            ],
          });
          if (!ok) return;
        }
        const response = await save({ policy: policy() });
        toast(t('saved'));
        draw({ policy: response.policy, instance: response.instance ?? data.instance });
      } catch (error) {
        showError(error);
      }
    };
    const follow = async () => {
      try {
        const response = await save({ policy: null });
        toast(t('saved'));
        draw({ policy: null, instance: response.instance ?? data.instance });
      } catch (error) {
        showError(error);
      }
    };
    fill(
      box,
      !instance
        ? h(
            'p',
            { class: 'hint' },
            own ? t('policy.ownPolicy') : t('policy.followsInstance', { policy: describePolicy(data.instance) }),
          )
        : null,
      ...RULES.map(([key]) =>
        h(
          'div',
          { class: 'cleanup-rule' },
          h('label', { for: `cleanup-${key}` }, t(`policy.${key}`)),
          inputs[key],
          h('span', { class: 'muted' }, t(`policy.unit.${key}`)),
        ),
      ),
      h('p', { class: 'hint' }, t('policy.always')),
      h('p', { class: 'hint' }, t('policy.unusedHint')),
      result,
      h(
        'div',
        { class: 'link-actions' },
        h('button', { class: 'button button-small', type: 'button', onclick: () => send(true) }, t('policy.preview')),
        h(
          'button',
          { class: 'button button-small button-primary', type: 'button', onclick: () => send(false) },
          t('save'),
        ),
        !instance && own
          ? h(
              'button',
              { class: 'button button-small button-plain', type: 'button', onclick: follow },
              t('policy.follow'),
            )
          : null,
      ),
    );
  };
  load()
    .then(draw)
    .catch((error) => {
      fill(box, null);
      showError(error);
    });
  return box;
}
