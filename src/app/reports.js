// The view Berichte of casedesk.html: the time reports casedesk.nvim writes (`:Cases report month`, `:Cases report
// year`, docs/zeit-report.md): a year as the course of its months (`jahr.json`, zeit-jahr/1), a month by day and by
// case (`JJJJ-MM.json`, zeit-report/1). The page computes nothing: the core checks each file (door `report`, the check
// `casedesk.web.report_check` handed over from this part, REPORT_CHECK) and an invalid one is refused with its reasons,
// never shown in part; the figures are the report's. build/pack.mjs packs this file apart (part `view-reports`, gzip)
// and main.js runs it the first time the view is wanted (`showReports`). The names of the comment `global` below (but
// REPORTS_CSS and REPORT_CHECK) come from main.js; `VIEW` is what it gives back. The folder's handle is kept
// (IndexedDB, like the worklog's), the reports only in this page's memory while they are on show.
/* global REPORTS_CSS, REPORT_CHECK, h, nt, $, st, say, door, list, num, errText, formatDay, closeLog, dropPreview, navCommit, renderWhere, renderSidebar, renderStatus, pickFolder, displayName, permissionOf, grantAccess, busy */

const REPORTS_KEY = 'reports';
/** A report is a small file; anything bigger is no report of casedesk.nvim. */
const REPORT_MAX_BYTES = 4 * 1024 * 1024;
const MONTH_NAMES = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const SOURCE_WORDS = { worklog: 'Worklog', calendar: 'Kalender', booked: 'Gebucht' };
const SOURCE_STATES = { ok: 'vollständig', partial: 'nur zum Teil', missing: 'fehlt' };
const BOOKED_HINT =
  'Gebuchte Zeit (ServiceNow) ist nur eine Annäherung: sie zählt am Tag der Buchung, ein kurzer Zeitraum stimmt deshalb schlechter als ein ganzer Monat, und im Zweifel ist eher mehr gebucht. Keine der drei Zeiten gilt als die richtige.';

/** The report folder: `{ handle, name, permission }`, read from IndexedDB the first time the view opens. */
let reportsDir;
/** Whether the core has the check already (it is handed over once per page). */
let checkGiven = false;

const monthName = (m) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1] ?? m} ${m.slice(0, 4)}`;
/** Minutes as `h:mm`; unknown (`null`) is a dash, never zero. */
const minText = (v) => (typeof v === 'number' ? `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}` : '–');
/** The difference calendar minus booked with its sign: more in the calendar than booked is `+`. */
const diffText = (v) => (typeof v === 'number' ? `${v > 0 ? '+' : v < 0 ? '−' : '±'}${minText(Math.abs(v))}` : '–');
const countText = (v) => (typeof v === 'number' ? num(v) : '–');

/**
 * The names a report carries for its words (`time_types`, `time_categories` of zeit-report/1, the core has checked
 * them): word -> `{ name, category }`. `null` for a report without the list (one from before it, or written without
 * the tasks engine): its words are shown as they are. The page keeps no list of names of its own.
 */
function reportNames(rows, key) {
  if (!Array.isArray(rows)) return null;
  const names = new Map();
  for (const r of rows) if (typeof r?.[key] === 'string' && typeof r.label?.de === 'string' && r.label.de !== '') names.set(r[key], { name: r.label.de, category: r.category });
  return names;
}
/** A word with its name; one the report has no name for is "unbekannt", in words and not by its look alone. */
const namedWord = (names, word) => names.get(word)?.name ?? h('span', { class: 'report-unknown' }, 'unbekannt');

async function reportsFolder() {
  if (reportsDir === undefined) {
    reportsDir = null;
    try {
      const handle = (await st.kv.get(REPORTS_KEY))?.handle;
      if (handle && handle.kind === 'directory' && typeof handle.values === 'function') {
        reportsDir = { handle, name: displayName(handle.name), permission: await permissionOf(handle, 'read') };
      }
    } catch {
      // no folder kept
    }
  }
  return reportsDir;
}

async function chooseReports() {
  const r = await pickFolder(window, { id: 'casedesk-web-reports', mode: 'read' });
  if (r.kind === 'cancelled') return false;
  if (r.kind !== 'picked') {
    say(`Berichte-Ordner nicht gewählt: ${r.message}`);
    return false;
  }
  reportsDir = { handle: r.handle, name: displayName(r.handle.name), permission: 'granted' };
  await busy(() => st.kv.put(REPORTS_KEY, { handle: r.handle }));
  say(`Berichte-Ordner ${reportsDir.name} gewählt`);
  return true;
}

async function forgetReports() {
  reportsDir = null;
  await busy(() => st.kv.put(REPORTS_KEY, null));
  say('Der Berichte-Ordner ist vergessen.');
}

/**
 * The years of the folder: `REPORTS/` with its year folders `JJJJ/`, or one year folder itself (it holds `jahr.json`
 * or month files). `[{ year, dir }]`, the latest first.
 */
async function reportYears(handle) {
  const years = [];
  let own = false;
  for await (const e of handle.values()) {
    if (e.kind === 'directory' && /^\d{4}$/.test(e.name)) years.push({ year: e.name, dir: e });
    else if (e.kind === 'file' && (e.name === 'jahr.json' || /^\d{4}-\d{2}\.json$/.test(e.name))) own = true;
  }
  if (!years.length && own) {
    const year = /^\d{4}$/.test(handle.name) ? handle.name : null;
    if (year) years.push({ year, dir: handle });
  }
  return years.sort((a, b) => b.year.localeCompare(a.year));
}

/** The files of a year folder: `months` (`JJJJ-MM` -> file handle) and `year` (the handle of `jahr.json`, or null). */
async function yearFiles(dir, year) {
  const months = new Map();
  let yearFile = null;
  for await (const e of dir.values()) {
    if (e.kind !== 'file') continue;
    const m = /^(\d{4}-\d{2})\.json$/.exec(e.name);
    if (m && m[1].startsWith(year)) months.set(m[1], e);
    else if (e.name === 'jahr.json') yearFile = e;
  }
  return { months, year: yearFile };
}

/**
 * One report read and checked by the core: `{ doc }` when it is whole, `{ errors }` when not (the reasons of the core,
 * or why the file could not be read). Only a whole report is decoded for the page.
 */
async function readReport(fileHandle) {
  let bytes;
  try {
    const file = await fileHandle.getFile();
    if (file.size > REPORT_MAX_BYTES) return { errors: [`größer als ${num(REPORT_MAX_BYTES / 1024 / 1024)} MB`] };
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch (e) {
    return { errors: [`nicht gelesen: ${errText(e)}`] };
  }
  // the text first: the bytes move to the worker with the call (they are empty here afterwards)
  const text = new TextDecoder().decode(bytes);
  const blobs = checkGiven ? [bytes] : [bytes, REPORT_CHECK];
  const r = await door('report', checkGiven ? { text: 1 } : { text: 1, check: 2 }, blobs);
  checkGiven = true;
  if (!r.valid) return { errors: list(r.errors).length ? list(r.errors) : ['ungültig'], format: r.format };
  return { doc: JSON.parse(text) };
}

function refused(name, r) {
  return h(
    'div',
    { class: 'report-refused', role: 'alert' },
    h('p', {}, h('strong', {}, `${name} abgelehnt`), r.format && !/^zeit-(report|jahr)\/1$/.test(r.format) ? ` (Version ${r.format} unbekannt)` : '', ':'),
    h('ul', {}, r.errors.map((e) => h('li', { translate: 'no' }, e))),
    h('p', { class: 'hint small' }, 'Ein ungültiger Bericht wird nicht gezeigt, auch nicht zum Teil. Neu schreiben mit ', nt(':Cases report month'), ' bzw. ', nt(':Cases report year'), '.'),
  );
}

/** A table in a region that scrolls on its own and takes the keyboard: its caption names it. */
function tableBox(id, caption, head, rows) {
  return h(
    'div',
    { class: 'report-box', tabindex: '0', role: 'region', 'aria-labelledby': `${id}-caption` },
    h('table', { class: 'report-table', id }, h('caption', { id: `${id}-caption` }, caption), h('thead', {}, h('tr', {}, head.map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, rows)),
  );
}

/**
 * The mark of a difference over the threshold: the core's `over` is read, nothing is computed. Text, not colour alone:
 * an `!` with the word for a screen reader and the threshold in its title.
 */
const overMark = (t, thresholds) =>
  t?.over === true ? h('span', { class: 'report-over', title: typeof thresholds?.diff_min === 'number' ? `Abweichung: mehr als ${thresholds.diff_min} min Differenz` : 'Abweichung' }, h('span', { class: 'report-over-word' }, 'Abweichung '), '!') : null;
/** The note over a table what the mark means; none for a report without a threshold. */
const overHint = (thresholds) =>
  typeof thresholds?.diff_min === 'number'
    ? h('p', { class: 'hint small report-over-hint' }, h('span', { class: 'report-over' }, '!'), ` Abweichung: mehr als ${thresholds.diff_min} min Differenz (zu wenig oder zu viel gebucht).`)
    : null;
const timeCells = (t, thresholds) => [
  h('td', { class: 'num' }, minText(t?.worklog_min)),
  h('td', { class: 'num' }, minText(t?.calendar_min)),
  h('td', { class: 'num' }, minText(t?.booked_min)),
  h('td', { class: `num${t?.over === true ? ' over' : ''}` }, overMark(t, thresholds), diffText(t?.diff_min)),
];
const TIME_HEAD = ['Worklog', 'Kalender', 'Gebucht', 'Differenz'];

function yearBody(doc, months, open) {
  const rows = list(doc.months).map((m) => {
    const running = m.state === 'running';
    const label = [monthName(m.month), running ? h('span', { class: 'report-running' }, ` läuft bis ${formatDay(m.through)}`) : null];
    return h(
      'tr',
      { class: running ? 'running' : '' },
      h('th', { scope: 'row' }, months.has(m.month) ? h('button', { type: 'button', class: 'link', onclick: () => open(m.month) }, ...label) : label),
      timeCells(m.totals, m.thresholds),
      h('td', { class: 'num' }, countText(m.cases?.accepted)),
      h('td', { class: 'num' }, countText(m.cases?.worked)),
      h('td', { class: 'num' }, countText(m.cases?.closed)),
      h('td', { class: 'num' }, minText(m.cases?.avg_min_per_case)),
    );
  });
  return [
    overHint(list(doc.months).find((m) => typeof m.thresholds?.diff_min === 'number')?.thresholds),
    tableBox('report-year', `Monate ${doc.year}`, ['Monat', ...TIME_HEAD, 'Angenommen', 'Bearbeitet', 'Geschlossen', 'Schnitt je Fall'], rows),
    h('p', { class: 'hint small' }, BOOKED_HINT),
  ];
}

function monthBody(doc) {
  const sources = Object.entries(SOURCE_WORDS).map(([k, word]) => {
    const s = doc.sources?.[k];
    const state = SOURCE_STATES[s?.state] ?? s?.state ?? '–';
    return `${word}: ${state}${k === 'booked' && s?.through ? ` (bis ${formatDay(s.through)})` : ''}`;
  });
  const t = doc.totals ?? {};
  const summary = h('p', { class: 'report-summary', id: 'report-summary' }, `Worklog ${minText(t.worklog_min)} · Kalender ${minText(t.calendar_min)} · Gebucht ${minText(t.booked_min)} · Differenz ${diffText(t.diff_min)}`, t.over === true ? h('span', { id: 'report-summary-over' }, ' ', overMark(t, doc.thresholds)) : null);
  const c = doc.cases ?? {};
  const cases = h('p', {}, `Fälle: angenommen ${countText(c.accepted)} · bearbeitet ${countText(c.worked)} · geschlossen ${countText(c.closed)} · Schnitt je Fall ${minText(c.avg_min_per_case)}`);
  const dayRows = [];
  for (const d of list(doc.days)) {
    dayRows.push(h('tr', { class: 'report-day' }, h('th', { scope: 'row' }, formatDay(d.date)), timeCells(d, doc.thresholds)));
    for (const k of list(d.cases)) dayRows.push(h('tr', { class: 'report-case' }, h('th', { scope: 'row', translate: 'no' }, k.case), timeCells(k, doc.thresholds)));
  }
  const types = reportNames(doc.time_types, 'type');
  const categories = reportNames(doc.time_categories, 'category');
  /**
   * The sums by word. With the names of the report: the name first, its word beside it, for a type its category too.
   * `names` null (a report without them): the words as they are, as before.
   */
  const split = (title, id, obj, names, ofTypes) => {
    const entries = Object.entries(obj ?? {});
    if (!entries.length) return null;
    if (!names) return tableBox(id, title, ['Wort', 'Kalender'], entries.map(([w, v]) => h('tr', {}, h('th', { scope: 'row', translate: 'no' }, w), h('td', { class: 'num' }, minText(v)))));
    const category = (w) => {
      const c = names.get(w)?.category;
      return h('td', {}, typeof c === 'string' ? (categories?.get(c)?.name ?? h('span', { translate: 'no' }, c)) : '–');
    };
    return tableBox(
      id,
      title,
      ['Name', 'Wort', ...(ofTypes ? ['Kategorie'] : []), 'Kalender'],
      entries.map(([w, v]) => h('tr', {}, h('th', { scope: 'row' }, namedWord(names, w)), h('td', { class: 'report-word', translate: 'no' }, w), ofTypes ? category(w) : null, h('td', { class: 'num' }, minText(v)))),
    );
  };
  return [
    summary,
    cases,
    h('p', { class: 'hint small' }, `Quellen: ${sources.join(' · ')}.`),
    h('p', { class: 'hint small' }, BOOKED_HINT),
    overHint(doc.thresholds),
    tableBox('report-days', 'Tage und Fälle: die drei Zeiten nebeneinander, Differenz = Kalender − gebucht', ['Tag / Fall', ...TIME_HEAD], dayRows),
    split('Je Zeit-Typ', 'report-types', t.by_type, types, true),
    split('Je Kategorie', 'report-categories', t.by_category, categories, false),
  ].filter(Boolean);
}

/** The view: the folder, a year as its months, or one month; `year`/`month` from the history, else the latest year. */
async function reportsShow({ year, month } = {}) {
  closeLog(true);
  dropPreview();
  st.stream = null;
  navCommit('reports', { ...(year ? { year } : {}), ...(month ? { month } : {}) });
  renderWhere();
  const view = h('div', { class: 'reports-view', id: 'reports-view' }, h('h1', {}, 'Berichte'));
  $('log').replaceChildren(view);
  renderSidebar();
  renderStatus();
  const dir = await reportsFolder();
  const pick = (label) => h('button', { type: 'button', id: 'reports-pick', class: dir ? '' : 'primary', onclick: () => chooseReports().then((done) => done && reportsShow()) }, label);
  if (!dir) {
    view.append(
      h('p', { class: 'hint' }, 'Die Berichte schreibt casedesk.nvim (', nt(':Cases report month'), ', ', nt(':Cases report year'), ') in seinen Report-Ordner (', nt('Zeit/REPORTS'), ' im Vault, darin ein Ordner je Jahr). Den Ordner einmal wählen; die Seite merkt ihn sich wie den Worklog-Ordner.'),
      pick('Berichte-Ordner wählen …'),
    );
    return;
  }
  if (dir.permission !== 'granted') dir.permission = await grantAccess(dir.handle, 'read');
  const bar = h('p', { class: 'reports-folder' }, 'Ordner ', h('strong', { translate: 'no' }, dir.name), ' ', pick('Anderer Ordner …'), ' ', h('button', { type: 'button', id: 'reports-forget', onclick: () => forgetReports().then(() => reportsShow()) }, 'Vergessen'));
  view.append(bar);
  if (dir.permission !== 'granted') {
    view.append(h('p', { class: 'hint' }, 'Kein Zugriff auf den Ordner: ', h('button', { type: 'button', id: 'reports-grant', onclick: () => reportsShow({ year, month }) }, 'Zugriff erlauben')));
    return;
  }
  const out = h('div', { class: 'reports-body', id: 'reports-body', 'aria-live': 'polite' }, h('p', { class: 'hint' }, 'Wird gelesen …'));
  view.append(out);
  try {
    const years = await reportYears(dir.handle);
    if (!years.length) {
      out.replaceChildren(h('p', { class: 'hint' }, 'In diesem Ordner liegt kein Bericht: weder ein Ordner je Jahr noch ', nt('jahr.json'), ' oder ', nt('JJJJ-MM.json'), '.'));
      return;
    }
    const y = years.find((x) => x.year === year) ?? years[0];
    const files = await yearFiles(y.dir, y.year);
    const months = files.months;
    if (!view.isConnected) return;
    const yearSel = h('select', { id: 'reports-year', onchange: () => reportsShow({ year: yearSel.value }) }, years.map((x) => h('option', { value: x.year, selected: x.year === y.year ? true : undefined }, x.year)));
    const head = h('p', { class: 'reports-nav' }, h('label', { for: 'reports-year' }, 'Jahr '), yearSel);
    if (month && months.has(month)) {
      const r = await readReport(months.get(month));
      if (!view.isConnected) return;
      const title = h('h2', { id: 'report-title' }, monthName(month), r.doc?.open ? h('span', { class: 'report-running' }, ` läuft bis ${formatDay(r.doc.through)}`) : null);
      head.append(' ', h('button', { type: 'button', id: 'reports-back-year', onclick: () => reportsShow({ year: y.year }) }, `‹ Jahr ${y.year}`));
      out.replaceChildren(head, title, ...(r.doc ? monthBody(r.doc) : [refused(`${month}.json`, r)]));
      return;
    }
    const r = files.year ? await readReport(files.year) : null;
    if (!view.isConnected) return;
    const open = (m) => reportsShow({ year: y.year, month: m });
    if (!r) {
      const list2 = [...months.keys()].sort().map((m) => h('li', {}, h('button', { type: 'button', class: 'link', onclick: () => open(m) }, monthName(m))));
      out.replaceChildren(head, h('p', { class: 'hint' }, 'Keine ', nt('jahr.json'), ` in ${y.year} (`, nt(':Cases report year'), ' schreibt sie). Die Monate:'), h('ul', {}, list2));
      return;
    }
    out.replaceChildren(head, h('h2', { id: 'report-title' }, `Jahr ${y.year}`), ...(r.doc ? yearBody(r.doc, months, open) : [refused('jahr.json', r)]));
  } catch (e) {
    out.replaceChildren(h('p', { class: 'hint' }, `Nicht gelesen: ${errText(e)}`));
  }
}

document.head.append(h('style', {}, REPORTS_CSS));

const VIEW = { show: reportsShow };
