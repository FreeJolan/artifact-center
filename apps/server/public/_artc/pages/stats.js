// The administrators' statistics tab: totals, activity over 30 days, and the top lists.
import { locale, t } from '../i18n.js';
import { api, fill, formatBytes, h, showError } from '../lib.js';

const SVG = 'http://www.w3.org/2000/svg';
const count = (n) => new Intl.NumberFormat(locale()).format(n);
const shortDate = (day) =>
  new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );

function svg(tag, attrs = {}) {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

function tile(label, value, note) {
  return h(
    'div',
    { class: 'stat-tile' },
    h('span', { class: 'stat-label' }, label),
    h('strong', { class: 'stat-value' }, value),
    note ? h('span', { class: 'stat-note' }, note) : null,
  );
}

/**
 * One series of daily counts as bars: square at the baseline, 4px rounded at the value, 2px apart, drawn in pixels for
 * the current width (and again when it changes). Each day has a full-height target that shows a tooltip on hover and
 * on keyboard focus.
 */
function barChart(series, key, unit) {
  const box = h('div', { class: 'bar-chart' });
  const tip = h('div', { class: 'chart-tip', role: 'status', hidden: true });
  const max = Math.max(...series.map((day) => day[key]));
  const peak = Math.max(1, max);
  const draw = () => {
    const width = box.clientWidth || 600;
    const height = 120;
    const top = 16;
    const base = height - 18;
    const step = width / series.length;
    const barWidth = Math.max(2, step - 2);
    const chart = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-hidden': 'true' });
    chart.append(svg('line', { x1: 0, x2: width, y1: base + 0.5, y2: base + 0.5, class: 'chart-axis' }));
    chart.append(svg('text', { x: 0, y: 10, class: 'chart-label' }));
    chart.lastChild.textContent = max > 0 ? t('stats.peak', { n: count(max) }) : t('stats.none');
    const bars = [];
    series.forEach((day, index) => {
      const x = index * step + 1;
      const value = day[key];
      if (value > 0) {
        const barHeight = Math.max(2, ((base - top) * value) / peak);
        const y = base - barHeight;
        const r = Math.min(4, barWidth / 2, barHeight);
        bars.push(
          svg('path', {
            class: 'chart-bar',
            d: `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + barWidth - r}Q${x + barWidth},${y} ${x + barWidth},${y + r}V${base}Z`,
          }),
        );
      }
      const target = svg('rect', {
        x: index * step,
        y: 0,
        width: step,
        height,
        class: 'chart-target',
        tabindex: 0,
        'aria-label': `${shortDate(day.day)}: ${count(value)} ${unit}`,
      });
      const show = () => {
        tip.textContent = `${shortDate(day.day)} · ${count(value)} ${unit}`;
        tip.hidden = false;
        const left = Math.min(Math.max(0, index * step + step / 2 - 60), width - 120);
        tip.style.left = `${left}px`;
      };
      target.addEventListener('pointerenter', show);
      target.addEventListener('focus', show);
      target.addEventListener('pointerleave', () => {
        tip.hidden = true;
      });
      target.addEventListener('blur', () => {
        tip.hidden = true;
      });
      chart.append(target);
    });
    // Bars go over the targets and let the pointer through to them, so a hovered day stays fully colored.
    chart.append(...bars);
    const first = svg('text', { x: 0, y: height - 2, class: 'chart-label' });
    first.textContent = shortDate(series[0].day);
    const last = svg('text', { x: width, y: height - 2, class: 'chart-label', 'text-anchor': 'end' });
    last.textContent = shortDate(series[series.length - 1].day);
    chart.append(first, last);
    box.replaceChildren(chart, tip);
  };
  new ResizeObserver(() => draw()).observe(box);
  queueMicrotask(draw);
  return box;
}

function list(title, rows, cells) {
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, title),
    rows.length === 0
      ? h('p', { class: 'muted' }, t('stats.nothing'))
      : h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'data-table' },
            h(
              'tbody',
              {},
              rows.map((row) =>
                h(
                  'tr',
                  {},
                  cells(row).map((cell) => h('td', {}, cell)),
                ),
              ),
            ),
          ),
        ),
  );
}

export async function statsTab(container) {
  try {
    const stats = await api('/admin/stats');
    const totals = h(
      'div',
      { class: 'stat-grid' },
      tile(t('stats.people'), count(stats.people.total), t('stats.active', { n: count(stats.people.active) })),
      tile(t('stats.teams'), count(stats.teams)),
      tile(
        t('stats.artifacts'),
        count(stats.artifacts.live),
        t('stats.artifactsNote', { deleted: count(stats.artifacts.deleted), blocked: count(stats.artifacts.blocked) }),
      ),
      tile(t('stats.versions'), count(stats.versions)),
      tile(
        t('stats.storage'),
        formatBytes(stats.storage.counted),
        t('stats.stored', { bytes: formatBytes(stats.storage.stored) }),
      ),
      tile(t('stats.reclaimed'), formatBytes(stats.storage.reclaimed), t('stats.period', { days: stats.days })),
    );
    const table = h(
      'details',
      { class: 'chart-table' },
      h('summary', {}, t('stats.asTable')),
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
              [t('stats.day'), t('stats.publishes'), t('stats.views')].map((label) => h('th', { scope: 'col' }, label)),
            ),
          ),
          h(
            'tbody',
            {},
            [...stats.activity]
              .reverse()
              .map((day) =>
                h(
                  'tr',
                  {},
                  h('td', {}, shortDate(day.day)),
                  h('td', {}, count(day.publishes)),
                  h('td', {}, count(day.views)),
                ),
              ),
          ),
        ),
      ),
    );
    fill(
      container,
      totals,
      h(
        'section',
        { class: 'card' },
        h('h2', { class: 'card-title' }, t('stats.publishesPerDay')),
        barChart(stats.activity, 'publishes', t('stats.publishesUnit')),
        h('h2', { class: 'card-title' }, t('stats.viewsPerDay')),
        barChart(stats.activity, 'views', t('stats.viewsUnit')),
        table,
      ),
      list(t('stats.topViewed', { days: stats.days }), stats.topViewed, (row) => [
        h('a', { href: `/v/${row.id}` }, row.title),
        h('span', { class: 'muted' }, row.owner),
        count(row.views),
      ]),
      list(t('stats.largest'), stats.largest, (row) => [
        h('a', { href: `/v/${row.id}` }, row.title),
        h('span', { class: 'muted' }, row.owner),
        formatBytes(row.bytes),
      ]),
      list(t('stats.topPeople'), stats.topPeople, (row) => [
        row.name && row.name !== row.email ? row.name : row.email,
        h('span', { class: 'muted' }, row.name && row.name !== row.email ? row.email : ''),
        formatBytes(row.bytes),
      ]),
      list(t('stats.topTeams'), stats.topTeams, (row) => [
        row.name,
        h('span', { class: 'muted mono' }, row.slug),
        formatBytes(row.bytes),
      ]),
    );
  } catch (error) {
    fill(container, null);
    showError(error);
  }
}
