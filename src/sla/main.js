// sla.html: the SLA dashboard of casedesk in the browser, the same table as `:Cases sla dashboard` in Neovim. The page
// reads the folder of the cases of one area (`…/Cases/SAP_Support/Cases`): below its folder of open cases (`Open` by
// default) each case's `.case.json` and newest `Research/NN_ActivityStream.md`. The Lua core reckons (door `sla`,
// `casedesk.web.sla`); this file reads the files, gives the clock and the zone of the browser, and writes the table.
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
};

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

/** The open cases below the chosen folder, read again (the files change while the page is open). */
async function readTree() {
  const root = sla.folder.handle;
  const name = sla.settings.open;
  const open = await childDir(root, name);
  if (!open) return { at: Date.now(), cases: [], missing: name, root, open: name };
  const dirs = [];
  for await (const e of open.values()) if (e.kind === 'directory' && isCaseFolder(e.name)) dirs.push(e);
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const cases = [];
  for (let i = 0; i < Math.min(dirs.length, MAX_SLA_CASES); i += SLA_READERS) {
    cases.push(...(await Promise.all(dirs.slice(i, i + SLA_READERS).map(readCase))));
  }
  // `root` and `open`: where the cases come from (alarmStep: another folder is a first reading again)
  return { at: Date.now(), cases, more: Math.max(0, dirs.length - MAX_SLA_CASES), root, open: name };
}

// ── reckoning and drawing ────────────────────────────────────────────────────────────────────────────────────────

/** The zone of the browser over the years the cases may span: three years back, one ahead. */
function zone(nowS) {
  const year = 365 * 86400;
  return zoneTransitions(nowS - 3 * year, nowS + year, (ms) => -new Date(ms).getTimezoneOffset());
}

/**
 * `why`: `read` (the files were read again: new alarms are notified, the first reading only as one summary), `tick`
 * (the clock moved on: new alarms are notified), `view` (filters or SLA values changed: the alarms are the new base,
 * nothing is notified, else showing P4 again would notify all of P4 at once).
 */
async function reckon(why = 'view') {
  if (!sla.read || !sla.engine) return;
  const my = ++sla.reckonSeq;
  const read = sla.read;
  const nowS = Math.floor(Date.now() / 1000);
  const blobs = [];
  // copies: the call hands its blobs to the worker (transferred, so detached here), and the same files are reckoned
  // again every minute and with every change of the view
  const cases = read.cases.map((c) => {
    const out = { id: c.id };
    if (c.sidecar) out.sidecar = blobs.push(c.sidecar.slice());
    if (c.stream) out.stream = blobs.push(c.stream.slice());
    return out;
  });
  const s = sla.settings;
  const own = Object.keys(s.levels).length ? { overrides: s.levels } : {};
  const answer = await door('sla', { now: nowS, zone: zone(nowS), cases, ...own, warn_at: s.warnAt, view: { priorities: s.priorities, hide_waiting: s.hideWaiting, sort: s.sort } }, blobs);
  const levels = (await door('sla_levels', { op: 'list', overrides: s.levels })).levels;
  // a newer reckoning started meanwhile: its answer is the one to show
  if (my !== sla.reckonSeq) return;
  sla.answer = answer;
  sla.levelList = levels;
  draw();
  alarm(read, why);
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
  const summary = `${s.priorities.map((d) => `P${d}`).join(' ') || 'keine Priorität'} · ${s.hideWaiting ? 'Wartende ausgeblendet' : 'Wartende sichtbar'} · ${SLA_SORTS[s.sort]}${s.notify ? ' · Meldungen an' : ''}`;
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
            h('td', { class: r.digit ? 'pr' : 'pr dim' }, r.digit ? `P${r.digit}` : 'P?'),
            h('td', { translate: 'no', title: r.title || undefined }, caseButton(r)),
            h('td', { class: 'company', translate: 'no' }, r.company),
            h('td', { class: `hl-${r.ball.hl}` }, ballText(r.ball)),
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
    out.push(
      h('p', { class: 'where' }, 'Ordner ', h('strong', { translate: 'no', id: 'sla-folder' }, sla.folder.name), ' ', h('button', { type: 'button', id: 'sla-repick', onclick: () => chooseFolder() }, 'Anderen wählen …'), ' ', h('button', { type: 'button', id: 'sla-refresh', onclick: () => refresh() }, 'Neu lesen (r)')),
      settingsPanel(),
    );
    if (sla.read?.missing) out.push(h('p', { class: 'hint', id: 'sla-missing' }, 'Im Ordner liegt kein Ordner ', h('span', { translate: 'no' }, sla.read.missing), ' der offenen Fälle (Einstellungen).'));
    out.push(handoverNote(), countsLine(), ...table(), h('p', { class: 'dim legend' }, 'PF: Update im Takt für Produktfehler · ✓ erfüllt · ● im Plan · ▲ knapp · ✖ überfällig · ⏸ steht'));
  }
  main.replaceChildren(...out);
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
    sla.settings.levels = { ...sla.settings.levels, [digit]: r.level };
    saveSettings();
    await redraw();
    say(`P${digit}: eigene SLA-Werte übernommen`);
  } catch (e) {
    fieldError(input, reason(e));
  }
}

async function resetLevel(digit) {
  const { [digit]: _gone, ...rest } = sla.settings.levels;
  sla.settings.levels = rest;
  saveSettings();
  await redraw();
  say(`P${digit}: die SLA-Werte von casedesk.nvim`);
}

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
    if (typeof r.warn_at === 'number') s.warnAt = r.warn_at;
    const v = r.view ?? {};
    if (Array.isArray(v.priorities)) s.priorities = v.priorities;
    if (typeof v.hide_waiting === 'boolean') s.hideWaiting = v.hide_waiting;
    if (typeof v.sort === 'string' && Object.hasOwn(SLA_SORTS, v.sort)) s.sort = v.sort;
    saveSettings();
    await redraw();
    say(`${file.name} übernommen: ${Object.keys(s.levels).length} Prioritäten mit eigenen Werten`);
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
      h('label', { for: input.id }, `P${l.digit} `, h('span', { class: 'dim', translate: 'no' }, l.label)),
      input,
      l.changed ? h('span', { class: 'hl-warn', id: `sla-level-${l.digit}-changed` }, 'geändert') : null,
      l.changed ? h('button', { type: 'button', id: `sla-reset-${l.digit}`, onclick: () => resetLevel(l.digit) }, 'Zurücksetzen') : null,
    );
  });
  const warn = h('input', { type: 'number', id: 'sla-warn', min: '1', max: '99', step: '1', inputmode: 'numeric', value: String(Math.round(s.warnAt * 100)), onchange: (ev) => setWarn(ev.target) });
  const file = h('input', { type: 'file', id: 'sla-import-file', accept: '.json,application/json', hidden: true, onchange: (ev) => importFile(ev.target) });
  return h(
    'div',
    { class: 'levels' },
    h('p', { class: 'dim small' }, 'SLA-Werte je Priorität wie in Neovim: Erstreaktion, Rückmeldung (ohne/mit Produktfehler), Korrektur, etwa 4h 3d/2w 6w (1bd ist ein Geschäftstag).'),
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
  const c = sla.read?.cases.find((x) => x.id === id);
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
  try {
    await sla.kv.put(SLA_FOLDER_KEY, { handle: r.handle });
  } catch (e) {
    console.warn(e);
  }
  await refresh();
}

async function allow() {
  sla.folder.permission = await grantAccess(sla.folder.handle, 'read');
  if (sla.folder.permission === 'granted') await refresh();
  else draw();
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
  if (ev.key === 's') {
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
  } else if (ev.key === 'r') {
    refresh();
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
