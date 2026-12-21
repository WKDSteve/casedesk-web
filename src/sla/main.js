// sla.html: the SLA dashboard of casedesk in the browser, the same table as `:Cases sla dashboard` in Neovim. The page
// reads the folder of the cases of one area (`…/Cases/SAP_Support/Cases`): below its folder of open cases (`Open` by
// default) each case's `.case.json` and newest `Research/NN_ActivityStream.md`. The Lua core reckons (door `sla`,
// `casedesk.web.sla`); this file reads the files, gives the clock and the zone of the browser, and writes the table.
// The tab Report is `:Cases sla report`: the cases of every state's folder (a report looks back, so Closed counts),
// counted by the same core (door `sla_report`, `casedesk.sla.report`), per year of the sidecars or all of them.
// What was read stays in this page's memory: IndexedDB `casedesk-web` keeps the folder's handle, localStorage the
// settings of the view.
//
// build/pack.mjs puts `const PAGE = {...}`, appkit-web's folder.js, src/client.js and src/sla/util.js in front of this
// script.
/* global PAGE */

const SLA_SETTINGS_KEY = 'casedesk-web.sla';
const SLA_FOLDER_KEY = 'sla-cases';
/** Largest sidecar and stream the page reads. */
const MAX_SIDECAR_BYTES = 1024 * 1024;
const MAX_STREAM_BYTES = 8 * 1024 * 1024;
/** The most cases one table shows (the core reckons no more at once). */
const MAX_SLA_CASES = 2000;
/** How many case folders are read at the same time. */
const SLA_READERS = 8;

const sla = {
  engine: null,
  kv: null,
  folder: null, // { handle, name, permission }
  // the SLA file of casedesk.nvim (tab SLA-Zeiten): its handle, and what the core read from it (`{ text, tables,
  // problems }` or `{ error }`); the text in memory only
  slaFile: null, // { handle, name }
  times: null,
  read: null, // { at, cases: [{ id, sidecar?: Uint8Array, stream?: Uint8Array }], missing?: string }
  answer: null,
  // the newest reading and reckoning: an older one that finishes later is not drawn (two `r`, the minute, a key)
  readSeq: 0,
  reckonSeq: 0,
  levelList: null, // the levels as the door writes them (door `sla_levels`, `list`)
  settings: SLA_DEFAULTS,
  timer: 0,
  // the clocks at ▲ and ✖ of the last reckoning and what it was read from (alarmStep), in memory only; null before
  // the first reading
  seen: null,
  baseTitle: 'casedesk SLA',
  // the case a notification was clicked for: its row stays marked
  flagged: null,
  // the tab shown: `clocks` (the open cases and their clocks) or `report` (`:Cases sla report`); in memory only
  tab: 'clocks',
  // the report: { read (as readAll gives it), answer (door `sla_report`), year (a text, null: all years) }; read the
  // first time its tab is shown
  report: null,
  reportSeq: 0,
  reportReadSeq: 0,
};

/** The tabs of the page, in their order. */
const SLA_TABS = { clocks: 'Uhren', report: 'Report', times: 'SLA-Zeiten' };
/** IndexedDB key of the SLA file's handle; the largest SLA file the page reads. */
const SLA_FILE_KEY = 'sla-file';
const MAX_SLA_FILE_BYTES = 1024 * 1024;

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}
const $ = (id) => document.getElementById(id);
const errText = (e) => (e && e.name ? `${e.name}: ${e.message}` : String(e));

function say(text) {
  $('sla-status').textContent = text;
}

function loadSettings() {
  try {
    sla.settings = readSlaSettings(JSON.parse(window.localStorage.getItem(SLA_SETTINGS_KEY) ?? 'null'));
  } catch {
    sla.settings = readSlaSettings(null);
  }
}

function saveSettings() {
  try {
    window.localStorage.setItem(SLA_SETTINGS_KEY, JSON.stringify(sla.settings));
  } catch {
    // the settings are not kept; the view still follows them
  }
}

// ── reading the cases ────────────────────────────────────────────────────────────────────────────────────────────

async function childDir(dir, name) {
  try {
    return await dir.getDirectoryHandle(name);
  } catch {
    return null;
  }
}

async function fileBytes(dir, name, max) {
  try {
    const file = await (await dir.getFileHandle(name)).getFile();
    if (file.size > max) return null;
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

/** One case folder: its sidecar and its newest stream, as bytes (the core decodes them). */
async function readCase(dir) {
  // the folder's handle stays in memory for the way to casedesk.html (a click on the case's number)
  const out = { id: dir.name, dir };
  const sidecar = await fileBytes(dir, '.case.json', MAX_SIDECAR_BYTES);
  if (sidecar) out.sidecar = sidecar;
  const research = await childDir(dir, 'Research');
  if (research) {
    const names = [];
    for await (const e of research.values()) if (e.kind === 'file') names.push(e.name);
    const newest = newestStream(names);
    const stream = newest && (await fileBytes(research, newest, MAX_STREAM_BYTES));
    if (stream) out.stream = stream;
  }
  return out;
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });

/** The case folders directly below `dir`, by name. */
async function caseDirs(dir) {
  const dirs = [];
  for await (const e of dir.values()) if (e.kind === 'directory' && isCaseFolder(e.name)) dirs.push(e);
  return dirs.sort(byName);
}

/** The first `MAX_SLA_CASES` of `dirs` read, `SLA_READERS` at a time; `more`: how many were left out. */
async function readCases(dirs) {
  const cases = [];
  for (let i = 0; i < Math.min(dirs.length, MAX_SLA_CASES); i += SLA_READERS) {
    cases.push(...(await Promise.all(dirs.slice(i, Math.min(i + SLA_READERS, MAX_SLA_CASES)).map(readCase))));
  }
  return { cases, more: Math.max(0, dirs.length - MAX_SLA_CASES) };
}

/** The open cases below the chosen folder, read again (the files change while the page is open). */
async function readTree() {
  const root = sla.folder.handle;
  const name = sla.settings.open;
  const open = await childDir(root, name);
  if (!open) return { at: Date.now(), cases: [], missing: name, root, open: name };
  const { cases, more } = await readCases(await caseDirs(open));
  // `root` and `open`: where the cases come from (alarmStep: another folder is a first reading again)
  return { at: Date.now(), cases, more, root, open: name };
}

/**
 * Every case of the area for the report: the case folders below each folder of a state (`Open`, `Closed`, …). Past
 * `MAX_SLA_CASES` the newest are kept (a higher number is a later case), whatever their state.
 */
async function readAll() {
  const root = sla.folder.handle;
  const states = await caseDirs(root);
  const dirs = [];
  for (const state of states) dirs.push(...(await caseDirs(state)));
  dirs.sort((a, b) => byName(b, a));
  const { cases, more } = await readCases(dirs);
  return { at: Date.now(), cases, more, root, states: states.map((s) => s.name) };
}

// ── reckoning and drawing ────────────────────────────────────────────────────────────────────────────────────────

/** The zone of the browser over the years the cases may span: `back` years back (three for open cases), one ahead. */
function zone(nowS, back = 3) {
  const year = 365 * 86400;
  return zoneTransitions(nowS - back * year, nowS + year, (ms) => -new Date(ms).getTimezoneOffset());
}

/**
 * The cases of a reading as the door takes them, each sidecar and stream a blob. Copies: the call hands its blobs to
 * the worker (transferred, so detached here), and the same files are reckoned again.
 */
function caseBlobs(read) {
  const blobs = [];
  const cases = read.cases.map((c) => {
    const out = { id: c.id };
    if (c.sidecar) out.sidecar = blobs.push(c.sidecar.slice());
    if (c.stream) out.stream = blobs.push(c.stream.slice());
    return out;
  });
  return { cases, blobs };
}

/**
 * The SLA profile and window of the settings and the profile's own values, as the doors take them: without own
 * values the core takes the shipped levels of the profile.
 */
function ownLevels() {
  const s = sla.settings;
  const own = ownSlaLevels(s);
  return { profile: s.profile, ...(s.window ? { window: s.window } : {}), ...(Object.keys(own).length ? { overrides: own } : {}) };
}

/**
 * `why`: `read` (the files were read again: new alarms are notified, the first reading only as one summary), `tick`
 * (the clock moved on: new alarms are notified), `view` (filters or SLA values changed: the alarms are the new base,
 * nothing is notified, else showing P4 again would notify all of P4 at once).
 */
async function reckon(why = 'view') {
  if (!sla.read || !sla.engine) return;
  const my = ++sla.reckonSeq;
  // a change of the view stays the new base also when a later reading overtakes its reckoning
  if (why === 'view') sla.viewChanged = true;
  const read = sla.read;
  const nowS = Math.floor(Date.now() / 1000);
  // the same files are reckoned again every minute and with every change of the view
  const { cases, blobs } = caseBlobs(read);
  const s = sla.settings;
  const answer = await door('sla', { now: nowS, zone: zone(nowS), cases, ...ownLevels(), warn_at: s.warnAt, view: { priorities: s.priorities, hide_waiting: s.hideWaiting, sort: s.sort } }, blobs);
  const levels = (await door('sla_levels', { op: 'list', overrides: ownSlaLevels(s), profile: s.profile })).levels;
  // a newer reckoning started meanwhile: its answer is the one to show
  if (my !== sla.reckonSeq) return;
  sla.answer = answer;
  sla.levelList = levels;
  draw();
  alarm(read, sla.viewChanged ? 'view' : why);
  sla.viewChanged = false;
}

/** The report of the cases read for it, for the year chosen (door `sla_report`, as `:Cases sla report [--year N]`). */
async function reckonReport() {
  const r = sla.report;
  if (!r?.read || !sla.engine) return;
  const my = ++sla.reportSeq;
  const nowS = Math.floor(Date.now() / 1000);
  const { cases, blobs } = caseBlobs(r.read);
  // a clock of the report may have started years ago: the zone over ten of them
  const params = { now: nowS, zone: zone(nowS, 10), cases, ...ownLevels() };
  if (r.year) params.year = r.year;
  const answer = await door('sla_report', params, blobs);
  if (my !== sla.reportSeq || r !== sla.report) return;
  r.answer = answer;
  draw();
}

/** Every case of the area read again for the report, and counted. */
async function refreshReport() {
  if (!sla.folder || sla.folder.permission !== 'granted') return draw();
  const year = sla.report?.year ?? null;
  say('Liest alle Fälle des Bereichs für den Report …');
  document.body.dataset.busy = 'true';
  try {
    // its own count: reading the open cases meanwhile (the minute, `r` on the other tab) does not drop this one
    const my = ++sla.reportReadSeq;
    const read = await readAll();
    if (my !== sla.reportReadSeq) return;
    sla.report = { read, answer: null, year };
    draw();
    await reckonReport();
    say(`Report gelesen ${new Date(read.at).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}: ${read.cases.length} Fälle aus ${read.states.length} Ordnern.`);
  } catch (e) {
    say(`Report nicht gelesen: ${errText(e)}`);
    draw();
  } finally {
    delete document.body.dataset.busy;
  }
}

// ── notifications and the title of the tab ───────────────────────────────────────────────────────────────────────
//
// While the tab is open (no service worker on file://): a clock that goes to ▲ or ✖ is notified once, with the case's
// number, the clock and the time only; the title of the tab counts the cases, also without the browser's permission.

const notifySupported = () => typeof Notification === 'function';
const notifyOn = () => sla.settings.notify && notifySupported() && Notification.permission === 'granted';

/** After a reckoning of `read`: the title of the tab, and the notifications of the clocks new at ▲ or ✖. */
function alarm(read, why) {
  const step = alarmStep(sla.seen, sla.answer?.rows, read, why);
  sla.seen = step.state;
  document.title = alarmTitle(step.now, sla.baseTitle);
  if (!notifyOn()) return;
  if (step.summary) notify(step.summary, 'casedesk-sla-summary', null);
  for (const a of step.fresh) notify(alarmNote(a), `casedesk-sla-${a.key}`, a.id);
}

function notify(text, tag, id) {
  try {
    const n = new Notification(text.title, { body: text.body, tag, lang: 'de' });
    n.addEventListener('click', () => {
      window.focus();
      n.close();
      if (id) flagRow(id);
    });
  } catch (e) {
    // Chrome on Android shows notifications through a service worker only
    say(`Keine Meldung möglich: ${errText(e)}`);
  }
}

/** The row of a case marked and brought into view, its number focused (a click on a notification). */
function flagRow(id) {
  sla.flagged = id;
  for (const tr of document.querySelectorAll('#sla-table tr.flagged')) tr.classList.remove('flagged');
  const tr = [...document.querySelectorAll('#sla-table tbody tr')].find((x) => x.dataset.id === id);
  if (!tr) return say(`Fall ${id} ist ausgeblendet (die Filter stehen oben).`);
  tr.classList.add('flagged');
  tr.scrollIntoView({ block: 'center' });
  tr.querySelector('.case-link')?.focus();
}

async function setNotify(input) {
  const s = sla.settings;
  const off = (text) => {
    input.checked = false;
    s.notify = false;
    saveSettings();
    draw();
    say(text);
  };
  if (!input.checked) return off('Keine Meldungen mehr; der Titel des Tabs zählt weiter.');
  if (!notifySupported()) return off('Dieser Browser zeigt keine Meldungen; der Titel des Tabs zählt trotzdem.');
  let permission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = 'denied';
    }
  }
  if (permission !== 'granted') return off('Der Browser erlaubt dieser Seite keine Meldungen (Website-Einstellungen); der Titel des Tabs zählt trotzdem.');
  s.notify = true;
  saveSettings();
  draw();
  say('Meldungen an: eine Uhr, die knapp (▲) oder überfällig (✖) wird, meldet sich, solange dieser Tab offen ist.');
}

function cell(c) {
  const bar = cellBar(c);
  return h('td', { class: `cell hl-${c.hl}` }, h('span', { class: 'glyph', 'aria-hidden': 'true' }, c.glyph), ' ', h('span', { class: 'text' }, cellText(c)), bar ? h('span', { class: 'bar', 'aria-hidden': 'true' }, ` ${bar}`) : null);
}

/** The number of a case: a click opens it in casedesk.html. */
function caseButton(r) {
  return h('button', { type: 'button', class: 'case-link', 'aria-label': `Fall ${r.id} in casedesk.html öffnen`, onclick: () => openCaseRow(r.id) }, r.id);
}

function settingsPanel() {
  const s = sla.settings;
  const change = () => {
    saveSettings();
    redraw();
  };
  const prios = h(
    'fieldset',
    { class: 'prios' },
    h('legend', {}, 'Prioritäten'),
    ['1', '2', '3', '4'].map((d) =>
      h('label', {}, h('input', { type: 'checkbox', id: `sla-p${d}`, checked: s.priorities.includes(d) ? true : undefined, onchange: (ev) => {
        s.priorities = ['1', '2', '3', '4'].filter((x) => (x === d ? ev.target.checked : s.priorities.includes(x)));
        change();
      } }), ` P${d}`),
    ),
  );
  const waiting = h('label', {}, h('input', { type: 'checkbox', id: 'sla-hide-waiting', checked: s.hideWaiting ? true : undefined, onchange: (ev) => {
    s.hideWaiting = ev.target.checked;
    change();
  } }), ' Wartende ausblenden');
  const sort = h('select', { id: 'sla-sort', onchange: (ev) => {
    s.sort = ev.target.value;
    change();
  } }, Object.entries(SLA_SORTS).map(([k, label]) => h('option', { value: k, selected: k === s.sort ? true : undefined }, label)));
  const open = h('input', { type: 'text', id: 'sla-open', value: s.open, spellcheck: 'false', translate: 'no', onchange: (ev) => {
    const next = readSlaSettings({ ...s, open: ev.target.value.trim() });
    if (next.open !== ev.target.value.trim()) {
      ev.target.value = s.open;
      return say('Der Ordner der offenen Fälle ist ein Name ohne Pfad.');
    }
    s.open = next.open;
    saveSettings();
    refresh();
  } });
  const blocked = s.notify && !notifyOn();
  const notifyRow = h(
    'div',
    { class: 'level-row' },
    h('label', {}, h('input', { type: 'checkbox', id: 'sla-notify', checked: s.notify ? true : undefined, onchange: (ev) => setNotify(ev.target) }), ' Meldungen des Browsers'),
    h('span', { class: blocked ? 'hl-warn' : 'dim', id: 'sla-notify-state' }, blocked ? 'vom Browser nicht erlaubt: aus- und wieder einschalten' : 'bei ▲ und ✖, solange der Tab offen ist; nur Nummer, Uhr und Zeit'),
  );
  const summary = `${s.priorities.map((d) => `P${d}`).join(' ') || 'keine Priorität'} · ${s.hideWaiting ? 'Wartende ausgeblendet' : 'Wartende sichtbar'} · ${SLA_SORTS[s.sort]} · Profil ${SLA_PROFILES[s.profile]}${s.window ? ` (${SLA_WINDOWS[s.window]})` : ''}${s.notify ? ' · Meldungen an' : ''}`;
  const details = h(
    'details',
    { id: 'sla-settings', open: s.expanded ? true : undefined, ontoggle: (ev) => {
      s.expanded = ev.target.open;
      saveSettings();
    } },
    h('summary', {}, 'Einstellungen ', h('span', { class: 'dim', id: 'sla-settings-summary' }, summary), h('span', { class: 'dim' }, ' (s)')),
    h('div', { class: 'settings-body' }, prios, h('span', { class: 'dim' }, '(1–4)'), waiting, h('span', { class: 'dim' }, '(w)'), h('label', { for: 'sla-sort' }, 'Reihenfolge '), sort, h('span', { class: 'dim' }, '(o)'), h('label', { for: 'sla-open' }, 'Ordner der offenen Fälle '), open),
    notifyRow,
    levelsBlock(),
  );
  return details;
}

function table() {
  const a = sla.answer;
  const rows = Array.isArray(a?.rows) ? a.rows : [];
  const head = h('thead', {}, h('tr', {}, ['Pr', 'Case', 'Firma', 'Ball', 'Erstreaktion', 'Rückmeldung', 'Korrektur', 'Kunde', 'Gesendet'].map((t) => h('th', { scope: 'col' }, t))));
  const body = h(
    'tbody',
    {},
    rows.map((r) =>
      r.error
        ? h('tr', { class: 'broken', 'data-id': r.id }, h('td', { class: 'dim' }, '–'), h('td', { translate: 'no' }, caseButton(r)), h('td', { colspan: '7', class: 'hl-over' }, `nicht lesbar: ${r.error}`))
        : h(
            'tr',
            { 'data-id': r.id, class: r.id === sla.flagged ? 'flagged' : undefined },
            h('td', { class: r.digit ? 'pr' : 'pr dim' }, prText(r)),
            h('td', { translate: 'no', title: r.title || undefined }, caseButton(r)),
            h('td', { class: 'company', translate: 'no' }, r.company),
            h('td', { class: `hl-${rowBall(r).hl}` }, rowBall(r).text),
            cell(r.first),
            cell(r.update),
            cell(r.fix),
            // the last message of the customer and the last reply sent, as Neovim's columns Kunde and Gesendet
            h('td', { class: 'dim when' }, atText(r.last_customer_at)),
            h('td', { class: 'dim when' }, atText(r.last_reply_sent)),
          ),
    ),
  );
  const empty = rows.length === 0 ? h('p', { class: 'dim', id: 'sla-empty' }, a?.counts?.total ? 'Alle Cases sind ausgeblendet (die Filter stehen oben).' : 'Keine offenen Cases mit SLA.') : null;
  return [h('div', { class: 'table-wrap', role: 'region', tabindex: '0', 'aria-labelledby': 'sla-caption' }, h('table', { id: 'sla-table' }, h('caption', { id: 'sla-caption', class: 'sr' }, 'Offene Cases und ihre SLA-Uhren'), head, body)), empty];
}

function countsLine() {
  const c = sla.answer?.counts;
  if (!c) return null;
  const parts = [`${c.shown} von ${c.total} Cases`, `${c.over} überfällig`, `${c.warn} knapp`];
  if (sla.answer.hidden) parts.push(`${sla.answer.hidden} ausgeblendet`);
  if (c.errors) parts.push(`${c.errors} nicht lesbar`);
  if (sla.read?.more) parts.push(`${sla.read.more} weitere nicht gelesen (höchstens ${MAX_SLA_CASES})`);
  return h('p', { id: 'sla-counts' }, parts.join(' · '));
}

function draw() {
  const main = $('sla-main');
  const out = [];
  if (!sla.folder) {
    out.push(
      h('p', { class: 'hint' }, 'Den Ordner der Fälle eines Bereichs wählen (', h('span', { translate: 'no' }, '…/Cases/SAP_Support/Cases'), '). Die Seite liest darin die offenen Fälle, schickt nichts ins Netz und merkt sich nur den Verweis auf den Ordner.'),
      h('button', { type: 'button', class: 'primary', id: 'sla-pick', onclick: () => chooseFolder() }, 'Fall-Ordner wählen …'),
    );
  } else if (sla.folder.permission !== 'granted') {
    out.push(
      h('p', { class: 'hint' }, 'Chrome fragt bei jedem Besuch nach dem Zugriff auf ', h('span', { translate: 'no' }, sla.folder.name), '.'),
      h('button', { type: 'button', class: 'primary', id: 'sla-allow', onclick: () => allow() }, 'Zugriff erlauben'),
      h('button', { type: 'button', onclick: () => chooseFolder() }, 'Anderen Ordner wählen …'),
    );
  } else {
    const clocks = [settingsPanel()];
    if (sla.read?.missing) clocks.push(h('p', { class: 'hint', id: 'sla-missing' }, 'Im Ordner liegt kein Ordner ', h('span', { translate: 'no' }, sla.read.missing), ' der offenen Fälle (Einstellungen).'));
    clocks.push(countsLine(), ...table(), h('p', { class: 'dim legend' }, 'PF: Update im Takt für Produktfehler · ✓ erfüllt · ● im Plan · ▲ knapp · ✖ überfällig · ⏸ steht'));
    out.push(
      h('p', { class: 'where' }, 'Ordner ', h('strong', { translate: 'no', id: 'sla-folder' }, sla.folder.name), ' ', h('button', { type: 'button', id: 'sla-repick', onclick: () => chooseFolder() }, 'Anderen wählen …'), ' ', h('button', { type: 'button', id: 'sla-refresh', onclick: () => refreshShown() }, 'Neu lesen (r)')),
      handoverNote(),
      tabList(),
      h('div', { role: 'tabpanel', id: 'sla-panel', 'aria-labelledby': `sla-tab-${sla.tab}` }, sla.tab === 'report' ? reportPanel() : sla.tab === 'times' ? timesPanel() : clocks),
    );
  }
  main.replaceChildren(...out);
}

// ── the tabs: the clocks of the open cases, the report ────────────────────────────────────────────────────────────
//
// A tablist as casedesk.html's (role tab, `aria-selected`); the arrow keys move between the tabs (`focusgroup` is not
// yet in every browser of the target), `v` switches from anywhere.

function tabList() {
  const ids = Object.keys(SLA_TABS);
  const move = (ev) => {
    const i = ids.indexOf(sla.tab);
    const next = { ArrowRight: ids[(i + 1) % ids.length], ArrowLeft: ids[(i + ids.length - 1) % ids.length], Home: ids[0], End: ids[ids.length - 1] }[ev.key];
    if (!next) return;
    ev.preventDefault();
    showTab(next, true);
  };
  // a tablist holds its tabs and nothing else: the hint of the key stands beside it
  return h(
    'div',
    { class: 'tabs' },
    h(
      'div',
      { class: 'tablist', role: 'tablist', 'aria-label': 'Ansicht', onkeydown: move },
      ids.map((id) =>
        h('button', { type: 'button', role: 'tab', class: 'tab', id: `sla-tab-${id}`, 'aria-selected': String(id === sla.tab), tabindex: id === sla.tab ? '0' : '-1', onclick: () => showTab(id) }, SLA_TABS[id]),
      ),
    ),
    h('span', { class: 'dim' }, '(v)'),
  );
}

/** Show a tab; the report is read the first time it is shown. `focus`: the tab gets the focus (arrow keys). */
function showTab(id, focus = false) {
  if (!Object.hasOwn(SLA_TABS, id)) return;
  sla.tab = id;
  draw();
  if (focus) $(`sla-tab-${id}`)?.focus();
  if (id === 'report' && !sla.report) refreshReport();
  if (id === 'times' && !sla.times && sla.slaFile) readTimes();
}

/** `r` and the button: read again what the tab shown is made of. */
function refreshShown() {
  if (sla.tab === 'times') return sla.slaFile ? readTimes() : undefined;
  return sla.tab === 'report' ? refreshReport() : refresh();
}

// ── the report: `:Cases sla report` ──────────────────────────────────────────────────────────────────────────────

/** A table of the report in its scrolling region, named by its caption. */
function reportTable(id, caption, heads, rows) {
  return h(
    'div',
    { class: 'table-wrap', role: 'region', tabindex: '0', 'aria-labelledby': `${id}-caption` },
    h('table', { id, class: 'report-table' }, h('caption', { id: `${id}-caption` }, caption), h('thead', {}, h('tr', {}, heads.map((t) => h('th', { scope: 'col', class: /^(Eingehalten|Gerissen|Quote|Ohne Antwort)$/.test(t) ? 'num' : undefined }, t)))), h('tbody', {}, rows)),
  );
}

/** The cells of a count: met, missed, the quote, the ones without a reply. */
function countCells(g) {
  return [h('td', { class: 'num' }, String(g.met)), h('td', { class: g.missed ? 'num hl-over' : 'num' }, String(g.missed)), h('td', { class: 'num quote' }, permilleText(g.permille)), h('td', { class: 'num dim' }, String(g.nodata))];
}

function reportPanel() {
  const r = sla.report;
  const a = r?.answer;
  const years = Array.isArray(a?.years) ? a.years : [];
  const choose = async (ev) => {
    r.year = ev.target.value || null;
    try {
      await reckonReport();
    } catch (e) {
      say(`Nicht gerechnet: ${errText(e)}`);
    }
  };
  const year = h(
    'select',
    { id: 'sla-year', disabled: a ? undefined : true, onchange: choose },
    h('option', { value: '' }, 'Alle Jahre'),
    // a year chosen before that no case names any more stays choosable
    [...new Set([...years, ...(r?.year ? [r.year] : [])])].sort().map((y) => h('option', { value: y, selected: y === r?.year ? true : undefined }, y)),
  );
  const out = [h('div', { class: 'report-head' }, h('label', { for: 'sla-year' }, 'Jahr '), year, h('span', { class: 'dim' }, ' nach dem Feld year der .case.json'))];
  if (!a) return [...out, h('p', { class: 'dim', id: 'sla-report-wait' }, r?.read ? 'Rechnet …' : 'Liest alle Fälle des Bereichs …')];

  const parts = [`${a.cases} Cases mit Priorität`, `aus ${r.read.states.length} Ordnern (${r.read.states.join(', ') || 'keiner'})`];
  if (a.broken.length) parts.push(`${a.broken.length} nicht lesbar`);
  if (r.read.more) parts.push(`${r.read.more} weitere nicht gelesen (höchstens ${MAX_SLA_CASES})`);
  out.push(
    h('p', { id: 'sla-report-counts' }, parts.join(' · ')),
    h('p', { class: 'dim small' }, 'Meine Sicht, keine SNOW-Wahrheit — nur so gut wie last_reply_sent gepflegt ist. Eine Erstreaktion ohne last_reply_sent nach ihrem Anker zählt nicht in die Quote, sondern unter „Ohne Antwort“. Mit den SLA-Werten der Einstellungen (Reiter Uhren).'),
  );
  if (a.groups.length === 0) {
    out.push(h('p', { class: 'dim', id: 'sla-report-empty' }, r.year ? `Keine Erstreaktion in ${r.year}.` : 'Keine Erstreaktion in diesen Fällen.'));
  } else {
    out.push(
      reportTable('sla-report-groups', 'Erstreaktion je Priorität und Anker', ['Pr', 'Anker', 'Eingehalten', 'Gerissen', 'Quote', 'Ohne Antwort'], a.groups.map((g) => h('tr', {}, h('td', { class: 'pr' }, `P${g.digit}`), h('td', {}, g.label), ...countCells(g)))),
      reportTable('sla-report-months', 'Je Monat, in dem die Uhr anlief', ['Monat', 'Pr', 'Anker', 'Eingehalten', 'Gerissen', 'Quote', 'Ohne Antwort'], a.months.map((m) => h('tr', {}, h('td', {}, m.month), h('td', { class: 'pr' }, `P${m.digit}`), h('td', {}, m.label), ...countCells(m)))),
    );
    out.push(
      a.outliers.length
        ? reportTable('sla-report-outliers', 'Ausreißer (gerissen), die spätesten zuerst', ['Case', 'Pr', 'Anker', 'Beginn', 'Frist', 'Verspätung'], a.outliers.map((o) => h('tr', { 'data-id': o.id }, h('td', { translate: 'no' }, caseButton(o)), h('td', { class: 'pr' }, `P${o.digit}`), h('td', {}, o.label), h('td', { class: 'when' }, formatAt(o.since, true)), h('td', { class: 'when' }, formatAt(o.deadline, true)), h('td', { class: 'hl-over' }, `+${formatDuration(o.delta)}`))))
        : h('p', { class: 'dim', id: 'sla-report-no-outliers' }, 'Keine Erstreaktion gerissen.'),
    );
  }
  if (a.broken.length) out.push(h('ul', { id: 'sla-report-broken', class: 'small' }, a.broken.map((b) => h('li', {}, h('span', { translate: 'no' }, b.id), ` nicht lesbar: ${b.error}`))));
  return out;
}

// ── own SLA values and the warning threshold ─────────────────────────────────────────────────────────────────────
//
// Typed and shown as in Neovim (door `sla_levels`, `casedesk.sla.level_text`): one line per priority, `4h 3d/2w 6w`
// (first response, update without/with a product defect, fix). Kept as seconds in the settings of the view; an
// `sla-dashboard.json` of Neovim can be loaded by hand.

/** One call of the door; an error answer throws. */
async function door(method, params, blobs) {
  const r = await sla.engine.call(method, params, blobs);
  const doc = JSON.parse(r.text);
  if (r.code) throw new Error(`${r.code}: ${doc.message}`);
  return doc;
}

/** Say at a field what is wrong: the text after it, `aria-invalid`, the field described by it. */
function fieldError(input, text) {
  clearFieldError(input);
  const id = `${input.id}-error`;
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', id);
  input.after(h('p', { class: 'field-error hl-over', id, role: 'alert' }, text));
}

function clearFieldError(input) {
  input.removeAttribute('aria-invalid');
  input.removeAttribute('aria-describedby');
  document.getElementById(`${input.id}-error`)?.remove();
}

/** The reason of the core, without the code in front. */
const reason = (e) => errText(e).replace(/^Error: (bad_request: )?/, '');

async function setLevel(digit, input) {
  clearFieldError(input);
  try {
    const r = await door('sla_levels', { op: 'parse', text: input.value });
    sla.settings = withOwnSlaLevels(sla.settings, { ...ownSlaLevels(sla.settings), [digit]: r.level });
    saveSettings();
    await redraw();
    say(`${levelTag(digit)}: eigene SLA-Werte übernommen`);
  } catch (e) {
    fieldError(input, reason(e));
  }
}

async function resetLevel(digit) {
  const { [digit]: _gone, ...rest } = ownSlaLevels(sla.settings);
  sla.settings = withOwnSlaLevels(sla.settings, rest);
  saveSettings();
  await redraw();
  say(`${levelTag(digit)}: die SLA-Werte von casedesk.nvim`);
}

/** Count by another SLA profile, or in another window (as `:Cases sla profile` and `:Cases sla window`). */
async function setProfile(name) {
  if (!Object.hasOwn(SLA_PROFILES, name) || name === sla.settings.profile) return;
  sla.settings = { ...sla.settings, profile: name };
  saveSettings();
  await redraw();
  say(`SLA-Profil ${SLA_PROFILES[name]}`);
}

async function setWindow(w) {
  if (!Object.hasOwn(SLA_WINDOWS, w) || w === sla.settings.window) return;
  sla.settings = { ...sla.settings, window: w };
  saveSettings();
  await redraw();
  say(`Fenster: ${SLA_WINDOWS[w]}`);
}

/** The next of a list after `now`, from the start after the last. */
const nextOf = (list, now) => list[(list.indexOf(now) + 1) % list.length];

async function setWarn(input) {
  clearFieldError(input);
  const v = Number(input.value);
  if (!Number.isInteger(v) || v < 1 || v > 99) return fieldError(input, 'Eine ganze Zahl von 1 bis 99.');
  sla.settings.warnAt = v / 100;
  saveSettings();
  await redraw();
}

/** An `sla-dashboard.json` of Neovim, picked by hand: its values, its threshold and its view, checked by the door. */
async function importFile(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 1024 * 1024) return say(`${file.name}: zu groß für eine sla-dashboard.json`);
  try {
    const r = await door('sla_levels', { op: 'import', blob: 1 }, [new Uint8Array(await file.arrayBuffer())]);
    const s = sla.settings;
    s.levels = readSlaLevels(r.overrides);
    s.profileLevels = {};
    for (const [name, own] of Object.entries(r.profiles ?? {})) {
      const clean = readSlaLevels(own);
      if (name !== 'sap' && Object.hasOwn(SLA_PROFILES, name) && Object.keys(clean).length) s.profileLevels[name] = clean;
    }
    if (typeof r.profile === 'string' && Object.hasOwn(SLA_PROFILES, r.profile)) s.profile = r.profile;
    if (typeof r.warn_at === 'number') s.warnAt = r.warn_at;
    const v = r.view ?? {};
    if (Array.isArray(v.priorities)) s.priorities = v.priorities;
    if (typeof v.hide_waiting === 'boolean') s.hideWaiting = v.hide_waiting;
    if (typeof v.sort === 'string' && Object.hasOwn(SLA_SORTS, v.sort)) s.sort = v.sort;
    saveSettings();
    await redraw();
    const own = Object.keys(s.levels).length + Object.values(s.profileLevels).reduce((n, l) => n + Object.keys(l).length, 0);
    say(`${file.name} übernommen: ${own} Prioritäten mit eigenen Werten, Profil ${SLA_PROFILES[s.profile]}`);
  } catch (e) {
    say(`${file.name} nicht übernommen: ${reason(e)}`);
  }
}

function levelsBlock() {
  const s = sla.settings;
  const rows = (sla.levelList ?? []).map((l) => {
    const input = h('input', { type: 'text', id: `sla-level-${l.digit}`, value: l.text, size: '18', autocomplete: 'off', spellcheck: 'false', translate: 'no', onchange: (ev) => setLevel(l.digit, ev.target) });
    return h(
      'div',
      { class: 'level-row' },
      h('label', { for: input.id }, `${levelTag(l.digit)} `, h('span', { class: 'dim', translate: 'no' }, l.label)),
      input,
      l.changed ? h('span', { class: 'hl-warn', id: `sla-level-${l.digit}-changed` }, 'geändert') : null,
      l.changed ? h('button', { type: 'button', id: `sla-reset-${l.digit}`, onclick: () => resetLevel(l.digit) }, 'Zurücksetzen') : null,
    );
  });
  const warn = h('input', { type: 'number', id: 'sla-warn', min: '1', max: '99', step: '1', inputmode: 'numeric', value: String(Math.round(s.warnAt * 100)), onchange: (ev) => setWarn(ev.target) });
  const file = h('input', { type: 'file', id: 'sla-import-file', accept: '.json,application/json', hidden: true, onchange: (ev) => importFile(ev.target) });
  // a few exclusive choices, all in view: radio buttons in a fieldset whose legend names the choice
  const radios = (id, legend, choices, now, pick, key) =>
    h(
      'fieldset',
      { class: 'prios', id },
      h('legend', {}, legend),
      Object.entries(choices).map(([value, label]) =>
        h('label', {}, h('input', { type: 'radio', name: id, id: `${id}-${value || 'own'}`, value, checked: value === now ? true : undefined, onchange: (ev) => ev.target.checked && pick(value) }), ` ${label}`),
      ),
      h('span', { class: 'dim' }, ` (${key})`),
    );
  return h(
    'div',
    { class: 'levels' },
    radios('sla-profile', 'SLA-Profil', SLA_PROFILES, s.profile, setProfile, 'p'),
    radios('sla-window', 'Fenster von Erstreaktion und Rückmeldung', SLA_WINDOWS, s.window, setWindow, 'f'),
    h('p', { class: 'dim small' }, 'SLA-Werte je Priorität wie in Neovim: Erstreaktion, Rückmeldung (ohne/mit Produktfehler), Korrektur, etwa 4h 3d/2w 6w (1bd ist ein Geschäftstag, - keine Uhr).'),
    rows,
    h(
      'div',
      { class: 'level-row' },
      h('label', { for: 'sla-warn' }, 'Warnschwelle '),
      warn,
      h('span', {}, ' % des Budgets'),
      s.warnAt !== SLA_DEFAULTS.warnAt
        ? h('button', { type: 'button', id: 'sla-warn-reset', onclick: () => {
            s.warnAt = SLA_DEFAULTS.warnAt;
            saveSettings();
            redraw();
          } }, 'Zurücksetzen')
        : null,
    ),
    h('div', { class: 'level-row' }, file, h('button', { type: 'button', id: 'sla-import', onclick: () => file.click() }, 'sla-dashboard.json laden …')),
  );
}

// ── the tab SLA-Zeiten: the SLA file of casedesk.nvim, shown and changed cell by cell ──────────────────────────────
//
// `sla_file` of casedesk.nvim (`SLA_Times.md` of the work repo): its tables, every section's, as written. A cell
// changed is checked by the core as Neovim reads it (door `sla_file`, `casedesk.sla.file.set_cell`); the core gives the
// text with only that line written anew, the page writes it back. Before a change the file is read again: when it
// changed meanwhile, the page shows it as it is now and writes nothing.

/** Whether the page may `mode` the file; asked within a click or a change, as Chrome wants. */
async function fileAccess(handle, mode) {
  if (typeof handle.queryPermission !== 'function') return 'granted';
  if ((await permissionOf(handle, mode)) === 'granted') return 'granted';
  return grantAccess(handle, mode);
}

/** The bytes of the SLA file, or a reason why not. */
async function slaFileBytes() {
  const f = sla.slaFile;
  if ((await fileAccess(f.handle, 'read')) !== 'granted') return { why: `${f.name}: kein Zugriff erlaubt` };
  try {
    const file = await f.handle.getFile();
    if (file.size > MAX_SLA_FILE_BYTES) return { why: `${f.name}: zu groß für eine SLA-Datei` };
    return { bytes: new Uint8Array(await file.arrayBuffer()) };
  } catch (e) {
    return { why: `${f.name}: ${errText(e)}` };
  }
}

async function chooseSlaFile() {
  if (typeof window.showOpenFilePicker !== 'function') return say('Dieser Browser kann keine Datei zum Schreiben wählen: die Seite braucht Chrome oder Edge.');
  let handle;
  try {
    [handle] = await window.showOpenFilePicker({ id: 'casedesk-web-sla-file', multiple: false, types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md'] } }] });
  } catch (e) {
    if (e?.name !== 'AbortError') say(`Datei nicht gewählt: ${errText(e)}`);
    return;
  }
  sla.slaFile = { handle, name: handle.name };
  sla.times = null;
  try {
    await sla.kv.put(SLA_FILE_KEY, { handle });
  } catch (e) {
    console.warn(e);
  }
  await readTimes();
}

/** A byte order mark, kept as the file has it (an editor of Windows may write one). */
const BOM = String.fromCharCode(0xfeff);

/** The text of the SLA file as it is, a byte order mark included: what a change is compared with and written over. */
const slaText = (bytes) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);

/** Read the SLA file and let the core list its tables. */
async function readTimes() {
  const got = await slaFileBytes();
  if (!got.bytes) {
    sla.times = { error: got.why };
  } else {
    // the text before the call: the door hands the bytes over to the worker, which leaves them empty here
    const text = slaText(got.bytes);
    try {
      const r = await door('sla_file', { op: 'tables', blob: 1 }, [got.bytes]);
      sla.times = { text, tables: slaList(r.tables), problems: slaList(r.problems) };
    } catch (e) {
      sla.times = { error: reason(e) };
    }
  }
  if (sla.tab === 'times') draw();
}

/** One cell changed: checked by the core, written back; the file as it is now when it changed meanwhile. */
async function setTimeCell(line, col, input) {
  clearFieldError(input);
  const f = sla.slaFile;
  if ((await fileAccess(f.handle, 'readwrite')) !== 'granted') return fieldError(input, `${f.name}: Schreiben nicht erlaubt`);
  const got = await slaFileBytes();
  if (!got.bytes) return fieldError(input, got.why);
  const before = slaText(got.bytes);
  if (before !== sla.times?.text) {
    await readTimes();
    return say(`${f.name} wurde inzwischen geändert: neu gelesen, nichts geschrieben`);
  }
  let r;
  try {
    r = await door('sla_file', { op: 'set', blob: 1, line, col, value: input.value }, [got.bytes]);
  } catch (e) {
    return fieldError(input, reason(e));
  }
  // the answer of the core comes as text without the mark; the file keeps the one it had
  const text = before.startsWith(BOM) && !r.text.startsWith(BOM) ? BOM + r.text : r.text;
  try {
    const w = await f.handle.createWritable();
    await w.write(text);
    await w.close();
  } catch (e) {
    return fieldError(input, `nicht geschrieben: ${errText(e)}`);
  }
  sla.times = { text, tables: slaList(r.tables), problems: slaList(r.problems) };
  const id = input.id;
  draw();
  $(id)?.focus();
  say(`${f.name}: Zeile ${line} geschrieben`);
}

/** A list of the core's answer; an empty one may come as an object. */
const slaList = (x) => (Array.isArray(x) ? x : []);

function timesPanel() {
  const out = [];
  const f = sla.slaFile;
  out.push(
    h(
      'p',
      { class: 'hint' },
      'Die SLA-Datei von casedesk.nvim (',
      h('span', { translate: 'no' }, 'sla_file'),
      ', etwa ',
      h('span', { translate: 'no' }, 'Workflow/SLA_Times.md'),
      ' im Arbeits-Repo): jede Tabelle, Zelle für Zelle zu ändern. Geprüft wird wie in Neovim (30 min, 1 h, 3 BT, 3 d, 6 w; 24x7 oder Bürozeit); geschrieben wird nur die geänderte Zeile. Neovim liest die Datei beim nächsten Start, die Uhren dieser Seite rechnen mit ihren eigenen Werten.',
    ),
    h(
      'p',
      { class: 'where' },
      f ? ['Datei ', h('strong', { translate: 'no', id: 'sla-file-name' }, f.name), ' '] : null,
      h('button', { type: 'button', id: 'sla-file-pick', class: f ? '' : 'primary', onclick: () => chooseSlaFile() }, f ? 'Andere wählen …' : 'SLA-Datei wählen …'),
      f ? [' ', h('button', { type: 'button', id: 'sla-file-read', onclick: () => readTimes() }, 'Neu lesen (r)')] : null,
    ),
  );
  const t = sla.times;
  if (!f) return out;
  if (!t) return [...out, h('p', { class: 'hint' }, 'Wird gelesen …')];
  if (t.error) return [...out, h('p', { class: 'hint warn', id: 'sla-file-error' }, t.error)];
  if (!t.tables.length) out.push(h('p', { class: 'hint', id: 'sla-file-empty' }, 'Keine Tabelle unter einer Überschrift ## in der Datei.'));
  if (t.problems.length) out.push(h('ul', { class: 'hint warn', id: 'sla-file-problems', 'aria-label': 'Zeilen, die Neovim nicht liest' }, t.problems.map((p) => h('li', {}, p))));
  t.tables.forEach((tbl, ti) => {
    const header = slaList(tbl.header);
    const rows = slaList(tbl.rows).map((row) => {
      const cells = slaList(row.cells);
      return h(
        'tr',
        {},
        header.map((word, ci) => {
          const value = cells[ci] ?? '';
          return h(
            'td',
            {},
            h('input', {
              type: 'text',
              id: `sla-cell-${row.line}-${ci + 1}`,
              value,
              size: String(Math.max(4, value.length + 1)),
              autocomplete: 'off',
              spellcheck: 'false',
              translate: 'no',
              'aria-label': `${tbl.section}, Stufe ${cells[0] ?? row.line}: ${word}`,
              onchange: (ev) => setTimeCell(row.line, ci + 1, ev.target),
            }),
          );
        }),
      );
    });
    out.push(
      h(
        'section',
        { class: 'sla-times', 'aria-labelledby': `sla-times-h-${ti}` },
        h('h2', { id: `sla-times-h-${ti}`, translate: 'no' }, tbl.section),
        h(
          'div',
          { class: 'table-wrap', role: 'region', tabindex: '0', 'aria-labelledby': `sla-times-h-${ti}` },
          h('table', { class: 'sla-times-table' }, h('thead', {}, h('tr', {}, header.map((w) => h('th', { scope: 'col', translate: 'no' }, w)))), h('tbody', {}, rows)),
        ),
      ),
    );
  });
  return out;
}

// ── a case opened in casedesk.html ───────────────────────────────────────────────────────────────────────────────
//
// As Enter in Neovim's dashboard: the number of a row opens the case in the reading copy, casedesk.html. The page hands
// the case folder's handle over a channel of the browser (`casedesk-web.open`); casedesk.html opens it as a folder used
// before. When no casedesk.html answers, the page offers to open it (beside this file) and hands the case over as soon
// as it says it is there. Nothing of the case goes into the address, the title or the storage.

const OPEN_CHANNEL = 'casedesk-web.open';
let openSeq = 0;
let openChannel = null;
/** The case waiting for a casedesk.html to answer: `{ id }`, or null. */
let handover = null;
/** Who waits for a casedesk.html to say it is there. */
const hereWaiters = new Set();

function caseChannel() {
  if (openChannel || typeof BroadcastChannel !== 'function') return openChannel;
  openChannel = new BroadcastChannel(OPEN_CHANNEL);
  openChannel.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || typeof d !== 'object' || d.to !== 'sla') return;
    if (d.type === 'here') {
      const waiting = handover;
      handover = null;
      for (const w of hereWaiters) w(true);
      hereWaiters.clear();
      if (waiting && d.id === null) {
        // a casedesk.html opened on the offer: the case goes to it now
        sendCase(waiting.id);
        draw();
      }
    } else if (d.type === 'opened') {
      if (d.ok) say('Der Fall ist in casedesk.html geöffnet (Tab casedesk).');
      else if (d.error === 'permission') say('casedesk.html fragt nach dem Zugriff auf den Ordner des Falls: dort auf „Fall öffnen“ klicken.');
      else say(`casedesk.html hat den Fall nicht geöffnet: ${d.error ?? ''}`);
    }
  });
  return openChannel;
}


/** Whether a casedesk.html answers within `ms`. */
function casedeskHere(ms) {
  const c = caseChannel();
  if (!c) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (yes) => {
      clearTimeout(timer);
      hereWaiters.delete(done);
      resolve(yes);
    };
    const timer = setTimeout(() => done(false), ms);
    hereWaiters.add(done);
    c.postMessage({ to: 'casedesk', from: 'sla', type: 'hello', id: `sla-hello-${++openSeq}` });
  });
}

function sendCase(id) {
  // a row of the clocks or a miss of the report (read from every state's folder)
  const c = sla.read?.cases.find((x) => x.id === id) ?? sla.report?.read?.cases.find((x) => x.id === id);
  if (!c?.dir) return say(`Der Ordner von ${id} ist nicht mehr gelesen: Neu lesen (r).`);
  caseChannel()?.postMessage({ to: 'casedesk', from: 'sla', type: 'open', id: `sla-open-${++openSeq}`, handle: c.dir, short: id });
  say(`Fall ${id} geht an casedesk.html …`);
}

async function openCaseRow(id) {
  if (!caseChannel()) return say('Dieser Browser kann nicht mit casedesk.html sprechen (kein BroadcastChannel).');
  if (await casedeskHere(800)) return sendCase(id);
  handover = { id };
  draw();
}

/** The offer when no casedesk.html answered: open it, and the case follows. */
function handoverNote() {
  if (!handover) return null;
  return h(
    'div',
    { class: 'handover', id: 'sla-handover', role: 'status' },
    h('span', {}, 'casedesk.html ist nicht offen. '),
    h('button', { type: 'button', class: 'primary', id: 'sla-open-casedesk', onclick: () => {
      window.open(new URL('casedesk.html', window.location.href).href, 'casedesk');
      say('Warte auf casedesk.html: der Fall folgt, sobald die Seite bereit ist.');
    } }, 'casedesk.html öffnen'),
    h('button', { type: 'button', id: 'sla-open-cancel', onclick: () => {
      handover = null;
      draw();
    } }, 'Abbrechen'),
  );
}

// ── the folder, the clock, the keys ──────────────────────────────────────────────────────────────────────────────

async function chooseFolder() {
  const r = await pickFolder(window, { id: 'casedesk-web-sla', mode: 'read' });
  if (r.kind === 'cancelled') return;
  if (r.kind !== 'picked') return say(`Ordner nicht gewählt: ${r.message}`);
  sla.folder = { handle: r.handle, name: displayName(r.handle.name), permission: 'granted' };
  // the report of another folder is read again when its tab shows
  sla.report = null;
  try {
    await sla.kv.put(SLA_FOLDER_KEY, { handle: r.handle });
  } catch (e) {
    console.warn(e);
  }
  await refresh();
  if (sla.tab === 'report') await refreshReport();
}

async function allow() {
  sla.folder.permission = await grantAccess(sla.folder.handle, 'read');
  if (sla.folder.permission !== 'granted') return draw();
  await refresh();
  if (sla.tab === 'report') await refreshReport();
}

/** Read the tree again and reckon. */
async function refresh() {
  if (!sla.folder || sla.folder.permission !== 'granted') return draw();
  say('Liest die Fälle …');
  document.body.dataset.busy = 'true';
  try {
    const my = ++sla.readSeq;
    const read = await readTree();
    // a newer reading started meanwhile: it brings the files to reckon with
    if (my !== sla.readSeq) return;
    sla.read = read;
    await reckon('read');
    say(`Gelesen ${new Date(sla.read.at).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}; die Uhren laufen jede Minute weiter.`);
  } catch (e) {
    say(`Nicht gelesen: ${errText(e)}`);
    draw();
  } finally {
    delete document.body.dataset.busy;
  }
}

/** The same files, the clock moved on (`tick`) or the view changed (`view`, see reckon). */
async function redraw(why = 'view') {
  try {
    if (sla.read) await reckon(why);
    else draw();
    // own SLA values count in the report too; the minute changes nothing there (a reply sent or not is in the files)
    if (why === 'view' && sla.report?.read) await reckonReport();
  } catch (e) {
    say(`Nicht gerechnet: ${errText(e)}`);
  }
}

function keys(ev) {
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const t = ev.target;
  if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName))) return;
  const s = sla.settings;
  if (!sla.folder || sla.folder.permission !== 'granted') return;
  if (ev.key === 'v') {
    showTab(sla.tab === 'report' ? 'clocks' : 'report');
  } else if (ev.key === 'r') {
    refreshShown();
  } else if (sla.tab !== 'clocks') {
    // the keys of the view below belong to the clocks
    return;
  } else if (ev.key === 's') {
    const d = $('sla-settings');
    if (d) d.open = !d.open;
  } else if (/^[1-4]$/.test(ev.key)) {
    s.priorities = s.priorities.includes(ev.key) ? s.priorities.filter((x) => x !== ev.key) : ['1', '2', '3', '4'].filter((x) => x === ev.key || s.priorities.includes(x));
    saveSettings();
    redraw();
  } else if (ev.key === 'w') {
    s.hideWaiting = !s.hideWaiting;
    saveSettings();
    redraw();
  } else if (ev.key === 'o') {
    const order = Object.keys(SLA_SORTS);
    s.sort = order[(order.indexOf(s.sort) + 1) % order.length];
    saveSettings();
    redraw();
  } else if (ev.key === 'p') {
    setProfile(nextOf(Object.keys(SLA_PROFILES), s.profile));
  } else if (ev.key === 'f') {
    setWindow(nextOf(Object.keys(SLA_WINDOWS), s.window));
  } else return;
  ev.preventDefault();
}

async function main() {
  document.body.dataset.state = 'starting';
  sla.baseTitle = document.title || sla.baseTitle;
  for (const icon of PAGE.icons ?? []) document.head.append(Object.assign(document.createElement('link'), { rel: 'icon', ...icon }));
  $('app').replaceChildren(
    h('header', { class: 'top' }, h('h1', {}, 'SLA'), h('p', { id: 'sla-status', class: 'status', role: 'status' })),
    h('main', { id: 'sla-main' }),
    h('footer', { class: 'dim small' }, `Build ${PAGE.build} · ${PAGE.engine}`),
  );
  loadSettings();
  sla.kv = idbKeyValue(indexedDB, 'casedesk-web');
  if (pickerSupport(window) !== 'ok') {
    $('sla-main').replaceChildren(h('p', { class: 'hint' }, 'Dieser Browser kann keine Ordner lesen (File System Access fehlt): die Seite braucht Chrome oder Edge.'));
    document.body.dataset.state = 'fail';
    return;
  }
  try {
    const handle = (await sla.kv.get(SLA_FOLDER_KEY))?.handle;
    if (handle && handle.kind === 'directory' && typeof handle.values === 'function') {
      sla.folder = { handle, name: displayName(handle.name), permission: await permissionOf(handle, 'read') };
    }
  } catch {
    // no folder kept
  }
  try {
    const kept = (await sla.kv.get(SLA_FILE_KEY))?.handle;
    if (kept && kept.kind === 'file' && typeof kept.getFile === 'function') sla.slaFile = { handle: kept, name: kept.name };
  } catch {
    // no SLA file kept
  }
  draw();
  say('Lua-Kern startet …');
  try {
    sla.engine = await startEngine();
  } catch (e) {
    say('Der Lua-Kern startet nicht: ' + errText(e));
    document.body.dataset.state = 'fail';
    return;
  }
  say(`Bereit (${PAGE.engine})`);
  document.body.dataset.state = 'ready';
  document.addEventListener('keydown', keys);
  // the clocks move on: every minute, also in a tab in the background (its title counts and its notifications come
  // when another tab is in front; the browser runs a hidden tab's timer at most once a minute anyway), and at once
  // when the tab comes back
  sla.timer = window.setInterval(() => redraw('tick'), 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') redraw('tick');
  });
  if (sla.folder?.permission === 'granted') await refresh();
}

main();
