// The view Numbers of casedesk.html but its frame: the controls of the range, the totals, the charts of the days, the
// months against the goal and the days as a table, from the series the door `goals` gives (`showNumbers` in main.js
// counts nothing itself either). build/pack.mjs packs this file apart (part `view-numbers`, gzip) and main.js runs it
// the first time the view is wanted:
// the page loads nothing, it only unpacks what it carries. The names of the comment `global` below (but NUMBERS_CSS)
// come from main.js; `VIEW` is what it gives back.
/* global NUMBERS_CSS, h, num, list, st, say, GOAL_METRICS, MAX_RANGE_DAYS, hoursText, formatDay, openCase, isoDay, paceText, dayDate, rangeOf, shiftAnchor, shiftFree, saveSettings, refreshGoalMonth, showNumbers */

/** A count, or a dash where the worklog cannot know it. */
const countText = (n) => (typeof n === 'number' ? num(n) : '–');

/** The case of the work repo behind `AREA/number`, to open it. */
function caseByKey(key) {
  for (const a of list(st.cases?.areas)) for (const g of list(a.groups)) for (const c of list(g.cases)) if (`${c.area}/${c.short}` === key) return c;
  return null;
}

function numbersBody(g) {
  const metric = st.settings.goalMetric;
  const metricWord = GOAL_METRICS.find(([k]) => k === metric)?.[1] ?? metric;
  const days = list(g.days);
  const totals = g.totals ?? {};
  const summary = h(
    'p',
    { class: 'nr-summary', id: 'nr-summary' },
    GOAL_METRICS.map(([k, label]) => `${label} ${countText(totals[k])}`).join(' · '),
    ` · Arbeitszeit ${hoursText(totals.minutes)}`,
  );
  // a note on the days the worklog cannot know: only where the range begins before it
  const unknown = typeof g.worklog_since === 'string' && g.worklog_since > g.since ? h('p', { class: 'hint small' }, `Das Worklog beginnt am ${formatDay(g.worklog_since)}: davor sind geschlossen, bearbeitet und die Arbeitszeit unbekannt (–).`) : !st.worklog ? h('p', { class: 'hint small' }, 'Ohne Worklog-Ordner sind geschlossen, bearbeitet und die Arbeitszeit unbekannt (–).') : null;
  const detail = h('section', { class: 'nr-day', id: 'nr-day', 'aria-live': 'polite' });
  const showDay = (d) => {
    const items = list(d[metric]);
    detail.replaceChildren(
      h('h3', {}, `${formatDay(d.date)}: ${metricWord} ${metric !== 'assigned' && !d.known ? '–' : num(items.length)}`),
      items.length
        ? h('ul', { class: 'case-list' }, items.map((it) => {
            const c = caseByKey(it.case);
            return h('li', {}, c ? h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => openCase(c) }, it.case) : h('span', { translate: 'no' }, it.case), it.state ? h('span', { class: 'dim', translate: 'no' }, ` · ${it.state}`) : null);
          }))
        : null,
      h('p', { class: 'hint small' }, `Arbeitszeit ${d.known ? hoursText(d.minutes) : '–'}`),
    );
  };
  const valueOf = (d) => (metric !== 'assigned' && !d.known ? null : list(d[metric]).length);
  const cases = barChart({ id: 'nr-chart-cases', title: `Fälle je Tag (${metricWord})`, days, value: valueOf, label: (v) => num(v), onPick: showDay });
  const time = barChart({ id: 'nr-chart-time', title: 'Arbeitszeit je Tag (Stunden)', days, value: (d) => (d.known ? d.minutes / 60 : null), label: (v) => hoursText(v * 60), onPick: showDay });
  const months = h(
    'table',
    { class: 'nr-months', id: 'nr-months' },
    h('caption', {}, 'Monate gegen das Ziel'),
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Monat'), GOAL_METRICS.map(([, label]) => h('th', { scope: 'col' }, label)), h('th', { scope: 'col' }, 'Arbeitszeit'), h('th', { scope: 'col' }, `Stand (${metricWord})`))),
    h('tbody', {}, list(g.months).map((m) => {
      const p = m.pace?.[metric];
      const current = m.month === isoDay(new Date()).slice(0, 7);
      return h(
        'tr',
        { class: p && (!m.partial || current) ? `pace-${p.state}` : '' },
        h('th', { scope: 'row' }, m.month, m.partial ? h('span', { class: 'dim' }, ' (Teil)') : null),
        GOAL_METRICS.map(([k]) => h('td', { class: 'num' }, countText(m.counts?.[k]))),
        h('td', { class: 'num' }, hoursText(m.minutes)),
        h('td', {}, !m.partial || current ? paceText(p) : 'nur zum Teil im Zeitraum'),
      );
    })),
  );
  const dayRows = days.map((d) => {
    const v = valueOf(d);
    return h(
      'tr',
      { class: d.workday ? '' : 'off' },
      h('th', { scope: 'row' }, h('button', { type: 'button', class: 'link', onclick: () => showDay(d) }, formatDay(d.date))),
      h('td', { class: 'num' }, v === null ? '–' : num(v)),
      h('td', { class: 'num' }, d.known ? hoursText(d.minutes) : '–'),
      h('td', { translate: 'no' }, list(d[metric]).map((it) => it.case).join(', ')),
    );
  });
  const dayTable = h(
    'details',
    { class: 'nr-days' },
    h('summary', {}, 'Tage als Tabelle'),
    h('table', { id: 'nr-days' }, h('caption', {}, `Fälle (${metricWord}) und Arbeitszeit je Tag`), h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Tag'), h('th', { scope: 'col' }, 'Fälle'), h('th', { scope: 'col' }, 'Arbeitszeit'), h('th', { scope: 'col' }, 'Welche'))), h('tbody', {}, dayRows)),
  );
  return [summary, unknown, cases, time, detail, months, dayTable].filter(Boolean);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  for (const c of children.flat()) if (c !== null && c !== undefined) node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
}

/**
 * One measure over the days as columns: thin, rounded at the top, square on the baseline, a 2px gap between; a day
 * the measure is unknown for has a short dashed mark instead of a column. Each column names its day and value (its
 * `<title>`, the tooltip of the browser); a click shows the cases of the day. The table of the days says the same.
 */
function barChart({ id, title, days, value, label, onPick }) {
  const W = 800;
  const H = 150;
  const top = 18;
  const bottom = 22;
  const n = Math.max(1, days.length);
  const slot = W / n;
  const bar = Math.max(1, Math.min(24, slot - 2));
  const values = days.map(value);
  const max = Math.max(1, ...values.filter((v) => typeof v === 'number'));
  const y = (v) => H - bottom - (v / max) * (H - top - bottom);
  const marks = days.map((d, i) => {
    const v = values[i];
    const x = i * slot + (slot - bar) / 2;
    const name = `${formatDay(d.date)}: ${v === null ? 'unbekannt' : label(v)}`;
    if (v === null) return svg('g', { class: 'unknown' }, svg('title', {}, name), svg('line', { x1: x, x2: x + bar, y1: H - bottom - 3, y2: H - bottom - 3 }));
    const h0 = H - bottom - y(v);
    const r = Math.min(4, bar / 2, h0);
    const path = h0 <= 0 ? '' : `M${x},${H - bottom} V${y(v) + r} Q${x},${y(v)} ${x + r},${y(v)} H${x + bar - r} Q${x + bar},${y(v)} ${x + bar},${y(v) + r} V${H - bottom} Z`;
    return svg(
      'g',
      { class: `col${d.workday ? '' : ' off'}`, 'data-date': d.date },
      svg('title', {}, name),
      // the hit area is the whole slot, taller than the column
      svg('rect', { class: 'hit', x: i * slot, y: top, width: slot, height: H - top - bottom }),
      path ? svg('path', { d: path }) : null,
    );
  });
  // labels: the first of each month, or every Monday in a short range
  const ticks = days
    .map((d, i) => [d, i])
    .filter(([d]) => (days.length > 62 ? d.date.endsWith('-01') : dayDate(d.date)?.getDay() === 1 || days.length <= 7))
    .map(([d, i]) => svg('text', { x: i * slot + slot / 2, y: H - 6, 'text-anchor': 'middle' }, days.length > 62 ? d.date.slice(0, 7) : formatDay(d.date).replace(/\d{4}$/, '')));
  const chart = svg(
    'svg',
    { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-labelledby': `${id}-t`, class: 'bars', preserveAspectRatio: 'none' },
    svg('title', { id: `${id}-t` }, `${title}, höchster Wert ${label(max)}`),
    svg('line', { class: 'base', x1: 0, x2: W, y1: H - bottom, y2: H - bottom }),
    svg('text', { class: 'max', x: 2, y: top - 6 }, label(max)),
    marks,
    ticks,
  );
  chart.addEventListener('click', (ev) => {
    const g = ev.target.closest?.('g.col, g.unknown');
    const i = g ? [...chart.querySelectorAll('g.col, g.unknown')].indexOf(g) : -1;
    if (i >= 0) onPick(days[i]);
  });
  return h('figure', { class: 'nr-chart', id }, h('figcaption', {}, title), chart);
}

/** The range, the way of counting and the band: one row above the charts. */
function numbersControls(kind, range, anchor) {
  // the range on show, as showNumbers keeps it (every change draws the view anew, with new controls)
  const here = { kind, anchor, until: kind === 'free' ? range.until : undefined };
  const kinds = [
    ['week', 'Woche'],
    ['month', 'Monat'],
    ['quarter', 'Quartal'],
    ['year', 'Jahr'],
    ['free', 'Frei'],
  ];
  const kindSel = h('select', { id: 'nr-kind', onchange: () => {
    st.settings.goalKind = kindSel.value;
    saveSettings();
    showNumbers({ kind: kindSel.value, anchor, until: range.until });
  } }, kinds.map(([k, label]) => h('option', { value: k, selected: k === kind ? true : undefined }, label)));
  const move = (dir) => {
    if (kind !== 'free') return showNumbers({ kind, anchor: shiftAnchor(kind, anchor, dir) });
    // a free range moves by its own length, both ends (it keeps its days)
    const r = shiftFree(range.since, range.until, dir);
    showNumbers({ kind, anchor: r.since, until: r.until });
  };
  const free =
    kind === 'free'
      ? (() => {
          const from = h('input', { type: 'date', id: 'nr-since', value: range.since, 'aria-label': 'Von' });
          const to = h('input', { type: 'date', id: 'nr-until', value: range.until, 'aria-label': 'Bis' });
          const apply = () => {
            if (!rangeOf('free', from.value, to.value)) return say(`Ein freier Zeitraum geht von einem Tag bis zu einem späteren, höchstens ${num(MAX_RANGE_DAYS)} Tage.`);
            showNumbers({ kind: 'free', anchor: from.value, until: to.value });
          };
          from.addEventListener('change', apply);
          to.addEventListener('change', apply);
          return [from, h('span', { 'aria-hidden': 'true' }, '–'), to];
        })()
      : null;
  const metric = h(
    'fieldset',
    { class: 'nr-metric' },
    h('legend', {}, 'Zählt'),
    GOAL_METRICS.map(([k, label]) =>
      h('label', {}, h('input', { type: 'radio', name: 'nr-metric', value: k, checked: k === st.settings.goalMetric ? true : undefined, onchange: () => {
        st.settings.goalMetric = k;
        saveSettings();
        showNumbers(here);
      } }), ` ${label}`),
    ),
  );
  const bound = (id, label, key) =>
    h('label', { for: id }, `${label} `, h('input', { type: 'number', id, min: '1', max: '1000', step: '1', value: String(st.settings[key]), inputmode: 'numeric', onchange: (ev) => {
      const v = Number(ev.target.value);
      const low = key === 'goalLow' ? v : st.settings.goalLow;
      const high = key === 'goalHigh' ? v : st.settings.goalHigh;
      if (!Number.isInteger(v) || v < 1 || v > 1000 || high < low) {
        ev.target.value = String(st.settings[key]);
        return say('Das Band geht von einer ganzen Zahl bis zu einer gleichen oder größeren, 1 bis 1000.');
      }
      st.settings[key] = v;
      saveSettings();
      refreshGoalMonth().then(async () => {
        // the view is drawn anew with new controls: the one the user has moved to meanwhile keeps the focus
        const at = document.activeElement?.id;
        await showNumbers(here);
        if (at) document.getElementById(at)?.focus();
      });
    } }));
  return h(
    'div',
    { class: 'nr-controls' },
    h('label', { for: 'nr-kind' }, 'Zeitraum '),
    kindSel,
    h('button', { type: 'button', id: 'nr-prev', onclick: () => move(-1) }, '‹ Zurück'),
    h('span', { class: 'nr-range', id: 'nr-range' }, `${formatDay(range.since)} – ${formatDay(range.until)}`),
    h('button', { type: 'button', id: 'nr-next', onclick: () => move(1) }, 'Vor ›'),
    free,
    metric,
    h('span', { class: 'nr-band' }, 'Ziel im Monat: ', bound('nr-low', 'von', 'goalLow'), bound('nr-high', 'bis', 'goalHigh')),
  );
}

document.head.append(h('style', {}, NUMBERS_CSS));

const VIEW = { controls: numbersControls, body: numbersBody };
