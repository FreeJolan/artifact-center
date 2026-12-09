// The color theme picker: presets, a custom accent, and (for people) following the instance default.
import { t } from '../i18n.js';
import { h, showError, toast } from '../lib.js';

/** The presets (their swatch colors are in app.css; the server derives the full palettes). */
export const PRESETS = [['teal'], ['indigo'], ['rose'], ['amber'], ['graphite']];

/** Reloads /theme.css after a change, so the new colors apply without reloading the page. */
export function refreshThemeCss() {
  const link = document.getElementById('theme-css');
  if (link) link.href = `/theme.css?v=${Date.now()}`;
}

/**
 * `value`: the theme ({ preset } or { accent }) or null for the default. `save(theme)` stores it. With `allowDefault`
 * the first choice follows the instance default.
 */
export function themePicker({ value, save, allowDefault }) {
  const box = h('div', { class: 'theme-picker', role: 'radiogroup', 'aria-label': t('theme.color') });
  let current = value;
  const custom = h('input', {
    type: 'color',
    class: 'theme-custom-input',
    value: current?.accent ?? '#4338ca',
    'aria-label': t('theme.custom'),
  });
  const choose = async (theme) => {
    try {
      await save(theme);
      current = theme;
      refreshThemeCss();
      draw();
      toast(t('saved'));
    } catch (error) {
      showError(error);
    }
  };
  custom.addEventListener('change', () => choose({ accent: custom.value }));
  const swatch = (key, label, theme) => {
    const selected =
      theme === null ? current === null : theme.preset ? current?.preset === theme.preset : Boolean(current?.accent);
    return h(
      'button',
      {
        type: 'button',
        class: `theme-swatch${selected ? ' is-active' : ''}`,
        role: 'radio',
        'aria-checked': String(selected),
        'data-theme-choice': key,
        onclick: () => (key === 'custom' ? custom.click() : choose(theme)),
      },
      h('span', { class: `theme-dot theme-dot-${key}` }),
      label,
    );
  };
  const draw = () => {
    box.replaceChildren(
      ...(allowDefault ? [swatch('default', t('theme.default'), null)] : []),
      ...PRESETS.map(([key]) => swatch(key, t(`theme.${key}`), { preset: key })),
      swatch('custom', t('theme.custom'), { accent: custom.value }),
      custom,
    );
    // The custom dot shows the chosen color: through the DOM, since style attributes are refused.
    const dot = box.querySelector('.theme-dot-custom');
    if (dot) dot.style.background = current?.accent ?? 'conic-gradient(#be123c, #b45309, #0e6a5a, #4338ca, #be123c)';
  };
  draw();
  return box;
}
