// casedesk.html: the reading copy of a case's logs in the browser. A menu bar on top (File / View / Filter / Catalog /
// Settings), the reading copy in the middle, a side bar on the right with the errors, warnings, exceptions, gaps,
// repeats and known messages of the log, each a jump. The keys are those of the reading copy in Neovim.
//
// Every log is parsed, folded, filtered and unfolded by the Lua core of casedesk.nvim in a worker (src/casedesk_web.lua
// is its door); this file only shows what it answers. Nothing of a case goes into the browser's storage: IndexedDB
// `casedesk-web` keeps the handles of the folders used and of the catalog file, localStorage the settings of the view.
//
// build/pack.mjs puts `const PAGE = {...}`, appkit-web's folder.js and folder-input.js, src/client.js and
// src/app/util.js in front of this script.
/* global PAGE */

const SETTINGS_KEY = 'casedesk-web.view';
const CATALOG_KEY = 'catalog';
const WORK_KEY = 'work';
const WORKLOG_KEY = 'worklog';
/** The most worklog text the page reads (all files together; the core reads no more). */
const MAX_WORKLOG_BYTES = 64 * 1024 * 1024;
/** How many case folders are read at the same time (their sidecar and file times). */
const CASE_READERS = 8;
/** Largest sidecar the page reads; a `.case.json` is a few hundred bytes. */
const MAX_META_BYTES = 1024 * 1024;
const DEFAULT_SETTINGS = {
  time: 'original',
  repeats: true,
  mode: 'labelled',
  delta_ms: 250,
  gap_minutes: 5,
  sidebar: true,
  sidebarWidth: 340,
  // the timeline above the reading copy (door `timeline`)
  timeline: true,
  // the numbers of the monthly goal: the band, what counts, the range shown
  goalLow: 25,
  goalHigh: 30,
  goalMetric: 'assigned',
  goalKind: 'month',
  // where the work repo lies on this computer (`E:\repos\Work`): the browser does not tell, the user writes it once
  repoDir: '',
  // how a text goes to the clipboard (door `clip`): rich text, the links written out, or as it is
  copyFormat: 'html',
  // Markdown drawn or as its source: one choice for every view that shows it (preview, knowledge, the windows)
  mdRendered: true,
};
/** The formats of a copy, as `:Markdown copy html|plain|raw` of markdown.nvim. */
const COPY_FORMATS = [
  ['html', 'Rich Text', 'als Rich Text', 'HTML mit dem Markdown als Text daneben: Links, Listen und Tabellen bleiben beim Einfügen in Ticket, Mail oder Chat'],
  ['plain', 'Links ausgeschrieben', 'mit ausgeschriebenen Links', 'Markdown, jeder Link als „Text (Adresse)“: für Felder, die nur Text nehmen'],
  ['raw', 'Normal', 'wie er ist', 'Der Text, wie er ist'],
];
const GOAL_METRICS = [
  ['assigned', 'angenommen'],
  ['closed', 'geschlossen'],
  ['worked', 'bearbeitet'],
];
const TIME_MODES = [
  ['original', 'Original'],
  ['utc', 'UTC'],
  ['relative', 'Relativ'],
];
const PS_MODES = ['labelled', 'all', 'clickable'];
const FILTER_FIELDS = [
  ['text', 'Text'],
  ['level', 'Level'],
  ['source', 'Quelle'],
  ['corr', 'Korrelations-ID'],
  ['dir', 'Richtung (request/response)'],
];
const QUICK_FILTERS = [
  ['Nur Fehler (error, fatal)', { field: 'level', raw: '/^[ef][ra][rt]/' }],
  ['Fehler und Warnungen', { field: 'level', raw: '/^[efw][ra][rta]/' }],
];
const MAX_OPEN_ALL = 2000;

// ── state ────────────────────────────────────────────────────────────────────────────────────────────────────────

const st = {
  engine: null,
  engineStart: null,
  extensions: null,
  kv: null,
  recent: null,
  settings: loadSettings(),
  folder: null, // { handle, name, caseName, logs: [{ path, handle }], dir }
  open: null, // { paths, summary, files: [{ path, handle }] }
  docLinks: null, // the links of the file in the preview, for the side bar: { name, links } (setDocLinks)
  filters: [],
  timeOverride: null, // 'utc' while a merged view shows UTC without the setting saying so
  catalog: null, // { handle, name, text?, permission }
  work: null, // the root of the work repo: { handle, name, permission }
  cases: null, // the door's `cases` answer, `handles` (case key -> folder handle) and `missing` (area folders not found)
  casesBusy: null, // { done, total } while the case folders are read
  worklog: null, // the folder of casedesk.nvim's worklog: { handle, name, permission }; its texts in memory only (`texts`)
  goalMonth: null, // the door's `goal` answer for this month, for the start page
  stream: null, // the Activity Stream shown: { index, view, plain, newestFirst }; memory only, gone with the case
  rows: [], // top-level nodes of the view
  flat: [], // visible nodes in order
  byId: new Map(),
  cursor: 0,
  marks: [], // the positions of the entries marked with m for the diff (gd), oldest first, at most two
  groups: null,
  status: null,
  message: '',
  busy: 0,
};

/** The time mode the view shows: the setting, or UTC for a merged view while the setting is the time as written. */
function viewTime() {
  return st.timeOverride ?? st.settings.time;
}

function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    const s = { ...DEFAULT_SETTINGS };
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (typeof raw[k] === typeof DEFAULT_SETTINGS[k]) s[k] = raw[k];
    if (!TIME_MODES.some(([m]) => m === s.time)) s.time = DEFAULT_SETTINGS.time;
    if (!PS_MODES.includes(s.mode)) s.mode = DEFAULT_SETTINGS.mode;
    if (!GOAL_METRICS.some(([m]) => m === s.goalMetric)) s.goalMetric = DEFAULT_SETTINGS.goalMetric;
    if (!RANGE_KINDS.includes(s.goalKind)) s.goalKind = DEFAULT_SETTINGS.goalKind;
    if (!COPY_FORMATS.some(([f]) => f === s.copyFormat)) s.copyFormat = DEFAULT_SETTINGS.copyFormat;
    const whole = (n) => Number.isInteger(n) && n >= 1 && n <= 1000;
    if (!whole(s.goalLow) || !whole(s.goalHigh) || s.goalHigh < s.goalLow) [s.goalLow, s.goalHigh] = [DEFAULT_SETTINGS.goalLow, DEFAULT_SETTINGS.goalHigh];
    return s;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(st.settings));
  } catch {
    // a browser without storage keeps the settings for this visit only
  }
}

// ── DOM helpers ──────────────────────────────────────────────────────────────────────────────────────────────────

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

const $ = (id) => document.getElementById(id);
/** A name, a path, a key or a command inside a sentence: a translator leaves it alone. */
const nt = (text) => h('span', { translate: 'no' }, text);
const errText = (e) => (e && e.name ? `${e.name}: ${e.message}` : String(e));

function say(text) {
  st.message = text;
  renderStatus();
}

/** Run `fn` with the busy marker on; an error becomes the status message, or goes to `onError` when the caller shows it itself. */
async function busy(fn, onError) {
  st.busy++;
  document.body.dataset.busy = 'true';
  try {
    return await fn();
  } catch (e) {
    if (onError) onError(e);
    else say('Fehler: ' + errText(e));
    console.warn(e);
    return undefined;
  } finally {
    st.busy--;
    if (st.busy === 0) delete document.body.dataset.busy;
  }
}

/** The extensions of logs (door `logfiles`), asked once the core runs: a folder chosen before that waits for it. */
async function logExtensions() {
  if (!st.extensions) {
    if (!st.engineStart) throw new Error('der Lua-Kern ist noch nicht gestartet');
    st.engine ??= await st.engineStart;
    st.extensions = list((await door('logfiles')).extensions);
  }
  return st.extensions;
}

/** One call of the door; an error answer throws. */
async function door(method, params, blobs) {
  if (!st.engine) throw new Error('der Lua-Kern ist noch nicht gestartet');
  const r = await st.engine.call(method, params, blobs);
  const doc = JSON.parse(r.text);
  if (r.code) throw new Error(`${r.code}: ${doc.message}`);
  return doc;
}

const list = (x) => (Array.isArray(x) ? x : []);
/** A count or a size as the language of the page writes it. */
const num = (n) => formatNumber(n, pageLocale());
const size = (n) => formatSize(n, pageLocale());

// ── layout ───────────────────────────────────────────────────────────────────────────────────────────────────────

function layout() {
  const app = $('app');
  app.replaceChildren(
    h(
      'header',
      { class: 'menubar', role: 'menubar', id: 'menubar' },
      menu('file', 'Datei', fileMenu),
      menu('case', 'Fall', caseMenu),
      menu('view', 'Ansicht', viewMenu),
      menu('filter', 'Filter', filterMenu),
      menu('catalog', 'Katalog', catalogMenu),
      menu('settings', 'Einstellungen', settingsMenu),
      h('span', { class: 'where', id: 'where', translate: 'no' }),
    ),
    h(
      'main',
      { class: 'workspace', id: 'workspace' },
      h('section', { id: 'log', class: 'log', tabindex: '0', role: 'tree', 'aria-label': 'Lesekopie' }),
      h('div', { id: 'splitter', class: 'splitter', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Breite der Seitenleiste', tabindex: '0' }),
      // folded, the bar keeps a strip with its button: one click brings it back, whatever the view
      h(
        'aside',
        { id: 'sidebar', class: 'sidebar', 'aria-label': 'Treffer' },
        h('button', { type: 'button', id: 'side-toggle', class: 'side-toggle', 'aria-controls': 'side-body', onclick: () => toggleSidebar() }),
        h('div', { id: 'side-body', class: 'side-body' }),
      ),
    ),
    h('footer', { id: 'status', class: 'status' }),
    h('dialog', { id: 'dialog', class: 'dialog' }),
  );
  applySidebar();
  splitter();
  document.addEventListener('keydown', onKey);
  // the section Tasks of the case: a right click, Shift+F10 and the menu key all come as `contextmenu`
  document.addEventListener('contextmenu', onContextMenu);
  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('.menu')) closeMenus();
  });
  // a dialog with input asks before it drops what was typed, and closes at once when there is nothing: Esc and the back
  // gesture come here (`closedby="none"` is set for those, a browser without it sends `cancel`)
  const d = $('dialog');
  d.addEventListener('cancel', (ev) => {
    if (dialogDirty) {
      ev.preventDefault();
      requestClose();
    }
  });
  d.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && dialogDirty) {
      ev.preventDefault();
      requestClose();
    }
  });
  d.addEventListener('close', () => {
    dialogDirty = null;
  });
}

function applySidebar() {
  const open = st.settings.sidebar;
  $('sidebar').classList.toggle('collapsed', !open);
  $('side-body').hidden = !open;
  $('splitter').hidden = !open;
  const toggle = $('side-toggle');
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', open ? 'Seitenleiste einklappen' : 'Seitenleiste ausklappen');
  toggle.title = open ? 'Seitenleiste einklappen' : 'Seitenleiste ausklappen (Treffer, Links)';
  toggle.textContent = open ? '»' : '«';
  setSidebarWidth(st.settings.sidebarWidth);
}

const SIDE_MIN = 200;

/** The side bar's width, kept inside the window; the separator says it to a screen reader. */
function setSidebarWidth(w) {
  const max = Math.max(SIDE_MIN, window.innerWidth - 300);
  const width = Math.round(Math.max(SIDE_MIN, Math.min(max, w)));
  st.settings.sidebarWidth = width;
  // folded, the strip is as wide as its button; the width stays for when it opens
  $('sidebar').style.width = st.settings.sidebar ? width + 'px' : '';
  const bar = $('splitter');
  bar.setAttribute('aria-valuemin', String(SIDE_MIN));
  bar.setAttribute('aria-valuemax', String(max));
  bar.setAttribute('aria-valuenow', String(width));
}

function splitter() {
  const bar = $('splitter');
  setSidebarWidth(st.settings.sidebarWidth);
  bar.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    bar.setPointerCapture(ev.pointerId);
    const move = (e) => setSidebarWidth(window.innerWidth - e.clientX - 12); // 12: half the gutter, the pointer holds its middle
    const up = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      saveSettings();
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
  });
  // the way without dragging: the arrows move the bar by a step, Home and End to the ends
  bar.addEventListener('keydown', (ev) => {
    const w = st.settings.sidebarWidth;
    const target = { ArrowLeft: w + 20, ArrowRight: w - 20, Home: SIDE_MIN, End: Infinity }[ev.key];
    if (target === undefined) return;
    ev.preventDefault();
    setSidebarWidth(target);
    saveSettings();
  });
}

// ── menus ────────────────────────────────────────────────────────────────────────────────────────────────────────

function menu(id, title, build) {
  const panel = h('div', { class: 'menu-panel', role: 'menu', id: `menu-${id}`, hidden: true });
  const button = h(
    'button',
    {
      type: 'button',
      class: 'menu-button',
      id: `menubutton-${id}`,
      'aria-haspopup': 'true',
      'aria-expanded': 'false',
      onclick: (ev) => {
        ev.stopPropagation();
        const isOpen = !panel.hidden;
        closeMenus();
        if (!isOpen) openMenu(id, build);
      },
      onmouseenter: () => {
        if (document.querySelector('.menu-panel:not([hidden])') && panel.hidden) {
          closeMenus();
          openMenu(id, build);
        }
      },
    },
    title,
  );
  return h('div', { class: 'menu', 'data-menu': id }, button, panel);
}

function openMenu(id, build) {
  const panel = $(`menu-${id}`);
  panel.replaceChildren(...build());
  panel.hidden = false;
  $(`menubutton-${id}`).setAttribute('aria-expanded', 'true');
  panel.querySelector('button:not([disabled])')?.focus();
}

function closeMenus() {
  for (const p of document.querySelectorAll('.menu-panel')) p.hidden = true;
  for (const b of document.querySelectorAll('.menu-button')) b.setAttribute('aria-expanded', 'false');
}

/** A menu item: a label, the key beside it, what it does; `check` shows a mark (a radio or a check box). */
function item(label, run, opts = {}) {
  return h(
    'button',
    {
      type: 'button',
      class: 'menu-item' + (opts.check !== undefined ? ' checkable' : ''),
      role: opts.check !== undefined ? 'menuitemcheckbox' : 'menuitem',
      'aria-checked': opts.check !== undefined ? String(Boolean(opts.check)) : undefined,
      disabled: opts.disabled,
      title: opts.title,
      onclick: (ev) => {
        ev.stopPropagation();
        closeMenus();
        run();
      },
    },
    h('span', { class: 'mark' }, opts.check ? '✓' : ''),
    h('span', { class: 'label', translate: opts.names ? 'no' : undefined }, label),
    h('span', { class: 'key' }, opts.key ?? ''),
  );
}

const sep = () => h('div', { class: 'menu-sep', role: 'separator' });
const note = (text) => h('div', { class: 'menu-note' }, text);

function fileMenu() {
  const out = [item('Fallordner wählen …', () => chooseFolder()), item('Startseite', () => goStart()), item('Zahlen …', () => showNumbers({}), { disabled: pickerSupport(window) !== 'ok' }), item('Arbeitszeit …', () => showTime({}), { disabled: pickerSupport(window) !== 'ok' })];
  for (const a of list(st.cases?.areas)) out.push(item(`${a.name} Cases …`, () => showCaseList(a.name)));
  out.push(item('Suchen …', () => showSearch(), { disabled: !st.cases, title: 'Über alle Fälle: Felder, liegengebliebene, Volltext' }));
  out.push(item('Wissen …', () => showKnowledge(), { disabled: !st.work, title: 'Workflow, Terminologie, MyDomains und Notes des Arbeits-Repos' }));
  const recent = st.recentList ?? [];
  if (recent.length) {
    out.push(sep(), note('Zuletzt benutzt'));
    for (const r of recent) out.push(item(r.name, () => openRecent(r), { names: true }));
  }
  out.push(
    sep(),
    item('Log wählen …', () => showLogPicker(), { disabled: !st.folder }),
    item('Neu laden', () => reload(), { disabled: !st.open }),
    item('Log schließen', () => closeLog(), { disabled: !st.open }),
    sep(),
    item('Export nach Research/', () => exportResearch(), {
      disabled: !st.open || !st.folder || !canWrite(),
      title: 'Die Lesekopie, wie sie gerade aussieht, als nächstes Research/NN_LogView.md des Falls',
    }),
  );
  return out;
}

function caseMenu() {
  const f = st.folder;
  return [
    note('Fall'),
    item('Assets …', () => showAssets('assets'), { disabled: !f, title: 'Alle Ordner und Dateien unter assets/ ansehen' }),
    item('Diagramme …', () => showAssets('diagrams'), { disabled: !f, title: 'Die Zeichnungen unter Research/Diagrams/' }),
    item('Whiteboard …', () => showBoards(), { disabled: !f, title: `Die Tafeln unter Research/${WHITEBOARD_DIR}/ (Format von tasks-desktop)` }),
    item('Activity Stream …', () => showStream(), {
      disabled: !list(f?.streams).length,
      title: 'Research/NN_ActivityStream.md als Kacheln, eine je Nachricht',
    }),
    sep(),
    item('Logs …', () => showLogPicker(), { disabled: !f }),
    sep(),
    ...taskItems({ kind: 'case' }),
  ];
}

function viewMenu() {
  const s = st.settings;
  return [
    note('Zeit'),
    ...TIME_MODES.map(([m, label]) => item(label, () => setTime(m), { check: viewTime() === m, key: m === viewTime() ? 'tz' : '' })),
    sep(),
    item('Wiederholungen falten', () => toggleRepeats(), { check: s.repeats, key: 'gr' }),
    sep(),
    note('Seitenquelltext'),
    ...PS_MODES.map((m) => item(m, () => setMode(m), { check: s.mode === m, key: m === s.mode ? 'gs' : '' })),
    sep(),
    item('Alles aufklappen', () => openAll(), { key: 'zR', disabled: !st.open }),
    item('Alles zuklappen', () => closeAll(), { key: 'zM', disabled: !st.open }),
    sep(),
    item('Seitenleiste', () => toggleSidebar(), { check: s.sidebar }),
    item('Zeitstrahl', () => toggleTimeline(), { check: s.timeline }),
    item('Original zeigen', () => showOriginal(), { key: 'gO', disabled: !st.open }),
    sep(),
    item('Eintrag für den Vergleich markieren', () => st.flat[st.cursor] && toggleMark(st.flat[st.cursor]), {
      key: 'm',
      disabled: !st.open,
      title: 'Den Eintrag unter dem Cursor markieren oder die Markierung wegnehmen (eine dritte verdrängt die älteste)',
    }),
    item(`Markierte Einträge vergleichen (${num(st.marks.length)}/2) …`, () => diffMarked(), {
      key: 'gd',
      disabled: st.marks.length < 2,
      title: 'Die zwei markierten Einträge mit maskierten IDs, Zeiten und Zahlen vergleichen (:Case log diff)',
    }),
    sep(),
    item('Tasten …', () => showHelp(), { key: 'g?' }),
  ];
}

function filterMenu() {
  const out = [item('Filter hinzufügen …', () => showFilterDialog(), { key: 'gf', disabled: !st.open })];
  for (const [label, clause] of QUICK_FILTERS) {
    out.push(item(label, () => addFilter(clause), { disabled: !st.open }));
  }
  out.push(
    sep(),
    item('Letzten Filter zurücknehmen', () => popFilter(), { key: 'gF', disabled: st.filters.length === 0 }),
    item('Alle Filter weg', () => clearFilters(), { key: 'g0', disabled: st.filters.length === 0 }),
    sep(),
    item('Zeitraum …', () => showRangeDialog(), { key: 'gz', disabled: !st.open }),
    item('Zeitraum aufheben', () => busy(() => clearRange()), { disabled: !st.range }),
  );
  if (st.filters.length) {
    out.push(sep(), note('Aktiv'));
    for (const f of st.filters) out.push(note(`${f.field}: ${f.raw}`));
  }
  return out;
}

function catalogMenu() {
  const c = st.catalog;
  const info = st.open?.summary.catalog;
  const out = [
    item('Katalog-Datei wählen …', () => chooseCatalog()),
    item('Katalog nicht mehr verwenden', () => forgetCatalog(), { disabled: !c }),
    sep(),
    item('Nächste bekannte Meldung', () => jump('next_known'), { key: ']k', disabled: !st.open }),
    item('Vorige bekannte Meldung', () => jump('prev_known'), { key: '[k', disabled: !st.open }),
    item('Als bekannt markieren …', () => showMarkKnown(), {
      disabled: !catalogWritable(),
      title: 'Die Meldung unter dem Cursor als neuen Eintrag in den Katalog schreiben',
    }),
    item('Eintrag ändern …', () => showChangeKnown(), {
      disabled: !catalogWritable(),
      title: 'Den Katalogeintrag der bekannten Meldung unter dem Cursor ändern',
    }),
    sep(),
    item('Eintrag in anderen Fällen …', () => showElsewhere('entry'), {
      disabled: !st.open,
      title: 'Die Fälle, die dieselben Fehler-Fingerprints haben wie der Eintrag unter dem Cursor (:Case fingerprint)',
    }),
    item('Log in anderen Fällen …', () => showElsewhere('log'), {
      disabled: !st.open,
      title: 'Die Fälle, die dieselben Fehler-Fingerprints haben wie dieses Log',
    }),
  ];
  out.push(sep());
  if (!c) out.push(note('Kein Katalog gewählt (WKDBook-Tricentis/Workflow/log-patterns.conf)'));
  else {
    out.push(note(`Katalog: ${c.name}`));
    if (c.permission !== 'granted') out.push(note('Zugriff wird beim nächsten Öffnen eines Logs erfragt'));
    if (info) {
      out.push(note(`${num(info.size)} Einträge, ${num(info.count)} Treffer in diesem Log`));
      if (list(info.problems).length) {
        out.push(item(`${num(info.problems.length)} Probleme im Katalog …`, () => showProblems(info.problems)));
      }
    }
  }
  return out;
}

function settingsMenu() {
  return [
    item('Abstände und Lücken …', () => showSettingsDialog()),
    item('Zuletzt benutzte Ordner vergessen', () => forgetRecent(), { disabled: !(st.recentList ?? []).length }),
    ...(pickerSupport(window) === 'ok'
      ? [
          item('Arbeits-Repo wählen …', () => chooseWork()),
          item('Arbeits-Repo vergessen', () => forgetWork(), { disabled: !st.work }),
          item('Ort des Arbeits-Repos auf diesem Rechner …', () => showRepoDirDialog(), { title: 'Für „Absoluten Pfad kopieren“: der Browser kennt den Ort nicht' }),
          item('Worklog-Ordner wählen …', () => chooseWorklog()),
          item('Worklog-Ordner vergessen', () => forgetWorklog(), { disabled: !st.worklog }),
        ]
      : []),
    item('Startzeile für Chrome …', () => showStartLine()),
    sep(),
    note(`casedesk-web ${PAGE.build} · ${PAGE.engine}`),
    note('Alle lokalen Seiten teilen sich den Ursprung file:// — keine fremden lokalen Seiten in diesem Chrome-Profil öffnen.'),
  ];
}

/**
 * The line that opens this page as its own window (`chrome --app`), for a shortcut made by hand: the page starts
 * nothing itself and writes no shortcut.
 */
function startLine() {
  const chrome = String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`;
  return `"${chrome}" --app="${location.href.split('#')[0]}"`;
}

function showStartLine() {
  const line = h('input', { id: 'start-line', type: 'text', readonly: true, size: '90', value: startLine(), spellcheck: 'false', autocomplete: 'off', translate: 'no' });
  const copy = h('button', { type: 'button', class: 'primary', onclick: async () => {
    try {
      await navigator.clipboard.writeText(line.value);
      say('Startzeile kopiert');
    } catch {
      line.select();
      say('Bitte von Hand kopieren (Strg+C)');
    }
  } }, 'Kopieren');
  dialog(
    'Startzeile für Chrome',
    h('div', {},
      h('p', { class: 'hint' }, 'Als Ziel einer Verknüpfung öffnet diese Zeile die Seite in einem eigenen Fenster. Die Seite legt selbst keine Verknüpfung an.'),
      line,
      h('div', { class: 'buttons' }, copy),
    ),
  );
  line.select();
}

// ── folders and logs ─────────────────────────────────────────────────────────────────────────────────────────────

async function refreshRecent() {
  try {
    st.recentList = await st.recent.list();
  } catch {
    st.recentList = [];
  }
}

async function chooseFolder() {
  let handle;
  let id = null;
  if (pickerSupport(window) === 'ok') {
    const r = await pickFolder(window, { id: 'casedesk-web', mode: 'read' });
    if (r.kind === 'cancelled') return;
    if (r.kind !== 'picked') return say(`Ordner nicht gewählt: ${r.message}`);
    handle = r.handle;
    id = await rememberFolder(handle);
  } else {
    const r = await pickFolderByInput(document);
    if (r.kind === 'cancelled') return;
    if (r.kind !== 'picked') return say(`Ordner nicht gewählt (${r.kind})`);
    handle = r.folder;
  }
  await useFolder(handle, null, id);
}

/** Put a folder on top of the list of folders used; its id there, or null. */
async function rememberFolder(handle) {
  return busy(async () => {
    const entry = await st.recent.remember(handle, Date.now());
    await refreshRecent();
    return entry.id;
  }).then((id) => id ?? null);
}

async function openRecent(r) {
  const p = await grantAccess(r.handle, 'read');
  if (p === 'gone') return say(`${r.name}: der Ordner ist nicht mehr da`);
  if (p !== 'granted') return say(`${r.name}: kein Zugriff erlaubt`);
  await useFolder(r.handle, null, await rememberFolder(r.handle));
}

async function forgetRecent() {
  await busy(async () => {
    for (const r of st.recentList ?? []) await st.recent.forget(r.id);
    await refreshRecent();
  });
  if (!st.folder) renderStart();
  say('Die Liste der zuletzt benutzten Ordner ist leer.');
}

/**
 * The logs under a folder, as `:Case log view` offers them (door `log_names`): the logs, also rotated (`x.log.1`); a
 * `.gz` (unpacked when it is opened, `name` the log's name inside, `size` the size it declares); and the logs inside a
 * zip, each `<zip>::<member>` (read from the zip when opened). A zip that cannot be read adds no log.
 */
async function findLogs(dir) {
  const files = await listFiles(dir);
  if (!files.length) return [];
  await logExtensions();
  const byPath = new Map(files.map((f) => [f.path, f]));
  const named = list((await door('log_names', { paths: files.map((f) => f.path) })).logs);
  const out = [];
  for (const n of named) {
    const f = byPath.get(n.path);
    if (!f) continue;
    if (n.kind === 'log') out.push({ path: f.path, handle: f.handle });
    else if (n.kind === 'gz') out.push(await gzLog(f, n.inner));
    else if (n.kind === 'zip') out.push(...(await zipLogs(f)));
  }
  return out.filter(Boolean);
}

/** A `.gz` log: its size as declared (the core checks head and end), unpacked when it is opened. */
async function gzLog(f, inner) {
  try {
    const file = await f.handle.getFile();
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 4)).arrayBuffer());
    const bytes = new Uint8Array(head.length + tail.length);
    bytes.set(head);
    bytes.set(tail, head.length);
    const at = (await door('zip', { op: 'gz', packed: file.size, blob: 1 }, [bytes])).result;
    return {
      path: f.path,
      name: inner,
      size: at.size,
      handle: {
        getFile: async () => {
          if (typeof DecompressionStream !== 'function') throw new Error('dieser Browser entpackt nicht (DecompressionStream fehlt)');
          const packed = await f.handle.getFile();
          let blob;
          try {
            blob = await unpackBounded(packed, 'gzip', at.size);
          } catch (err) {
            // the browser checks the end of a gzip itself: a length that does not match stops it too
            throw new Error(`${f.path}: nicht entpackt (${errText(err).replace(/^(Type)?Error: /, '')})`);
          }
          if (blob.size !== at.size) throw new Error(`${f.path}: nicht entpackt (${blob.size} Bytes statt der angegebenen ${at.size})`);
          return new File([blob], inner);
        },
      },
    };
  } catch (err) {
    console.warn(`${f.path}: ${errText(err)}`);
    return null;
  }
}

/** The logs inside a zip of the case (plain logs only, as casedesk.nvim reads a zip). */
async function zipLogs(f) {
  try {
    const file = await f.handle.getFile();
    const listing = await zipListing(file);
    const usable = listing.entries.filter((e) => !e.refusal);
    if (!usable.length) return [];
    const names = new Set(list((await door('log_names', { paths: usable.map((e) => e.path), member: true })).logs).map((n) => n.path));
    return usable
      .filter((e) => names.has(e.path))
      .map((e) => ({ path: `${f.path}::${e.path}`, name: baseOf(e.path), size: e.size, handle: { getFile: async () => zipMember(await f.handle.getFile(), e) } }));
  } catch (err) {
    console.warn(`${f.path}: ${errText(err)}`);
    return [];
  }
}

/** The case number of a folder: `case` of its `.case.json`, else the folder's name. */
async function caseName(handle) {
  try {
    const f = await childFile(handle, '.case.json');
    if (f) {
      const meta = JSON.parse(new TextDecoder().decode(await (await f.getFile()).arrayBuffer()));
      if (typeof meta.case === 'string' || typeof meta.case === 'number') return String(meta.case);
    }
  } catch {
    // an unreadable sidecar names nothing
  }
  return displayName(handle.name);
}

/** What the page knows of a case folder: handles and names only, nothing is read yet. */
async function scanCase(handle) {
  const assets = await childFolder(handle, ASSETS);
  const dir = assets ?? handle;
  const logs = await findLogs(dir);
  // everything under assets/ and the drawings of Research/Diagrams/
  const tree = assets ? await listTree(assets) : [];
  // Research/ is extra: a folder there that cannot be read leaves the case readable, without drawings or stream
  const research = await childFolder(handle, 'Research');
  let diagrams = [];
  let boards = [];
  try {
    const drawings = research ? await childFolder(research, DIAGRAMS_DIR) : null;
    diagrams = drawings ? (await listTree(drawings)).filter((e) => e.kind === 'file') : [];
    const wb = research ? await childFolder(research, WHITEBOARD_DIR) : null;
    boards = wb ? (await listTree(wb, 0)).filter((e) => e.kind === 'file') : [];
  } catch (e) {
    console.warn(e);
  }
  const streams = research ? await findStreams(research) : [];
  // every folder and file of the case (replies, notes, research, ...), without the trash, which has a tab of its own;
  // a folder that cannot be read leaves the case readable without this list
  let all = [];
  try {
    const bin = await trashName();
    all = (await listTree(handle)).filter((e) => e.path !== bin && !e.path.startsWith(`${bin}/`));
  } catch (e) {
    console.warn(e);
  }
  let trash = [];
  try {
    const bin = await childFolder(handle, await trashName());
    trash = bin ? await listTree(bin) : [];
  } catch (e) {
    console.warn(e);
  }
  return { handle, name: displayName(handle.name), caseName: await caseName(handle), logs, assets: Boolean(assets), tree, diagrams, streams, boards, trash, all };
}

/**
 * Open a case folder. `ident` (from the start page) is the case's area, short number and path below the work repo; a
 * folder picked by hand has none, and the tasks of the case ask for the area then.
 */
async function useFolder(handle, ident = null, id = null) {
  await busy(async () => {
    st.stream = null;
    st.folder = await scanCase(handle);
    st.folder.case = ident;
    // the entries of the history name the folder by its id in the list of folders used (a reload finds it there) and
    // by a token of this opening (a folder from the fallback input has no id)
    st.folder.id = id;
    st.folder.token = crypto.randomUUID();
    closeLog(true);
    renderWhere();
    showLogPicker();
  });
}

function showLogPicker() {
  const f = st.folder;
  if (!f) return renderStart();
  navCommit('case');
  dropPreview();
  const log = $('log');
  const checks = [];
  const rows = f.logs.map((l, i) => {
    const box = h('input', { type: 'checkbox', 'aria-label': `${l.path} zusammenlegen`, dataset: { index: String(i) } });
    checks.push(box);
    // data-path: a right click on the row offers what it offers for a file of the asset view
    return h(
      'tr',
      { dataset: { path: l.path, section: f.assets ? 'assets' : 'all' } },
      h('td', {}, h('label', { class: 'pick' }, box)),
      h('td', {}, h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => openLogs([l]) }, l.path)),
      h('td', { class: 'size', dataset: { index: String(i) } }, ''),
    );
  });
  const mergeButton = h(
    'button',
    {
      type: 'button',
      id: 'merge',
      onclick: async () => {
        const chosen = checks.filter((c) => c.checked).map((c) => f.logs[Number(c.dataset.index)]);
        if (chosen.length < 2) return say('Zum Zusammenlegen mindestens zwei Logs ankreuzen.');
        // one click starts one reading: a second click while the logs are read starts nothing
        if (mergeButton.disabled) return;
        mergeButton.disabled = true;
        try {
          await openLogs(chosen);
        } finally {
          mergeButton.disabled = false;
        }
      },
    },
    'Angekreuzte zusammenlegen',
  );
  const diffButton = h(
    'button',
    {
      type: 'button',
      id: 'logdiff',
      title: 'Zwei Logs Eintrag für Eintrag vergleichen, IDs, Zeiten und Zahlen maskiert (:Case log diff)',
      onclick: async () => {
        const chosen = checks.filter((c) => c.checked).map((c) => f.logs[Number(c.dataset.index)]);
        if (chosen.length !== 2) return say('Zum Vergleichen genau zwei Logs ankreuzen.');
        if (diffButton.disabled) return;
        diffButton.disabled = true;
        try {
          await diffLogs(chosen);
        } finally {
          diffButton.disabled = false;
        }
      },
    },
    'Zwei angekreuzte vergleichen …',
  );
  log.replaceChildren(
    h(
      'div',
      { class: 'picker' },
      h('h1', {}, 'Fall ', nt(f.caseName)),
      overviewCard(f),
      h(
        'p',
        { class: 'hint' },
        f.assets
          ? ['Logs unter ', nt(`${ASSETS}/`), ` (${num(f.logs.length)}). Ein Klick öffnet die Lesekopie; mehrere ankreuzen legt sie nach Zeit zusammen.`]
          : ['Kein Ordner ', nt(`${ASSETS}/`), ' in ', nt(f.name), `: Logs im gewählten Ordner selbst (${num(f.logs.length)}).`],
      ),
      f.logs.length
        ? h('table', { class: 'logs', id: 'logs' }, h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, 'Log'), h('th', {}, 'Größe'))), h('tbody', {}, rows))
        : h('p', { class: 'hint' }, 'Keine Logs gefunden (Endungen: ' + (st.extensions ?? []).join(', ') + ').'),
      f.logs.length > 1 ? h('p', { class: 'actions' }, mergeButton, ' ', diffButton) : null,
      h(
        'p',
        { class: 'hint' },
        h('button', { type: 'button', class: 'link', id: 'to-assets', onclick: () => showAssets('assets') }, `Assets ansehen (${num(f.tree.filter((e) => e.kind === 'file').length)})`),
        ' · ',
        h('button', { type: 'button', class: 'link', id: 'to-diagrams', onclick: () => showAssets('diagrams') }, `Diagramme ansehen (${num(f.diagrams.length)})`),
        list(f.streams).length ? [' · ', h('button', { type: 'button', class: 'link', id: 'to-stream', onclick: () => showStream() }, 'Activity Stream ansehen')] : null,
      ),
    ),
  );
  renderSidebar();
  // sizes after the list is there: a file's size needs a read of its metadata
  f.logs.forEach(async (l, i) => {
    try {
      // a packed log shows the size it unpacks to, as declared; reading its size unpacks nothing
      const cell = log.querySelector(`td.size[data-index="${i}"]`);
      if (cell && typeof l.size === 'number') cell.textContent = `${size(l.size)} (gepackt)`;
      else if (cell) cell.textContent = size((await l.handle.getFile()).size);
    } catch {
      // a file that went away shows no size; opening it says why
    }
  });
}

// ── the overview on top of a case ────────────────────────────────────────────────────────────────────────────────
//
// What `:Case info`, `:Case versions` and `:Case timeline` show in Neovim, with the SLA clocks of the case and in brief
// what State.md and Task.md say: read only, built by the core (door `overview`, door `sla`).

/** Largest ToscaSupportInfo the overview reads; a report is a few hundred KiB. */
const MAX_SUPPORTINFO_BYTES = 16 * 1024 * 1024;
/** Files of a case whose times the work sessions are read from, at most. */
const MAX_OVERVIEW_FILES = 5000;
/** The rows of the card as the page names them (the core names them as Neovim's card). */
const OVERVIEW_LABELS = {
  case: 'Fall',
  state: 'Status',
  title: 'Titel',
  company: 'Firma',
  priority: 'Priorität',
  tosca_version: 'Tosca',
  name: 'Kontakt',
  notes: 'Notiz',
  links: 'Links',
  outcome: 'Ergebnis',
  routed_to: 'Weitergeleitet an',
  cause: 'Ursache',
};
/** Work sessions the bar shows, the newest. */
const OVERVIEW_SESSIONS = 12;

/** The card on top of the case, filled once its files are read. */
function overviewCard(f) {
  const title = () => h('h2', { id: 'overview-title' }, 'Überblick');
  const card = h('article', { class: 'overview', id: 'overview', 'aria-labelledby': 'overview-title', 'aria-busy': 'true' }, title(), h('p', { class: 'hint' }, 'wird gelesen …'));
  fillOverview(f, card).catch((err) => {
    if (st.folder !== f || !card.isConnected) return;
    card.setAttribute('aria-busy', 'false');
    card.replaceChildren(title(), h('p', { class: 'hint' }, `Überblick nicht gelesen: ${errText(err)}`));
  });
  return card;
}

/** The bytes of a file of the case, or null when there is none or it is larger than `max`. */
async function caseText(path, max) {
  const bytes = await caseBytes(path);
  return bytes && bytes.length <= max ? bytes : null;
}

async function fillOverview(f, card) {
  const ident = f.case ?? {};
  const short = ident.short ? String(ident.short) : f.caseName;
  // the files and their times: the work sessions, and the ToscaSupportInfo the versions come from
  const entries = list(f.all).filter((e) => e.kind === 'file').slice(0, MAX_OVERVIEW_FILES);
  const files = (
    await Promise.all(
      entries.map(async (e) => {
        try {
          return { path: e.path, mtime: Math.floor((await e.handle.getFile()).lastModified / 1000), entry: e };
        } catch {
          return null; // a file that went away has no time
        }
      }),
    )
  ).filter(Boolean);
  const fileAnswer = await door('overview', { op: 'files', files: files.map(({ path, mtime }) => ({ path, mtime })) });

  const blobs = [];
  const params = { op: 'card', short, area: ident.area ?? null, case_state: ident.state ?? null };
  const meta = await caseText('.case.json', MAX_META_BYTES);
  // a copy: the call hands its blobs to the worker, and the sidecar goes to the clocks too
  if (meta) params.meta = blobs.push(meta.slice());
  const state = await caseText('State.md', MAX_META_BYTES);
  if (state) params.state = blobs.push(state);
  const task = await caseText('Task.md', MAX_META_BYTES);
  if (task) params.task = blobs.push(task);
  const si = fileAnswer.supportinfo ? files.find((x) => x.path === fileAnswer.supportinfo) : null;
  let siNote = null;
  if (si) {
    const file = await si.entry.handle.getFile();
    if (file.size > MAX_SUPPORTINFO_BYTES) siNote = `${si.path}: größer als ${size(MAX_SUPPORTINFO_BYTES)}, nicht gelesen`;
    else params.supportinfo = blobs.push(new Uint8Array(await file.arrayBuffer()));
  }
  const info = await door('overview', params, blobs);
  const clocks = meta ? await caseClocks(f, short, meta) : null;
  // another case opened meanwhile, or the page went elsewhere: this answer is not shown
  if (st.folder !== f || !card.isConnected) return;
  card.setAttribute('aria-busy', 'false');
  card.replaceChildren(...overviewParts(info, fileAnswer, clocks, si?.path ?? null, siNote, Boolean(meta)));
}

/** The SLA row of the one case (door `sla`, as sla.html reckons it), or null without one. */
async function caseClocks(f, short, meta) {
  const nowS = Math.floor(Date.now() / 1000);
  const blobs = [meta];
  const c = { id: short, sidecar: 1 };
  const newest = newestStream(list(f.streams).map((s) => s.name));
  const handle = newest ? list(f.streams).find((s) => s.name === newest)?.handle : null;
  if (handle) {
    try {
      c.stream = blobs.push(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
    } catch {
      // a stream that cannot be read leaves the clocks without its messages
    }
  }
  const zone = zoneTransitions(nowS - 3 * 365 * 86400, nowS + 365 * 86400, (ms) => -new Date(ms).getTimezoneOffset());
  const a = await door('sla', { now: nowS, zone, cases: [c], view: { priorities: ['1', '2', '3', '4'], hide_waiting: false, sort: 'urgent' } }, blobs);
  return list(a.rows)[0] ?? null;
}

/** One clock of the SLA line: its name, glyph and the time left. */
function clockPart(name, c) {
  if (!c) return null;
  return h('span', { class: `clock hl-${c.hl}` }, `${name} `, h('span', { 'aria-hidden': 'true' }, c.glyph), ' ', cellText(c));
}

/** A link of the case for a new tab, or null. */
function caseLink(url, text, id) {
  return typeof url === 'string' ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', id, translate: 'no' }, text) : null;
}

/** A part of State.md or Task.md: its heading opens the file there, its first lines below. */
function briefPart(file, part) {
  return h(
    'div',
    { class: 'brief' },
    h('h4', {}, h('button', { type: 'button', class: 'link', title: `${file} öffnen, Zeile ${part.line}`, onclick: () => openCaseFile(file, { pattern: part.heading, whole: true, nth: 0 }) }, part.heading)),
    h('ul', {}, list(part.lines).map((l) => h('li', {}, l))),
    part.more > 0 ? h('p', { class: 'hint' }, `… ${num(part.more)} weitere Zeilen`) : null,
  );
}

function overviewParts(info, fileAnswer, row, siPath, siNote, hasMeta) {
  const out = [h('h2', { id: 'overview-title' }, 'Überblick')];
  const content = h('div', { class: 'overview-body' });
  out.push(content);
  if (!hasMeta) content.append(h('p', { class: 'hint' }, 'Keine ', nt('.case.json'), ' in diesem Ordner: die Karte bleibt leer.'));
  if (info.problem) content.append(h('p', { class: 'hint warn' }, nt('.case.json'), `: ${info.problem}`));
  content.append(
    h(
      'dl',
      { class: 'card-rows' },
      list(info.rows).flatMap((r) => [h('dt', {}, OVERVIEW_LABELS[r.key] ?? r.label), h('dd', { translate: r.key === 'state' ? undefined : 'no', dataset: { key: r.key } }, r.value)]),
    ),
  );
  // the clocks in one line, as a row of sla.html
  if (row?.error) content.append(h('p', { class: 'sla-line hl-over', id: 'overview-sla' }, `SLA: nicht lesbar: ${row.error}`));
  else if (row) {
    content.append(
      h(
        'p',
        { class: 'sla-line', id: 'overview-sla' },
        'SLA: ',
        h('span', { class: `hl-${row.ball.hl}` }, `Ball ${ballText(row.ball)}`),
        [clockPart('Erstreaktion', row.first), clockPart('Rückmeldung', row.update), clockPart('Korrektur', row.fix)].filter(Boolean).flatMap((x) => [' · ', x]),
      ),
    );
  } else if (hasMeta) content.append(h('p', { class: 'sla-line hint', id: 'overview-sla' }, 'SLA: keine Uhr für diesen Fall (keine Priorität oder nicht offen).'));
  // the versions of the ToscaSupportInfo
  const v = info.versions;
  if (v) {
    const watched = list(v.watched).map((e) => `${e.name} ${e.version ?? '?'}`);
    content.append(
      h(
        'div',
        { class: 'versions', id: 'overview-versions' },
        h('h3', {}, 'Versionen ', h('span', { class: 'dim' }, '(', h('button', { type: 'button', class: 'link', onclick: () => openCaseFile(siPath, null) }, nt(siPath)), ')')),
        h(
          'p',
          { translate: 'no' },
          [v.testsuite ? `Testsuite ${v.testsuite}` : null, v.tbox_build ? `TBox ${v.tbox_build}` : null, v.api_core ? `API ${v.api_core}` : null, ...watched].filter(Boolean).join(' · ') || '—',
        ),
        list(v.unusual).length ? h('p', { class: 'hint warn' }, `Auffällig im TBox-Ordner (${num(v.unusual.length)}): `, nt(v.unusual.map((e) => e.name).join(', '))) : null,
      ),
    );
  } else if (siNote) content.append(h('p', { class: 'hint' }, siNote));
  // State.md and Task.md in brief
  for (const doc of [info.state, info.task]) {
    if (!doc) continue;
    const parts = list(doc.parts).map((p) => briefPart(doc.file, p));
    const open = list(doc.open);
    content.append(
      h(
        'section',
        { class: 'brief-file', dataset: { file: doc.file } },
        h('h3', {}, h('button', { type: 'button', class: 'link', onclick: () => openCaseFile(doc.file, null) }, nt(doc.file))),
        parts.length ? parts : h('p', { class: 'hint' }, 'Nichts unter den bekannten Überschriften.'),
        open.length ? h('div', { class: 'brief' }, h('h4', {}, `Angefordert, noch nicht geliefert (${num(open.length)})`), h('ul', {}, open.map((r) => h('li', {}, r.what, r.requested ? h('span', { class: 'dim' }, ` (angefordert ${r.requested})`) : null)))) : null,
      ),
    );
  }
  // the work sessions as a small bar, the newest last
  const sessions = list(fileAnswer.sessions);
  if (sessions.length) {
    const shown = sessions.slice(-OVERVIEW_SESSIONS);
    const worked = sessions.filter((s) => !s.artifact).reduce((n, s) => n + (s.finish - s.start), 0);
    content.append(
      h(
        'div',
        { class: 'sessions', id: 'overview-sessions' },
        h('h3', {}, `Arbeitssitzungen (${num(sessions.length)}, mindestens ${formatDuration(worked)})`),
        h(
          'ol',
          {},
          shown.map((s) =>
            h(
              'li',
              { class: s.artifact ? 'artifact' : undefined, title: s.artifact ? `${num(s.files)} Dateien in derselben Sekunde: ein Sammelstempel (git pull), nicht messbar` : `${num(s.files)} Dateien` },
              formatAt(s.start, true),
              ' ',
              h('span', { class: 'dim' }, s.artifact ? 'Stempel' : formatDuration(s.finish - s.start)),
            ),
          ),
        ),
        sessions.length > shown.length ? h('p', { class: 'hint' }, `die neuesten ${num(shown.length)}; eine Sitzung endet nach ${num(fileAnswer.gap_minutes)} Minuten ohne Änderung`) : null,
      ),
    );
  }
  const links = [caseLink(info.snow, 'SNOW öffnen', 'overview-snow'), caseLink(info.resolve, 'Resolve öffnen', 'overview-resolve')].filter(Boolean);
  // the searches across the cases need the case to be one of the work repo
  if (st.folder?.case?.repoPath && st.cases?.handles) links.push(h('button', { type: 'button', class: 'link', id: 'overview-similar', onclick: () => showSimilar() }, 'Ähnliche Fälle und Lösungen …'));
  if (links.length) out.push(h('footer', {}, links.flatMap((a, i) => (i ? [' · ', a] : [a]))));
  return out;
}

/** Open a file of the case in the file view, the `nth` match of `mark.pattern` marked (a hit, a heading). */
async function openCaseFile(path, mark = null) {
  if (!st.folder || !path) return;
  showAssets('all');
  const e = list(st.folder.all).find((x) => x.kind === 'file' && x.path === path);
  if (!e) return say(`${path}: nicht mehr im Fall`);
  const button = [...document.querySelectorAll('#tree li.file')].find((li) => li.dataset.path === path)?.querySelector('button');
  // the file shown is the view of the click: one entry of the history, not two
  await previewAsset(e, 'all', button, { replace: true });
  if (mark) markInPreview(mark.pattern, mark.whole, mark.nth);
}

// ── assets and diagrams ──────────────────────────────────────────────────────────────────────────────────────────

/** The blob URL of the picture on show (revoked when another file or view replaces it). */
let previewUrl = null;
/** The blob URLs of the pictures inside a document on show (revoked with it). */
let previewUrls = [];
/** Counts the previews: an answer for an older click is dropped. */
let previewSeq = 0;

function dropPreview() {
  globalThis.CSS?.highlights?.delete(HIT_HIGHLIGHT);
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  for (const u of previewUrls) URL.revokeObjectURL(u);
  previewUrls = [];
  // the next view says its own links (showPaneLinks); the side bar is drawn by whoever draws next
  st.docLinks = null;
}

/**
 * The folders and files of the case: `assets` (everything under `assets/`) or `diagrams` (`Research/Diagrams/`).
 * A click on a file shows it where it can be shown (picture, text); a log opens as the reading copy; the rest is
 * a copy for the system app. The page reads a file only when it is clicked.
 * @param {'assets' | 'diagrams'} section
 */
/** The entries a tab of the file view lists: `assets/`, the drawings, the trash, or the whole case. */
function sectionEntries(f, section) {
  if (section === 'diagrams') return f.diagrams;
  if (section === 'trash') return f.trash;
  if (section === 'all') return list(f.all);
  return f.tree;
}

function showAssets(section = 'assets') {
  const f = st.folder;
  if (!f) return renderStart();
  closeLog(true);
  navCommit('assets', { section });
  dropPreview();
  previewSeq++;
  const entries = sectionEntries(f, section);
  const files = entries.filter((e) => e.kind === 'file');
  const tab = (id, label, n) =>
    h('button', { type: 'button', class: 'tab', id: `tab-${id}`, role: 'tab', 'aria-selected': String(id === section), onclick: () => showAssets(id) }, `${label} (${num(n)})`);
  const list = h('ul', { class: 'tree', id: 'tree' });
  const buttons = new Map();
  for (const e of entries) {
    const style = `--depth:${e.depth}`;
    if (e.kind === 'directory') {
      list.append(h('li', { class: 'dir', style }, h('span', { translate: 'no' }, `${e.name}/`)));
      continue;
    }
    const cell = h('span', { class: 'size' });
    const button = h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => previewAsset(e, section, button) }, e.name);
    buttons.set(e, button);
    list.append(h('li', { class: 'file', style, dataset: { path: e.path, section } }, button, cell));
    e.handle
      .getFile()
      .then((file) => {
        cell.textContent = size(file.size);
      })
      .catch(() => {
        // a file that went away shows no size; opening it says why
      });
  }
  let empty = null;
  if (!files.length) {
    empty =
      section === 'diagrams'
        ? h('p', { class: 'hint' }, 'Keine Zeichnungen: ', nt(`Research/${DIAGRAMS_DIR}/`), ' fehlt oder ist leer (in Neovim: ', nt(':Case diagrams'), ').')
        : section === 'trash'
          ? h('p', { class: 'hint' }, 'Der Papierkorb des Falls ist leer.')
          : h('p', { class: 'hint' }, f.assets ? 'Der Ordner assets/ ist leer.' : ['Kein Ordner ', nt(`${ASSETS}/`), ' in ', nt(f.name), '.']);
  }
  // adding to the case: a target folder, files from the picker or a drop, a new file written here
  let tools = null;
  if (section === 'assets' && canWrite()) {
    const target = h('select', { id: 'add-target', 'aria-label': 'Zielordner' }, assetFolders().map((p) => h('option', { value: p }, `${p}/`)));
    const input = h('input', { type: 'file', multiple: true, hidden: true, id: 'add-input', onchange: (ev) => addFiles([...ev.target.files], target.value) });
    tools = h(
      'div',
      { class: 'asset-tools' },
      h('label', { for: 'add-target' }, 'Ziel'),
      target,
      h('button', { type: 'button', id: 'add-files', onclick: () => input.click() }, 'Dateien hinzufügen …'),
      input,
      h('button', { type: 'button', id: 'new-file', onclick: () => createFileDialog(target.value) }, 'Datei erstellen …'),
      h('span', { class: 'hint small' }, 'oder Dateien hierher ziehen'),
    );
  }
  const view = h(
    'div',
    { class: 'assets' },
    h('h1', {}, 'Fall ', nt(f.caseName)),
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      tab('assets', 'Assets', f.tree.filter((e) => e.kind === 'file').length),
      tab('diagrams', 'Diagramme', f.diagrams.length),
      tab('all', 'Ganzer Fall', (f.all ?? []).filter((e) => e.kind === 'file').length),
      f.trash.length ? tab('trash', 'Papierkorb', f.trash.filter((e) => e.kind === 'file').length) : null,
    ),
    tools,
    empty,
    files.length
      ? h('div', { class: 'assets-body' }, list, h('section', { class: 'assets-preview', id: 'asset-preview', 'aria-live': 'polite' }, h('p', { class: 'hint' }, 'Eine Datei anklicken.')))
      : null,
  );
  if (tools) {
    view.addEventListener('dragover', (ev) => {
      if (![...(ev.dataTransfer?.types ?? [])].includes('Files')) return;
      ev.preventDefault();
      view.classList.add('drop-on');
    });
    view.addEventListener('dragleave', (ev) => {
      if (!view.contains(ev.relatedTarget)) view.classList.remove('drop-on');
    });
    view.addEventListener('drop', (ev) => {
      ev.preventDefault();
      view.classList.remove('drop-on');
      addFiles([...(ev.dataTransfer?.files ?? [])], $('add-target').value);
    });
  }
  $('log').replaceChildren(view);
  renderSidebar();
  renderStatus();
  // the drawings are what one came for: the first one is shown at once
  if (section === 'diagrams') {
    const first = files.find((e) => fileKind(e.name).kind === 'image');
    // shown at once, not chosen: the entry of the view stays one entry
    if (first) previewAsset(first, section, buttons.get(first), { replace: true });
  }
}

/** Download a copy: the browser saves it to its download folder, from where the system app opens it. */
function saveCopy(file, name) {
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  say(`${name}: Kopie an den Download-Ordner übergeben`);
}

async function previewAsset(e, section, button, { replace = false, virtual = null } = {}) {
  const pane = $('asset-preview');
  if (!pane) return;
  // a file out of a zip (`virtual`: the zip it lies in) is no file of the case: no step of the history, no change to it
  if (!virtual) navCommit('assets', { section, file: e.path }, { replace });
  const seq = ++previewSeq;
  dropPreview();
  if (!virtual) {
    for (const b of document.querySelectorAll('#tree .link[aria-current]')) b.removeAttribute('aria-current');
    if (button) button.setAttribute('aria-current', 'true');
  }
  let file;
  try {
    file = await e.handle.getFile();
  } catch (err) {
    if (seq === previewSeq) pane.replaceChildren(h('p', { class: 'hint' }, nt(e.path), `: nicht lesbar (${errText(err)})`));
    return;
  }
  if (seq !== previewSeq) return;
  const { kind, mime } = fileKind(e.name);
  const actions = h('div', { class: 'asset-actions' });
  // the log viewer (the reading copy of Datei > Logs) for a log the list knows, and for any other text that is no
  // Markdown, in any section: the person need not go the way through the menu
  const known = !virtual && section === 'assets' && st.folder?.assets ? st.folder.logs.find((l) => l.path === e.path) : null;
  const log = known ?? (kind === 'text' && !/\.(md|markdown)$/i.test(e.name) ? { path: e.path, handle: e.handle } : null);
  if (log) actions.append(h('button', { type: 'button', id: 'as-log', onclick: () => openLogs([log]) }, 'Im Log-Viewer öffnen'));
  // the file in a window over the view, or the file view in a tab of its own (a file out of a zip is no file of the case)
  // the text of a Markdown or text file to the clipboard, in the format chosen
  if (kind === 'text' && file.size <= MAX_PREVIEW_TEXT) actions.append(copyControls('as-copy-text', (format) => copyFileText(e.name, async () => new Uint8Array(await file.arrayBuffer()), format)));
  if (!virtual && (kind === 'text' || kind === 'image')) actions.append(h('button', { type: 'button', id: 'as-window', onclick: () => openFileWindow(e, section) }, 'Im Fenster öffnen'));
  if (!virtual && section !== 'trash' && st.folder) {
    const state = readNavState({ cd: NAV_VERSION, view: 'assets', section, file: e.path, folder: st.folder.id ?? null, token: st.folder.token ?? null, ident: st.folder.case ?? null });
    if (state) actions.append(h('button', { type: 'button', id: 'as-own-tab', title: 'Die Dateiansicht mit dieser Datei in einem neuen Tab', onclick: () => openInOwnTab(state) }, 'In eigenem Tab öffnen'));
  }
  if (kind === 'pdf') {
    actions.append(
      h(
        'button',
        {
          type: 'button',
          id: 'as-tab',
          onclick: () => {
            const url = URL.createObjectURL(new Blob([file], { type: mime }));
            window.open(url, '_blank', 'noopener');
            setTimeout(() => URL.revokeObjectURL(url), 300_000);
          },
        },
        'In neuem Tab öffnen',
      ),
    );
  }
  actions.append(h('button', { type: 'button', id: 'as-copy', onclick: () => saveCopy(file, e.name) }, 'Kopie speichern (zum Öffnen mit der System-App)'));
  if (virtual) {
    if (canWrite() && section !== 'trash') actions.append(h('button', { type: 'button', id: 'zip-unpack-one', onclick: () => unpackZip(virtual.zip, virtual.level, [virtual.entry]) }, 'In den Fall entpacken …'));
  } else if (canWrite() && kind === 'image' && file.size <= MAX_IMAGE_BYTES) {
    actions.append(h('button', { type: 'button', id: 'as-mark', onclick: () => openMarkup(e, section, file) }, 'Markieren …'));
  }
  if (virtual) {
    // nothing of the case to restore or remove
  } else if (canWrite() && section === 'trash') {
    actions.append(h('button', { type: 'button', id: 'as-restore', onclick: () => restoreFile(e) }, 'Zurückholen'));
  } else if (canWrite()) {
    actions.append(h('button', { type: 'button', id: 'as-remove', onclick: () => askRemove(e, section, file) }, 'Entfernen …'));
  }
  if (kind === 'archive' && /\.zip$/i.test(e.name) && !virtual) return zipOpen(e, section, file, actions, seq);
  const out = [virtual ? zipCrumbs(virtual.zip, virtual.level, e.name) : null, h('h2', { translate: 'no' }, e.path), h('p', { class: 'hint' }, size(file.size)), actions].filter(Boolean);
  if (kind === 'image') {
    if (file.size > MAX_IMAGE_BYTES) {
      out.push(h('p', { class: 'hint' }, `Größer als ${size(MAX_IMAGE_BYTES)}: nur als Kopie.`));
    } else {
      // an <img> only: a picture, an SVG too, runs no script of the page
      previewUrl = URL.createObjectURL(new Blob([file], { type: mime }));
      out.push(...zoomView(h('img', { class: 'asset-image', src: previewUrl, alt: e.name, draggable: 'false' }), e.name));
    }
  } else if (kind === 'text' && /\.(md|markdown)$/i.test(e.name) && file.size <= MAX_PREVIEW_TEXT) {
    // Markdown: drawn from the core's reader, the source on the switch
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    const view = await busy(() => door('doc_view', { name: e.name, blob: 1 }, [bytes]), () => {});
    if (seq !== previewSeq) return;
    const target = h('div', { class: 'doc-body', id: 'doc-body' });
    const draw = (rendered) => {
      for (const u of previewUrls) URL.revokeObjectURL(u);
      previewUrls = [];
      if (rendered && view) target.replaceChildren(...docNodes(view, { entry: e, section }));
      else target.replaceChildren(h('pre', { class: 'asset-text', translate: 'no' }, text));
      if (target.isConnected) showPaneLinks(pane, e.path);
    };
    if (view) out.push(mdSwitch('md-rendered', draw));
    out.push(target);
    draw(Boolean(view) && st.settings.mdRendered);
  } else if (kind === 'text') {
    const text = await file.slice(0, MAX_PREVIEW_TEXT).text();
    if (seq !== previewSeq) return;
    out.push(h('pre', { class: 'asset-text', translate: 'no' }, text));
    if (file.size > MAX_PREVIEW_TEXT) out.push(h('p', { class: 'hint' }, `Die ersten ${size(MAX_PREVIEW_TEXT)} von ${size(file.size)}.`));
  } else if (kind === 'office') {
    const shown = await officePreview(e, file, seq);
    if (seq !== previewSeq) return;
    if (shown) out.push(...shown);
    else out.push(h('p', { class: 'hint' }, 'Diese Datei zeigt die Seite nicht (altes Format, Mail): Kopie speichern und mit der System-App öffnen.'));
  } else if (kind === 'archive' && /\.zip$/i.test(e.name)) {
    out.push(h('p', { class: 'hint' }, `Tiefer als ${num(virtual?.zip.maxDepth ?? 3)} ZIP-Ebenen öffnet die Seite nicht: in den Fall entpacken oder als Kopie.`));
  } else if (kind === 'archive') {
    out.push(h('p', { class: 'hint' }, 'Gepackte Dateien außer ZIP öffnet die Seite nicht: Kopie speichern und entpacken.'));
  } else if (kind === 'pdf') {
    out.push(h('p', { class: 'hint' }, 'PDF: im neuen Tab (Viewer von Chrome) oder als Kopie.'));
  } else {
    out.push(h('p', { class: 'hint' }, 'Keine Vorschau für diese Art: Kopie speichern.'));
  }
  pane.replaceChildren(...out);
  showPaneLinks(pane, e.path);
}

// ── zips of the case ─────────────────────────────────────────────────────────────────────────────────────────────
//
// A zip opens in the preview: what it holds, from its central directory, and each member in the preview it would have
// as a file of its own. The core (door `zip`, casedesk.web.zip) reads the directory, leaves out the names that could
// leave a folder (zip slip), refuses what it cannot or should not unpack, and says where a member's bytes lie; the page
// reads only those parts of the file and unpacks the one member with `DecompressionStream`, counting the bytes and
// stopping at the declared size (the door answers in JSON, and Lua in WebAssembly unpacks at a few MB a second).
// Nothing of a zip is kept beyond the view.

/** Bytes at the end of a zip that hold its end record (the door says the same, `tail`). */
const ZIP_TAIL = 22 + 65535;

/** The door's word on a part of a zip. */
async function zipDoor(op, params, bytes) {
  return door('zip', { op, ...params, blob: 1 }, [bytes]);
}

/** Why the door refused, without its codes. */
const zipWhy = (err) => errText(err).replace(/^Error: (unreadable: |bad_request: )?/, '').replace(/^zip: /, '');

/** What a zip holds: its members (safe names only), the names left out, how deep zips inside it open. */
async function zipListing(blob) {
  const tail = new Uint8Array(await blob.slice(Math.max(0, blob.size - ZIP_TAIL)).arrayBuffer());
  const d = await zipDoor('dir', {}, tail);
  const dir = d.result;
  if (dir.offset + dir.size > blob.size) throw new Error('das Verzeichnis der ZIP liegt hinter ihrem Ende (abgeschnitten?)');
  const bytes = new Uint8Array(await blob.slice(dir.offset, dir.offset + dir.size).arrayBuffer());
  const r = await zipDoor('entries', {}, bytes);
  return { entries: list(r.result.entries), unsafe: list(r.result.unsafe), maxDepth: Number(r.max_depth) || 3 };
}

/**
 * Unpack a deflated stream, at most `size` bytes: more is refused at once (a zip bomb lies about its size), and the
 * caller checks that exactly `size` came out. `signal` stops it.
 */
async function inflateBounded(blob, size, signal) {
  return unpackBounded(blob, 'deflate-raw', size, signal);
}

/** Unpack `blob` (`format` of DecompressionStream), at most `size` bytes; `signal` stops it. */
async function unpackBounded(blob, format, size, signal) {
  const reader = blob.stream().pipeThrough(new DecompressionStream(format)).getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      if (signal?.aborted) throw new Error('abgebrochen');
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > size) throw new Error(`mehr als die angegebenen ${size} Bytes (eine ZIP-Bombe?)`);
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }
  return new Blob(chunks);
}

/** One member of a zip as a file, unpacked in memory. */
async function zipMember(blob, entry, signal) {
  const head = new Uint8Array(await blob.slice(entry.offset, entry.offset + 30).arrayBuffer());
  const at = (await zipDoor('member', { entry }, head)).result;
  const data = blob.slice(at.start, at.start + at.packed);
  if (data.size < at.packed) throw new Error(`${entry.path}: abgeschnitten`);
  let out = data;
  if (at.method === 8) {
    if (typeof DecompressionStream !== 'function') throw new Error('dieser Browser entpackt nicht (DecompressionStream fehlt)');
    out = await inflateBounded(data, at.size, signal);
  }
  if (out.size !== at.size) throw new Error(`${entry.path}: ${out.size} Bytes statt der angegebenen ${at.size}`);
  return new File([out], baseOf(entry.path), { type: fileKind(baseOf(entry.path)).mime ?? '' });
}

/**
 * Open a zip of the case in the preview. `zip`: the asset entry and its section, and the stack of archives opened from
 * it (`{ name, blob }`, the case's file first).
 */
async function zipOpen(e, section, file, actions, seq) {
  const zip = { entry: e, section, actions, stack: [{ name: e.name, blob: file }], maxDepth: 3 };
  return zipShow(zip, 0, seq);
}

/** The trail from the case's zip to the one shown (and a file of it): each zip a step back. */
function zipCrumbs(zip, level, fileName = null) {
  const steps = zip.stack.slice(0, level + 1).map((z, i) => {
    const current = i === level && !fileName;
    return h('li', {}, h('button', { type: 'button', class: 'link', translate: 'no', 'aria-current': current ? 'location' : undefined, onclick: () => zipShow(zip, i) }, z.name));
  });
  if (fileName) steps.push(h('li', {}, h('span', { translate: 'no', 'aria-current': 'location' }, fileName)));
  return h('nav', { class: 'zip-crumbs', id: 'zip-crumbs', 'aria-label': 'Pfad in der ZIP' }, h('ol', {}, steps));
}

/** The members of the zip at `level` of the stack. */
async function zipShow(zip, level, seq = ++previewSeq) {
  const pane = $('asset-preview');
  if (!pane) return;
  dropPreview();
  zip.stack.length = level + 1;
  const z = zip.stack[level];
  pane.replaceChildren(h('p', { class: 'hint' }, nt(z.name), ': wird gelesen …'));
  let listing;
  try {
    listing = await zipListing(z.blob);
  } catch (err) {
    if (seq !== previewSeq) return;
    pane.replaceChildren(zipCrumbs(zip, level), h('h2', { translate: 'no' }, z.name), level === 0 ? zip.actions : null, h('p', { class: 'hint', id: 'zip-error' }, `Nicht lesbar: ${zipWhy(err)}`));
    return;
  }
  if (seq !== previewSeq) return;
  zip.maxDepth = listing.maxDepth;
  zip.listing = zip.listing ?? [];
  zip.listing[level] = listing;
  const rows = zipRows(listing.entries).map((r) => {
    const style = `--depth:${r.depth}`;
    if (r.kind === 'directory') return h('li', { class: 'dir', style }, h('span', { translate: 'no' }, `${r.name}/`));
    const e = r.entry;
    const refused = typeof e.refusal === 'string' && e.refusal !== '';
    return h(
      'li',
      { class: 'file', style, dataset: { path: r.path } },
      refused ? h('span', { translate: 'no', class: 'refused' }, r.name) : h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => zipOpenMember(zip, level, e) }, r.name),
      h('span', { class: 'size' }, size(e.size)),
      e.modified ? h('span', { class: 'dim' }, ` ${e.modified}`) : null,
      refused ? h('span', { class: 'hint small' }, ` – ${String(e.refusal).replace(/^zip: /, '')}`) : null,
    );
  });
  const unpackAll = canWrite() && zip.section !== 'trash' && listing.entries.some((e) => !e.refusal)
    ? h('button', { type: 'button', id: 'zip-unpack', onclick: () => unpackZip(zip, level, listing.entries.filter((e) => !e.refusal)) }, 'In den Fall entpacken …')
    : null;
  pane.replaceChildren(
    zipCrumbs(zip, level),
    h('h2', { translate: 'no' }, z.name),
    h('p', { class: 'hint' }, `ZIP, ${size(z.blob.size)}, ${num(listing.entries.length)} Dateien`),
    level === 0 ? zip.actions : null,
    unpackAll ? h('div', { class: 'asset-actions' }, unpackAll) : null,
    listing.unsafe.length
      ? h('p', { class: 'hint', id: 'zip-unsafe' }, `${num(listing.unsafe.length)} Einträge ausgelassen: ihr Name führt aus dem Ordner (`, listing.unsafe.slice(0, 3).flatMap((u, i) => [i ? ', ' : '', nt(u.path)]), listing.unsafe.length > 3 ? ', …' : '', ').')
      : null,
    rows.length ? h('ul', { class: 'tree zip-tree', id: 'zip-tree' }, rows) : h('p', { class: 'hint' }, 'Die ZIP ist leer.'),
  );
}

/** A member: a zip inside opens as the next level (while the depth allows), any other file in its preview. */
async function zipOpenMember(zip, level, e) {
  const seq = ++previewSeq;
  let file;
  try {
    file = await busy(() => zipMember(zip.stack[level].blob, e), (err) => {
      throw err;
    });
  } catch (err) {
    if (seq === previewSeq) say(`${e.path}: nicht entpackt: ${zipWhy(err)}`);
    return;
  }
  if (seq !== previewSeq) return;
  if (/\.zip$/i.test(e.path) && level + 1 < zip.maxDepth) {
    zip.stack.length = level + 1;
    zip.stack.push({ name: baseOf(e.path), blob: file });
    return zipShow(zip, level + 1);
  }
  const path = [...zip.stack.slice(0, level + 1).map((z) => z.name), e.path].join(' › ');
  return previewAsset({ name: baseOf(e.path), path, handle: { getFile: async () => file } }, zip.section, null, { virtual: { zip, level, entry: e } });
}

/**
 * Unpack members of the zip at `level` into the case: one member beside the case's zip, several into a new folder
 * beside it, named after the zip. Only new files (a name that is taken gets a free one), the folders of the members
 * kept; a progress with a button to stop.
 */
async function unpackZip(zip, level, entries) {
  if (!entries.length) return;
  const zipPath = await casePath(zip.entry, zip.section);
  const beside = parentOf(zipPath);
  const z = zip.stack[level];
  await withWritable(async () => {
    let target = beside;
    if (entries.length > 1 || level > 0) {
      const parent = await folderAt(beside);
      const { name } = await door('file_rule', { op: 'free', name: z.name.replace(/\.zip$/i, '') || 'zip', taken: await namesIn(parent) });
      target = joinPath(beside, name);
    }
    const stop = new AbortController();
    const bar = h('progress', { id: 'zip-progress', max: String(entries.length), value: '0' });
    const text = h('p', { id: 'zip-progress-text', role: 'status' }, `0 von ${num(entries.length)}`);
    dialog(
      ['Entpacken nach ', nt(`${target}/`)],
      h('div', {}, h('label', { for: 'zip-progress' }, 'Fortschritt'), bar, text, h('div', { class: 'buttons' }, h('button', { type: 'button', id: 'zip-stop', onclick: () => stop.abort() }, 'Abbrechen'))),
    );
    let done = 0;
    let last = null;
    const failed = [];
    for (const e of entries) {
      if (stop.signal.aborted) break;
      try {
        const file = await zipMember(z.blob, e, stop.signal);
        // the member's folders below the target; a `.` step is none
        const inner = entries.length > 1 || level > 0 ? parentOf(e.path).split('/').filter((s) => s && s !== '.') : [];
        const dirPath = joinPath(target, ...inner);
        last = await writeNewFile(dirPath, { op: 'free', name: baseOf(e.path) }, file);
      } catch (err) {
        if (stop.signal.aborted) break;
        failed.push(`${e.path} (${zipWhy(err)})`);
      }
      done += 1;
      bar.value = done;
      text.textContent = `${num(done)} von ${num(entries.length)}`;
    }
    if ($('dialog').open) $('dialog').close();
    const summary = `${num(done - failed.length)} von ${num(entries.length)} Datei(en) entpackt nach ${target}/`;
    say(stop.signal.aborted ? `Abgebrochen: ${summary}` : failed.length ? `${summary}; nicht entpackt: ${failed.join(', ')}` : summary);
    if (last) await rescan(zip.section === 'diagrams' || zip.section === 'all' ? zip.section : 'assets', last);
  }, 'entpacken');
}

// ── documents: Word, Excel, PowerPoint, Markdown ─────────────────────────────────────────────────────────────────
//
// The core reads them (door `doc_view`: casedesk.office, casedesk.markdown) into the document model, or an Excel file
// into tables; here they are drawn from text nodes only. A link is only what the core let through (http(s), mailto).
// A picture of an Office file is cut out of the file where the core says it lies, and unpacked by the browser when it
// is deflated; a picture a Markdown file names is a file of the same case.

/** Cells of a sheet drawn at most (rows are cut to stay under it). */
const MAX_SHEET_CELLS = 120_000;

const DOC_LABEL = { word: 'Word', excel: 'Excel', powerpoint: 'PowerPoint', markdown: 'Markdown' };

/** The preview of an Office file: nodes, or null when the core has no reader for its kind (an old `.doc`, a mail). */
async function officePreview(e, file, seq) {
  if (file.size > MAX_LOG_BYTES) return [h('p', { class: 'hint' }, `Größer als ${size(MAX_LOG_BYTES)}: nur als Kopie.`)];
  const bytes = new Uint8Array(await file.arrayBuffer());
  let view;
  try {
    view = await busy(() => door('doc_view', { name: e.name, blob: 1 }, [bytes]), (err) => {
      throw err;
    });
  } catch (err) {
    const msg = errText(err);
    if (/^Error: unsupported:/.test(msg) || /unsupported:/.test(msg)) return null;
    return [h('p', { class: 'hint' }, 'Nicht lesbar: ', msg.replace(/^Error: (unreadable: )?/, ''))];
  }
  if (seq !== previewSeq || !view) return [];
  const label = h('p', { class: 'hint' }, `Vorschau (${DOC_LABEL[view.doc] ?? view.doc}): eine Lesefassung, nicht das Layout der Datei.`);
  if (view.doc === 'excel') return [label, ...sheetNodes(view)];
  // the bytes went to the worker (moved, not copied): a picture is cut out of the file itself
  return [label, h('div', { class: 'doc-body', id: 'doc-body' }, docNodes(view, { file, seq, entry: e }))];
}

/** The nodes of a document model. `ctx`: `file` (the Office file), or `entry`/`section` of a Markdown file. */
function docNodes(view, ctx) {
  ctx.images = new Map(list(view.images).map((i) => [i.part, i]));
  ctx.seq ??= previewSeq;
  return blockNodes(list(view.blocks), ctx);
}

function blockNodes(blocks, ctx) {
  return blocks.map((b) => {
    switch (b.t) {
      case 'heading':
        // data-anchor: where a link `#anchor` lands (followRef), as Neovim names it
        return h(
          `h${Math.min(6, (Number(b.level) || 1) + 2)}`,
          { class: 'doc-h', 'data-anchor': typeof b.anchor === 'string' ? b.anchor : null, tabindex: b.anchor ? '-1' : null },
          inlineNodes(list(b.inl), ctx),
        );
      case 'para':
        return list(b.inl).length ? h('p', {}, inlineNodes(list(b.inl), ctx)) : h('p', { class: 'doc-empty' }, h('br'));
      case 'list':
        return h(b.ordered ? 'ol' : 'ul', {}, list(b.items).map((it) => h('li', {}, blockNodes(list(it), ctx))));
      case 'quote':
        return h('blockquote', {}, blockNodes(list(b.blocks), ctx));
      case 'code':
        return h('pre', { class: 'doc-code', translate: 'no' }, h('code', {}, b.text ?? ''));
      case 'rule':
        return h('hr');
      case 'table':
        return h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'doc-table' },
            h(
              'tbody',
              {},
              list(b.rows).map((r) =>
                h(
                  'tr',
                  {},
                  list(r.cells).map((c) => h(c.head ? 'th' : 'td', { colspan: c.colspan > 1 ? String(c.colspan) : null, rowspan: c.rowspan > 1 ? String(c.rowspan) : null }, blockNodes(list(c.blocks), ctx))),
                ),
              ),
            ),
          ),
        );
      case 'image':
        return h('figure', { class: 'doc-figure' }, imageNode(b.image, ctx));
      case 'section':
        return h('section', { class: 'doc-section' }, h('h3', {}, b.title ?? ''), blockNodes(list(b.blocks), ctx));
      default:
        return null;
    }
  });
}

function inlineNodes(inl, ctx) {
  return inl.map((r) => {
    if (r.br) return h('br');
    if (r.image) return imageNode(r.image, ctx);
    let node = r.code ? h('code', {}, r.text ?? '') : r.text ?? '';
    if (r.b) node = h('strong', {}, node);
    if (r.i) node = h('em', {}, node);
    if (r.u) node = h('u', {}, node);
    if (r.s) node = h('s', {}, node);
    // the core lets only http(s) and mailto through as an address; a link of a Markdown file to a file beside it is
    // `ref`, a path the page resolves itself (followRef), never an address the browser opens
    if (r.href) node = h('a', { href: r.href, target: '_blank', rel: 'noopener noreferrer' }, node);
    else if (typeof r.ref === 'string' && r.ref !== '') {
      const ref = r.ref;
      node = h(
        'a',
        {
          href: '#',
          class: 'doc-ref',
          title: ref,
          translate: 'no',
          onclick: (ev) => {
            ev.preventDefault();
            followRef(ref, ctx, ev.currentTarget);
          },
        },
        node,
      );
    }
    return node;
  });
}

/** The path of a file of the case below the case folder, from its entry in a tab of the file view; null for the trash. */
function caseRelPath(path, section) {
  if (section === 'trash') return null;
  if (section === 'diagrams') return joinPath('Research', DIAGRAMS_DIR, path);
  if (section === 'all') return path;
  return joinPath(ASSETS, path);
}

/**
 * Where the document drawn with `ctx` lies: `{ work }` its path below the work repo (a case opened from the start page,
 * the knowledge, a document of the repo in its window), `{ case }` its path below the case only (a folder picked by
 * hand), null when unknown.
 */
function docPlace(ctx) {
  const e = ctx.entry;
  if (!e) return null;
  if (typeof ctx.workPath === 'string') return { work: ctx.workPath };
  if (ctx.entries && !ctx.section) return { work: e.path };
  const rel = caseRelPath(e.path, ctx.section);
  if (rel === null) return null;
  const below = st.folder?.case?.repoPath;
  return below ? { work: joinPath(below, rel) } : { case: rel };
}

/** The anchor of a link (`#heap-corruption`), as the core names a heading's: no `#`, decoded, lower case. */
function anchorOf(ref) {
  const i = ref.indexOf('#');
  if (i < 0) return '';
  let a = ref.slice(i + 1);
  try {
    a = decodeURIComponent(a);
  } catch {
    // a % that starts no escape stays as written
  }
  return a.trim().toLowerCase();
}

/** Scroll to the heading `anchor` names in `box` and give it the focus; says so when there is none. */
function jumpToAnchor(box, anchor) {
  if (!anchor || !box) return;
  const hit = [...box.querySelectorAll('[data-anchor]')].find((el) => el.dataset.anchor === anchor);
  if (!hit) return say(`Anker #${anchor} gibt es im Dokument nicht`);
  hit.scrollIntoView({ block: 'start' });
  hit.focus({ preventScroll: true });
}

/**
 * Follow a link of a Markdown file to a file beside it (`../Terminologie/Terminologie.md#heap`): an anchor alone jumps in
 * the document; a file of the case opens in the file view of the case; any other file of the work repo in a window of
 * its own (`openWorkDoc`). A target out of the work repo (or, for a case picked by hand, out of the case) is refused.
 */
async function followRef(ref, ctx, from) {
  const anchor = anchorOf(ref);
  const bare = ref.split('#')[0].split('?')[0];
  if (bare === '') return jumpToAnchor(from?.closest('.doc-body'), anchor);
  const place = docPlace(ctx);
  if (!place) return say(`Link ${ref}: der Ort des Dokuments ist unbekannt`);
  const target = relativePath(place.work ?? place.case, bare);
  if (!target) return say(`Link ${bare}: das Ziel liegt außerhalb ${place.work !== undefined ? 'des Arbeits-Repos' : 'des Falls (für Ziele im Arbeits-Repo den Fall über die Startseite öffnen)'}`);
  const f = st.folder;
  const below = f?.case?.repoPath;
  const inCase = place.case !== undefined ? target : below && target.startsWith(`${below}/`) ? target.slice(below.length + 1) : null;
  if (inCase !== null && f && !ctx.workPath) {
    const hit = list(f.all).find((x) => x.kind === 'file' && x.path === inCase);
    if (!hit) return say(`Link: ${inCase} gibt es im Fall nicht`);
    // from a window over the view: the window goes, the file view under it shows the target
    if (from?.closest('dialog')?.open) $('dialog').close();
    showAssets('all');
    const button = [...document.querySelectorAll('#tree li.file')].find((li) => li.dataset.path === inCase)?.querySelector('button') ?? null;
    await previewAsset(hit, 'all', button);
    return jumpToAnchor($('doc-body'), anchor);
  }
  if (place.case !== undefined) return say(`Link ${bare}: das Ziel liegt außerhalb des Falls (für Ziele im Arbeits-Repo den Fall über die Startseite öffnen)`);
  return openWorkDoc(target, anchor);
}

/** A path below the work repo the page never reads: `Notes/Credentials`, as the knowledge leaves it out. */
const isSecretPath = (path) => /^notes\/credentials(\/|$)/i.test(path);

/** The handle of the file `path` below the work repo, or a reason why there is none. */
async function workFile(path) {
  const w = st.work;
  if (!w) return { why: 'kein Arbeits-Repo gewählt' };
  if (w.permission !== 'granted') {
    w.permission = await grantAccess(w.handle, 'read');
    if (w.permission !== 'granted') return { why: `${w.name}: kein Zugriff erlaubt` };
  }
  const parts = path.split('/');
  const missing = { why: `${path} gibt es im Arbeits-Repo nicht` };
  try {
    // only the folders on the way are opened, as the rest of the page does (childFolder)
    let dir = w.handle;
    for (const part of parts.slice(0, -1)) {
      dir = await childFolder(dir, part);
      if (!dir) return missing;
    }
    const handle = await childFile(dir, parts.at(-1));
    return handle ? { handle } : missing;
  } catch (e) {
    return { why: `${path}: ${errText(e)}` };
  }
}

/**
 * The switch *Gerendert* of a view that shows Markdown: drawn by the core's reader or its source. One setting for every
 * such view (`mdRendered`), kept with the other settings of the view; `draw(rendered)` redraws the view.
 */
function mdSwitch(id, draw) {
  const onchange = (ev) => {
    const rendered = ev.target.checked;
    st.settings.mdRendered = rendered;
    saveSettings();
    // the other views still on show follow (the preview under a window); the rest are let go
    for (const other of mdSwitches) {
      if (!other.input.isConnected) mdSwitches.delete(other);
      else if (other.input !== ev.target && other.input.checked !== rendered) {
        other.input.checked = rendered;
        other.draw(rendered);
      }
    }
    draw(rendered);
  };
  const input = h('input', { type: 'checkbox', switch: true, role: 'switch', id, checked: st.settings.mdRendered ? true : undefined, onchange });
  for (const other of mdSwitches) if (!other.input.isConnected) mdSwitches.delete(other);
  mdSwitches.add({ input, draw });
  return h('label', { class: 'switch' }, input, ' Gerendert');
}
/** The switches `mdSwitch` made, with what redraws their view; one gone from the page is dropped. */
const mdSwitches = new Set();

/**
 * The pictures of a window over the view: freed when the window draws its document again and when it closes, so that
 * switching back and forth keeps one copy. `next()` starts a drawing; a picture that arrives for an older one is freed.
 */
function windowPictures() {
  const urls = [];
  let drawn = 0;
  const free = () => {
    for (const u of urls.splice(0)) URL.revokeObjectURL(u);
  };
  return {
    urls,
    free,
    next: () => (free(), ++drawn),
    gone: (n) => n !== drawn,
  };
}

/** A Markdown or text file of the work repo in a window over the view; its links lead on from there. */
async function openWorkDoc(path, anchor = '') {
  if (isSecretPath(path)) return say(`Link: ${path} liest die Seite nie`);
  const got = await workFile(path);
  if (!got.handle) return say(`Link: ${got.why}`);
  let file;
  try {
    file = await got.handle.getFile();
  } catch (e) {
    return say(`Link: ${path} nicht lesbar (${errText(e)})`);
  }
  const name = baseOf(path);
  const isMd = /\.(md|markdown)$/i.test(name);
  if (!(isMd || fileKind(name).kind === 'text')) return say(`Link: ${name} zeigt die Seite nur im Fall oder als Kopie`);
  if (file.size > MAX_PREVIEW_TEXT) return say(`Link: ${name} ist größer als ${size(MAX_PREVIEW_TEXT)}`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  // read before the door takes the bytes
  const text = new TextDecoder().decode(bytes);
  const view = isMd ? await busy(() => door('doc_view', { name, blob: 1 }, [bytes]), () => {}) : null;
  const body = h('div', { class: 'doc-body doc-window', id: 'work-doc' });
  body.append(h('div', { class: 'asset-actions' }, copyControls('work-copy', (format) => copyFileText(name, async () => new Uint8Array(await file.arrayBuffer()), format))));
  const target = h('div', {});
  const pictures = windowPictures();
  const draw = (rendered) =>
    target.replaceChildren(
      ...(rendered && view ? docNodes(view, { entry: { path, name }, workPath: path, pictures, drawn: pictures.next() }) : (pictures.next(), [h('pre', { class: 'asset-text', translate: 'no' }, text)])),
    );
  if (view) body.append(mdSwitch('work-md-rendered', draw));
  body.append(target);
  draw(st.settings.mdRendered);
  dialog(h('span', { translate: 'no' }, path), body);
  $('dialog').addEventListener('close', pictures.free, { once: true });
  // Markdown shown as its source has no headings to jump to; a text file says that it has none
  if (anchor && !(view && !st.settings.mdRendered)) jumpToAnchor(body, anchor);
  else body.focus?.();
}

/** A file of the case in a window over the view: Markdown drawn (its links lead on), a text, a picture. */
async function openFileWindow(e, section) {
  let file;
  try {
    file = await e.handle.getFile();
  } catch (err) {
    return say(`${e.path}: nicht lesbar (${errText(err)})`);
  }
  const { kind, mime } = fileKind(e.name);
  const body = h('div', { class: 'doc-body doc-window', id: 'file-window' });
  let url = null;
  let pictures = null;
  if (kind === 'text' && file.size <= MAX_PREVIEW_TEXT) body.append(h('div', { class: 'asset-actions' }, copyControls('win-copy', (format) => copyFileText(e.name, async () => new Uint8Array(await file.arrayBuffer()), format))));
  if (kind === 'text' && /\.(md|markdown)$/i.test(e.name) && file.size <= MAX_PREVIEW_TEXT) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // read before the door takes the bytes
    const text = new TextDecoder().decode(bytes);
    const view = await busy(() => door('doc_view', { name: e.name, blob: 1 }, [bytes]), () => {});
    const target = h('div', {});
    pictures = windowPictures();
    const p = pictures;
    const draw = (rendered) =>
      target.replaceChildren(...(rendered && view ? docNodes(view, { entry: e, section, pictures: p, drawn: p.next() }) : (p.next(), [h('pre', { class: 'asset-text', translate: 'no' }, text)])));
    if (view) body.append(mdSwitch('win-md-rendered', draw));
    body.append(target);
    draw(st.settings.mdRendered);
  } else if (kind === 'text') {
    body.append(h('pre', { class: 'asset-text', translate: 'no' }, await file.slice(0, MAX_PREVIEW_TEXT).text()));
    if (file.size > MAX_PREVIEW_TEXT) body.append(h('p', { class: 'hint' }, `Die ersten ${size(MAX_PREVIEW_TEXT)} von ${size(file.size)}.`));
  } else if (kind === 'image' && file.size <= MAX_IMAGE_BYTES) {
    // an <img> only, as in the preview; its address goes when the window closes
    url = URL.createObjectURL(new Blob([file], { type: mime }));
    body.append(h('img', { class: 'asset-image', src: url, alt: e.name, draggable: 'false' }));
  } else {
    return say(`${e.name}: im Fenster nur Markdown, Text und Bilder`);
  }
  dialog(h('span', { translate: 'no' }, e.path), body);
  if (url) $('dialog').addEventListener('close', () => URL.revokeObjectURL(url), { once: true });
  if (pictures) $('dialog').addEventListener('close', pictures.free, { once: true });
}

/** A picture: shown once its bytes are there, else a note with its name. */
function imageNode(image, ctx) {
  const name = image.alt || String(image.part ?? image.src ?? '').split('/').at(-1) || 'Bild';
  const img = h('img', { class: 'doc-image', alt: name });
  imageUrl(image, ctx)
    .then((url) => {
      if (!url) throw new Error('no picture');
      // a window keeps its own pictures (`ctx.pictures`); the preview's go when the preview changes
      const own = ctx.pictures;
      if (own ? own.gone(ctx.drawn) : ctx.seq !== previewSeq) return URL.revokeObjectURL(url);
      (own ? own.urls : previewUrls).push(url);
      img.src = url;
    })
    .catch(() => img.replaceWith(h('span', { class: 'img-missing', translate: 'no' }, `[Bild: ${name}]`)));
  return img;
}

async function imageUrl(image, ctx) {
  if (image.part) {
    const at = ctx.images?.get(image.part);
    if (!at || !at.mime || typeof at.start !== 'number' || !ctx.file || at.packed > MAX_IMAGE_BYTES) return null;
    let blob = ctx.file.slice(at.start, at.start + at.packed);
    if (at.method === 8) {
      if (typeof DecompressionStream !== 'function') return null;
      blob = await new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    } else if (at.method !== 0) return null;
    return URL.createObjectURL(new Blob([blob], { type: at.mime }));
  }
  // Markdown: a file of the same case (or of the same area of the knowledge, `ctx.entries`), by its path from the
  // document
  const f = st.folder;
  const path = ctx.entry && relativePath(ctx.entry.path, image.src ?? '');
  if (path === null || path === undefined) return null;
  if (!ctx.entries && !f) return null;
  const entries = ctx.entries ?? (ctx.section === 'trash' ? f.tree : sectionEntries(f, ctx.section));
  const hit = entries.find((x) => x.kind === 'file' && x.path === path);
  const kind = hit && fileKind(hit.name);
  if (!hit || kind.kind !== 'image') return null;
  const file = await hit.handle.getFile();
  if (file.size > MAX_IMAGE_BYTES) return null;
  return URL.createObjectURL(new Blob([file], { type: kind.mime }));
}

/** An Excel file: a tab per sheet, the sheet as a table with its column letters and row numbers. */
function sheetNodes(view) {
  const sheets = list(view.sheets);
  const panel = h('div', { class: 'sheet-panel', id: 'sheet-panel', role: 'tabpanel' });
  const tabs = sheets.map((s, i) =>
    h(
      'button',
      { type: 'button', role: 'tab', class: 'tab', id: `sheet-tab-${i}`, 'aria-selected': 'false', onclick: () => show(i) },
      s.name ?? `Blatt ${i + 1}`,
      s.hidden ? ' (ausgeblendet)' : '',
    ),
  );
  function show(i) {
    tabs.forEach((t, k) => t.setAttribute('aria-selected', String(k === i)));
    panel.setAttribute('aria-labelledby', `sheet-tab-${i}`);
    panel.replaceChildren(...sheetTable(sheets[i]));
  }
  const first = Math.max(0, sheets.findIndex((s) => !s.hidden && list(s.rows).length));
  if (sheets.length) show(first);
  else panel.append(h('p', { class: 'hint' }, 'Die Mappe hat kein Blatt.'));
  return [sheets.length > 1 ? h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Blätter' }, tabs) : null, panel];
}

function sheetTable(s) {
  const out = [];
  if (s.error) out.push(h('p', { class: 'hint' }, 'Blatt nicht lesbar: ', s.error));
  if (s.note) out.push(h('p', { class: 'hint' }, s.note));
  const rows = list(s.rows);
  if (!rows.length) {
    if (!s.error && !s.note) out.push(h('p', { class: 'hint' }, 'Das Blatt ist leer.'));
    return out;
  }
  const from = Number(s.first_col) || 1;
  const to = Math.max(from, Number(s.cols) || from);
  const width = to - from + 1;
  const shown = rows.slice(0, Math.max(1, Math.floor(MAX_SHEET_CELLS / width)));
  const covered = new Set();
  const head = h('tr', {}, h('th', { class: 'corner' }), Array.from({ length: width }, (_, k) => h('th', { scope: 'col', translate: 'no' }, columnName(from + k))));
  const body = shown.map((r) => {
    const byCol = new Map(list(r.cells).map((c) => [c.c, c]));
    const tds = [];
    for (let c = from; c <= to; c++) {
      if (covered.has(`${r.n},${c}`)) continue;
      const cell = byCol.get(c);
      if (!cell) {
        tds.push(h('td'));
        continue;
      }
      const cs = Number(cell.colspan) || 1;
      const rs = Number(cell.rowspan) || 1;
      for (let rr = 0; rr < rs; rr++) for (let cc = 0; cc < cs; cc++) if (rr || cc) covered.add(`${r.n + rr},${c + cc}`);
      tds.push(h('td', { class: cell.num ? 'num' : null, colspan: cs > 1 ? String(cs) : null, rowspan: rs > 1 ? String(rs) : null }, cell.text ?? ''));
    }
    return h('tr', {}, h('th', { scope: 'row', translate: 'no' }, String(r.n)), tds);
  });
  out.push(h('div', { class: 'table-wrap sheet-wrap' }, h('table', { class: 'sheet' }, h('thead', {}, head), h('tbody', {}, body))));
  if (s.cut || shown.length < rows.length) {
    out.push(h('p', { class: 'hint' }, `Gezeigt: die ersten ${num(shown.length)} Zeilen mit Werten. Das ganze Blatt: Kopie speichern und in Excel öffnen.`));
  }
  return out;
}

/**
 * The catalog file's bytes (the core reads them as text), asking again for its permission when it lapsed (inside the
 * click that opens a log).
 */
async function catalogBytes() {
  const c = st.catalog;
  if (!c) return null;
  if (c.handle.queryPermission) {
    let p = await c.handle.queryPermission({ mode: 'read' }).catch(() => 'denied');
    if (p !== 'granted' && c.handle.requestPermission) p = await c.handle.requestPermission({ mode: 'read' }).catch(() => 'denied');
    c.permission = p;
    if (p !== 'granted') {
      say(`Katalog ${c.name}: kein Zugriff, das Log wird ohne Katalog gezeigt`);
      return null;
    }
  }
  try {
    return new Uint8Array(await (await c.handle.getFile()).arrayBuffer());
  } catch (e) {
    say(`Katalog ${c.name} nicht lesbar: ${errText(e)}`);
    return null;
  }
}

async function openLogs(chosen) {
  // the catalog's permission first: a request needs the click that is still running
  const catalog = await catalogBytes();
  await busy(async () => {
    // the bytes as they are: the core reads them as casedesk.nvim reads a log (UTF-16, Windows-1252)
    const files = [];
    for (const l of chosen) {
      // a packed log says its size before it is unpacked
      if (typeof l.size === 'number' && l.size > MAX_LOG_BYTES) throw new Error(`${l.path}: entpackt größer als ${size(MAX_LOG_BYTES)}`);
      const file = await l.handle.getFile();
      if (file.size > MAX_LOG_BYTES) throw new Error(`${l.path}: größer als ${size(MAX_LOG_BYTES)}`);
      files.push(new Uint8Array(await file.arrayBuffer()));
    }
    // the name the core recognises a log by: a packed one's name inside (`run.log` of `run.log.gz`)
    const params = { logs: chosen.map((l, i) => ({ name: l.name ?? l.path.split('/').at(-1), blob: i + 1 })) };
    const blobs = [...files];
    // the bytes go to the worker (transferred, empty here afterwards): a copy is kept for the check before a write
    const catalogCopy = catalog === null ? null : catalog.slice();
    if (catalog !== null) {
      blobs.push(catalog);
      params.catalog = { blob: blobs.length };
    }
    const t0 = performance.now();
    const summary = await door('open', params, blobs);
    // a merged view starts in UTC (as :Case log merge), without changing the setting
    st.timeOverride = summary.merged && st.settings.time === 'original' ? 'utc' : null;
    // the catalog as it was read, for the check before an entry is written into it (`writeKnown`)
    st.open = { paths: chosen.map((l) => l.path), files: chosen, summary, catalogBytes: catalogCopy };
    st.timelineKey = null;
    // the marks name positions of the log that was open
    st.marks = [];
    // a new open starts without a range (the door forgets it too)
    st.range = null;
    st.filters = [];
    navCommit('logs', { logs: st.open.paths });
    await refreshView({ keep: false });
    renderWhere();
    say(`${chosen.map((l) => l.path).join(' + ')}: ${num(summary.entries)} Einträge in ${num(Math.round(performance.now() - t0))} ms`);
    if (summary.catalog_error) say(`Katalog ${st.catalog?.name ?? ''} ist kein Text (${summary.catalog_error}): das Log wird ohne Katalog gezeigt`);
    $('log').focus();
  });
}

async function reload() {
  if (st.open) await openLogs(st.open.files);
}

function closeLog(quiet) {
  if (st.open && st.engine) door('close').catch(() => {});
  st.open = null;
  st.rows = [];
  st.flat = [];
  st.byId = new Map();
  st.marks = [];
  st.groups = null;
  st.status = null;
  st.filters = [];
  renderWhere();
  renderStatus();
  if (!quiet) showLogPicker();
}

// ── the cases of the work repo ───────────────────────────────────────────────────────────────────────────────────
//
// The person chooses the root of the work repo once (its handle is kept in IndexedDB, nothing else). The page lists
// the folders where cases may be (door `case_layout`), the door says which are cases (`cases`), then the page reads
// each case's sidecar and the times of its files, and the door groups them and picks the ones touched last. The
// answer stays in this page's memory only.

const caseKey = (c) => `${c.area}/${c.state}/${c.short ?? c.name}`;

async function loadWorkHandle() {
  try {
    const handle = (await st.kv.get(WORK_KEY))?.handle;
    if (handle && handle.kind === 'directory' && typeof handle.values === 'function') {
      st.work = { handle, name: displayName(handle.name), permission: await permissionOf(handle, 'read') };
    }
  } catch {
    // no work repo kept
  }
}

async function chooseWork() {
  const r = await pickFolder(window, { id: 'casedesk-web-work', mode: 'read' });
  if (r.kind === 'cancelled') return;
  if (r.kind !== 'picked') return say(`Arbeits-Repo nicht gewählt: ${r.message}`);
  st.work = { handle: r.handle, name: displayName(r.handle.name), permission: 'granted' };
  st.cases = null;
  await busy(() => st.kv.put(WORK_KEY, { handle: r.handle }));
  await loadCases();
}

async function forgetWork() {
  st.work = null;
  st.cases = null;
  await busy(() => st.kv.put(WORK_KEY, null));
  refreshCaseViews();
  say('Das Arbeits-Repo ist vergessen.');
}

/** The bytes of a case's sidecar, null without one (or one too big or unreadable: the case shows no title then). */
async function readMeta(dir, name) {
  try {
    const f = await childFile(dir, name);
    if (!f) return null;
    const file = await f.getFile();
    if (file.size > MAX_META_BYTES) return null;
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Read the cases below the work repo. From a click when the browser has to ask for the permission again (after a
 * restart), at the start when it still has it.
 */
async function loadCases() {
  const w = st.work;
  if (!w || st.casesBusy) return;
  if (w.permission !== 'granted') {
    w.permission = await grantAccess(w.handle, 'read');
    if (w.permission === 'gone') return say(`${w.name}: der Ordner ist nicht mehr da`);
    if (w.permission !== 'granted') return say(`${w.name}: kein Zugriff erlaubt`);
  }
  st.casesBusy = { done: 0, total: 0 };
  refreshCaseViews();
  await busy(
    async () => {
      if (!st.engine) {
        if (!st.engineStart) throw new Error('der Lua-Kern ist noch nicht gestartet');
        st.engine = await st.engineStart;
      }
      const layout = await door('case_layout');
      const { found, missing } = await findCaseFolders(w.handle, list(layout.areas));
      // which of the folders are cases: the door's answer on the names alone
      const named = await door('cases', { found: found.map(({ area, state, name }) => ({ area, state, name })) });
      const keys = new Set(list(named.areas).flatMap((a) => list(a.groups).flatMap((g) => list(g.cases).map(caseKey))));
      const todo = found.filter((f) => keys.has(caseKey(f)));
      st.casesBusy.total = todo.length;
      renderCasesProgress();
      const read = await inPool(
        todo,
        CASE_READERS,
        async (f) => ({ meta: await readMeta(f.handle, layout.meta), files: await fileTimes(f.handle) }),
        (done) => {
          st.casesBusy.done = done;
          renderCasesProgress();
        },
      );
      // a copy of each sidecar for a search later: the call below moves the bytes it is handed to the worker
      const metas = new Map(todo.map((f, i) => [caseKey(f), read[i].meta ? read[i].meta.slice() : null]));
      const blobs = [];
      const params = todo.map((f, i) => {
        let meta = null;
        if (read[i].meta) meta = blobs.push(read[i].meta);
        return { area: f.area, state: f.state, name: f.name, meta, files: read[i].files };
      });
      const answer = await door('cases', { found: params }, blobs);
      // another work repo chosen (or this one forgotten) while these were read: their cases are not the ones wanted
      if (st.work !== w) return;
      // where each case lies below the work repo: the path a task names a file of the case by
      const dirOf = new Map(list(layout.areas).map((a) => [a.name, list(a.dir)]));
      const paths = new Map(todo.map((f) => [caseKey(f), [...(dirOf.get(f.area) ?? []), f.state, f.name].join('/')]));
      // the sidecars as read and the open state of each area: what a search hands the core (`showSearch`)
      const open = new Map(list(layout.areas).map((a) => [a.name, a.open]));
      st.cases = { ...answer, missing, handles: new Map(todo.map((f) => [caseKey(f), f.handle])), paths, metas, open };
      const counts = list(answer.areas).map((a) => `${a.name} ${num(a.count)}`).join(', ');
      say(`Fälle gelesen: ${counts}${missing.length ? ` (nicht gefunden: ${missing.join(', ')})` : ''}`);
    },
    (e) => say('Fälle nicht gelesen: ' + errText(e)),
  );
  st.casesBusy = null;
  // the work repo chosen meanwhile is read now (its permission came with the choice)
  if (st.work && st.work !== w && !st.cases) return loadCases();
  await refreshGoalMonth();
  refreshCaseViews();
}

/** The start page or the list of cases again, when one of them is shown (after reading the cases). */
function refreshCaseViews() {
  const log = $('log');
  if (log.querySelector(':scope > .start')) renderStart();
  const shown = log.querySelector(':scope > .caselist');
  if (shown) showCaseList(shown.dataset.area);
  // the work time shares the layout of the numbers (class `numbers`): it is drawn again as itself, its cases now links
  if (log.querySelector(':scope > .worktime')) navInPlaceOf(() => showTime(timeRange ?? {}));
  else if (log.querySelector(':scope > .numbers')) navInPlaceOf(() => showNumbers(numbersRange ?? {}));
}

function renderCasesProgress() {
  const bar = $('cases-progress');
  if (!bar || !st.casesBusy) return;
  const { done, total } = st.casesBusy;
  if (total) {
    bar.max = total;
    bar.value = done;
  }
  $('cases-progress-text').textContent = total ? `${num(done)} von ${num(total)} Fällen gelesen` : 'Ordner werden gesucht …';
}

async function openCase(c) {
  const handle = st.cases?.handles.get(caseKey(c));
  if (!handle) return;
  const id = await rememberFolder(handle);
  await useFolder(handle, { area: c.area, short: c.short, state: c.state ?? null, repoPath: st.cases?.paths?.get(caseKey(c)) ?? null }, id);
}

/** One case in a list: its number (opens it), title, company, and where wanted its state and when it was touched. */
function caseItem(c, { state = false } = {}) {
  const dim = (text, attrs = {}) => h('span', { class: 'dim', ...attrs }, ` · ${text}`);
  return h(
    'li',
    { class: 'case' },
    h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => openCase(c) }, c.short),
    ' ',
    h('span', { class: 'case-title' }, c.title ?? (c.problem ? `(${c.problem})` : '—')),
    c.company ? dim(c.company, { translate: 'no' }) : null,
    state ? dim(c.state, { translate: 'no' }) : null,
    typeof c.touched === 'number' ? dim(formatWhen(c.touched, pageLocale())) : null,
  );
}

/** The part of the start page about cases: the work repo, the ones touched last, the lists of each area. */
function casesSection() {
  if (pickerSupport(window) !== 'ok') return null;
  const w = st.work;
  const out = [h('h2', { id: 'cases-heading' }, 'Fälle')];
  if (!w) {
    out.push(
      h('p', { class: 'hint' }, 'Einmal den Ordner des Arbeits-Repos (', nt('WKDBook-Tricentis'), ') wählen: dann stehen hier die zuletzt berührten Fälle und alle SAP- und CS-Fälle. Gemerkt wird nur der Verweis auf den Ordner.'),
      h('button', { type: 'button', id: 'pick-work', onclick: () => chooseWork() }, 'Arbeits-Repo wählen …'),
    );
  } else if (st.casesBusy) {
    out.push(
      h('label', { for: 'cases-progress', class: 'hint' }, 'Fälle in ', nt(w.name), ' werden gelesen'),
      h('progress', { id: 'cases-progress' }),
      h('p', { id: 'cases-progress-text', class: 'hint small', role: 'status' }, 'Ordner werden gesucht …'),
    );
  } else if (!st.cases) {
    out.push(
      h('p', { class: 'hint' }, 'Arbeits-Repo ', nt(w.name), w.permission === 'granted' ? '' : ' (der Browser fragt einmal nach dem Zugriff)'),
      h('button', { type: 'button', id: 'load-cases', class: 'primary', onclick: () => loadCases() }, 'Fälle laden'),
      h('button', { type: 'button', id: 'knowledge-open', onclick: () => showKnowledge() }, 'Wissen …'),
    );
  } else {
    const c = st.cases;
    const recent = list(c.recent);
    out.push(
      h('h3', {}, 'Zuletzt berührt'),
      goalTile(),
      recent.length ? h('ol', { class: 'case-list', id: 'recent-cases' }, recent.map((r) => caseItem(r, { state: true }))) : h('p', { class: 'hint' }, 'Kein Fall mit Dateien gefunden.'),
      h('p', { class: 'hint small' }, 'Wie ', nt(':Cases recent'), ' in Neovim: es zählt die jüngste Datei im Fallordner, ', nt('.json'), '-Dateien nicht.'),
      h(
        'div',
        { class: 'buttons' },
        list(c.areas).map((a) => h('button', { type: 'button', id: `cases-${a.name}`, onclick: () => showCaseList(a.name) }, `${a.name} Cases (${num(a.count)})`)),
        h('button', { type: 'button', id: 'search-cases-open', onclick: () => showSearch() }, 'Suchen …'),
        h('button', { type: 'button', id: 'knowledge-open', onclick: () => showKnowledge() }, 'Wissen …'),
        h('button', { type: 'button', id: 'reload-cases', onclick: () => loadCases() }, 'Neu lesen'),
      ),
      list(c.missing).length ? h('p', { class: 'hint' }, 'Nicht gefunden in ', nt(w.name), ': ', list(c.missing).map((m) => nt(`${m}/`))) : null,
    );
  }
  return h('section', { class: 'cases', 'aria-labelledby': 'cases-heading' }, out);
}

function goStart() {
  st.stream = null;
  closeLog(true);
  navCommit('start');
  dropPreview();
  renderStart();
}

/** All cases of an area, by state (in the order of casedesk.nvim), each a link that opens it. */
function showCaseList(name) {
  const a = list(st.cases?.areas).find((x) => x.name === name);
  if (!a) return goStart();
  closeLog(true);
  navCommit('area', { area: name });
  dropPreview();
  const groups = list(a.groups);
  $('log').replaceChildren(
    h(
      'div',
      { class: 'caselist', dataset: { area: name } },
      h('h1', {}, nt(name), ' Cases'),
      h('p', { class: 'hint' }, `${num(a.count)} Fälle, alle Zustände. `, h('button', { type: 'button', class: 'link', onclick: () => goStart() }, 'Zur Startseite')),
      groups.length ? null : h('p', { class: 'hint' }, 'Keine Fälle in diesem Bereich.'),
      groups.flatMap((g) => [h('h2', {}, nt(g.state), ` (${num(list(g.cases).length)})`), h('ul', { class: 'case-list' }, list(g.cases).map((c) => caseItem(c)))]),
    ),
  );
  renderSidebar();
  renderStatus();
}

// ── searching across the cases ───────────────────────────────────────────────────────────────────────────────────
//
// `:Cases find`, `:Cases stale` and `:Cases grep` of casedesk.nvim on the cases read: the fields of their sidecars,
// the open ones gone quiet, the text of their files. The core decides (door `search`, `casedesk.web.search`); the page
// hands it the sidecars it read with the cases and, for the full text, reads the files of one case after the other.
// What was searched for stays in this page's memory only: the entry of the history names the view, nothing of it.

/** The fields of the sidecar the view offers, in the words of the page (the core knows the aliases too). */
const SEARCH_FIELDS = [
  ['company', 'Firma'],
  ['name', 'Kontakt'],
  ['tosca_version', 'Tosca-Version'],
  ['priority', 'Priorität'],
  ['outcome', 'Ausgang'],
  ['routed_to', 'Weitergeleitet an'],
  ['tag', 'Tag'],
  ['title', 'Titel'],
  ['notes', 'Notizen'],
];
/** The largest file the full text reads; a log dump beyond it is left out and counted. */
const SEARCH_MAX_BYTES = 4 * 1024 * 1024;
/** The hits the view lists at most over all cases; more are counted per case. */
const SEARCH_MAX_SHOWN = 500;
/** The kinds of file the search of files offers (`fileKind` of the page). */
const SEARCH_KINDS = [
  ['', 'alle'],
  ['image', 'Bilder'],
  ['pdf', 'PDF'],
  ['text', 'Text und Logs'],
  ['office', 'Word, Excel, PowerPoint'],
  ['archive', 'Archive'],
  ['other', 'andere'],
];
/** The ways a pattern matches, as `:Cases` knows them. */
const SEARCH_MODES = [
  ['sub', 'enthält (ohne Groß/klein)'],
  ['exact', 'genau gleich (ohne Groß/klein)'],
  ['re', 'Lua-Muster (mit Groß/klein)'],
];

/** The last search, in memory: the view shows it again when one comes back to it. */
let searchLast = { text: '', mode: 'sub', assets: false, stale: false, state: '', name: '', kind: '', fields: {} };
/** The full text running now: `cancelled` stops it after the case it is reading. */
let searchRun = null;

/** The cases read, one list: the index is the id the core hands back. */
function searchCases() {
  return list(st.cases?.areas).flatMap((a) => list(a.groups).flatMap((g) => list(g.cases)));
}

/** What the core gets of the cases: the state, whether it is the open one of its area, the sidecar, the time touched. */
function searchDoorCases(cases) {
  const blobs = [];
  const out = cases.map((c, id) => {
    const bytes = st.cases?.metas?.get(caseKey(c));
    return {
      id,
      state: c.state,
      open: c.state === st.cases?.open?.get(c.area),
      // a copy: a call moves the bytes it is handed to the worker
      meta: bytes ? blobs.push(bytes.slice()) : null,
      touched: typeof c.touched === 'number' ? c.touched : null,
    };
  });
  return { cases: out, blobs };
}

const searchHow = (mode) => ({ exact: mode === 'exact', re: mode === 're' });

/** A call of the door's search over the cases: the sidecars copied for this call alone (a call moves what it is handed). */
function searchDoor(cases, params) {
  const { cases: dc, blobs } = searchDoorCases(cases);
  return door('search', { ...params, cases: dc }, blobs);
}

/** The view: a form over the fields, quiet cases and the full text; the results below it. */
async function showSearch() {
  if (!st.cases) return goStart();
  closeLog(true);
  navCommit('search');
  dropPreview();
  const cases = searchCases();
  const s = searchLast;
  const states = [...new Set(list(st.cases.areas).flatMap((a) => list(a.groups).map((g) => g.state)))];
  const field = ([key, label]) =>
    h(
      'div',
      { class: 'search-field' },
      h('label', { for: `search-f-${key}` }, label),
      h('input', { type: 'text', id: `search-f-${key}`, name: key, list: `search-l-${key}`, value: s.fields[key] ?? '', autocomplete: 'off', spellcheck: 'false', translate: 'no' }),
      h('datalist', { id: `search-l-${key}` }),
    );
  const stateField = h(
    'div',
    { class: 'search-field' },
    h('label', { for: 'search-state' }, 'Status'),
    h('select', { id: 'search-state' }, h('option', { value: '' }, 'alle'), states.map((x) => h('option', { value: x, selected: x === s.state, translate: 'no' }, x))),
  );
  const form = h(
    'form',
    { id: 'search-form', 'aria-labelledby': 'search-heading', onsubmit: (ev) => (ev.preventDefault(), runSearch()) },
    h(
      'div',
      { class: 'search-field search-text' },
      h('label', { for: 'search-text' }, 'Volltext (Markdown und Text der Fälle)'),
      h('input', { type: 'search', id: 'search-text', value: s.text, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search' }),
    ),
    h(
      'div',
      { class: 'search-row' },
      h('label', { for: 'search-mode' }, 'Vergleich'),
      h('select', { id: 'search-mode' }, SEARCH_MODES.map(([v, label]) => h('option', { value: v, selected: v === s.mode }, label))),
      h('input', { type: 'checkbox', id: 'search-assets', checked: s.assets }),
      h('label', { for: 'search-assets' }, 'auch unter ', nt('assets/'), ' (Logs)'),
    ),
    h('fieldset', {}, h('legend', {}, 'Felder der Fälle (alle angegebenen müssen passen)'), h('div', { class: 'search-fields' }, SEARCH_FIELDS.map(field), stateField)),
    h(
      'fieldset',
      {},
      h('legend', {}, 'Dateien der Fälle (Anhänge, wie ', nt(':Cases attachments find'), ')'),
      h(
        'div',
        { class: 'search-fields' },
        h('div', { class: 'search-field' }, h('label', { for: 'search-name' }, 'Dateiname'), h('input', { type: 'text', id: 'search-name', value: s.name ?? '', autocomplete: 'off', spellcheck: 'false', translate: 'no' })),
        h('div', { class: 'search-field' }, h('label', { for: 'search-kind' }, 'Art'), h('select', { id: 'search-kind' }, SEARCH_KINDS.map(([v, label]) => h('option', { value: v, selected: v === (s.kind ?? '') }, label)))),
      ),
    ),
    h(
      'div',
      { class: 'search-row' },
      h('input', { type: 'checkbox', id: 'search-stale', checked: s.stale }),
      h('label', { for: 'search-stale' }, 'nur offene, die zu lange liegen (wie ', nt(':Cases stale'), ': je Priorität eine Zahl von Tagen)'),
    ),
    h(
      'div',
      { class: 'buttons' },
      h('button', { type: 'submit', id: 'search-run', class: 'primary' }, 'Suchen'),
      h('button', { type: 'button', id: 'search-cancel', hidden: true, onclick: () => searchRun && (searchRun.cancelled = true) }, 'Abbrechen'),
      h('button', { type: 'button', class: 'link', onclick: () => goStart() }, 'Zur Startseite'),
    ),
  );
  $('log').replaceChildren(
    h(
      'div',
      { class: 'search', id: 'search' },
      h('h1', { id: 'search-heading' }, 'Suchen in den Fällen'),
      h('p', { class: 'hint' }, `${num(cases.length)} Fälle gelesen. Wie `, nt(':Cases find'), ', ', nt(':Cases stale'), ' und ', nt(':Cases grep'), ' in Neovim.'),
      h('search', {}, form),
      h('p', { id: 'search-status', class: 'hint', role: 'status' }),
      h('section', { id: 'search-results', 'aria-label': 'Ergebnisse' }),
    ),
  );
  renderSidebar();
  renderStatus();
  // what each field holds across the cases, to pick from ("all cases of this company")
  try {
    for (const [key] of SEARCH_FIELDS) {
      const values = list((await searchDoor(cases, { op: 'values', field: key })).values);
      $(`search-l-${key}`)?.replaceChildren(...values.map((v) => h('option', { value: v.value }, `${v.value} (${num(v.count)})`)));
    }
  } catch (e) {
    console.warn(e);
  }
}

/** Read the form, find the cases by their fields (and the quiet ones), then search the text of their files. */
async function runSearch() {
  if (!st.cases || searchRun) return;
  const fields = {};
  for (const [key] of SEARCH_FIELDS) {
    const v = $(`search-f-${key}`)?.value.trim() ?? '';
    if (v) fields[key] = v;
  }
  const s = {
    text: $('search-text').value,
    mode: $('search-mode').value,
    assets: $('search-assets').checked,
    stale: $('search-stale').checked,
    state: $('search-state').value,
    name: $('search-name').value.trim(),
    kind: $('search-kind').value,
    fields,
  };
  searchLast = s;
  const status = $('search-status');
  const out = $('search-results');
  const how = searchHow(s.mode);
  const cases = searchCases();
  const kv = { ...fields, ...(s.state ? { state: s.state } : {}) };
  if (!Object.keys(kv).length && !s.stale && !s.text && !s.name && !s.kind) {
    status.textContent = 'Ein Feld, „nur offene, die zu lange liegen“, einen Volltext oder eine Datei angeben.';
    return;
  }
  let picked = cases.map((_, i) => i);
  const quiet = new Map();
  try {
    if (Object.keys(kv).length) picked = list((await searchDoor(cases, { op: 'fields', kv, ...how })).ids);
    if (s.stale) {
      const rows = list((await searchDoor(cases, { op: 'stale', now: Date.now() })).rows);
      for (const r of rows) quiet.set(r.id, r);
      const keep = new Set(picked);
      // oldest first, as :Cases stale lists them
      picked = rows.map((r) => r.id).filter((id) => keep.has(id));
    }
  } catch (e) {
    status.textContent = 'Nicht gesucht: ' + errText(e);
    return;
  }
  const caseLine = (id) => {
    const li = caseItem(cases[id], { state: true });
    const q = quiet.get(id);
    if (q) li.append(h('span', { class: 'dim' }, ` · seit ${num(q.days_idle)} Tagen still (ab ${num(q.threshold_days)})`));
    return li;
  };
  if (!s.text && !s.name && !s.kind) {
    status.textContent = `${num(picked.length)} ${picked.length === 1 ? 'Fall passt' : 'Fälle passen'}.`;
    out.replaceChildren(picked.length ? h('ul', { class: 'case-list', id: 'search-cases' }, picked.map(caseLine)) : h('p', { class: 'hint' }, 'Kein Fall passt.'));
    return;
  }
  await searchFiles(picked, cases, s, how, caseLine);
}

/** The files of one case a search looks at: by kind and by name (`:Cases attachments find`), the sidecar never. */
async function searchCaseFiles(handle, s, how) {
  let entries = handle ? (await listTree(handle).catch(() => [])).filter((e) => e.kind === 'file' && e.path !== '.case.json') : [];
  if (s.kind) entries = entries.filter((e) => fileKind(e.name).kind === s.kind);
  if (s.name && entries.length) {
    const named = new Set(list((await door('search', { op: 'names', pattern: s.name, paths: entries.map((e) => e.path), ...how })).paths));
    entries = entries.filter((e) => named.has(e.path));
  }
  return entries;
}

/**
 * The files of the cases `ids`, one case after the other, shown as they come: with a full text the matching lines of
 * the files it reads, without one the files a name or a kind picks.
 */
async function searchFiles(ids, cases, s, how, caseLine) {
  const status = $('search-status');
  const out = $('search-results');
  const run = { cancelled: false };
  searchRun = run;
  $('search-run').disabled = true;
  $('search-cancel').hidden = false;
  const bar = h('progress', { id: 'search-progress', max: Math.max(1, ids.length), value: 0, 'aria-labelledby': 'search-status' });
  const groups = h('div', { id: 'search-hits' });
  out.replaceChildren(bar, groups);
  const n = { total: 0, shown: 0, cases: 0, files: 0, skipped: 0, done: 0 };
  const report = () => {
    const left = n.skipped ? `, ${num(n.skipped)} Dateien über ${size(SEARCH_MAX_BYTES)} ausgelassen` : '';
    const files = `${num(n.files)} ${n.files === 1 ? 'Datei' : 'Dateien'}`;
    const ofCases = `${num(n.cases)} ${n.cases === 1 ? 'Fall' : 'Fällen'}`;
    const found = s.text ? `${num(n.total)} Treffer in ${files} von ${ofCases}` : `${files} in ${ofCases}`;
    status.textContent = `${num(n.done)} von ${num(ids.length)} Fällen durchsucht: ${found}${left}`;
  };
  report();
  try {
    for (const id of ids) {
      // the view left, or another work repo chosen: what is still to read is not wanted
      if (run.cancelled || !$('search-hits')?.isConnected || !st.cases) break;
      const c = cases[id];
      const entries = await searchCaseFiles(st.cases.handles.get(caseKey(c)), s, how);
      let r = null;
      if (!s.text) {
        r = { hits: entries.map((e) => ({ path: e.path, line: null, text: '' })), total: entries.length, files: entries.length };
      } else if (entries.length) {
        const keep = new Set(list((await door('search', { op: 'readable', paths: entries.map((e) => e.path), assets: s.assets })).paths));
        const files = [];
        const blobs = [];
        for (const e of entries) {
          if (!keep.has(e.path)) continue;
          try {
            const file = await e.handle.getFile();
            if (file.size > SEARCH_MAX_BYTES) {
              n.skipped++;
              continue;
            }
            files.push({ id, path: e.path, text: blobs.push(new Uint8Array(await file.arrayBuffer())) });
          } catch {
            // a file that went away is not searched
          }
        }
        if (files.length) r = await door('search', { op: 'grep', pattern: s.text, files, ...how }, blobs);
      }
      if (r?.total) {
        n.total += r.total;
        n.files += r.files;
        n.cases++;
        const hits = list(r.hits).slice(0, Math.max(0, SEARCH_MAX_SHOWN - n.shown));
        n.shown += hits.length;
        // which match of its file a hit is: the view of the file marks that one
        const seen = new Map();
        const line = (x) => {
          const nth = seen.get(x.path) ?? 0;
          seen.set(x.path, nth + 1);
          const mark = s.text ? { pattern: s.text, mode: s.mode, nth } : null;
          return h(
            'li',
            {},
            h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => openSearchHit(c, x.path, mark) }, x.line == null ? x.path : `${x.path}:${x.line}`),
            x.text ? ' ' : null,
            x.text ? h('span', { class: 'search-line', translate: 'no' }, x.text) : null,
          );
        };
        const more = r.total - hits.length;
        const what = s.text ? 'Treffer' : 'Dateien';
        groups.append(
          h(
            'section',
            { class: 'search-case' },
            h('ul', { class: 'case-list' }, caseLine(id)),
            h('ul', { class: 'search-hits' }, hits.map(line), more > 0 ? h('li', { class: 'hint small' }, `… und ${num(more)} weitere ${what} in diesem Fall`) : null),
          ),
        );
      }
      n.done++;
      bar.value = n.done;
      report();
    }
  } catch (e) {
    status.textContent = 'Suche abgebrochen: ' + errText(e);
  } finally {
    searchRun = null;
    if ($('search-run')) $('search-run').disabled = false;
    if ($('search-cancel')) $('search-cancel').hidden = true;
    bar.remove();
  }
  if (run.cancelled) status.textContent += ' (abgebrochen)';
  else if (!n.total && groups.isConnected) groups.replaceChildren(h('p', { class: 'hint' }, s.text ? 'Kein Treffer.' : 'Keine Datei passt.'));
}

/**
 * A hit opens its case and shows the file in the view of the whole case. `mark` names the match to show: the `nth` one
 * of `pattern` in the file's text as drawn, marked and scrolled to (a Lua pattern is not matched again here: the file
 * is shown from its start).
 */
async function openSearchHit(c, path, mark = null) {
  await openCase(c);
  // the case did not open (the work repo forgotten meanwhile): the folder open before is not the one of the hit
  if (!st.folder || st.folder.case?.area !== c.area || st.folder.case?.short !== c.short) return say(`Fall ${c.short}: nicht geöffnet`);
  await openCaseFile(path, mark && mark.mode !== 're' ? { pattern: mark.pattern, whole: mark.mode === 'exact', nth: mark.nth } : null);
}

/** The highlight of a search hit in the preview (CSS Custom Highlight API); dropped with the preview. */
const HIT_HIGHLIGHT = 'casedesk-search-hit';

/**
 * Mark the `nth` match of `pattern` (without case) in the text of the preview and scroll it into the middle: the
 * nearest match before it when the drawn text has fewer (Markdown drawn loses its markup). Without the Highlight API
 * the place is still scrolled to.
 */
function markInPreview(pattern, whole, nth) {
  const pane = $('asset-preview');
  const want = pattern.toLowerCase();
  if (!pane || !want) return false;
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
  const found = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.data.toLowerCase();
    // a letter whose lower case is longer (İ) would shift the offsets: such a text is not marked
    if (text.length !== node.data.length) continue;
    if (whole) {
      const at = text.indexOf(want);
      if (at >= 0 && text.trim() === want) found.push([node, at]);
      continue;
    }
    for (let at = text.indexOf(want); at >= 0; at = text.indexOf(want, at + want.length)) found.push([node, at]);
  }
  if (!found.length) return false;
  const [node, at] = found[Math.min(nth, found.length - 1)];
  const range = new Range();
  range.setStart(node, at);
  range.setEnd(node, at + want.length);
  if (globalThis.CSS?.highlights && typeof globalThis.Highlight === 'function') {
    CSS.highlights.set(HIT_HIGHLIGHT, new Highlight(range));
  }
  node.parentElement?.scrollIntoView({ block: 'center' });
  return true;
}

// ── the knowledge of the work repo ───────────────────────────────────────────────────────────────────────────────
//
// What lies in the work repo beside the cases: Workflow/ (templates, wordings, checklists), Terminologie/, MyDomains/
// and Notes/, as `:Cases wordings`, `:Cases terminology` and `:Tricentis links` know them in Neovim. The core (door
// `knowledge`, casedesk.web.knowledge) names the areas and says which entries of a folder the page may list; a folder
// it leaves out is never opened, so `Notes/Credentials` is neither listed nor read. The view only reads; a copy of a
// template or a wording goes to the clipboard in the format chosen, `<<customer>>` the contact of the case open.

/** The folders a walk of an area goes down at most. */
const KNOW_DEPTH = 10;
/** Files of the full text handed to the core in one call. */
const KNOW_BATCH = 40;

/** The areas as read from the work repo `work`: `{ work, areas: [{ name, dir, found, entries, error }] }`. */
let knowRead = null;
/** What the view was asked last: in the page's memory only (the history names the view, not what was looked for). */
let knowLast = { area: null, name: '', text: '', mode: 'sub' };
/** The full text under way (`cancelled` stops it). */
let knowRun = null;

/** Read the areas of the work repo: the entries of each folder go through the core before anything below is opened. */
async function readKnowledge(w) {
  if (!st.engine) {
    if (!st.engineStart) throw new Error('der Lua-Kern ist noch nicht gestartet');
    st.engine = await st.engineStart;
  }
  const keep = async (paths) => list((await door('knowledge', { op: 'shown', paths })).paths);
  const areas = [];
  for (const a of list((await door('knowledge', { op: 'layout' })).areas)) {
    const dir = await childFolder(w.handle, a.dir);
    // a folder below that cannot be read (a placeholder of a sync client) leaves this area unread, not the others
    let entries = [];
    let error = null;
    try {
      if (dir) entries = await listTree(dir, KNOW_DEPTH, { prefix: a.dir, keep });
    } catch (e) {
      error = errText(e);
    }
    areas.push({ name: a.name, dir: a.dir, found: Boolean(dir), entries, error });
  }
  return { work: w, areas };
}

/**
 * The view of the knowledge: a tab per area, its tree, a filter by name and a full text, the file in the preview.
 * `again` reads the folders anew; `ask` is false on a restore from the history (no click there to ask for access).
 */
async function showKnowledge({ area = null, again = false, ask = true } = {}) {
  const w = st.work;
  if (!w) return goStart();
  if (w.permission !== 'granted') {
    if (!ask) return goStart();
    w.permission = await grantAccess(w.handle, 'read');
    if (w.permission !== 'granted') {
      say(w.permission === 'gone' ? `${w.name}: der Ordner ist nicht mehr da` : `${w.name}: kein Zugriff erlaubt`);
      return;
    }
  }
  if (knowRun) knowRun.cancelled = true;
  closeLog(true);
  navCommit('knowledge');
  dropPreview();
  previewSeq++;
  if (area) knowLast = { ...knowLast, area };
  if (again || !knowRead || knowRead.work !== w) {
    $('log').replaceChildren(h('div', { class: 'knowledge', id: 'knowledge' }, h('h1', {}, 'Wissen des Arbeits-Repos'), h('p', { class: 'hint', role: 'status' }, 'Die Ordner werden gelesen …')));
    try {
      const read = await readKnowledge(w);
      // another work repo chosen meanwhile: this one is not wanted any more
      if (st.work !== w) return;
      knowRead = read;
    } catch (e) {
      say('Wissen nicht gelesen: ' + errText(e));
      return goStart();
    }
    // another view chosen while the folders were read
    if (navShown?.view !== 'knowledge') return;
  }
  const k = knowRead;
  const cur = k.areas.find((a) => a.name === knowLast.area) ?? k.areas.find((a) => a.found) ?? k.areas[0];
  knowLast.area = cur?.name ?? null;
  const files = (a) => a.entries.filter((e) => e.kind === 'file').length;
  const tab = (a) =>
    h('button', { type: 'button', class: 'tab', id: `know-tab-${a.name}`, role: 'tab', 'aria-selected': String(a === cur), onclick: () => showKnowledge({ area: a.name }) }, `${a.name} (${num(files(a))})`);
  const form = h(
    'form',
    { id: 'know-form', 'aria-label': 'Im Bereich suchen', onsubmit: (ev) => (ev.preventDefault(), runKnowledge()) },
    h(
      'div',
      { class: 'search-fields' },
      h('div', { class: 'search-field' }, h('label', { for: 'know-name' }, 'Dateiname'), h('input', { type: 'text', id: 'know-name', value: knowLast.name, autocomplete: 'off', spellcheck: 'false', translate: 'no' })),
      h('div', { class: 'search-field' }, h('label', { for: 'know-text' }, 'Volltext (Markdown und Text)'), h('input', { type: 'search', id: 'know-text', value: knowLast.text, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search' })),
      h('div', { class: 'search-field' }, h('label', { for: 'know-mode' }, 'Vergleich'), h('select', { id: 'know-mode' }, SEARCH_MODES.map(([v, label]) => h('option', { value: v, selected: v === knowLast.mode }, label)))),
    ),
    h(
      'div',
      { class: 'buttons' },
      h('button', { type: 'submit', id: 'know-run', class: 'primary' }, 'Suchen'),
      h('button', { type: 'button', id: 'know-cancel', hidden: true, onclick: () => knowRun && (knowRun.cancelled = true) }, 'Abbrechen'),
      h('button', { type: 'button', id: 'know-all', onclick: () => ((knowLast = { ...knowLast, name: '', text: '' }), showKnowledge()) }, 'Alle Dateien'),
      h('button', { type: 'button', id: 'know-reload', onclick: () => showKnowledge({ again: true }) }, 'Neu lesen'),
    ),
  );
  let body;
  if (!cur || !cur.found) body = h('p', { class: 'hint' }, 'Kein Ordner ', nt(`${cur?.dir ?? ''}/`), ' in ', nt(w.name), '.');
  else if (cur.error) body = h('p', { class: 'hint' }, nt(`${cur.dir}/`), ` nicht gelesen: ${cur.error}`);
  else body = h('div', { class: 'assets-body' }, h('div', { id: 'know-list' }), h('section', { class: 'assets-preview', id: 'asset-preview', 'aria-live': 'polite' }, h('p', { class: 'hint' }, 'Eine Datei anklicken.')));
  $('log').replaceChildren(
    h(
      'div',
      { class: 'knowledge', id: 'knowledge' },
      h('h1', {}, 'Wissen des Arbeits-Repos'),
      h('p', { class: 'hint' }, 'Vorlagen, Wordings, Begriffe und Notizen aus ', nt(w.name), ', nur lesend; wie ', nt(':Cases wordings'), ' und ', nt(':Cases terminology'), ' in Neovim. ', nt('Notes/Credentials'), ' liest die Seite nie.'),
      h('div', { class: 'tabs', role: 'tablist' }, k.areas.map(tab)),
      h('search', {}, form),
      h('p', { id: 'know-status', class: 'hint', role: 'status' }),
      body,
    ),
  );
  renderSidebar();
  renderStatus();
  if (cur?.found && !cur.error) {
    if (knowLast.name || knowLast.text) runKnowledge();
    else $('know-list').replaceChildren(knowTree(cur.entries));
  }
}

/** The entries as a tree (folders with their files), or `flat` the files alone with their whole path. */
function knowTree(entries, flat = false) {
  const ul = h('ul', { class: 'tree', id: 'know-tree' });
  for (const e of entries) {
    if (e.kind === 'directory') {
      if (!flat) ul.append(h('li', { class: 'dir', style: `--depth:${e.depth}` }, h('span', { translate: 'no' }, `${e.name}/`)));
      continue;
    }
    const button = h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => knowPreview(e, button) }, flat ? e.path : e.name);
    ul.append(h('li', { class: 'file', style: `--depth:${flat ? 0 : e.depth}`, dataset: { path: e.path } }, button));
  }
  return ul;
}

/** The files of the area on show by name, or the lines of their text that match, as the form asks. */
async function runKnowledge() {
  const cur = knowRead?.areas.find((a) => a.name === knowLast.area);
  const box = $('know-list');
  if (!cur || !box) return;
  // a full text still reading for a view drawn before stops: this one asks anew
  if (knowRun) knowRun.cancelled = true;
  const s = { area: cur.name, name: $('know-name').value.trim(), text: $('know-text').value, mode: $('know-mode').value };
  knowLast = s;
  const status = $('know-status');
  const how = searchHow(s.mode);
  let files = cur.entries.filter((e) => e.kind === 'file');
  try {
    if (s.name) {
      const named = new Set(list((await door('knowledge', { op: 'names', pattern: s.name, paths: files.map((e) => e.path), ...how })).paths));
      files = files.filter((e) => named.has(e.path));
    }
  } catch (e) {
    status.textContent = 'Nicht gesucht: ' + errText(e);
    return;
  }
  if (!s.text) {
    status.textContent = s.name ? `${num(files.length)} ${files.length === 1 ? 'Datei passt' : 'Dateien passen'}.` : '';
    box.replaceChildren(!s.name ? knowTree(cur.entries) : files.length ? knowTree(files, true) : h('p', { class: 'hint' }, 'Keine Datei passt.'));
    return;
  }
  const run = { cancelled: false };
  knowRun = run;
  $('know-run').disabled = true;
  $('know-cancel').hidden = false;
  const hits = h('ul', { class: 'search-hits', id: 'know-hits' });
  box.replaceChildren(hits);
  const n = { total: 0, files: 0, shown: 0, done: 0, skipped: 0, todo: 0 };
  const report = () => {
    const left = n.skipped ? `, ${num(n.skipped)} Dateien über ${size(SEARCH_MAX_BYTES)} ausgelassen` : '';
    status.textContent = `${num(n.done)} von ${num(n.todo)} Dateien durchsucht: ${num(n.total)} Treffer in ${num(n.files)} Dateien${left}`;
  };
  try {
    const readable = new Set(list((await door('knowledge', { op: 'readable', paths: files.map((e) => e.path) })).paths));
    const todo = files.filter((e) => readable.has(e.path));
    const byPath = new Map(todo.map((e) => [e.path, e]));
    n.todo = todo.length;
    report();
    for (let i = 0; i < todo.length; i += KNOW_BATCH) {
      // the view left, or another area or search started: what is still to read is not wanted
      if (run.cancelled || !hits.isConnected) break;
      const params = [];
      const blobs = [];
      for (const e of todo.slice(i, i + KNOW_BATCH)) {
        try {
          const file = await e.handle.getFile();
          if (file.size > SEARCH_MAX_BYTES) {
            n.skipped++;
            continue;
          }
          params.push({ id: e.path, path: e.path, text: blobs.push(new Uint8Array(await file.arrayBuffer())) });
        } catch {
          // a file that went away is not searched
        }
      }
      if (params.length) {
        const r = await door('knowledge', { op: 'grep', pattern: s.text, files: params, ...how }, blobs);
        n.total += r.total;
        n.files += r.files;
        // which match of its file a hit is: the preview marks that one
        const seen = new Map();
        for (const x of list(r.hits)) {
          const nth = seen.get(x.path) ?? 0;
          seen.set(x.path, nth + 1);
          if (n.shown >= SEARCH_MAX_SHOWN) break;
          n.shown++;
          const e = byPath.get(x.path);
          const button = h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => knowPreview(e, button, { pattern: s.text, mode: s.mode, nth }) }, `${x.path}:${x.line}`);
          hits.append(h('li', {}, button, ' ', h('span', { class: 'search-line', translate: 'no' }, x.text)));
        }
      }
      n.done = Math.min(todo.length, i + KNOW_BATCH);
      report();
    }
  } catch (e) {
    status.textContent = 'Suche abgebrochen: ' + errText(e);
  } finally {
    // the buttons are this run's only while no newer one took over
    if (knowRun === run) {
      knowRun = null;
      if ($('know-run')) $('know-run').disabled = false;
      if ($('know-cancel')) $('know-cancel').hidden = true;
    }
  }
  if (run.cancelled) status.textContent += ' (abgebrochen)';
  else if (!n.total && hits.isConnected) box.replaceChildren(h('p', { class: 'hint' }, 'Kein Treffer.'));
  else if (n.total > n.shown && hits.isConnected) hits.append(h('li', { class: 'hint small' }, `… und ${num(n.total - n.shown)} weitere Treffer`));
}

/** A file of the knowledge in the preview: Markdown drawn, text, a picture, a PDF to open; `mark` a hit to show. */
async function knowPreview(e, button = null, mark = null) {
  const pane = $('asset-preview');
  if (!pane || !e) return;
  const seq = ++previewSeq;
  dropPreview();
  for (const b of document.querySelectorAll('#knowledge .link[aria-current]')) b.removeAttribute('aria-current');
  button?.setAttribute('aria-current', 'true');
  let file;
  try {
    file = await e.handle.getFile();
  } catch (err) {
    if (seq === previewSeq) pane.replaceChildren(h('p', { class: 'hint' }, nt(e.path), `: nicht lesbar (${errText(err)})`));
    return;
  }
  if (seq !== previewSeq) return;
  const { kind, mime } = fileKind(e.name);
  const actions = h('div', { class: 'asset-actions' });
  const copyable = /\.(md|txt)$/i.test(e.name);
  if (copyable) actions.append(copyControls('know-copy', (format) => copyKnowledge(e, format)));
  if (kind === 'pdf') {
    actions.append(
      h(
        'button',
        {
          type: 'button',
          id: 'as-tab',
          onclick: () => {
            const url = URL.createObjectURL(new Blob([file], { type: mime }));
            window.open(url, '_blank', 'noopener');
            setTimeout(() => URL.revokeObjectURL(url), 300_000);
          },
        },
        'In neuem Tab öffnen',
      ),
    );
  }
  actions.append(h('button', { type: 'button', id: 'as-copy', onclick: () => saveCopy(file, e.name) }, 'Kopie speichern (zum Öffnen mit der System-App)'));
  const out = [h('h2', { translate: 'no' }, e.path), h('p', { class: 'hint' }, size(file.size)), actions];
  if (copyable) {
    out.push(
      h(
        'p',
        { class: 'hint small' },
        'Kopiert im gewählten Format; ',
        nt('<<customer>>'),
        st.folder ? [' wird zum Kontakt von Fall ', nt(st.folder.caseName), '.'] : ' bleibt stehen, solange kein Fall offen ist.',
      ),
    );
  }
  const area = knowRead?.areas.find((a) => e.path === a.dir || e.path.startsWith(`${a.dir}/`));
  if (kind === 'image') {
    if (file.size > MAX_IMAGE_BYTES) out.push(h('p', { class: 'hint' }, `Größer als ${size(MAX_IMAGE_BYTES)}: nur als Kopie.`));
    else {
      previewUrl = URL.createObjectURL(new Blob([file], { type: mime }));
      out.push(h('img', { class: 'asset-image', src: previewUrl, alt: e.name, draggable: 'false' }));
    }
  } else if (kind === 'text' && /\.(md|markdown)$/i.test(e.name) && file.size <= MAX_PREVIEW_TEXT) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    const view = await busy(() => door('doc_view', { name: e.name, blob: 1 }, [bytes]), () => {});
    if (seq !== previewSeq) return;
    const target = h('div', { class: 'doc-body', id: 'doc-body' });
    const draw = (rendered) => {
      for (const u of previewUrls) URL.revokeObjectURL(u);
      previewUrls = [];
      // the pictures of a document: files of the same area, by their path from it
      if (rendered && view) target.replaceChildren(...docNodes(view, { entry: e, entries: area?.entries ?? [] }));
      else target.replaceChildren(h('pre', { class: 'asset-text', translate: 'no' }, text));
      if (target.isConnected) showPaneLinks(pane, e.path);
    };
    if (view) out.push(mdSwitch('md-rendered', draw));
    out.push(target);
    draw(Boolean(view) && st.settings.mdRendered);
  } else if (kind === 'text') {
    const text = await file.slice(0, MAX_PREVIEW_TEXT).text();
    if (seq !== previewSeq) return;
    out.push(h('pre', { class: 'asset-text', translate: 'no' }, text));
    if (file.size > MAX_PREVIEW_TEXT) out.push(h('p', { class: 'hint' }, `Die ersten ${size(MAX_PREVIEW_TEXT)} von ${size(file.size)}.`));
  } else if (kind === 'pdf') {
    out.push(h('p', { class: 'hint' }, 'PDF: im neuen Tab (Viewer von Chrome) oder als Kopie.'));
  } else {
    out.push(h('p', { class: 'hint' }, 'Keine Vorschau für diese Art: Kopie speichern.'));
  }
  pane.replaceChildren(...out);
  showPaneLinks(pane, e.path);
  if (mark && mark.mode !== 're') markInPreview(mark.pattern, mark.mode === 'exact', mark.nth);
}

/**
 * Copy a template or a wording in `format` (`copyText`): the core cleans it as `:Case clipboard` does and puts the
 * contact of the case open (its `.case.json`, read now) in place of `<<customer>>`.
 */
async function copyKnowledge(e, format) {
  try {
    const blobs = [new Uint8Array(await (await e.handle.getFile()).arrayBuffer())];
    const f = st.folder;
    const side = f ? await childFile(f.handle, '.case.json').catch(() => null) : null;
    const meta = side ? blobs.push(new Uint8Array(await (await side.getFile()).arrayBuffer())) : null;
    const r = await door('knowledge', { op: 'copy', path: e.path, text: 1, meta }, blobs);
    const how = await copyText(r.text, format);
    if (r.left) say(`${e.name}: kopiert ${how}, <<customer>> steht noch drin (${f ? 'kein Kontakt in .case.json' : 'kein Fall offen'})`);
    else if (r.filled) say(`${e.name}: kopiert ${how}, mit dem Kontakt von Fall ${f.caseName}`);
    else say(`${e.name}: kopiert ${how}`);
  } catch (err) {
    say(`${e.name}: nicht kopiert (${errText(err)})`);
  }
}

// ── the numbers of the monthly goal ──────────────────────────────────────────────────────────────────────────────
//
// How many cases a day and a month, the three ways the goal counts them (`casedesk.goal`), the time worked, and a month
// against the band of the goal. The core counts (door `goal`); the page gives it the cases it read (with `created`),
// the worklog files of casedesk.nvim it is allowed to read, and the UTC offset of each day from this browser's clock.
// The worklog stays in this page's memory; only the folder's handle is kept (IndexedDB) and the band, the way of
// counting and the kind of range (localStorage, settings of the view).

async function loadWorklogHandle() {
  try {
    const handle = (await st.kv.get(WORKLOG_KEY))?.handle;
    if (handle && handle.kind === 'directory' && typeof handle.values === 'function') {
      st.worklog = { handle, name: displayName(handle.name), permission: await permissionOf(handle, 'read') };
    }
  } catch {
    // no worklog kept
  }
}

async function chooseWorklog() {
  const r = await pickFolder(window, { id: 'casedesk-web-worklog', mode: 'read' });
  if (r.kind === 'cancelled') return;
  if (r.kind !== 'picked') return say(`Worklog-Ordner nicht gewählt: ${r.message}`);
  st.worklog = { handle: r.handle, name: displayName(r.handle.name), permission: 'granted' };
  await busy(() => st.kv.put(WORKLOG_KEY, { handle: r.handle }));
  say(`Worklog-Ordner ${st.worklog.name} gewählt`);
  await refreshGoalMonth();
  refreshCaseViews();
}

async function forgetWorklog() {
  st.worklog = null;
  await busy(() => st.kv.put(WORKLOG_KEY, null));
  await refreshGoalMonth();
  refreshCaseViews();
  say('Der Worklog-Ordner ist vergessen.');
}

/**
 * The bytes of the worklog files (`JJJJ-MM_<rechner>.jsonl`), read again each time (casedesk.nvim writes on). Empty
 * without a folder, or while the browser asks for the permission again and no click allowed the question.
 */
async function worklogBlobs({ ask = false } = {}) {
  const w = st.worklog;
  if (!w) return [];
  if (w.permission !== 'granted') {
    w.permission = ask ? await grantAccess(w.handle, 'read') : await permissionOf(w.handle, 'read');
    if (w.permission !== 'granted') return [];
  }
  const out = [];
  let total = 0;
  for await (const entry of w.handle.values()) {
    if (entry.kind !== 'file' || !/^\d{4}-\d{2}_.+\.jsonl$/.test(entry.name)) continue;
    const file = await entry.getFile();
    total += file.size;
    if (total > MAX_WORKLOG_BYTES) throw new Error(`das Worklog ist größer als ${size(MAX_WORKLOG_BYTES)}`);
    out.push(new Uint8Array(await file.arrayBuffer()));
  }
  return out;
}

/** The cases the page read, as the door's `goal` takes them. */
function goalCases() {
  const out = [];
  for (const a of list(st.cases?.areas)) for (const g of list(a.groups)) for (const c of list(g.cases)) out.push({ area: c.area, short: c.short, state: c.state, created: c.created ?? null });
  return out;
}

/** The door's `goal` over `since..until`; null without the cases of the work repo. */
async function goalSeries(since, until, opts = {}) {
  if (!st.cases) return null;
  const blobs = await worklogBlobs(opts);
  const s = st.settings;
  return door(
    'goal',
    {
      since,
      until,
      today: isoDay(new Date()),
      offset: -new Date().getTimezoneOffset(),
      offsets: dayOffsets(since, until),
      cases: goalCases(),
      worklogs: blobs.map((_, i) => i + 1),
      target: [s.goalLow, s.goalHigh],
      holidays: 'AT',
    },
    blobs,
  );
}

/** This month's numbers for the start page (after the cases were read, or the worklog changed). */
async function refreshGoalMonth() {
  st.goalMonth = null;
  if (!st.cases) return;
  const r = rangeOf('month', isoDay(new Date()));
  try {
    st.goalMonth = await goalSeries(r.since, r.until);
  } catch (e) {
    console.warn(e);
  }
}

const PACE_WORDS = { ahead: 'über dem Band', on: 'im Band', behind: 'unter dem Band' };

/** `18 von 25–30`, the place against the pace, the working days left: one line of a month. */
function paceText(p) {
  if (!p || p.count === null || p.count === undefined) return p?.unavailable ? `nicht zu zählen: ${p.unavailable}` : '–';
  const band = p.target === p.high ? `${p.target}` : `${p.target}–${p.high}`;
  const delta = p.state === 'on' ? '' : ` (${p.delta > 0 ? '+' : ''}${p.delta} zur Untergrenze)`;
  return `${num(p.count)} von ${band}, ${PACE_WORDS[p.state] ?? p.state} nach Plan${delta}`;
}

/** The start page's tile: this month against the band, and the way to the numbers. */
function goalTile() {
  const g = st.goalMonth;
  if (!g) return null;
  const metric = st.settings.goalMetric;
  const m = list(g.months)[0];
  const p = m?.pace?.[metric];
  const left = p ? p.workdays - p.done : null;
  return h(
    'section',
    { class: 'goal-tile', id: 'goal-tile', 'aria-labelledby': 'goal-tile-heading' },
    h('h3', { id: 'goal-tile-heading' }, 'Dieser Monat'),
    h('p', { class: `goal-line pace-${p?.state ?? 'none'}` }, `${GOAL_METRICS.find(([k]) => k === metric)?.[1] ?? metric}: ${paceText(p)}`),
    left !== null ? h('p', { class: 'hint small' }, `Noch ${num(left)} Arbeitstage in diesem Monat (Feiertage Österreich).`) : null,
    st.worklog ? null : h('p', { class: 'hint small' }, 'Geschlossen, bearbeitet und die Arbeitszeit brauchen den Worklog-Ordner von casedesk.nvim (Einstellungen → Worklog-Ordner wählen …).'),
    h('button', { type: 'button', id: 'to-numbers', onclick: () => showNumbers({}) }, 'Zahlen ansehen'),
  );
}

/** The range shown: kind, anchor and -- for a free range -- its last day. */
let numbersRange = null;

/**
 * The view of the numbers: a range of days, the cases of each day and the time worked as two charts (one measure each,
 * never two axes), the months against the band, and a table of the days with the cases behind each.
 */
async function showNumbers({ kind, anchor, until } = {}) {
  closeLog(true);
  dropPreview();
  st.stream = null;
  const today = isoDay(new Date());
  kind = RANGE_KINDS.includes(kind) ? kind : (numbersRange?.kind ?? st.settings.goalKind);
  anchor = dayDate(anchor) ? anchor : (numbersRange?.anchor ?? today);
  let range = rangeOf(kind, anchor, until ?? numbersRange?.until);
  if (!range) {
    kind = 'month';
    range = rangeOf(kind, anchor);
  }
  numbersRange = { kind, anchor, until: kind === 'free' ? range.until : undefined };
  navCommit('numbers', { kind, anchor, ...(kind === 'free' ? { until: range.until } : {}) });
  renderWhere();
  const view = h('div', { class: 'numbers', id: 'numbers' }, h('h1', {}, 'Zahlen'));
  $('log').replaceChildren(view);
  renderSidebar();
  renderStatus();
  if (!st.cases) {
    view.append(
      h('p', { class: 'hint' }, 'Die Zahlen brauchen die Fälle des Arbeits-Repos.'),
      st.work ? h('button', { type: 'button', class: 'primary', onclick: () => loadCases().then(() => showNumbers(numbersRange)) }, 'Fälle laden') : h('button', { type: 'button', class: 'primary', onclick: () => chooseWork().then(() => showNumbers(numbersRange)) }, 'Arbeits-Repo wählen …'),
    );
    return;
  }
  view.append(numbersControls(kind, range));
  const out = h('div', { class: 'numbers-body', 'aria-live': 'polite' }, h('p', { class: 'hint' }, 'Wird gezählt …'));
  view.append(out);
  let g;
  try {
    g = await goalSeries(range.since, range.until, { ask: true });
  } catch (e) {
    out.replaceChildren(h('p', { class: 'hint' }, `Nicht gezählt: ${errText(e)}`));
    return;
  }
  if (!$('numbers')?.contains(out)) return;
  out.replaceChildren(...numbersBody(g));
}

/** The range, the way of counting and the band: one row above the charts. */
function numbersControls(kind, range) {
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
    showNumbers({ kind: kindSel.value, anchor: numbersRange.anchor, until: range.until });
  } }, kinds.map(([k, label]) => h('option', { value: k, selected: k === kind ? true : undefined }, label)));
  const move = (dir) => {
    if (kind !== 'free') return showNumbers({ kind, anchor: shiftAnchor(kind, numbersRange.anchor, dir) });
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
        showNumbers(numbersRange);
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
      refreshGoalMonth().then(() => showNumbers(numbersRange));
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

// ── the work time ────────────────────────────────────────────────────────────────────────────────────────────────
//
// The worklog of casedesk.nvim as calendar entries of a day or a range: the core cuts them (door `time_blocks`,
// `casedesk.worklog.blocks`, merged or exact, time away, pauses and notes on request), the page shows them on a line of
// the day and in a table, and hands the ones chosen to tasks-web (`time_import` into the area `Zeit` of the vault
// tasks-web has open; tasks-web asks and writes). The worklog and the entries stay in this page's memory.

const TIME_WORDS = { work: 'Arbeitszeit', break: 'Pause', away: 'weg', absence: 'Abwesenheit', travel: 'Reise', note: 'Notiz' };
const CERTAINTY_WORDS = { measured: 'gemessen', likely: 'wahrscheinlich', manual: 'nachgetragen' };
/** The area of the vault the entries go to (plan ALL/arbeitszeit-aus-casedesk-in-den-tasks-kalender-zeitbloecke). */
const TIME_AREA = 'Zeit';
/** The range on show, and how the day is cut (not kept: notes are off again with every visit of the page). */
let timeRange = null;
const timeOpts = { mode: 'merged', away: false, breaks: false, notes: false };
/** What the view shows: the range, the door's answer, the indices of the entries chosen. */
let timeShown = null;

/** A case of the work repo the page read, by its area and number; null when it is not among them. */
function knownCase(area, short) {
  for (const a of list(st.cases?.areas)) for (const g of list(a.groups)) for (const c of list(g.cases)) if (c.area === area && String(c.short) === String(short)) return c;
  return null;
}

async function showTime({ kind, anchor, until } = {}) {
  closeLog(true);
  dropPreview();
  st.stream = null;
  const today = isoDay(new Date());
  kind = TIME_KINDS.includes(kind) ? kind : (timeRange?.kind ?? 'day');
  anchor = dayDate(anchor) ? anchor : (timeRange?.anchor ?? today);
  let range = timeRangeOf(kind, anchor, until ?? timeRange?.until);
  if (!range) {
    kind = 'day';
    range = timeRangeOf(kind, anchor);
  }
  timeRange = { kind, anchor, until: kind === 'free' ? range.until : undefined };
  navCommit('time', { kind, anchor, ...(kind === 'free' ? { until: range.until } : {}) });
  renderWhere();
  const view = h('div', { class: 'numbers worktime', id: 'worktime' }, h('h1', {}, 'Arbeitszeit'));
  $('log').replaceChildren(view);
  renderSidebar();
  renderStatus();
  if (!st.worklog) {
    view.append(
      h('p', { class: 'hint' }, 'Die Arbeitszeit kommt aus dem Worklog von casedesk.nvim: einmal seinen Ordner wählen (', nt('worklog.dir'), ', sonst ', nt('stdpath("state")/casedesk/worklog'), ', mit gesetztem ', nt('XDG_STATE_HOME'), ' unter Windows ', nt('%USERPROFILE%\\.local\\state\\nvim-data\\casedesk\\worklog'), '; ohne ', nt('XDG_STATE_HOME'), ' liegt er unter AppData, und Chrome lässt ihn dort nicht wählen: dann ', nt('worklog.dir'), ' umstellen. Den genauen Ordner nennt ', nt(':checkhealth casedesk'), ', ein altes Log zieht ', nt(':Cases worklog migrate'), ' um).'),
      h('button', { type: 'button', class: 'primary', id: 'time-pick', onclick: () => chooseWorklog().then(() => showTime(timeRange)) }, 'Worklog-Ordner wählen …'),
    );
    return;
  }
  view.append(timeControls(kind, range));
  const filter = h('input', {
    id: 'time-filter',
    type: 'search',
    value: timeShown?.filter ?? '',
    size: '30',
    autocomplete: 'off',
    autocorrect: 'off',
    autocapitalize: 'none',
    spellcheck: 'false',
    translate: 'no',
    oninput: (ev) => {
      if (!timeShown) return;
      timeShown.filter = ev.target.value;
      $('time-body')?.replaceChildren(...timeBody());
    },
  });
  view.append(h('search', { class: 'time-filter' }, h('label', { for: 'time-filter' }, 'Einträge filtern (Fall, Titel, Notiz, Art) '), filter));
  const out = h('div', { class: 'time-body', id: 'time-body', 'aria-live': 'polite' }, h('p', { class: 'hint' }, 'Wird gelesen …'));
  view.append(out);
  let r;
  try {
    const blobs = await worklogBlobs({ ask: true });
    if (st.worklog?.permission !== 'granted') {
      out.replaceChildren(
        h('p', { class: 'hint' }, 'Chrome fragt wieder nach dem Zugriff auf den Worklog-Ordner.'),
        h('button', { type: 'button', class: 'primary', id: 'time-allow', onclick: () => showTime(timeRange) }, 'Zugriff erlauben'),
      );
      return;
    }
    r = await door(
      'time_blocks',
      {
        since: range.since,
        until: range.until,
        offset: -new Date().getTimezoneOffset(),
        offsets: dayOffsets(range.since, range.until),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
        ...timeOpts,
        worklogs: blobs.map((_, i) => i + 1),
      },
      blobs,
    );
  } catch (e) {
    out.replaceChildren(h('p', { class: 'hint' }, `Nicht gelesen: ${errText(e)}`));
    return;
  }
  if (!$('worktime')?.contains(out)) return;
  // changed and removed entries live in this page only, until the next reading; the worklog stays as it is
  timeShown = { range, result: r, chosen: new Set(list(r.doc.entries).map((_, i) => i)), filter: filter.value, removed: new Set(), edited: new Set() };
  out.replaceChildren(...timeBody());
}

/** The indices of the entries shown: not removed here, matching the filter. */
function timeVisible() {
  const { result: r, removed, filter } = timeShown;
  return list(r.doc.entries)
    .map((e, i) => [e, i])
    .filter(([e, i]) => !removed.has(i) && timeMatches(e, r.cases?.[i] ?? null, filter, TIME_WORDS))
    .map(([, i]) => i);
}

/** The entries shown and ticked, in their order. */
const timeChosen = () => timeVisible().filter((i) => timeShown.chosen.has(i));

/** The range, the cut of the day and what comes with it: one row above the entries. */
function timeControls(kind, range) {
  const kinds = [
    ['day', 'Tag'],
    ['week', 'Woche'],
    ['free', 'Frei'],
  ];
  const kindSel = h('select', { id: 'time-kind', onchange: () => showTime({ kind: kindSel.value, anchor: timeRange.anchor, until: range.until }) }, kinds.map(([k, label]) => h('option', { value: k, selected: k === kind ? true : undefined }, label)));
  const move = (dir) => {
    if (kind === 'week') return showTime({ kind, anchor: shiftAnchor(kind, timeRange.anchor, dir) });
    // a day, or a free range, moves by its own length (it keeps its days)
    const r = shiftFree(range.since, range.until, dir);
    showTime({ kind, anchor: r.since, until: kind === 'free' ? r.until : undefined });
  };
  const free =
    kind === 'free'
      ? (() => {
          const from = h('input', { type: 'date', id: 'time-since', value: range.since, 'aria-label': 'Von' });
          const to = h('input', { type: 'date', id: 'time-until', value: range.until, 'aria-label': 'Bis' });
          const apply = () => {
            if (!timeRangeOf('free', from.value, to.value)) return say(`Ein freier Zeitraum geht von einem Tag bis zu einem späteren, höchstens ${num(MAX_TIME_DAYS)} Tage.`);
            showTime({ kind: 'free', anchor: from.value, until: to.value });
          };
          from.addEventListener('change', apply);
          to.addEventListener('change', apply);
          return [from, h('span', { 'aria-hidden': 'true' }, '–'), to];
        })()
      : null;
  const mode = h(
    'fieldset',
    { class: 'nr-metric' },
    h('legend', {}, 'Feinheit'),
    [
      ['merged', 'zusammengefasst'],
      ['exact', 'genau'],
    ].map(([k, label]) =>
      h('label', {}, h('input', { type: 'radio', name: 'time-mode', value: k, checked: k === timeOpts.mode ? true : undefined, onchange: () => {
        timeOpts.mode = k;
        showTime(timeRange);
      } }), ` ${label}`),
    ),
  );
  const flag = (key, label, id) =>
    h('label', {}, h('input', { type: 'checkbox', id, checked: timeOpts[key] ? true : undefined, onchange: (ev) => {
      timeOpts[key] = ev.target.checked;
      showTime(timeRange);
    } }), ` ${label}`);
  const extra = h('fieldset', { class: 'nr-metric' }, h('legend', {}, 'Dazu'), flag('away', 'Weg-Zeiten', 'time-away'), flag('breaks', 'Pausen', 'time-breaks'), flag('notes', 'Notizen', 'time-notes'));
  return h(
    'div',
    { class: 'nr-controls' },
    h('label', { for: 'time-kind' }, 'Zeitraum '),
    kindSel,
    h('button', { type: 'button', id: 'time-prev', onclick: () => move(-1) }, '‹ Zurück'),
    h('span', { class: 'nr-range', id: 'time-range' }, range.since === range.until ? formatDay(range.since) : `${formatDay(range.since)} – ${formatDay(range.until)}`),
    h('button', { type: 'button', id: 'time-next', onclick: () => move(1) }, 'Vor ›'),
    free,
    mode,
    extra,
    timeOpts.notes ? h('p', { class: 'hint small', id: 'time-notes-hint' }, 'Notizen sind von Hand geschrieben und können alles enthalten: sie gehen nur mit, solange der Haken gesetzt ist.') : null,
  );
}

/** The entries of the range: the sums, then per day its line and its table; the way to tasks-web below. */
function timeBody() {
  const { range, result: r, chosen } = timeShown;
  const entries = list(r.doc.entries);
  const out = [];
  const minutes = r.minutes ?? {};
  const sums = Object.keys(TIME_WORDS)
    .filter((k) => minutes[k])
    .map((k) => `${TIME_WORDS[k]} ${hoursText(minutes[k])}`);
  out.push(h('p', { class: 'nr-summary', id: 'time-sum' }, sums.length ? `Summe: ${sums.join(' · ')}` : 'Keine Einträge in diesem Zeitraum.'));
  if (typeof r.worklog_since === 'string' && r.worklog_since > range.since) out.push(h('p', { class: 'hint small' }, `Das Worklog beginnt am ${formatDay(r.worklog_since)}: davor ist nichts bekannt.`));
  else if (r.worklog_since === null) out.push(h('p', { class: 'hint small' }, 'Im Worklog-Ordner liegt kein Worklog (Dateien JJJJ-MM_<rechner>.jsonl).'));
  const visible = timeVisible();
  const shown = new Set(visible);
  const { removed, edited, filter } = timeShown;
  if (edited.size || removed.size) {
    out.push(
      h(
        'p',
        { class: 'hint small', id: 'time-changed' },
        `Hier ${[edited.size ? `${num(edited.size)} geändert` : '', removed.size ? `${num(removed.size)} entfernt` : ''].filter(Boolean).join(', ')}: nur in dieser Seite, das Worklog bleibt, wie es ist; die Summe oben ist die des Worklogs, die eines Tages zählt die Änderungen. `,
        removed.size
          ? h('button', { type: 'button', class: 'link', id: 'time-restore', onclick: () => {
            removed.clear();
            $('time-body').replaceChildren(...timeBody());
          } }, 'Entfernte zurückholen')
          : null,
      ),
    );
  }
  if (entries.length && !visible.length) out.push(h('p', { class: 'hint', id: 'time-none-shown' }, filter.trim() ? 'Kein Eintrag passt zum Filter.' : 'Alle Einträge sind entfernt.'));
  for (const day of list(r.doc.days)) {
    const rows = entries.map((e, i) => [e, i]).filter(([e, i]) => e.date === day && shown.has(i));
    if (!rows.length) continue;
    const dayWork = workMinutes(rows.map(([e]) => e));
    const line = h(
      'div',
      { class: 'time-line', 'aria-hidden': 'true' },
      rows.map(([e]) => {
        const a = e.all_day ? 0 : (clockMinutes(e.start) ?? 0);
        const b = e.all_day ? 1440 : (clockMinutes(e.end) ?? a);
        const span = h('span', { class: `time-block type-${e.type}`, title: `${e.start}–${e.end} ${e.title || TIME_WORDS[e.type] || e.type}` });
        span.style.insetInlineStart = `${(a / 1440) * 100}%`;
        span.style.inlineSize = `${Math.max(0.3, ((b - a) / 1440) * 100)}%`;
        return span;
      }),
      [6, 12, 18].map((hour) => {
        const tick = h('span', { class: 'time-tick' }, `${hour}`);
        tick.style.insetInlineStart = `${(hour / 24) * 100}%`;
        return tick;
      }),
    );
    const caption = h('caption', {}, `${formatDay(day)} · Arbeitszeit ${hoursText(dayWork)}`);
    const table = h(
      'table',
      { class: 'time-table' },
      caption,
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Übernehmen')), h('th', { scope: 'col' }, 'Zeit'), h('th', { scope: 'col' }, 'Art'), h('th', { scope: 'col' }, 'Fall'), h('th', { scope: 'col' }, 'Sicherheit'), h('th', { scope: 'col' }, 'Notiz'), h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Aktionen')))),
      h('tbody', {}, rows.map(([e, i]) => timeRow(e, i, r.cases?.[i] ?? null, chosen))),
    );
    out.push(h('section', { class: 'time-day', 'aria-label': formatDay(day) }, h('h2', {}, `${formatDay(day)}`), line, h('div', { class: 'table-wrap', role: 'region', tabindex: '0', 'aria-label': `Einträge ${formatDay(day)}` }, table)));
  }
  if (visible.length) {
    const send = h('button', { type: 'button', class: 'primary', id: 'time-send', onclick: () => sendTime() }, sendLabel());
    // Alle / Keine: the entries shown; one hidden by the filter keeps its tick
    const all = (on) => () => {
      for (const i of visible) on ? chosen.add(i) : chosen.delete(i);
      $('time-body').replaceChildren(...timeBody());
    };
    out.push(
      h(
        'div',
        { class: 'buttons time-send' },
        h('button', { type: 'button', id: 'time-all', onclick: all(true) }, 'Alle'),
        h('button', { type: 'button', id: 'time-none', onclick: all(false) }, 'Keine'),
        send,
        h('button', { type: 'button', id: 'time-csv', onclick: () => exportTime('csv') }, 'Als CSV'),
        h('button', { type: 'button', id: 'time-md', onclick: () => exportTime('md') }, 'Als Markdown'),
      ),
      h('p', { class: 'hint small' }, `Übernommen und exportiert wird, was angezeigt und angehakt ist, mit den Änderungen von hier. Übernommen wird in den Bereich ${TIME_AREA} des Vaults, den tasks-web offen hat; tasks-web zeigt die Änderung und fragt. Ein zweiter Import derselben Tage ersetzt die Einträge von hier, von Hand Geändertes bleibt. Exportiert wird als Datei in den Download-Ordner (CSV mit ; für Excel, Markdown als Tabelle).`),
    );
  }
  return out;
}

/** The label of the button to tasks: how many entries it hands over. */
const sendLabel = () => `In den Kalender von tasks übernehmen (${num(timeChosen().length)})`;

/** The title of the range shown, `Arbeitszeit 3.12.2026` or `Arbeitszeit 1.12.2026 – 7.12.2026`. */
function timeTitle(range) {
  return `Arbeitszeit ${range.since === range.until ? formatDay(range.since) : `${formatDay(range.since)} – ${formatDay(range.until)}`}`;
}

/** The entries shown and ticked as a file in the download folder: CSV (`csv`) or a Markdown table (`md`). */
function exportTime(kind) {
  const t = timeShown;
  const picked = t ? timeChosen() : [];
  if (!picked.length) return say('Kein Eintrag angehakt.');
  const rows = timeExportRows(list(t.result.doc.entries), t.result.cases ?? [], picked, TIME_WORDS, CERTAINTY_WORDS);
  const stem = t.range.since === t.range.until ? `arbeitszeit_${t.range.since}` : `arbeitszeit_${t.range.since}_${t.range.until}`;
  const file =
    kind === 'csv'
      ? new File([timeCsv(rows)], `${stem}.csv`, { type: 'text/csv;charset=utf-8' })
      : new File([timeMarkdown(rows, timeTitle(t.range))], `${stem}.md`, { type: 'text/markdown;charset=utf-8' });
  saveCopy(file, file.name);
}

/** Change an entry in this page: its start and end (not one for the whole day) and its note. */
function editTimeEntry(i) {
  const t = timeShown;
  const e = list(t.result.doc.entries)[i];
  if (!e) return;
  // the label holds its field (fieldError puts the message after the label), the text above it
  const field = (id, label, input) => h('label', { class: 'field', for: id }, label, input);
  const start = h('input', { id: 'time-edit-start', type: 'time', step: '60', value: e.start, required: true });
  // a time field knows no 24:00: the end of the day shows as 23:59 and stays 24:00 when it is not changed
  const endShown = e.end === '24:00' ? '23:59' : e.end;
  const endOf = (v) => (v === endShown ? e.end : v);
  const end = h('input', { id: 'time-edit-end', type: 'time', step: '60', value: endShown, required: true });
  const note = h('input', { id: 'time-edit-note', type: 'text', size: '50', value: e.note ?? '', autocomplete: 'off' });
  const timed = !e.all_day;
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Übernehmen');
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      class: 'settings-form time-edit',
      onsubmit: (ev) => {
        ev.preventDefault();
        for (const x of [start, end]) clearFieldError(x);
        const next = { ...e, note: note.value.trim() || undefined };
        if (timed) {
          const a = clockMinutes(start.value);
          const b = clockMinutes(endOf(end.value));
          const problems = [];
          if (a === null) problems.push([start, 'Eine Uhrzeit eintragen, etwa 09:00.']);
          if (b === null) problems.push([end, 'Eine Uhrzeit eintragen, etwa 10:30.']);
          else if (a !== null && b <= a) problems.push([end, 'Das Ende liegt nach dem Beginn.']);
          if (problems.length) return fieldErrors(problems);
          next.start = start.value;
          next.end = endOf(end.value);
        }
        if (next.note === undefined) delete next.note;
        const same = next.start === e.start && next.end === e.end && (next.note ?? '') === (e.note ?? '');
        dialogDirty = null;
        $('dialog').close();
        if (same) return;
        // a time set by hand is no longer measured
        if (next.start !== e.start || next.end !== e.end) next.certainty = 'manual';
        t.result.doc.entries[i] = next;
        t.edited.add(i);
        $('time-body')?.replaceChildren(...timeBody());
        say(`Eintrag ${formatDay(e.date)} geändert (nur hier)`);
      },
    },
    h('p', { class: 'hint' }, 'Die Änderung gilt in dieser Seite, für die Übernahme nach tasks und den Export; das Worklog von casedesk.nvim bleibt, wie es ist.'),
    timed ? [field('time-edit-start', 'Von', start), field('time-edit-end', 'Bis', end)] : h('p', { class: 'hint small' }, 'Ein Eintrag für den ganzen Tag: nur die Notiz lässt sich ändern.'),
    field('time-edit-note', 'Notiz', note),
    h('div', { class: 'buttons' }, submit, h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog(`Eintrag ${formatDay(e.date)} ändern`, form, () => start.value !== e.start || endOf(end.value) !== e.end || note.value.trim() !== (e.note ?? ''));
  (timed ? start : note).focus();
}

/** Take an entry out of this page's list (the worklog keeps it). */
function removeTimeEntry(i) {
  timeShown.removed.add(i);
  timeShown.chosen.delete(i);
  $('time-body')?.replaceChildren(...timeBody());
  say('Eintrag entfernt (nur hier)');
}

/** One entry: its box, its time, kind, case (a click opens it), certainty and note. */
function timeRow(e, i, caseRef, chosen) {
  const box = h('input', { type: 'checkbox', checked: chosen.has(i) ? true : undefined, 'aria-label': `${e.start}–${e.end} ${e.title || TIME_WORDS[e.type] || e.type} übernehmen`, onchange: (ev) => {
    if (ev.target.checked) chosen.add(i);
    else chosen.delete(i);
    const send = $('time-send');
    if (send) send.textContent = sendLabel();
  } });
  const label = `${formatDay(e.date)} ${e.all_day ? 'ganztägig' : `${e.start}–${e.end}`}`;
  let caseCell = '';
  if (typeof caseRef === 'string') {
    const [area, short] = caseRef.split('/');
    const c = knownCase(area, short);
    caseCell = c
      ? h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => openCase(c) }, e.title || caseRef)
      : h('span', { translate: 'no', title: st.cases ? 'Der Fall ist nicht unter den Fällen des Arbeits-Repos.' : 'Zum Öffnen erst die Fälle des Arbeits-Repos laden (Startseite).' }, e.title || caseRef);
  }
  return h(
    'tr',
    { class: `type-${e.type}` },
    h('td', {}, box),
    h('td', { class: 'num' }, e.all_day ? 'ganztägig' : `${e.start}–${e.end}`),
    h('td', {}, TIME_WORDS[e.type] ?? e.type),
    h('td', {}, caseCell),
    h('td', {}, CERTAINTY_WORDS[e.certainty] ?? '', timeShown.edited.has(i) ? h('span', { class: 'time-edited' }, ' · hier geändert') : null),
    h('td', { class: 'time-note' }, e.note ?? ''),
    h(
      'td',
      { class: 'time-actions' },
      h('button', { type: 'button', class: 'link', 'aria-label': `Eintrag ${label} ändern`, onclick: () => editTimeEntry(i) }, 'Ändern'),
      ' ',
      h('button', { type: 'button', class: 'link', 'aria-label': `Eintrag ${label} entfernen`, onclick: () => removeTimeEntry(i) }, 'Entfernen'),
    ),
  );
}

/** The entries chosen to tasks-web: `time_import` into the area `Zeit`, written after the yes there. */
async function sendTime() {
  const t = timeShown;
  const picked = t ? timeChosen() : [];
  if (!picked.length) return say('Kein Eintrag angehakt.');
  const doc = chosenDoc(t.result.doc, new Set(picked));
  const what = timeTitle(t.range);
  await withTasksWeb(async () => {
    const answer = await sendToTasks({ type: 'ops', op: { op: 'time_import', area: TIME_AREA, doc } }, what);
    // a refusal of tasks-web about the entries (a field it does not take, a vault without the area Zeit): its words as
    // they are, they say what is wrong and how to mend it
    if (!answer.ok && ['invalid_argument', 'unknown_area'].includes(answer.error?.code)) {
      say(`${what}: nicht geschrieben. tasks-web: ${answer.error.message || answer.error.code}`);
    }
  });
}

/** `1.12.2026` of a day. */
function formatDay(day) {
  const d = dayDate(day);
  return d ? d.toLocaleDateString(pageLocale(), { day: 'numeric', month: 'numeric', year: 'numeric' }) : day;
}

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

// ── the Activity Stream ──────────────────────────────────────────────────────────────────────────────────────────
//
// `Research/NN_ActivityStream.md` as tiles, one per entry. Which files are streams, the entries and -- for a stream
// filed anonymized -- its mapping come from the core (door `stream_files`, `stream_view`); the switch *Klartext* only
// picks which of the two the door already handed over is shown. Both files are read when the view opens and stay in
// this page's memory only; the switch starts off every time.

/**
 * The streams of a case's `Research/` folder, each with the handle of its mapping when it has one. A folder that cannot
 * be read has none: the case opens all the same.
 */
async function findStreams(research) {
  try {
    const files = new Map();
    for await (const h of research.values()) if (h.kind === 'file') files.set(h.name, h);
    if (!files.size) return [];
    st.engine ??= await st.engineStart;
    const r = await door('stream_files', { names: [...files.keys()] });
    return list(r.streams).map((s) => ({ name: s.name, handle: files.get(s.name), mapping: s.mapping ? files.get(s.mapping) : null }));
  } catch (e) {
    console.warn(e);
    return [];
  }
}

const fileBytes = async (handle) => new Uint8Array(await (await handle.getFile()).arrayBuffer());

async function showStream(index = 0) {
  const f = st.folder;
  const s = list(f?.streams)[index];
  if (!s) return;
  closeLog(true);
  dropPreview();
  await busy(async () => {
    const blobs = [await fileBytes(s.handle)];
    const params = { stream: 1 };
    let unreadMapping = false;
    if (s.mapping) {
      // a mapping that cannot be read leaves the stream readable, without the switch
      try {
        blobs.push(await fileBytes(s.mapping));
        params.mapping = 2;
      } catch (e) {
        console.warn(e);
        unreadMapping = true;
      }
    }
    const view = await door('stream_view', params, blobs);
    st.stream = { index, view, plain: false, newestFirst: true };
    navCommit('stream', { stream: index });
    renderStream();
    if (unreadMapping) say(`${s.mapping.name} ist nicht lesbar: der Stream steht ohne Klartext-Schalter da.`);
  });
}

/** Segments as nodes: a placeholder as it stands, or -- with the plain text on -- what it stands for, marked. */
function segmentNodes(segs, plain) {
  return list(segs).map((s) => {
    if (typeof s.text === 'string') return s.text;
    if (!plain) return h('span', { class: 'ph', translate: 'no' }, s.placeholder);
    return h('mark', { class: 'plain', title: s.placeholder, translate: 'no' }, list(s.values).join(' / '));
  });
}

/**
 * The summary the ticket writes above a CS stream ("Case summarized by AI"), read into its sections by the core: a
 * block of its own above the entries, marked as written by AI. A section of one line is a paragraph, of several a list.
 */
function aiSummary(summary, plain) {
  const line = (segs) => segmentNodes(segs, plain);
  return h(
    'section',
    { class: 'ai-summary' },
    h('h2', {}, h('span', { class: 'ai-badge', translate: 'no' }, 'AI'), ' Zusammenfassung des Tickets'),
    list(summary.sections).flatMap((sec) => {
      const items = list(sec.items);
      return [
        sec.heading ? h('h3', { translate: 'no' }, sec.heading) : null,
        ...(items.length > 1 ? [h('ul', {}, items.map((it) => h('li', {}, line(it))))] : items.map((it) => h('p', {}, line(it)))),
      ];
    }),
    summary.note ? h('p', { class: 'dim ai-note', translate: 'no' }, summary.note) : null,
  );
}

function renderStream() {
  const s = st.stream;
  const f = st.folder;
  if (!s || !f) return;
  // a switch redraws the view: the focus goes back to the control that had it
  const focused = document.activeElement?.id;
  const v = s.view;
  const stream = f.streams[s.index];
  const tiles = list(v.tiles).map((t) =>
    h(
      'article',
      { class: 'tile', tabindex: '0' },
      t.actor || t.kind || t.time
        ? h(
            'header',
            {},
            t.actor ? h('strong', { class: 'actor' }, segmentNodes(t.actor, s.plain)) : null,
            t.kind ? h('span', { class: 'dim' }, t.kind) : null,
            t.time ? h('span', { class: 'dim', translate: 'no' }, t.time) : null,
          )
        : null,
      h('div', { class: 'tile-body' }, segmentNodes(t.body, s.plain)),
    ),
  );
  if (s.newestFirst === false) tiles.reverse();
  const toggle = (label, id, checked, onchange) =>
    // `switch` where the browser has it, a checkbox with role switch elsewhere (Chrome has none yet)
    h('label', { class: 'switch' }, h('input', { type: 'checkbox', switch: true, role: 'switch', id, checked, onchange: (ev) => onchange(ev.target.checked) }), ' ', label);
  const picker =
    f.streams.length > 1
      ? h(
          'select',
          { id: 'stream-pick', 'aria-label': 'Stream', onchange: (ev) => showStream(Number(ev.target.value)) },
          f.streams.map((x, i) => h('option', { value: String(i), selected: i === s.index }, x.name)),
        )
      : null;
  $('log').replaceChildren(
    h(
      'div',
      { class: 'stream' },
      h('h1', {}, 'Activity Stream ', nt(f.caseName)),
      v.title ? h('p', { class: 'hint', translate: 'no' }, v.title_segments ? segmentNodes(v.title_segments, s.plain) : v.title) : null,
      h(
        'div',
        { class: 'stream-bar' },
        picker,
        h('span', { class: 'dim', translate: 'no' }, stream.name),
        h('span', { class: 'dim' }, `${num(list(v.tiles).length)} Einträge`),
        // the ticket lists the newest entry first: that is the order of the file
        toggle('Älteste zuerst', 'stream-oldest', !s.newestFirst, (on) => {
          s.newestFirst = !on;
          renderStream();
        }),
        v.mapped
          ? toggle('Klartext (Mapping)', 'stream-plain', s.plain, (on) => {
              s.plain = on;
              renderStream();
            })
          : null,
      ),
      v.mapped && s.plain ? h('p', { class: 'plain-warning', role: 'status' }, 'Klartext aus ', nt(stream.mapping?.name ?? ''), ': nur hier ansehen, nicht kopieren oder weitergeben.') : null,
      v.format === 'whole' ? h('p', { class: 'hint' }, 'Dieser Stream hat keine Trennlinien zwischen den Einträgen: er steht als Ganzes da.') : null,
      v.summary ? aiSummary(v.summary, s.plain) : null,
      tiles.length ? h('div', { class: 'tiles', id: 'tiles' }, tiles) : h('p', { class: 'hint' }, 'Der Stream ist leer.'),
    ),
  );
  if (focused) $(focused)?.focus();
  renderWhere();
  renderSidebar();
  renderStatus();
}

// ── writing into the case ────────────────────────────────────────────────────────────────────────────────────────
//
// The page writes into a case folder only within the rules of `casedesk.web.files` (door `file_rule`): new files only,
// a name that is taken gets a number and is never written over, and what is removed moves to the case's trash with its
// path, from where it goes back. Chrome asks once for the permission to write (a click comes first). The one file the
// page writes again is a whiteboard's own (its `.ink.json` and its preview).

let trashNameCache = null;

/** The name of the case's trash folder (from the core). */
async function trashName() {
  if (!trashNameCache) {
    st.engine ??= await st.engineStart;
    trashNameCache = (await door('file_rule', { op: 'json', text: '{}' })).trash;
  }
  return trashNameCache;
}

/** Whether the open case can be written at all (a folder chosen through the file input cannot). */
const canWrite = () => typeof st.folder?.handle?.getFileHandle === 'function';

/** Ask for the permission to write the case; the first thing a click that writes does. */
async function caseWritable() {
  if (!canWrite()) return say('Dieser Ordner lässt sich nicht beschreiben (kein Ordner-Zugriff des Browsers).'), false;
  const p = await grantAccess(st.folder.handle, 'readwrite');
  if (p === 'granted') return true;
  say(p === 'gone' ? 'Der Fallordner ist nicht mehr da.' : 'Kein Schreibrecht für den Fall: Chrome hat es nicht erlaubt.');
  return false;
}

/** The folder at `path` (relative to the case, `/`-separated), made when `create`. */
async function folderAt(path, create = false) {
  let dir = st.folder.handle;
  for (const part of String(path).split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(part, { create });
  return dir;
}

async function namesIn(dir) {
  const out = [];
  for await (const h of dir.values()) out.push(h.name);
  return out;
}

async function exists(dir, name) {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch {
    try {
      await dir.getDirectoryHandle(name);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Write `data` (a Blob or text) as a new file in the folder `dirPath`; `rule` names it (`{ op, name, kind? }`, the core
 * makes the name safe and free). Never writes over a file: a name taken meanwhile is chosen again. The case path of the
 * file written.
 */
async function writeNewFile(dirPath, rule, data) {
  const dir = await folderAt(dirPath, true);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { name } = await door('file_rule', { ...rule, taken: await namesIn(dir) });
    if (await exists(dir, name)) continue;
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(data);
    await w.close();
    return joinPath(dirPath, name);
  }
  throw new Error('kein freier Dateiname gefunden');
}

/**
 * Write `text` as the new file `name` in `dir`, whole or not at all: the browser writes into a copy of its own and puts
 * it in place on `close`; when that fails, the empty file the handle made is removed again.
 */
async function writeWhole(dir, name, text) {
  const fh = await dir.getFileHandle(name, { create: true });
  let w = null;
  try {
    w = await fh.createWritable();
    await w.write(text);
    await w.close();
  } catch (err) {
    try {
      await w?.abort?.();
    } catch {
      // a stream that is closed already cannot be aborted: the file is removed below all the same
    }
    await dir.removeEntry(name).catch(() => {});
    throw err;
  }
}

/**
 * File the reading copy as it shows now (the settings, the rows unfolded, the timeline) as the next
 * `Research/NN_LogView.md` of the case, as `:Case log export` does: text, name and H1 from the core (door `export`).
 * Right before writing, `Research/` is read again: when anything there changed since the name was chosen, nothing is
 * written, the page says so and reads the case again.
 */
async function exportResearch() {
  if (!st.open || !st.folder) return;
  if (!(await caseWritable())) return;
  await busy(async () => {
    const research = await folderAt('Research', true);
    const taken = await namesIn(research);
    const blobs = [];
    const sidecar = await childFile(st.folder.handle, '.case.json').catch(() => null);
    if (sidecar) blobs.push(new Uint8Array(await (await sidecar.getFile()).arrayBuffer()));
    const s = st.settings;
    const doc = await door(
      'export',
      {
        time: viewTime(),
        repeats: s.repeats,
        filters: st.filters,
        delta_ms: s.delta_ms,
        gap_minutes: s.gap_minutes,
        open: snapshot().open,
        timeline: Boolean(s.timeline),
        short: st.folder.case?.short ?? st.folder.handle.name,
        meta: blobs.length ? 1 : null,
        taken,
      },
      blobs,
    );
    const now = await namesIn(research);
    if (now.length !== taken.length || now.some((n) => !taken.includes(n)) || now.includes(doc.name)) {
      st.folder = await readFolderAgain();
      say('Research/ hat sich geändert, während der Export entstand: nichts geschrieben, der Fall ist neu gelesen. Bitte noch einmal exportieren.');
      return;
    }
    await writeWhole(research, doc.name, doc.text);
    st.folder = await readFolderAgain();
    say(`Lesekopie als Research/${doc.name} gespeichert`);
  });
}

/** Write a file of the page's own again (a whiteboard and its preview). */
async function writeOwnFile(dirPath, name, data) {
  const dir = await folderAt(dirPath, true);
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}

/** Move a file of the case to `toPath` (its name made free there). The case path it has now. */
async function moveFile(fromPath, toPath) {
  const fromDir = await folderAt(parentOf(fromPath));
  const name = baseOf(fromPath);
  const fh = await fromDir.getFileHandle(name);
  const toDirPath = parentOf(toPath);
  const toDir = await folderAt(toDirPath, true);
  const { name: free } = await door('file_rule', { op: 'free', name: baseOf(toPath), taken: await namesIn(toDir) });
  if (typeof fh.move === 'function') {
    try {
      await fh.move(toDir, free);
      return joinPath(toDirPath, free);
    } catch (err) {
      // a browser that cannot move in this folder: the copy below, but only while the file is still whole where it was
      if (!(await exists(fromDir, name)) || (await exists(toDir, free))) throw err;
      console.warn('move failed, copying instead:', err);
    }
  }
  // without `move`: a copy first, the original only removed once the copy is whole
  const file = await fh.getFile();
  const nh = await toDir.getFileHandle(free, { create: true });
  const w = await nh.createWritable();
  await w.write(file);
  await w.close();
  await fromDir.removeEntry(name);
  return joinPath(toDirPath, free);
}

/** The case path of an entry of a section: `assets/…`, `Research/Diagrams/…`, the trash's `_Papierkorb/…`. */
async function casePath(e, section) {
  if (section === 'diagrams') return joinPath('Research', DIAGRAMS_DIR, e.path);
  if (section === 'all') return e.path;
  if (section === 'trash') return joinPath(await trashName(), e.path);
  return joinPath(ASSETS, e.path);
}

/** Read the case again and show `section`, with the file at the case path `select` previewed. */
async function rescan(section, select) {
  st.folder = await readFolderAgain();
  // the view read again after a write: no step of the history
  await navInPlaceOf(async () => {
    showAssets(section);
    if (!select) return;
    const entries = sectionEntries(st.folder, section);
    for (const e of entries) {
      if (e.kind === 'file' && (await casePath(e, section)) === select) {
        const button = [...document.querySelectorAll('#tree .link')].find((b) => b.textContent === e.name && b.closest('li')?.dataset.path === e.path);
        return previewAsset(e, section, button);
      }
    }
  });
}

/** The open case read again: still the same case for the history (its id, token and ident stay). */
async function readFolderAgain() {
  const old = st.folder;
  return { ...(await scanCase(old.handle)), case: old.case ?? null, id: old.id ?? null, token: old.token ?? null };
}

/** Remove a file: ask, then move it to the trash with its path. */
function askRemove(e, section, file) {
  const go = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      id: 'remove-go',
      onclick: async () => {
        if (!(await caseWritable())) return;
        await busy(async () => {
          const from = await casePath(e, section);
          const to = (await door('file_rule', { op: 'trash', path: from })).path;
          const now = await moveFile(from, to);
          $('dialog').close();
          say(`${e.name} liegt jetzt in ${parentOf(now)}/ (zurückholen: Reiter Papierkorb).`);
          await rescan(section);
        });
      },
    },
    'In den Papierkorb',
  );
  dialog(
    'Datei entfernen',
    h(
      'div',
      {},
      h('p', {}, nt(e.path), ` (${size(file.size)}) wandert in den Papierkorb des Falls. Von dort lässt sie sich zurückholen; endgültig löschen nur im Explorer.`),
      h('div', { class: 'buttons' }, go, h('button', { type: 'button', onclick: () => $('dialog').close() }, 'Abbrechen')),
    ),
  );
  go.focus();
}

async function restoreFile(e) {
  if (!(await caseWritable())) return;
  await busy(async () => {
    const from = await casePath(e, 'trash');
    const to = (await door('file_rule', { op: 'restore', path: from })).path;
    const now = await moveFile(from, to);
    say(`${e.name} ist zurück: ${now}`);
    await rescan(now.startsWith(`${ASSETS}/`) ? 'assets' : 'trash', now);
  });
}

/** The folders of `assets/` a file can go into, as case paths. */
function assetFolders() {
  const out = [ASSETS];
  for (const e of st.folder?.tree ?? []) if (e.kind === 'directory') out.push(joinPath(ASSETS, e.path));
  return out;
}

/**
 * Run `then` with the permission to write the case: at once when the browser still has it, else after a click on a
 * button that asks (Chrome grants it only inside a click; a drop or the end of a file picker is none).
 */
async function withWritable(then, what) {
  if (!canWrite()) return say('Dieser Ordner lässt sich nicht beschreiben (kein Ordner-Zugriff des Browsers).');
  if ((await permissionOf(st.folder.handle, 'readwrite')) === 'granted') return then();
  const go = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      id: 'allow-write',
      onclick: async () => {
        $('dialog').close();
        if (await caseWritable()) await then();
      },
    },
    `Schreiben erlauben und ${what}`,
  );
  dialog('Schreibrecht für den Fall', h('div', {}, h('p', {}, 'Chrome fragt einmal, ob die Seite in diesen Fallordner schreiben darf.'), h('div', { class: 'buttons' }, go)));
  go.focus();
}

/** Take files (from a drop or the picker) into the folder `dirPath` of the case. */
async function addFiles(files, dirPath) {
  if (!files.length) return;
  await withWritable(() => storeFiles(files, dirPath), 'ablegen');
}

async function storeFiles(files, dirPath) {
  await busy(async () => {
    let last = null;
    for (const file of files) last = await writeNewFile(dirPath, { op: 'free', name: file.name }, file);
    say(`${num(files.length)} Datei(en) abgelegt in ${dirPath}/`);
    await rescan('assets', last);
  });
}

/** "Datei erstellen": a name, a kind, a large text field; saved as a new file. */
function createFileDialog(dirPath) {
  const name = h('input', { type: 'text', id: 'new-name', required: true, autocomplete: 'off', spellcheck: 'false', placeholder: 'Notiz' });
  const kind = h('select', { id: 'new-kind' }, h('option', { value: 'markdown' }, 'Markdown (.md)'), h('option', { value: 'text' }, 'Text (.txt)'), h('option', { value: 'json' }, 'JSON (.json)'));
  const text = h('textarea', { id: 'new-text', rows: '18', spellcheck: 'true' });
  const problem = h('p', { class: 'field-error', id: 'new-problem', role: 'status' });
  let timer = null;
  const check = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const json = kind.value === 'json' || /\.json$/i.test(name.value);
      if (!json || !text.value.trim()) return (problem.textContent = '');
      const r = await door('file_rule', { op: 'json', text: text.value }).catch(() => null);
      problem.textContent = r?.problem ? `Kein gültiges JSON: ${r.problem} (speichern geht trotzdem)` : '';
      text.setAttribute('aria-invalid', r?.problem ? 'true' : 'false');
    }, 300);
  };
  text.addEventListener('input', check);
  kind.addEventListener('change', check);
  const where = h('select', { id: 'new-where' }, assetFolders().map((p) => h('option', { value: p, selected: p === dirPath }, `${p}/`)));
  const save = h(
    'button',
    {
      type: 'submit',
      class: 'primary',
      id: 'new-save',
    },
    'Speichern',
  );
  const form = h(
    'form',
    {
      class: 'new-file',
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!name.value.trim()) return name.focus();
        if (!(await caseWritable())) return;
        await busy(async () => {
          const path = await writeNewFile(where.value, { op: 'new', name: name.value, kind: kind.value }, text.value);
          dialogDirty = null;
          $('dialog').close();
          say(`${path} angelegt`);
          await rescan('assets', path);
        }, (err) => (problem.textContent = 'Nicht gespeichert: ' + errText(err)));
      },
    },
    h('div', { class: 'row' }, h('label', { for: 'new-name' }, 'Name'), name, h('label', { for: 'new-kind' }, 'Art'), kind),
    h('div', { class: 'row' }, h('label', { for: 'new-where' }, 'Ordner'), where),
    h('label', { for: 'new-text', class: 'sr' }, 'Inhalt'),
    text,
    problem,
    h('div', { class: 'buttons' }, save),
  );
  dialog('Datei erstellen', form, () => name.value !== '' || text.value !== '');
  $('dialog').classList.add('wide');
  name.focus();
}

// ── zoom of a picture ────────────────────────────────────────────────────────────────────────────────────────────

/** A picture in a box that zooms (buttons, Ctrl and the wheel, keys, two fingers) and moves (dragging, arrows). */
function zoomView(img, label) {
  const box = h('div', { class: 'zoom-box', tabindex: '0', role: 'group', 'aria-label': `${label}: Zoom mit + und -, 0 passt ein, Pfeile verschieben` }, img);
  const level = h('span', { class: 'zoom-level', role: 'status', 'aria-live': 'polite' });
  let scale = 1;
  let x = 0;
  let y = 0;
  const apply = () => {
    img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    level.textContent = `${Math.round(scale * 100)} %`;
  };
  const fit = () => {
    scale = fitScale(img.naturalWidth, img.naturalHeight, box.clientWidth, box.clientHeight || 480);
    x = 0;
    y = 0;
    apply();
  };
  const zoom = (dir, cx, cy) => {
    const old = scale;
    scale = zoomStep(scale, dir);
    // keep the point under the pointer where it is
    if (cx !== undefined) {
      x = cx - ((cx - x) * scale) / old;
      y = cy - ((cy - y) * scale) / old;
    }
    apply();
  };
  img.addEventListener('load', fit, { once: true });
  box.addEventListener(
    'wheel',
    (ev) => {
      if (!ev.ctrlKey) return;
      ev.preventDefault();
      const r = box.getBoundingClientRect();
      zoom(ev.deltaY < 0 ? 1 : -1, ev.clientX - r.left, ev.clientY - r.top);
    },
    { passive: false },
  );
  const pointers = new Map();
  let pinch = 0;
  box.addEventListener('pointerdown', (ev) => {
    box.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  });
  box.addEventListener('pointermove', (ev) => {
    const prev = pointers.get(ev.pointerId);
    if (!prev) return;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const [c, e] = [...pointers.values()];
      const d2 = Math.hypot(c.x - e.x, c.y - e.y);
      pinch += d2 - d;
      if (Math.abs(pinch) > 30) {
        zoom(pinch > 0 ? 1 : -1);
        pinch = 0;
      }
      return;
    }
    x += ev.clientX - prev.x;
    y += ev.clientY - prev.y;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    apply();
  });
  const up = (ev) => pointers.delete(ev.pointerId);
  box.addEventListener('pointerup', up);
  box.addEventListener('pointercancel', up);
  box.addEventListener('keydown', (ev) => {
    const step = 40;
    const k = { '+': () => zoom(1), '=': () => zoom(1), '-': () => zoom(-1), '0': () => fit(), ArrowLeft: () => ((x += step), apply()), ArrowRight: () => ((x -= step), apply()), ArrowUp: () => ((y += step), apply()), ArrowDown: () => ((y -= step), apply()) }[ev.key];
    if (!k) return;
    ev.preventDefault();
    k();
  });
  const bar = h(
    'div',
    { class: 'zoom-bar' },
    h('button', { type: 'button', id: 'zoom-out', 'aria-label': 'Verkleinern', onclick: () => zoom(-1) }, '−'),
    level,
    h('button', { type: 'button', id: 'zoom-in', 'aria-label': 'Vergrößern', onclick: () => zoom(1) }, '+'),
    h('button', { type: 'button', id: 'zoom-fit', onclick: fit }, 'Einpassen'),
    h(
      'button',
      {
        type: 'button',
        id: 'zoom-100',
        onclick: () => {
          scale = 1;
          x = 0;
          y = 0;
          apply();
        },
      },
      '100 %',
    ),
  );
  apply();
  return [bar, box];
}

// ── marking a picture ────────────────────────────────────────────────────────────────────────────────────────────

const MARK_COLORS = [
  ['#d1242f', 'Rot'],
  ['#bf8700', 'Gelb'],
  ['#1a7f37', 'Grün'],
  ['#0969da', 'Blau'],
  ['#000000', 'Schwarz'],
  ['#ffffff', 'Weiß'],
];
// the names of the whiteboard and of tasks-desktop's board; Text and Schwärzen are only here
const MARK_TOOLS = [
  ['pen', 'Stift'],
  ['marker', 'Textmarker'],
  ['rect', 'Rechteck'],
  ['arrow', 'Pfeil'],
  ['text', 'Text'],
  ['redact', 'Schwärzen'],
  ['eraser', 'Radierer'],
];
// steps back, as on tasks-desktop's board
const MARK_HISTORY = 100;
// the eraser's reach in screen pixels, as on tasks-desktop's board
const MARK_ERASER_PX = 10;

const markFont = (m) => `${Math.max(14, m.width * 6)}px system-ui, sans-serif`;

/** Distance from `(x, y)` to the segment from `(ax, ay)` to `(bx, by)`. */
function toSegment(x, y, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

/** Whether the eraser at `(x, y)` with reach `r` touches mark `m` (picture pixels); `ctx` measures a text. */
function markTouches(ctx, m, x, y, r) {
  const [a, b] = [m.points[0], m.points.at(-1)];
  if (m.tool === 'pen' || m.tool === 'marker') {
    const reach = r + (m.tool === 'marker' ? m.width * 4 : m.width) / 2;
    if (m.points.length === 1) return Math.hypot(x - a[0], y - a[1]) <= reach;
    return m.points.some((p, i) => i > 0 && toSegment(x, y, m.points[i - 1][0], m.points[i - 1][1], p[0], p[1]) <= reach);
  }
  if (m.tool === 'arrow') return toSegment(x, y, a[0], a[1], b[0], b[1]) <= r + m.width / 2;
  if (m.tool === 'text') {
    ctx.save();
    ctx.font = markFont(m);
    const w = ctx.measureText(m.text).width;
    ctx.restore();
    return x >= a[0] - r && x <= a[0] + w + r && y >= a[1] - r && y <= a[1] + Math.max(14, m.width * 6) + r;
  }
  const [x0, x1, y0, y1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  // a blacked out area is erased anywhere on it, a frame only on its edges (what is inside stays reachable)
  if (m.tool === 'redact') return x >= x0 - r && x <= x1 + r && y >= y0 - r && y <= y1 + r;
  const reach = r + m.width / 2;
  return [
    [x0, y0, x1, y0],
    [x1, y0, x1, y1],
    [x1, y1, x0, y1],
    [x0, y1, x0, y0],
  ].some(([p, q, s, t]) => toSegment(x, y, p, q, s, t) <= reach);
}

/** Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z in editor dialog `d` press its undo and redo buttons, as on tasks-desktop's
 * board; a text field keeps its own. The keys go with the dialog. `act`: the editor's own undo and redo, called even
 * while a button is off (they queue behind a stroke the core still works on). */
function undoKeys(d, undoBtn, redoBtn, act = null) {
  undoBtn.setAttribute('aria-keyshortcuts', 'Control+Z');
  redoBtn.setAttribute('aria-keyshortcuts', 'Control+Y Control+Shift+Z');
  const onKey = (ev) => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
    const t = ev.target;
    if ((t instanceof HTMLInputElement && t.type === 'text') || t instanceof HTMLTextAreaElement) return;
    const key = ev.key.toLowerCase();
    const btn = key === 'z' && !ev.shiftKey ? undoBtn : key === 'y' || (key === 'z' && ev.shiftKey) ? redoBtn : null;
    if (!btn) return;
    ev.preventDefault();
    if (act) act[btn === undoBtn ? 'undo' : 'redo']();
    else if (!btn.disabled) btn.click();
  };
  d.addEventListener('keydown', onKey);
  d.addEventListener('close', () => d.removeEventListener('keydown', onKey), { once: true });
}

/** Draw one mark on a canvas context (the units are the picture's pixels). */
function drawMark(ctx, m) {
  ctx.save();
  ctx.strokeStyle = m.color;
  ctx.fillStyle = m.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = m.width;
  if (m.tool === 'pen' || m.tool === 'marker') {
    if (m.tool === 'marker') {
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = m.width * 4;
    }
    ctx.beginPath();
    m.points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    if (m.points.length === 1) ctx.lineTo(m.points[0][0] + 0.1, m.points[0][1]);
    ctx.stroke();
  } else if (m.tool === 'rect' || m.tool === 'redact') {
    const [a, b] = [m.points[0], m.points.at(-1)];
    if (m.tool === 'redact') {
      ctx.fillStyle = '#000';
      ctx.fillRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    } else ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
  } else if (m.tool === 'arrow') {
    const [a, b] = [m.points[0], m.points.at(-1)];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const head = Math.max(12, m.width * 4);
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.moveTo(b[0], b[1]);
    ctx.lineTo(b[0] - head * Math.cos(ang - 0.45), b[1] - head * Math.sin(ang - 0.45));
    ctx.moveTo(b[0], b[1]);
    ctx.lineTo(b[0] - head * Math.cos(ang + 0.45), b[1] - head * Math.sin(ang + 0.45));
    ctx.stroke();
  } else if (m.tool === 'text') {
    ctx.font = markFont(m);
    ctx.textBaseline = 'top';
    ctx.fillText(m.text, m.points[0][0], m.points[0][1]);
  }
  ctx.restore();
}

/** The editor of marks on a picture; saving writes a PNG beside the original (`name.markiert.png`). */
async function openMarkup(e, section, file) {
  const url = URL.createObjectURL(new Blob([file], { type: fileKind(e.name).mime ?? 'image/png' }));
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    return say(`${e.name}: das Bild lässt sich nicht öffnen.`);
  }
  const canvas = h('canvas', { class: 'mark-canvas', width: String(img.naturalWidth), height: String(img.naturalHeight), 'aria-label': `Markieren auf ${e.name}` });
  const ctx = canvas.getContext('2d');
  // the marks drawn; undo and redo keep whole lists, so an erased mark comes back as well
  let marks = [];
  const past = [];
  const future = [];
  const changed = (before) => {
    past.push(before);
    if (past.length > MARK_HISTORY) past.shift();
    future.length = 0;
  };
  let tool = 'pen';
  let color = MARK_COLORS[0][0];
  let width = Math.max(3, Math.round(Math.max(img.naturalWidth, img.naturalHeight) / 400));
  let current = null;
  const redraw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);
    for (const m of marks) drawMark(ctx, m);
    if (current) drawMark(ctx, current);
    undoBtn.disabled = !past.length;
    redoBtn.disabled = !future.length;
  };
  const at = (ev) => {
    const r = canvas.getBoundingClientRect();
    return [((ev.clientX - r.left) * canvas.width) / r.width, ((ev.clientY - r.top) * canvas.height) / r.height];
  };
  const textField = h('input', { type: 'text', id: 'mark-text', placeholder: 'Text für das Text-Werkzeug', spellcheck: 'true' });
  // erasing takes whole marks, as on tasks-desktop's board; one stroke of the eraser is one step back
  let erasing = null;
  const eraseAt = ([x, y]) => {
    const r = (MARK_ERASER_PX * canvas.width) / canvas.getBoundingClientRect().width;
    const kept = marks.filter((m) => !markTouches(ctx, m, x, y, r));
    if (kept.length === marks.length) return;
    marks = kept;
    redraw();
  };
  canvas.addEventListener('pointerdown', (ev) => {
    canvas.setPointerCapture(ev.pointerId);
    const p = at(ev);
    // the eraser end of a pen erases too
    if (tool === 'eraser' || (ev.pointerType === 'pen' && (ev.button === 5 || (ev.buttons & 32) !== 0))) {
      erasing = { before: marks };
      return eraseAt(p);
    }
    if (tool === 'text') {
      if (!textField.value.trim()) return textField.focus();
      changed(marks);
      marks = [...marks, { tool, color, width, points: [p], text: textField.value }];
      return redraw();
    }
    current = { tool, color, width, points: [p] };
    redraw();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (erasing) return eraseAt(at(ev));
    if (!current) return;
    const p = at(ev);
    if (current.tool === 'pen' || current.tool === 'marker') current.points.push(p);
    else current.points[1] = p;
    redraw();
  });
  const finish = () => {
    if (erasing) {
      if (marks !== erasing.before) changed(erasing.before);
      erasing = null;
      return redraw();
    }
    if (!current) return;
    changed(marks);
    marks = [...marks, current];
    current = null;
    redraw();
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  const undoBtn = h('button', { type: 'button', id: 'mark-undo', onclick: () => (future.push(marks), (marks = past.pop()), redraw()) }, 'Rückgängig');
  const redoBtn = h('button', { type: 'button', id: 'mark-redo', onclick: () => (past.push(marks), (marks = future.pop()), redraw()) }, 'Wiederholen');
  const radios = (name, items, value, set) =>
    h(
      'fieldset',
      { class: 'mark-choice' },
      h('legend', { class: 'sr' }, name),
      items.map(([v, label]) =>
        h('label', {}, h('input', { type: 'radio', name, value: v, checked: v === value, onchange: () => set(v) }), ' ', label),
      ),
    );
  const save = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      id: 'mark-save',
      onclick: async () => {
        const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
        if (!blob) return say('Das Bild ließ sich nicht erzeugen.');
        if (!canWrite() || !(await caseWritable())) {
          const { name } = await door('file_rule', { op: 'marked', name: e.name, taken: [] });
          return saveCopy(blob, name);
        }
        await busy(async () => {
          const from = await casePath(e, section);
          const path = await writeNewFile(parentOf(from), { op: 'marked', name: e.name }, blob);
          dialogDirty = null;
          $('dialog').close();
          say(`${path} gespeichert (das Original bleibt).`);
          await rescan(section, path);
        });
      },
    },
    'Als Kopie speichern',
  );
  const body = h(
    'div',
    { class: 'mark-editor' },
    h(
      'div',
      { class: 'mark-bar' },
      radios('Werkzeug', MARK_TOOLS, tool, (v) => (tool = v)),
      radios('Farbe', MARK_COLORS, color, (v) => (color = v)),
      h('label', {}, 'Stärke ', h('input', { type: 'range', min: '1', max: '30', value: String(width), oninput: (ev) => (width = Number(ev.target.value)) })),
      textField,
      undoBtn,
      redoBtn,
      save,
    ),
    h('p', { class: 'hint small' }, 'Schwärzen deckt ab, das gespeicherte Bild enthält darunter nichts mehr. Das Original bleibt unverändert.'),
    h('div', { class: 'mark-stage' }, canvas),
  );
  dialog(['Markieren: ', nt(e.name)], body, () => marks.length > 0);
  const d = $('dialog');
  d.classList.add('wide', 'full');
  undoKeys(d, undoBtn, redoBtn);
  d.addEventListener('close', () => URL.revokeObjectURL(url), { once: true });
  redraw();
}

// ── whiteboards ──────────────────────────────────────────────────────────────────────────────────────────────────
//
// A case's whiteboards lie in `Research/Whiteboard/` as `board-….ink.json` with a `.svg` preview beside it: the format
// of tasks-desktop (`tasks-ink/1`), read and drawn by the core (`casedesk.web.ink`, door `ink`), so that both show a
// board alike. The page holds the pointer; every outline of a stroke comes from the core.

const INK_TOKENS = { text: '--fg', bad: '--error', 'chart-2': '--key', ok: '--value', 'chart-5': '--known', 'chart-3': '--gap' };
const INK_WIDTHS = [3, 6, 12];

/** The colours of the tokens as this page shows them (resolved, for the canvas and the saved preview). */
function inkPalette() {
  const probe = h('span', { hidden: true });
  document.body.append(probe);
  const colors = {};
  for (const [token, v] of Object.entries(INK_TOKENS)) {
    probe.style.color = `var(${v})`;
    colors[token] = getComputedStyle(probe).color;
  }
  probe.remove();
  return { colors, paper: 'rgb(255, 255, 255)', rule: 'rgb(208, 215, 222)' };
}

function showBoards() {
  const f = st.folder;
  if (!f) return;
  closeLog(true);
  navCommit('boards');
  dropPreview();
  const boards = f.boards.filter((b) => /\.ink\.json$/.test(b.name));
  const svgs = new Map(f.boards.filter((b) => /\.svg$/.test(b.name)).map((b) => [b.name.replace(/\.svg$/, ''), b]));
  const cards = boards.map((b) => {
    const base = b.name.replace(/\.ink\.json$/, '');
    const img = h('img', { class: 'board-thumb', alt: `Vorschau ${base}` });
    const svg = svgs.get(base);
    if (svg)
      svg.handle.getFile().then((file) => {
        const u = URL.createObjectURL(new Blob([file], { type: 'image/svg+xml' }));
        previewUrls.push(u);
        img.src = u;
      });
    return h('li', { class: 'board-card' }, h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => openBoard(b) }, base), img);
  });
  $('log').replaceChildren(
    h(
      'div',
      { class: 'boards' },
      h('h1', {}, 'Whiteboards ', nt(f.caseName)),
      h('p', { class: 'hint' }, 'Liegen in ', nt(`Research/${WHITEBOARD_DIR}/`), ' im Format von tasks-desktop.'),
      canWrite() ? h('button', { type: 'button', class: 'primary', id: 'board-new', onclick: () => openBoard(null) }, 'Neue Tafel') : null,
      cards.length ? h('ul', { class: 'board-list' }, cards) : h('p', { class: 'hint' }, 'Noch keine Tafel.'),
    ),
  );
  renderSidebar();
  renderStatus();
}

/** `board-YYYY-MM-DD-HHMM` of the wall clock, as tasks-desktop names a new board. */
function boardName(ms = Date.now()) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `board-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
}

async function openBoard(entry) {
  let opened;
  try {
    if (entry) {
      const bytes = new Uint8Array(await (await entry.handle.getFile()).arrayBuffer());
      opened = await door('ink', { op: 'open', blob: 1 }, [bytes]);
    } else opened = await door('ink', { op: 'open' });
  } catch (err) {
    return say('Tafel nicht lesbar: ' + errText(err));
  }
  const doc = opened.doc;
  const paths = list(opened.paths).map((p) => list(p));
  doc.pages = list(doc.pages).map((p) => ({ ...p, strokes: list(p.strokes) }));
  let name = entry ? entry.name.replace(/\.ink\.json$/, '') : null;
  const caseHandle = st.folder.handle;
  let page = 0;
  let tool = 'pen';
  let color = 'text';
  let width = 6;
  const past = [];
  const future = [];
  let dirty = false;
  const palette = inkPalette();
  const canvas = h('canvas', { class: 'ink-canvas', width: '1600', height: '1000', 'aria-label': 'Zeichenfläche' });
  const ctx = canvas.getContext('2d');
  const snapshot = () => JSON.stringify({ doc, paths });
  const record = () => {
    past.push(snapshot());
    if (past.length > 100) past.shift();
    future.length = 0;
    dirty = true;
  };
  const restore = (s) => {
    const o = JSON.parse(s);
    doc.pages = o.doc.pages;
    paths.splice(0, paths.length, ...o.paths);
    page = Math.min(page, doc.pages.length - 1);
  };
  // the view onto the board: the corner it shows and the scale (1 = the whole board fits the canvas)
  const view = { x: 0, y: 0, s: 1 };
  const draw = (live) => {
    const pg = doc.pages[page];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = palette.rule;
    ctx.fillRect(0, 0, 1600, 1000);
    ctx.setTransform(view.s, 0, 0, view.s, -view.x * view.s, -view.y * view.s);
    ctx.fillStyle = palette.paper;
    ctx.fillRect(0, 0, 1600, 1000);
    if (pg.background !== 'none') {
      ctx.strokeStyle = palette.rule;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = 40; y < 1000; y += 40) (ctx.moveTo(0, y), ctx.lineTo(1600, y));
      if (pg.background === 'grid') for (let x = 40; x < 1600; x += 40) (ctx.moveTo(x, 0), ctx.lineTo(x, 1000));
      ctx.stroke();
    }
    pg.strokes.forEach((s, i) => {
      const d = paths[page]?.[i];
      if (!d) return;
      ctx.globalAlpha = s.tool === 'marker' ? 0.35 : 1;
      ctx.fillStyle = palette.colors[s.color] ?? '#000';
      ctx.fill(new Path2D(d));
    });
    ctx.globalAlpha = 1;
    for (const pts of live?.pan ? [] : live?.shape ? live.shape : live ? [live.points] : []) {
      if (pts.length < 3) continue;
      ctx.strokeStyle = live.eraser ? 'rgba(128,128,128,0.6)' : palette.colors[color];
      ctx.globalAlpha = tool === 'marker' ? 0.35 : 1;
      ctx.lineWidth = live.eraser ? 20 : tool === 'marker' ? width * 4 : width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 3) (i ? ctx.lineTo : ctx.moveTo).call(ctx, pts[i], pts[i + 1]);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    pageInfo.textContent = `Seite ${page + 1} von ${doc.pages.length}`;
    zoomInfo.textContent = `${Math.round(view.s * 100)} %`;
    undoBtn.disabled = !past.length;
    redoBtn.disabled = !future.length;
  };
  // a point of the canvas element (in its pixels) and of the board under it
  const onCanvas = (ev) => {
    const r = canvas.getBoundingClientRect();
    return [((ev.clientX - r.left) * 1600) / r.width, ((ev.clientY - r.top) * 1000) / r.height];
  };
  const at = (ev) => {
    const [cx, cy] = onCanvas(ev);
    return [view.x + cx / view.s, view.y + cy / view.s];
  };
  // keep the view on the board: never smaller than the whole of it, never past its edges
  const clampView = () => {
    view.s = Math.min(8, Math.max(1, view.s));
    view.x = Math.min(1600 - 1600 / view.s, Math.max(0, view.x));
    view.y = Math.min(1000 - 1000 / view.s, Math.max(0, view.y));
  };
  const zoomAt = (factor, cx = 800, cy = 500) => {
    const bx = view.x + cx / view.s;
    const by = view.y + cy / view.s;
    view.s *= factor;
    clampView();
    view.x = bx - cx / view.s;
    view.y = by - cy / view.s;
    clampView();
    draw();
  };
  canvas.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      if (ev.ctrlKey) {
        const [cx, cy] = onCanvas(ev);
        return zoomAt(ev.deltaY < 0 ? 1.15 : 1 / 1.15, cx, cy);
      }
      view.x += ev.deltaX / view.s;
      view.y += ev.deltaY / view.s;
      clampView();
      draw();
    },
    { passive: false },
  );
  let live = null;
  let penSeen = false;
  const pressure = (ev) => (ev.pointerType === 'pen' && ev.pressure > 0 ? Math.min(1, ev.pressure) : 0.5);
  canvas.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'pen') penSeen = true;
    canvas.setPointerCapture(ev.pointerId);
    // once a pen was seen a finger only moves the view (the palm rests on the screen), as in tasks-desktop
    if (tool === 'hand' || ev.button === 1 || (ev.pointerType === 'touch' && penSeen)) {
      const [cx, cy] = onCanvas(ev);
      live = { pan: true, cx, cy, vx: view.x, vy: view.y };
      return;
    }
    const [x, y] = at(ev);
    const eraser = tool === 'eraser' || (ev.pointerType === 'pen' && (ev.button === 5 || (ev.buttons & 32) !== 0));
    live = { eraser, x, y, shape: SHAPES.includes(tool) && !eraser ? [] : null, points: [x, y, pressure(ev)] };
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!live) return;
    if (live.pan) {
      const [cx, cy] = onCanvas(ev);
      view.x = live.vx - (cx - live.cx) / view.s;
      view.y = live.vy - (cy - live.cy) / view.s;
      clampView();
      return draw();
    }
    const [x, y] = at(ev);
    if (live.shape) live.shape = shapeStrokes(tool, live.x, live.y, x, y);
    else live.points.push(x, y, pressure(ev));
    draw(live);
  });
  // a lifted stroke waits for the core (its path, what the eraser takes): strokes, undo, redo and save run one after
  // the other in the order they were asked for, so a key or a click right after lifting the pen finds the stroke there
  let settling = Promise.resolve();
  const queue = (fn) => (settling = settling.then(fn).catch((e) => say(`Whiteboard: ${e.message}`)));
  // strokes lifted but not yet in the board: unsaved too (closing asks)
  let unsettled = 0;
  const finish = () => {
    const done = live;
    live = null;
    if (!done || done.pan) return;
    // the page, pen and colour of the moment the pen was lifted, not of the moment its turn comes
    done.at = { page, tool, color, width };
    unsettled += 1;
    queue(() => settle(done)).finally(() => (unsettled -= 1));
  };
  const settle = async (done) => {
    const { page, tool, color, width } = done.at;
    const pg = doc.pages[page];
    if (done.shape) {
      const strokes = done.shape.filter((pts) => pts.length >= 6).map((points) => ({ tool: 'pen', color, width, points }));
      if (!strokes.length) return draw();
      const ds = [];
      for (const stroke of strokes) ds.push((await door('ink', { op: 'path', stroke })).d);
      record();
      pg.strokes.push(...strokes);
      (paths[page] ??= []).push(...ds);
      return draw();
    }
    if (done.eraser) {
      const trail = [];
      for (let i = 0; i < done.points.length; i += 3) trail.push(done.points[i], done.points[i + 1]);
      const r = await door('ink', { op: 'erase', strokes: pg.strokes, trail, radius: 10 });
      const kept = list(r.kept);
      if (kept.length !== pg.strokes.length) {
        record();
        pg.strokes = kept.map((k) => pg.strokes[k - 1]);
        paths[page] = kept.map((k) => paths[page][k - 1]);
      }
      return draw();
    }
    const stroke = { tool, color, width, points: done.points.slice(0, 12000 * 3) };
    const r = await door('ink', { op: 'path', stroke });
    record();
    pg.strokes.push(stroke);
    (paths[page] ??= []).push(r.d);
    draw();
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  const pageInfo = h('span', { class: 'dim', role: 'status' });
  const zoomInfo = h('span', { class: 'dim', id: 'ink-zoom', role: 'status', 'aria-live': 'polite' });
  const undo = () => queue(() => past.length && (future.push(snapshot()), restore(past.pop()), draw()));
  const redo = () => queue(() => future.length && (past.push(snapshot()), restore(future.pop()), draw()));
  const undoBtn = h('button', { type: 'button', id: 'ink-undo', onclick: undo }, 'Rückgängig');
  const redoBtn = h('button', { type: 'button', id: 'ink-redo', onclick: redo }, 'Wiederholen');
  const choice = (label, items, value, set) =>
    h(
      'fieldset',
      { class: 'mark-choice' },
      h('legend', { class: 'sr' }, label),
      items.map(([v, text, style]) =>
        h('label', { style }, h('input', { type: 'radio', name: label, value: String(v), checked: v === value, onchange: () => set(v) }), ' ', text),
      ),
    );
  const save = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      id: 'ink-save',
      // in the queue: what is saved holds every stroke lifted before the click
      onclick: () =>
        queue(async () => {
          if (!(await caseWritable())) return;
          await busy(async () => {
            const dir = joinPath('Research', WHITEBOARD_DIR);
            if (!name) {
              const taken = await namesIn(await folderAt(dir, true));
              name = (await door('file_rule', { op: 'free', name: `${boardName()}.ink.json`, taken })).name.replace(/\.ink\.json$/, '');
            }
            const r = await door('ink', { op: 'save', doc, palette, title: `${name} (${st.folder.caseName})` });
            await writeOwnFile(dir, `${name}.ink.json`, r.json);
            await writeOwnFile(dir, `${name}.svg`, r.svg);
            dirty = false;
            say(`${dir}/${name}.ink.json gespeichert`);
          });
        }),
    },
    'Speichern',
  );
  const body = h(
    'div',
    { class: 'ink-editor' },
    h(
      'div',
      { class: 'mark-bar' },
      choice(
        'Werkzeug',
        [['pen', 'Stift'], ['marker', 'Textmarker'], ['line', 'Linie'], ['rect', 'Rechteck'], ['arrow', 'Pfeil'], ['eraser', 'Radierer'], ['hand', 'Verschieben']],
        tool,
        (v) => (tool = v),
      ),
      choice('Farbe', Object.keys(INK_TOKENS).map((t) => [t, '●', `color: ${palette.colors[t]}`]), color, (v) => (color = v)),
      choice('Breite', INK_WIDTHS.map((w) => [w, `${w}`]), width, (v) => (width = Number(v))),
      h(
        'select',
        {
          id: 'ink-bg',
          'aria-label': 'Hintergrund',
          onchange: (ev) => {
            record();
            doc.pages[page].background = ev.target.value;
            draw();
          },
        },
        [['none', 'Leer'], ['lines', 'Linien'], ['grid', 'Raster']].map(([v, t]) => h('option', { value: v, selected: doc.pages[0].background === v }, t)),
      ),
      h('button', { type: 'button', 'aria-label': 'Vorige Seite', onclick: () => ((page = Math.max(0, page - 1)), draw()) }, '◀'),
      pageInfo,
      h('button', { type: 'button', 'aria-label': 'Nächste Seite', onclick: () => ((page = Math.min(doc.pages.length - 1, page + 1)), draw()) }, '▶'),
      h(
        'button',
        {
          type: 'button',
          id: 'ink-page',
          // in the queue: a stroke lifted before stays on its page and before the new page in the history
          onclick: () =>
            queue(() => {
              if (doc.pages.length >= 50) return;
              record();
              doc.pages.splice(page + 1, 0, { background: doc.pages[page].background, strokes: [] });
              paths.splice(page + 1, 0, []);
              page++;
              draw();
            }),
        },
        'Neue Seite',
      ),
      h('button', { type: 'button', id: 'ink-zoom-out', 'aria-label': 'Verkleinern', onclick: () => zoomAt(1 / 1.25) }, '−'),
      zoomInfo,
      h('button', { type: 'button', id: 'ink-zoom-in', 'aria-label': 'Vergrößern', onclick: () => zoomAt(1.25) }, '+'),
      h('button', { type: 'button', id: 'ink-fit', onclick: () => ((view.x = view.y = 0), (view.s = 1), draw()) }, 'Ganze Tafel'),
      undoBtn,
      redoBtn,
      save,
    ),
    h('div', { class: 'ink-stage' }, canvas),
  );
  dialog(['Whiteboard ', nt(name ?? 'neu')], body, () => dirty || unsettled > 0);
  const d = $('dialog');
  d.classList.add('wide', 'full');
  undoKeys(d, undoBtn, redoBtn, { undo, redo });
  d.addEventListener(
    'close',
    async () => {
      // the case may be another one by now (or none): read again only the one the board belongs to
      const handle = caseHandle;
      if (!st.folder || st.folder.handle !== handle) return;
      st.folder = await readFolderAgain();
      if ($('log').querySelector(':scope > .boards')) navInPlaceOf(() => showBoards());
    },
    { once: true },
  );
  draw();
}

// ── tasks of the case ────────────────────────────────────────────────────────────────────────────────────────────
// A follow-up task of the case, a file of the case named in a task or a checklist entry, a new entry, the tasks of the
// case. The page writes no task: the core builds the request (door `tasklink`, the rules of `:Case task new`) and the
// page hands it to tasks-web, the tasks page from disk, over a channel of the browser (`tasks-web.handoff`). tasks-web
// asks the person and its engine writes into the vault. What goes out is shown first and checked against the case's
// sidecar, the names of its mapping and mail addresses. Nothing of it is kept in this page's storage.

const HANDOFF_CHANNEL = 'tasks-web.handoff';
const HANDOFF_SCHEMA = 'tasks-handoff/1';
/** Where tasks-web lies (a setting of the view, in localStorage): beside this page's folder by default. */
const TASKS_URL_KEY = 'casedesk-web.tasks-url';
const TASKS_URL_DEFAULT = '../tasks-web/tasks.html';
let handoff = null;
let handoffSeq = 0;

function tasksUrl() {
  try {
    return window.localStorage.getItem(TASKS_URL_KEY) || TASKS_URL_DEFAULT;
  } catch {
    return TASKS_URL_DEFAULT;
  }
}

/** The channel to tasks-web (made once); null where the browser has none. */
function handoffChannel() {
  if (handoff) return handoff;
  if (typeof BroadcastChannel !== 'function') return null;
  const channel = new BroadcastChannel(HANDOFF_CHANNEL);
  handoff = { channel, here: null, answers: new Map(), hereWaiters: new Set() };
  channel.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || typeof d !== 'object' || d.schema !== HANDOFF_SCHEMA) return;
    // tasks-web asking who supplies time entries (to everyone), and its requests to this page as their supplier
    if (d.from === 'tasks-web' && (d.to === '*' || d.to === 'casedesk-web') && (d.type === 'hello' || d.type === 'read')) {
      supplyTime(channel, d);
      return;
    }
    if (d.to !== 'casedesk-web') return;
    if (d.type === 'here') {
      handoff.here = { vault: String(d.vault ?? ''), writable: d.writable === true };
      for (const w of handoff.hereWaiters) w(handoff.here);
      handoff.hereWaiters.clear();
    } else if (d.type === 'answer' && handoff.answers.has(d.id)) {
      const resolve = handoff.answers.get(d.id);
      handoff.answers.delete(d.id);
      resolve(d);
    }
  });
  return handoff;
}

// ── the work time as a supplier of the tasks calendar ───────────────────────────────────────────────────────────
//
// tasks-web asks on the same channel who supplies time entries (`hello`, `want: 'time-entries'`); this page answers
// while a worklog folder is chosen and readable, and on a `read` it shows the person what is asked (the range, the cut,
// what comes with it, the notes by name) and delivers the blocks of the core (`time_blocks`, `time-blocks/1`) only after
// *Erlauben*, for every request anew. Every local page shares the origin `file://`: without that yes another page could
// read the work time. Nothing of the worklog is kept.

/** The request waiting for the person's answer, or null: one at a time, a second one is refused as `busy`. */
let timeAsked = null;

async function supplyTime(channel, d) {
  const reply = (body) => channel.postMessage({ schema: HANDOFF_SCHEMA, to: 'tasks-web', from: 'casedesk-web', id: d.id ?? null, ...body });
  const w = st.worklog;
  const readable = w && (await permissionOf(w.handle, 'read')) === 'granted';
  if (d.type === 'hello') {
    if (d.want !== 'time-entries' || !readable) return;
    return reply({ type: 'here', supplies: 'time-entries', name: 'casedesk', since: null, options: { modes: ['merged', 'exact'], away: true, breaks: true, notes: true } });
  }
  if (d.to !== 'casedesk-web') return;
  const refuse = (code, message) => reply({ type: 'answer', ok: false, error: { code, message } });
  const req = timeRequest(d);
  if (!req.ok) return refuse('invalid_argument', req.message);
  if (!readable) return refuse('unavailable', 'no worklog folder chosen');
  if (timeAsked || $('dialog').open) return refuse('busy', 'another request or dialog waits for an answer');
  timeAsked = req;
  let answered = false;
  const settle = (body) => {
    if (answered) return;
    answered = true;
    timeAsked = null;
    reply(body);
  };
  const range = req.since === req.until ? formatDay(req.since) : `${formatDay(req.since)} – ${formatDay(req.until)}`;
  const comes = [req.breaks && 'Pausen', req.away && 'Zeiten weg'].filter(Boolean);
  const allow = h('button', { type: 'button', class: 'primary', id: 'supply-allow', onclick: async () => {
    allow.disabled = true;
    try {
      const blobs = await worklogBlobs({ ask: true });
      // no right to read the folder any more, or no worklog file in it: nothing, rather than an empty range that would
      // clear the calendar there
      if (st.worklog?.permission !== 'granted') throw new Error('kein Zugriff auf den Worklog-Ordner');
      if (!blobs.length) throw new Error('keine Worklog-Datei im Ordner');
      const r = await door('time_blocks', {
        since: req.since,
        until: req.until,
        offset: -new Date().getTimezoneOffset(),
        offsets: dayOffsets(req.since, req.until),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
        mode: req.mode,
        away: req.away,
        breaks: req.breaks,
        notes: req.notes,
        worklogs: blobs.map((_, i) => i + 1),
      }, blobs);
      settle({ type: 'answer', ok: true, data: { doc: r.doc } });
      say(`Arbeitszeit ${range} an tasks-web geliefert (${num(list(r.doc.entries).length)} Einträge)`);
    } catch (e) {
      settle({ type: 'answer', ok: false, error: { code: 'failed', message: errText(e) } });
      say(`Arbeitszeit nicht geliefert: ${errText(e)}`);
    }
    $('dialog').close();
  } }, 'Erlauben');
  const deny = h('button', { type: 'button', id: 'supply-deny', onclick: () => $('dialog').close() }, 'Ablehnen');
  dialog(
    'tasks-web fragt die Arbeitszeit',
    h(
      'div',
      { class: 'supply' },
      h('p', {}, 'tasks-web möchte die Arbeitszeit aus dem Worklog für ', h('strong', {}, range), ' in den Kalender holen.'),
      h('ul', {},
        h('li', {}, req.mode === 'exact' ? 'genau (jede Sitzung einzeln)' : 'zusammengefasst (gerundete Blöcke)'),
        comes.length ? h('li', {}, `mit ${comes.join(' und ')}`) : null,
        h('li', { id: 'supply-notes' }, req.notes ? 'mit den Notizen der Einträge (ihr Text geht an tasks-web)' : 'ohne Notizen'),
      ),
      h('p', { class: 'hint' }, 'Erst nach Erlauben geht etwas hinaus; jede Anfrage fragt neu.'),
      h('div', { class: 'buttons' }, allow, deny),
    ),
  );
  $('dialog').addEventListener('close', () => settle({ type: 'answer', ok: false, error: { code: 'refused', message: 'the person did not allow it' } }), { once: true });
}

/** One request to tasks-web; its answer (`{ ok, data }` or `{ ok: false, error }`), however long the person takes. */
function handoffAsk(body) {
  const c = handoffChannel();
  const id = `cw-${Date.now()}-${++handoffSeq}`;
  return new Promise((resolve) => {
    c.answers.set(id, resolve);
    c.channel.postMessage({ schema: HANDOFF_SCHEMA, to: 'tasks-web', from: 'casedesk-web', id, ...body });
  });
}

/** tasks-web, when it answers within `ms` (a page with an open vault says where it is). */
function handoffHere(ms) {
  const c = handoffChannel();
  if (!c) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (here) => {
      clearTimeout(timer);
      c.hereWaiters.delete(done);
      resolve(here);
    };
    const timer = setTimeout(() => done(null), ms);
    c.hereWaiters.add(done);
    c.channel.postMessage({ schema: HANDOFF_SCHEMA, to: 'tasks-web', from: 'casedesk-web', id: `cw-hello-${++handoffSeq}`, type: 'hello' });
  });
}

/**
 * Run `then` with tasks-web there: at once when it answers; else a dialog that opens it (the person chooses the vault
 * there) and goes on as soon as it says it is there.
 */
async function withTasksWeb(then) {
  if (!handoffChannel()) return say('Dieser Browser kann nicht mit tasks-web sprechen (kein BroadcastChannel).');
  const here = await handoffHere(800);
  if (here) return then(here);
  const url = h('input', { type: 'text', id: 'tasks-url', value: tasksUrl(), spellcheck: 'false', translate: 'no' });
  const open = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      id: 'tasks-open',
      onclick: () => {
        try {
          window.localStorage.setItem(TASKS_URL_KEY, url.value.trim() || TASKS_URL_DEFAULT);
        } catch {
          // the setting is not kept; the page opens what was typed
        }
        window.open(new URL(url.value.trim() || TASKS_URL_DEFAULT, window.location.href).href, 'tasks-web');
        waiting.textContent = 'Warte auf tasks-web: dort den Vault wählen (Fälle: tricentis-vault).';
      },
    },
    'tasks-web öffnen',
  );
  const waiting = h('p', { class: 'hint', role: 'status', id: 'tasks-waiting' });
  dialog(
    'tasks-web ist nicht offen',
    h(
      'div',
      {},
      h('p', {}, 'Tasks schreibt tasks-web (tasks.html) mit seiner Engine in den Vault; diese Seite übergibt nur den Auftrag. Ist tasks-web mit einem Vault offen, geht es hier weiter.'),
      h('label', { class: 'field' }, 'tasks.html', url),
      h('div', { class: 'buttons' }, open),
      waiting,
    ),
  );
  const c = handoffChannel();
  const arrived = await new Promise((resolve) => {
    const done = (h2) => {
      $('dialog').removeEventListener('close', gone);
      resolve(h2);
    };
    const gone = () => {
      c.hereWaiters.delete(done);
      resolve(null);
    };
    c.hereWaiters.add(done);
    $('dialog').addEventListener('close', gone, { once: true });
  });
  if (!arrived) return;
  if ($('dialog').open) $('dialog').close();
  return then(arrived);
}

/** The case of the open folder as the tasks name it: area and short number, or null when the area is not known. */
function taskCase(area) {
  const f = st.folder;
  if (!f) return null;
  const known = f.case;
  const a = known?.area ?? area ?? f.taskArea;
  const short = known?.short ?? String(f.caseName).replace(/\D+/g, '');
  return a && short ? { area: a, short } : null;
}

/**
 * Run `then` with the case as the tasks name it. A folder picked by hand names no area: the page asks once (SAP or CS)
 * and keeps the answer while the case is open.
 */
function withCase(then) {
  const c = taskCase(null);
  if (c) return then(c);
  const area = areaChoice();
  const go = h('button', { type: 'button', class: 'primary', id: 'area-go' }, 'Weiter');
  go.addEventListener('click', () => {
    st.folder.taskArea = area.value;
    $('dialog').close();
    const known = taskCase(null);
    if (known) then(known);
  });
  dialog('Bereich des Falls', h('div', { class: 'task-form' }, h('p', {}, 'Der Ordner wurde von Hand gewählt: zu welchem Bereich gehört der Fall?'), field('Bereich', area), h('div', { class: 'buttons' }, go)));
}

/** The bytes of a file of the case folder (`path` below it), or null. */
async function caseBytes(path) {
  try {
    const parts = path.split('/');
    let dir = st.folder.handle;
    for (const p of parts.slice(0, -1)) dir = dir && (await childFolder(dir, p));
    const fh = dir && (await childFile(dir, parts.at(-1)));
    return fh ? new Uint8Array(await (await fh.getFile()).arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** What the checks need of the case, as blobs for the door: the sidecar, the mappings of its streams, its notes. */
async function caseCheckBlobs() {
  const blobs = [];
  const params = {};
  const sidecar = await caseBytes('.case.json');
  if (sidecar) params.sidecar = blobs.push(sidecar);
  const maps = [];
  for (const s of list(st.folder.streams)) if (s.mapping) maps.push(await fileBytes(s.mapping).catch(() => null));
  const mapText = maps.filter(Boolean).map((b) => new TextDecoder().decode(b)).join('\n');
  if (mapText) params.mapping = blobs.push(new TextEncoder().encode(mapText));
  const notes = [];
  const files = [];
  for (const name of ['Notes.md', 'Summary.md', 'State.md']) {
    const b = await caseBytes(name);
    if (b) {
      files.push(name);
      notes.push(new TextDecoder().decode(b));
    }
  }
  if (notes.length) params.notes = blobs.push(new TextEncoder().encode(notes.join('\n')));
  params.files = files;
  return { blobs, params };
}

/** The checks of a text in words: the case's own title, private words, mail addresses (null when it is clean). */
function checkNote(check) {
  if (!check) return null;
  const hits = [...list(check.hits), ...list(check.mails)];
  if (!hits.length) return null;
  return h(
    'p',
    { class: 'field-error', role: 'status', id: 'task-hits' },
    'Der Text nennt, was nach Kundendaten aussieht: ',
    nt(hits.join(', ')),
    '. Fälle gehören ohne Kundendaten in den Vault; erst ändern, oder bewusst trotzdem senden.',
  );
}

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Send a request and say how it went; `what` names it in the message. */
async function sendToTasks(body, what) {
  say(`${what}: wartet auf das Ja in tasks-web …`);
  const answer = await handoffAsk(body);
  if (answer.ok) {
    const id = answer.data?.id;
    say(`${what}: geschrieben${id ? ` (${id})` : ''}.${answer.data?.remind_error ? ` Erinnerung nicht gesetzt: ${answer.data.remind_error}` : ''}`);
    return answer;
  }
  const e = answer.error ?? {};
  const why = e.code === 'refused' ? 'in tasks-web abgelehnt' : e.code === 'read_only' ? 'tasks-web hat den Vault nur zum Lesen offen' : `${e.code ?? 'Fehler'}: ${e.message ?? ''}`;
  say(`${what}: nicht geschrieben (${why}).`);
  return answer;
}

/** A field of a form: label, control and an optional hint. */
const field = (label, control, hint) => h('label', { class: 'field' }, label, control, hint ? h('span', { class: 'hint' }, hint) : null);

/** The area of a case the page does not know (a folder picked by hand): a choice in the form. */
function areaChoice() {
  return h('select', { id: 'task-area-case' }, ['SAP', 'CS'].map((a) => h('option', { value: a }, a)));
}

/** *Neue Task zu diesem Fall …*: the form of `:Case task new`, the checks, then the request to tasks-web. */
async function newCaseTask(target) {
  if (!st.folder) return;
  const choices = (await door('tasklink', { op: 'choices' })).choices;
  await withTasksWeb(async (here) => {
    const known = taskCase(null);
    const area = known ? null : areaChoice();
    const title = h('input', { type: 'text', id: 'task-title', maxlength: '300', value: target?.kind === 'file' ? `${target.name} prüfen` : '' });
    const kind = h('select', { id: 'task-kind' }, h('option', { value: '' }, '—'), list(choices.kinds).map((k) => h('option', { value: k.tag }, k.label)));
    const wait = h('select', { id: 'task-wait' }, h('option', { value: '' }, 'niemanden (es ist meins)'), list(choices.waits).map((w) => h('option', { value: w.tag }, w.label)));
    const waitingFor = h('input', { type: 'text', id: 'task-waiting-for' });
    const acceptance = h('input', { type: 'text', id: 'task-acceptance' });
    const followup = h('input', { type: 'text', id: 'task-followup' });
    const out = h('div', { id: 'task-out' });
    let confirmed = false;
    const go = h('button', { type: 'button', class: 'primary', id: 'task-send' }, 'An tasks-web senden');
    go.addEventListener('click', async () => {
      const c = taskCase(area?.value);
      if (area) st.folder.taskArea = area.value;
      const { blobs, params } = await caseCheckBlobs();
      const r = await door(
        'tasklink',
        { op: 'case_task', case: c, title: title.value, kind: kind.value, wait: wait.value, waiting_for: waitingFor.value, acceptance: acceptance.value, followup: followup.value, today: localToday(), ...params },
        blobs,
      );
      out.replaceChildren();
      if (r.problem) return out.append(h('p', { class: 'field-error', role: 'status' }, r.problem));
      const note = checkNote(r.check);
      if (note && !confirmed) {
        confirmed = true;
        go.textContent = 'Trotzdem senden';
        return out.append(note);
      }
      const op = r.request.ops[0];
      $('dialog').close();
      await sendToTasks({ type: 'ops', op, ...(r.remind ? { remind: r.remind } : {}) }, `Task in ${op.area}`);
    });
    // a change of a text after the warning asks again
    for (const input of [title, waitingFor, acceptance, followup]) input.addEventListener('input', () => ((confirmed = false), (go.textContent = 'An tasks-web senden')));
    dialog(
      ['Neue Task zu Fall ', nt(st.folder.caseName)],
      h(
        'div',
        { class: 'task-form' },
        h('p', { class: 'hint' }, 'Der Fall steht nur als Tag in der Task, nie Titel, Firma oder Kontakt. tasks-web (', nt(here.vault), ') fragt vor dem Schreiben.'),
        area ? field('Bereich des Falls', area) : null,
        field('Titel (der nächste Schritt)', title),
        field('Art', kind),
        field('Wartet auf', wait),
        field('Worauf genau', waitingFor),
        field('Akzeptanz', acceptance),
        field('Wenn erledigt', followup, 'wird beim Erledigen als neue Task angeboten'),
        out,
        h('div', { class: 'buttons' }, go),
      ),
      () => title.value.trim() !== '',
    );
    title.focus();
  });
}

/** The line that names a file of the case: its path below the work repo (from the start page), else below the case. */
async function fileRefLine(c, target) {
  const path = st.folder.case?.repoPath ? joinPath(st.folder.case.repoPath, target.path) : target.path;
  return (await door('tasklink', { op: 'ref_line', case: c, path })).line;
}

/** The open tasks of the case in the vault tasks-web has open (asks there once whether this page may read). */
async function readCaseTasks(c) {
  const tag = `${c.area.toLowerCase()}-${c.short}`;
  const answer = await handoffAsk({ type: 'read', what: 'case_tasks', tag });
  if (!answer.ok) {
    say(`tasks-web hat nicht geantwortet: ${answer.error?.message ?? answer.error?.code ?? ''}`);
    return null;
  }
  return list((await door('tasklink', { op: 'case_tasks', case: c, tasks: list(answer.data?.tasks) })).tasks);
}

/** A choice of one item as radio buttons; the value of the chosen one. */
function radios(name, items, label) {
  return h(
    'fieldset',
    { class: 'task-pick', id: `pick-${name}` },
    h('legend', {}, label),
    items.map((it, i) => h('label', {}, h('input', { type: 'radio', name, value: it.value, checked: i === 0 }), ' ', nt(it.label))),
  );
}
const picked = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value ?? null;

/** *Datei an eine Task hängen …*: a line naming the file in the notes of a task of the case. */
function attachToTask(target) {
  withCase((c) => attachTo(c, target));
}

async function attachTo(c, target) {
  await withTasksWeb(async () => {
    const tasks = await readCaseTasks(c);
    if (!tasks) return;
    if (!tasks.length) return say(`Keine offene Task trägt ${c.area.toLowerCase()}-${c.short}: erst eine anlegen.`);
    const line = await fileRefLine(c, target);
    if (!line) return say('Dieser Pfad lässt sich nicht als Verweis schreiben.');
    const go = h('button', { type: 'button', class: 'primary', id: 'attach-send' }, 'An tasks-web senden');
    go.addEventListener('click', async () => {
      const t = tasks.find((x) => x.id === picked('attach-task'));
      if (!t) return;
      const r = await door('tasklink', { op: 'note', id: t.id, line, etag: t.etag ?? null });
      $('dialog').close();
      await sendToTasks({ type: 'ops', op: r.request.ops[0] }, `Verweis an ${t.id}`);
    });
    dialog(
      'Datei an eine Task hängen',
      h(
        'div',
        { class: 'task-form' },
        h('p', {}, 'Ein Verweis, keine Kopie: die Zeile kommt unter „Notizen“ der Task.'),
        h('pre', { class: 'task-line', translate: 'no' }, line),
        radios('attach-task', tasks.map((t) => ({ value: t.id, label: `${t.title} (${t.id})` })), 'Task'),
        h('div', { class: 'buttons' }, go),
      ),
    );
  });
}

/**
 * A Markdown text handed over by tasks-web (a checklist entry, a task) drawn into `box` by the core's reader, or as its
 * source, on the switch every Markdown view shares (`switchId`). No file lies behind it: a relative link or a picture has
 * no place to come from, a web address stays a link. `still()` false: another drawing took over, this one is dropped.
 */
async function markdownText(box, text, switchId, still = () => true) {
  const view = await busy(() => door('doc_view', { name: 'text.md', blob: 1 }, [new TextEncoder().encode(text)]), () => {});
  if (!still()) return;
  const shown = h('div', {});
  const draw = (rendered) => shown.replaceChildren(...(rendered && view ? docNodes(view, {}) : [h('pre', { class: 'asset-text', translate: 'no' }, text)]));
  box.replaceChildren(...(view ? [mdSwitch(switchId, draw)] : []), shown);
  draw(st.settings.mdRendered);
}

/**
 * The text of a task of the case, below its line: read from tasks-web when it is opened the first time (`read task`),
 * then drawn as `markdownText` does. In the page's memory only.
 */
function taskText(t, i) {
  const box = h('div', { class: 'doc-body entry-text' });
  const details = h('details', { class: 'task-text' }, h('summary', {}, 'Text'), box);
  let read = false;
  details.addEventListener('toggle', async () => {
    if (!details.open || read) return;
    read = true;
    box.replaceChildren(h('p', { class: 'hint' }, 'Wird gelesen …'));
    // tasks-web may be gone since the list was shown: an ask would wait for good
    if (!(await handoffHere(1500))) {
      read = false;
      return box.replaceChildren(h('p', { class: 'hint', role: 'status' }, 'tasks-web antwortet nicht: tasks-web öffnen, dann den Text noch einmal aufklappen.'));
    }
    const r = await handoffAsk({ type: 'read', what: 'task', task: t.id });
    if (!r.ok) {
      read = false;
      // a tasks-web before the read of one task takes no `what: 'task'`
      const old = r.error?.code === 'invalid_argument' && r.error?.message === 'read not taken';
      return box.replaceChildren(
        h('p', { class: 'hint', role: 'status' }, old ? 'Dieses tasks-web liest den Text einer Task noch nicht: tasks-web aktualisieren.' : `tasks-web hat den Text nicht gegeben: ${r.error?.message ?? r.error?.code ?? ''}`),
      );
    }
    const task = r.data?.task ?? {};
    const text = typeof task.body === 'string' ? task.body : '';
    if (!text.trim()) return box.replaceChildren(h('p', { class: 'hint' }, 'Die Task hat keinen Text.'));
    await markdownText(box, text, `task-md-rendered-${i}`);
    if (task.body_truncated) box.append(h('p', { class: 'hint' }, 'Gekürzt: den ganzen Text zeigt tasks-web.'));
  });
  return details;
}

/**
 * The text of the checklist entry picked in `pick` (one of `entries`), below the choice: drawn by the core's reader or as its
 * source, on the switch every Markdown view shares. Redrawn when another entry is picked; in the page's memory only.
 */
function entryText(entries, pick) {
  // asked of the choice itself: it is not in the page yet when the first entry is drawn
  const current = () => entries.find((x) => x.id === pick.querySelector('input:checked')?.value);
  const box = h('div', { class: 'doc-body entry-text', id: 'entry-view' });
  let seq = 0;
  const show = async () => {
    const mine = ++seq;
    const text = current()?.text ?? '';
    if (!text.trim()) return box.replaceChildren(h('p', { class: 'hint' }, 'Der Punkt hat keinen Text.'));
    await markdownText(box, text, 'entry-md-rendered', () => mine === seq);
  };
  pick.addEventListener('change', show);
  void show();
  return box;
}

/** *An Checkliste senden …*: a new entry (title, text, the case's tag, the file named) or the file named in an entry. */
function sendToChecklist(target) {
  withCase((c) => sendTo(c, target));
}

async function sendTo(c, target) {
  await withTasksWeb(async () => {
    const answer = await handoffAsk({ type: 'read', what: 'checklists' });
    if (!answer.ok) return say(`tasks-web hat nicht geantwortet: ${answer.error?.message ?? answer.error?.code ?? ''}`);
    const lists = list(answer.data?.lists);
    if (!lists.length) return say('Der Vault in tasks-web hat keine Checkliste.');
    const line = target?.kind === 'file' ? await fileRefLine(c, target) : null;
    const listPick = h('select', { id: 'list-pick' }, lists.map((l) => h('option', { value: l.id }, `${l.title} (${l.open ?? 0} offen)`)));
    const mode = h(
      'select',
      { id: 'list-mode' },
      h('option', { value: 'new' }, 'als neuer Punkt'),
      line ? h('option', { value: 'ref' }, 'als Verweis an einen Punkt') : null,
    );
    const first = target?.kind === 'tile' ? (target.text.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 120) : '';
    const title = h('input', { type: 'text', id: 'entry-title', maxlength: '300', value: target?.kind === 'file' ? target.name : first || `Fall ${c.area.toLowerCase()}-${c.short}` });
    const text = h('textarea', { id: 'entry-text', rows: '8' });
    text.value = target?.kind === 'tile' ? target.text : '';
    const entries = h('div', { id: 'entry-pick' });
    const newPart = h('div', {}, field('Titel', title), field('Text', text, line ? 'Der Verweis auf die Datei kommt darunter.' : 'Vor dem Senden prüfen: keine Kundendaten.'));
    const out = h('div', { id: 'entry-out' });
    let confirmed = false;
    let asked = 0;
    const showMode = async () => {
      newPart.hidden = mode.value !== 'new';
      entries.replaceChildren();
      const mine = ++asked;
      if (mode.value !== 'ref') return;
      const r = await handoffAsk({ type: 'read', what: 'checklist', list: listPick.value });
      // only the newest answer: a list or mode changed meanwhile asked again
      if (mine !== asked) return;
      const open = list(r.data?.entries);
      st.entryChoices = open;
      if (!open.length) return entries.append(h('p', { class: 'hint' }, 'Die Liste hat keinen offenen Punkt.'));
      const pick = radios('entry', open.map((e) => ({ value: e.id, label: e.title })), 'Punkt');
      entries.append(pick, entryText(open, pick));
    };
    mode.addEventListener('change', showMode);
    listPick.addEventListener('change', showMode);
    for (const input of [title, text]) input.addEventListener('input', () => (confirmed = false));
    const go = h('button', { type: 'button', class: 'primary', id: 'entry-send' }, 'An tasks-web senden');
    go.addEventListener('click', async () => {
      out.replaceChildren();
      if (mode.value === 'ref') {
        const e = list(st.entryChoices).find((x) => x.id === picked('entry'));
        if (!e) return;
        const r = await door('tasklink', { op: 'entry_ref', id: e.id, body: e.text ?? '', line, etag: e.etag ?? null });
        if (!r.request) return out.append(h('p', { class: 'hint', role: 'status' }, 'Der Punkt nennt die Datei schon.'));
        $('dialog').close();
        return void (await sendToTasks({ type: 'ops', op: r.request.ops[0] }, `Verweis an ${e.title}`));
      }
      const { blobs, params } = await caseCheckBlobs();
      const r = await door('tasklink', { op: 'entry', list: listPick.value, case: c, title: title.value, text: text.value, ref: line ?? null, sidecar: params.sidecar ?? null, mapping: params.mapping ?? null }, blobs);
      if (r.problem) return out.append(h('p', { class: 'field-error', role: 'status' }, r.problem));
      const note = checkNote(r.check);
      if (note && !confirmed) {
        confirmed = true;
        return out.append(note);
      }
      $('dialog').close();
      await sendToTasks({ type: 'ops', op: r.request.ops[0] }, `Punkt in ${listPick.selectedOptions[0]?.textContent ?? listPick.value}`);
    });
    dialog(
      'An eine Checkliste senden',
      h('div', { class: 'task-form' }, field('Liste', listPick), field('Wie', mode), newPart, entries, out, h('div', { class: 'buttons' }, go)),
      () => text.value.trim() !== '' && mode.value === 'new',
    );
  });
}

/** *Tasks des Falls zeigen*: the open tasks that carry the case's tag. */
function showCaseTasks() {
  withCase((c) => showTasksOf(c));
}

async function showTasksOf(c) {
  await withTasksWeb(async (here) => {
    const tasks = await readCaseTasks(c);
    if (!tasks) return;
    const base = new URL(tasksUrl(), window.location.href).href;
    dialog(
      ['Tasks von ', nt(`${c.area.toLowerCase()}-${c.short}`)],
      h(
        'div',
        {},
        h('p', { class: 'hint' }, 'Offene Tasks im Vault ', nt(here.vault), '.'),
        tasks.length
          ? h(
              'ul',
              { class: 'case-tasks', id: 'case-tasks' },
              tasks.map((t, i) =>
                h('li', {}, h('a', { href: `${base}#task=${encodeURIComponent(t.id)}`, target: 'tasks-web', translate: 'no' }, t.id), ' ', t.title, t.status ? h('span', { class: 'dim' }, ` · ${t.status}`) : null, taskText(t, i)),
              ),
            )
          : h('p', {}, 'Keine offene Task trägt das Tag des Falls.'),
      ),
    );
  });
}

/** The section *Tasks* of a menu, for what was clicked: the case, a file of it, a tile of its stream. */
function taskItems(target) {
  const f = st.folder;
  return [
    note('Tasks'),
    item('Neue Task zu diesem Fall …', () => newCaseTask(target), { disabled: !f }),
    item('Datei an eine Task hängen …', () => attachToTask(target), { disabled: !f || target?.kind !== 'file', title: 'Ein Verweis auf die Datei in den Notizen einer Task des Falls' }),
    item('An Checkliste senden …', () => sendToChecklist(target), { disabled: !f }),
    item('Tasks des Falls zeigen', () => showCaseTasks(), { disabled: !f }),
  ];
}

/** The section *Datei* of the context menu, for a file of the case; nothing for a tile or the case. */
function fileItems(target) {
  if (target?.kind !== 'file') return [];
  const known = Boolean(st.folder?.case?.repoPath);
  return [
    note('Datei'),
    item('Absoluten Pfad kopieren', () => copyAbsolutePath(target), {
      disabled: !known,
      title: known ? 'Der Pfad auf diesem Rechner, aus dem Ort des Arbeits-Repos (Einstellungen)' : 'Nur für einen Fall, der über die Startseite geöffnet wurde: sonst ist sein Ort im Arbeits-Repo unbekannt',
    }),
    sep(),
  ];
}

/** Put the absolute path of a file of the case on the clipboard; without the place of the work repo, ask for it first. */
async function copyAbsolutePath(target) {
  const below = st.folder?.case?.repoPath;
  if (!below) return say('Der Ort des Falls im Arbeits-Repo ist unbekannt (Fall über die Startseite öffnen).');
  if (!st.settings.repoDir.trim()) return showRepoDirDialog(() => copyAbsolutePath(target));
  const path = absolutePath(st.settings.repoDir, joinPath(below, target.path));
  if (!path) return say('Kein absoluter Pfad für diese Datei.');
  try {
    await navigator.clipboard.writeText(path);
    say(`Pfad kopiert: ${path}`);
  } catch {
    showCopyByHand('Absoluter Pfad', path);
  }
}

/**
 * Put a text (a string, or the bytes of a file) on the clipboard in `format` (door `clip`, `COPY_FORMATS`): rich text as HTML with the Markdown as plain
 * text beside it, the way a browser copies out of a rendered page. Answers how it was copied, for the status line.
 */
async function copyText(text, format = st.settings.copyFormat) {
  // a file goes in as its bytes: the core reads its encoding (UTF-16, a byte order mark) as for a preview
  const r = await door('clip', { format, text: 1 }, [typeof text === 'string' ? new TextEncoder().encode(text) : text]);
  const said = COPY_FORMATS.find(([f]) => f === format)[2];
  if (typeof r.html !== 'string') {
    await navigator.clipboard.writeText(r.text);
    return said;
  }
  if (typeof ClipboardItem !== 'function' || typeof navigator.clipboard?.write !== 'function') {
    // a browser without ClipboardItem: the Markdown, so nothing is lost
    await navigator.clipboard.writeText(r.text);
    return 'als Text (dieser Browser kopiert kein HTML)';
  }
  const blob = (part, type) => new Blob([part], { type });
  await navigator.clipboard.write([new ClipboardItem({ 'text/html': blob(r.html, 'text/html'), 'text/plain': blob(r.text, 'text/plain') })]);
  return said;
}

/**
 * The button that copies a text, and beside it the format of the copy (kept in the settings, the same for every copy).
 * `id` names the button (the choice is `<id>-format`); `copy(format)` copies.
 */
function copyControls(id, copy, label = 'Text kopieren') {
  const select = h(
    'select',
    {
      id: `${id}-format`,
      onchange: (ev) => {
        st.settings.copyFormat = ev.target.value;
        saveSettings();
      },
    },
    COPY_FORMATS.map(([f, name, , title]) => h('option', { value: f, title, selected: f === st.settings.copyFormat }, name)),
  );
  return h(
    'span',
    { class: 'copy-group' },
    h('button', { type: 'button', id, class: 'primary', onclick: () => copy(select.value) }, label),
    h('label', { for: select.id }, 'als'),
    select,
  );
}

/** Copy the text of a file of the case, or of the work repo, in `format`; `read()` gives its bytes. */
async function copyFileText(name, read, format) {
  try {
    say(`${name}: kopiert ${await copyText(await read(), format)}`);
  } catch (err) {
    say(`${name}: nicht kopiert (${errText(err)})`);
  }
}

/** A text the clipboard refused, selected in a dialog to copy by hand. */
function showCopyByHand(title, text) {
  const line = h('input', { id: 'copy-by-hand', type: 'text', readonly: true, size: '90', value: text, spellcheck: 'false', autocomplete: 'off', translate: 'no' });
  dialog(title, h('div', {}, h('p', { class: 'hint' }, 'Die Zwischenablage ist hier nicht erreichbar: bitte von Hand kopieren (Strg+C).'), line));
  line.select();
}

/** Where the work repo lies on this computer; `then` runs after it was saved. */
function showRepoDirDialog(then) {
  const s = st.settings;
  const input = h('input', { id: 'set-repo-dir', type: 'text', size: '60', value: s.repoDir, spellcheck: 'false', autocomplete: 'off', translate: 'no', placeholder: 'E:\\repos\\Work' });
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Übernehmen');
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      class: 'settings-form',
      onsubmit: (ev) => {
        ev.preventDefault();
        clearFieldError(input);
        const v = input.value.trim();
        if (v !== '' && !/^([A-Za-z]:|\\\\|\/)/.test(v)) return fieldErrors([[input, 'Einen absoluten Pfad eintragen, etwa E:\\repos\\Work oder /home/ich/Work.']]);
        dialogDirty = null;
        $('dialog').close();
        s.repoDir = v;
        saveSettings();
        if (v && then) then();
        else say(v ? 'Ort des Arbeits-Repos gespeichert' : 'Ort des Arbeits-Repos vergessen');
      },
    },
    h('p', { class: 'hint' }, 'Der Browser nennt keine absoluten Pfade. Mit diesem Ort wird „Absoluten Pfad kopieren“ möglich; auf Windows mit \\.', st.work ? [' Gewählt ist ', nt(st.work.name), '.'] : null),
    h('label', {}, 'Ordner des Arbeits-Repos ', input),
    h('div', { class: 'buttons' }, submit, h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog('Ort des Arbeits-Repos', form, () => input.value.trim() !== s.repoDir);
  input.focus();
}

/** What a right click (or Shift+F10, the menu key) was on: a file of the asset view or the log list, a tile, else the case. */
function contextTarget(el) {
  const li = el.closest?.('li.file[data-path], #logs tr[data-path]');
  if (li && li.dataset.section !== 'trash') {
    const path = li.dataset.path;
    const section = li.dataset.section;
    return { kind: 'file', name: path.split('/').at(-1), path: caseRelPath(path, section) };
  }
  const tile = el.closest?.('.tile');
  if (tile) {
    // text selected in the tile is what is sent; without a selection, the tile's text
    const sel = window.getSelection();
    const picked = sel && !sel.isCollapsed && tile.contains(sel.anchorNode) ? sel.toString().trim() : '';
    return { kind: 'tile', text: picked || (tile.querySelector('.tile-body')?.innerText ?? tile.innerText) };
  }
  return { kind: 'case' };
}

/** The context menu of the case: its section *Tasks*, at the pointer or at the focused element. */
function onContextMenu(ev) {
  if (!st.folder || $('dialog').open) return;
  if (ev.target.closest?.('input, textarea, select, .menubar')) return;
  ev.preventDefault();
  closeMenus();
  document.getElementById('context-menu')?.remove();
  const target = contextTarget(ev.target);
  const panel = h('div', { class: 'menu-panel context-menu', role: 'menu', id: 'context-menu', 'aria-label': 'Kontextmenü' }, fileItems(target), taskItems(target));
  const wrap = h('div', { class: 'menu context-wrap', 'data-menu': 'context' }, panel);
  document.body.append(wrap);
  let x = ev.clientX;
  let y = ev.clientY;
  if (!x && !y) {
    // from the keyboard: beside the element that has the focus
    const r = ev.target.getBoundingClientRect?.() ?? { left: 16, bottom: 16 };
    x = r.left + 8;
    y = r.bottom;
  }
  const w = panel.offsetWidth;
  const hgt = panel.offsetHeight;
  panel.style.left = `${Math.max(4, Math.min(x, window.innerWidth - w - 4))}px`;
  panel.style.top = `${Math.max(4, Math.min(y, window.innerHeight - hgt - 4))}px`;
  const back = ev.target instanceof HTMLElement ? ev.target : null;
  const close = () => {
    wrap.remove();
    document.removeEventListener('keydown', onEsc, true);
  };
  const onEsc = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      back?.focus?.();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...panel.querySelectorAll('button:not([disabled])')];
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
      e.preventDefault();
    }
  };
  document.addEventListener('keydown', onEsc, true);
  // capture: an item stops the click from bubbling (item()), and the menu must go before its dialog opens
  panel.addEventListener('click', () => close(), true);
  // a click elsewhere closes it (closeMenus hides the panel; the wrapper goes with the next menu)
  setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
  panel.querySelector('button:not([disabled])')?.focus();
}

// ── catalog ──────────────────────────────────────────────────────────────────────────────────────────────────────

async function loadCatalogHandle() {
  try {
    const stored = await st.kv.get(CATALOG_KEY);
    const handle = stored?.handle;
    if (handle && handle.kind === 'file' && typeof handle.getFile === 'function') {
      const permission = handle.queryPermission ? await handle.queryPermission({ mode: 'read' }).catch(() => 'denied') : 'granted';
      st.catalog = { handle, name: displayName(handle.name), permission };
    }
  } catch {
    // no catalog kept
  }
}

async function chooseCatalog() {
  let handle;
  if (typeof window.showOpenFilePicker === 'function') {
    try {
      [handle] = await window.showOpenFilePicker({ id: 'casedesk-web-catalog', multiple: false });
    } catch (e) {
      if (e?.name === 'AbortError') return;
      return say(`Katalog nicht gewählt: ${errText(e)}`);
    }
    await busy(() => st.kv.put(CATALOG_KEY, { handle }));
  } else {
    handle = await new Promise((resolve) => {
      const input = h('input', { type: 'file', hidden: true });
      input.addEventListener('change', () => resolve(input.files?.[0] ? { kind: 'file', name: input.files[0].name, getFile: async () => input.files[0] } : null), { once: true });
      input.addEventListener('cancel', () => resolve(null), { once: true });
      document.body.append(input);
      input.click();
    });
    if (!handle) return;
  }
  st.catalog = { handle, name: displayName(handle.name), permission: 'granted' };
  if (st.open) await openLogs(st.open.files);
  else say(`Katalog ${st.catalog.name} gewählt`);
}

/** The bytes of a file now, as a Uint8Array. */
async function bytesOf(handle) {
  return new Uint8Array(await (await handle.getFile()).arrayBuffer());
}

const sameBytes = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i]);

/** Today as YYYY-MM-DD, on the clock of this computer (the `added` of a catalog entry). */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * "Als bekannt markieren …": the message under the cursor as a new entry of the catalog. The block, its id and its
 * check come from the core (door `catalog_entry`); the page writes the whole file at once, and only when it is still
 * the file the log was opened with -- else nothing is written, the page says so and reads the log and catalog again.
 */
function showMarkKnown() {
  if (!st.open || !st.catalog) return;
  const row = entryUnderCursor();
  if (!row) return say('Kein Eintrag unter dem Cursor.');
  knownDialog({ seed: row.text });
}

/** The entry of the log under the cursor (a line of an entry counts as its entry), or null. */
function entryUnderCursor() {
  let row = st.flat[st.cursor];
  while (row && row.type !== 'entry') row = row.parent;
  return row ?? null;
}

/** The entry of the catalog `id` as the core read it with the log, or null. */
function catalogItem(id) {
  return list(st.open?.summary.catalog?.items).find((x) => x.id === id) ?? null;
}

/** Whether the catalog can be written from here: a log open with a catalog, and a browser that writes files. */
const catalogWritable = () => !!st.open && !!st.catalog && typeof st.catalog.handle?.createWritable === 'function';

/**
 * "Eintrag ändern …": an entry of the catalog, `id` (a button of the side bar) or the first known message under the
 * cursor. The new block and its check come from the core (door `catalog_change`): its id, the day it was added, its
 * task and its ticket stay; written as "Als bekannt markieren …" writes.
 */
function showChangeKnown(id) {
  if (!catalogWritable()) return;
  let item = id ? catalogItem(id) : null;
  if (!id) {
    const k = list(entryUnderCursor()?.known)[0];
    item = list(st.open.summary.catalog?.items).find((x) => x.index === k) ?? null;
  }
  if (!item) return say(id ? `Der Eintrag [${id}] ist nicht mehr im Katalog.` : 'Keine bekannte Meldung unter dem Cursor.');
  knownDialog({ item });
}

/** The dialog of a catalog entry: a new one for the message `seed`, or the entry `item` to change. */
function knownDialog({ seed = '', item = null }) {
  const c = st.catalog;
  const title = h('input', { id: 'known-title', type: 'text', size: '50', autocomplete: 'off', value: item?.title ?? '' });
  const kind = h('select', { id: 'known-kind' }, h('option', { value: 'literal' }, 'wörtlich'), h('option', { value: 'pattern' }, 'Lua-Muster'));
  if (item?.pattern) kind.value = 'pattern';
  // 60 characters stay below the core's 200 bytes of a literal (MAX_PATTERN) in any script
  const text = h('input', { id: 'known-text', type: 'text', size: '50', autocomplete: 'off', spellcheck: 'false', translate: 'no', value: item ? (item.pattern ?? item.literal ?? '') : String(seed ?? '').slice(0, 60) });
  const explain = h('textarea', { id: 'known-explain', rows: '4', cols: '50' });
  explain.value = item?.explain ?? '';
  const severity = h('select', { id: 'known-severity' }, ['warn', 'error', 'info'].map((s) => h('option', { value: s }, s)));
  if (item?.severity) severity.value = item.severity;
  const links = h('input', { id: 'known-links', type: 'text', size: '50', autocomplete: 'off', placeholder: 'KB0012345, case:1451858', value: list(item?.links).join(', ') });
  const submit = h('button', { type: 'submit', class: 'primary', id: 'known-save' }, item ? 'Änderung schreiben' : 'In den Katalog schreiben');
  const fields = () => [title.value, kind.value, text.value, explain.value, severity.value, links.value].join('\u0000');
  const start = fields();
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      class: 'known-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        clearFieldError(title);
        clearFieldError(text);
        if (!title.value.trim()) return fieldErrors([[title, 'Bitte einen Titel eintragen.']]);
        if (!text.value.trim()) return fieldErrors([[text, 'Bitte den Text der Meldung eintragen.']]);
        // the right to write the catalog first: a request needs the click that is still running
        if ((await grantAccess(c.handle, 'readwrite')) !== 'granted') return say('Kein Schreibrecht für den Katalog: Chrome hat es nicht erlaubt.');
        submit.disabled = true;
        try {
          const written = await writeKnown(
            {
              [kind.value]: text.value.trim(),
              title: title.value.trim(),
              explain: explain.value.trim(),
              severity: severity.value,
              links: links.value.split(',').map((s) => s.trim()).filter(Boolean),
              // the dialog has no field for the formats: a changed entry keeps them
              formats: item ? list(item.formats) : undefined,
            },
            (e) => fieldErrors([[text, errText(e)]]),
            item?.id,
          );
          if (written) {
            dialogDirty = null;
            $('dialog').close();
          }
        } finally {
          submit.disabled = false;
        }
      },
    },
    item
      ? h('p', { class: 'hint' }, 'Eintrag ', nt(`[${item.id}]`), ' in ', nt(c.name), ' ändern. ID, Datum, Task und Ticket bleiben.')
      : h('p', { class: 'hint' }, 'Neuer Eintrag in ', nt(c.name), ' für die Meldung unter dem Cursor.'),
    h('label', {}, 'Titel ', title),
    h('label', {}, 'Erkennen ', kind, ' ', text),
    h('label', {}, 'Erklärung ', explain),
    h('label', {}, 'Schwere ', severity),
    h('label', {}, 'Links ', links),
    h('div', { class: 'buttons' }, submit, h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog(item ? 'Eintrag ändern' : 'Als bekannt markieren', form, () => (item ? fields() !== start : title.value.trim() !== '' || explain.value.trim() !== ''));
  title.focus();
}

/**
 * Write `entry` into the catalog: a new entry, or the entry `id` changed. Whether the dialog may close; a refusal of
 * the core goes to `onRefused`.
 */
async function writeKnown(entry, onRefused, id) {
  const c = st.catalog;
  const seen = st.open?.catalogBytes;
  const changed = async () => {
    st.message = null;
    await reload();
    say(`Der Katalog ${c.name} hat sich geändert, seit das Log geöffnet wurde: nichts geschrieben, Log und Katalog sind neu gelesen.`);
    return true;
  };
  let now = await bytesOf(c.handle);
  if (!sameBytes(now, seen)) return changed();
  let doc;
  try {
    doc = id ? await door('catalog_change', { blob: 1, id, entry }, [now]) : await door('catalog_entry', { blob: 1, entry, added: today() }, [now]);
  } catch (e) {
    onRefused(e);
    return false;
  }
  // right before writing: still the file the entry was made for
  now = await bytesOf(c.handle);
  if (!sameBytes(now, seen)) return changed();
  const ok = await busy(async () => {
    const w = await c.handle.createWritable();
    try {
      await w.write(doc.text);
      await w.close();
    } catch (err) {
      try {
        await w.abort?.();
      } catch {
        // closed already: the browser keeps the file as it was when close fails
      }
      throw err;
    }
    return true;
  });
  if (!ok) return true;
  await reload();
  say(id ? `Eintrag [${doc.id}] in ${c.name} geändert` : `Eintrag [${doc.id}] in ${c.name} geschrieben`);
  return true;
}

async function forgetCatalog() {
  st.catalog = null;
  await busy(() => st.kv.put(CATALOG_KEY, null));
  if (st.open) await openLogs(st.open.files);
  else say('Kein Katalog mehr');
}

function showProblems(problems) {
  dialog('Probleme im Katalog', h('ul', { class: 'problems' }, problems.map((p) => h('li', {}, p))));
}

// ── the same fingerprints in other cases ─────────────────────────────────────────────────────────────────────────
//
// `:Case fingerprint` in the browser: the error fingerprints of the entry under the cursor (or of the whole log), and
// the cases of the work repo whose Summary.md, Notes.md or Research/*.md carry them. Which files count, the index and
// the cut-off for fingerprints too common to say anything come from the core (door `fingerprints`).

/** The fingerprints of each case of the work repo, once read: `{ cases: st.cases, at, data: Map<id, {c, prints, where}> }`. */
let fpCache = null;

/** The id of a case in the index: its area and number (a case moved to another state stays the same case). */
const fpId = (c) => `${c.area}/${c.short ?? c.name}`;

/** The files of a case `:Case fingerprint` reads, as the page finds them (the core decides again which count). */
async function fingerprintFiles(handle) {
  const out = [];
  for (const name of ['Summary.md', 'Notes.md']) {
    const f = await childFile(handle, name).catch(() => null);
    if (f) out.push({ path: name, handle: f });
  }
  const research = await childFolder(handle, 'Research').catch(() => null);
  if (research) {
    for await (const e of research.values()) if (e.kind === 'file' && /\.md$/i.test(e.name)) out.push({ path: `Research/${e.name}`, handle: e });
  }
  return out;
}

/** Read the fingerprints of every case once (shown in `status`); false when the dialog closed meanwhile. */
async function fingerprintIndex(status, bar, alive) {
  if (fpCache && fpCache.cases === st.cases) return true;
  const all = [];
  for (const a of list(st.cases?.areas)) for (const g of list(a.groups)) for (const c of list(g.cases)) all.push(c);
  const data = new Map();
  bar.max = Math.max(1, all.length);
  let skipped = 0;
  for (const [i, c] of all.entries()) {
    if (!alive()) return false;
    status.textContent = `Fälle lesen: ${num(i)} von ${num(all.length)} …`;
    bar.value = i;
    const handle = st.cases.handles.get(caseKey(c));
    const files = [];
    const blobs = [];
    for (const f of handle ? await fingerprintFiles(handle).catch(() => []) : []) {
      try {
        const file = await f.handle.getFile();
        if (file.size > SEARCH_MAX_BYTES) {
          skipped++;
          continue;
        }
        files.push({ path: f.path, text: blobs.push(new Uint8Array(await file.arrayBuffer())) });
      } catch {
        // a file that went away has no fingerprints
      }
    }
    const r = files.length ? await door('fingerprints', { op: 'case', files }, blobs) : { prints: [], where: [] };
    data.set(fpId(c), { c, prints: list(r.prints), where: new Map(list(r.where).map((w) => [w.fingerprint, list(w.places)])) });
  }
  fpCache = { cases: st.cases, at: Date.now(), data, skipped };
  return true;
}

/**
 * "Eintrag in anderen Fällen …" / "Log in anderen Fällen …": the fingerprints of the entry under the cursor or of the
 * whole log, and the other cases that carry them. A click on a place opens that file of the case, the fingerprint
 * marked.
 */
async function showElsewhere(what) {
  if (!st.open) return;
  let params = { op: 'log' };
  if (what === 'entry') {
    const row = entryUnderCursor();
    if (!row) return say('Kein Eintrag unter dem Cursor.');
    params = { op: 'entry', from: row.src, to: row.src_end ?? row.src, file: typeof row.file === 'number' ? row.file : 1 };
  }
  const prints = list((await door('fingerprints', params)).prints);
  const title = what === 'entry' ? 'Eintrag in anderen Fällen' : 'Log in anderen Fällen';
  if (!prints.length) return dialog(title, h('p', { class: 'hint', id: 'fp-none' }, `Keine Fehler-Fingerprints ${what === 'entry' ? 'in diesem Eintrag' : 'in diesem Log'} (Exceptions, Errors, 0x-Codes, Fehlercodes).`));
  if (!st.cases?.handles) return dialog(title, h('p', { class: 'hint', id: 'fp-no-work' }, 'Erst auf der Startseite das Arbeits-Repo wählen: gesucht wird in seinen Fällen.'));
  const status = h('p', { class: 'hint', id: 'fp-status', role: 'status' }, 'Fälle lesen …');
  const bar = h('progress', { id: 'fp-progress', value: 0, max: 1, 'aria-labelledby': 'fp-status' });
  const out = h('div', { id: 'fp-results' });
  const body = h('div', { class: 'fingerprints' }, h('p', {}, 'Gesucht: ', nt(prints.join(', '))), status, bar, out);
  dialog(title, body);
  const alive = () => body.isConnected && $('dialog').open;
  if (!(await fingerprintIndex(status, bar, alive))) return;
  bar.remove();
  const here = st.folder?.case ? fpId(st.folder.case) : null;
  const cases = [...fpCache.data.entries()].map(([id, x]) => ({ id, prints: x.prints }));
  const r = await door('fingerprints', { op: 'lookup', cases, prints, exclude: here });
  if (!alive()) return;
  const left = fpCache.skipped ? `, ${num(fpCache.skipped)} Dateien über ${size(SEARCH_MAX_BYTES)} ausgelassen` : '';
  status.textContent = `${num(r.cases)} Fälle gelesen (${formatWhen(fpCache.at, pageLocale())})${left}.`;
  const open = (c, path, fp) => {
    $('dialog').close();
    openSearchHit(c, path, { pattern: fp, mode: 'plain', nth: 0 });
  };
  const matches = list(r.matches);
  out.replaceChildren(
    matches.length
      ? h(
          'ul',
          { class: 'fp-matches' },
          matches.map((m) =>
            h(
              'li',
              { dataset: { fingerprint: m.fingerprint } },
              h('h3', {}, nt(m.fingerprint), h('span', { class: 'dim' }, ` · ${num(m.cases.length)} ${m.cases.length === 1 ? 'Fall' : 'Fälle'}`)),
              h(
                'ul',
                { class: 'case-list' },
                list(m.cases).map((id) => {
                  const x = fpCache.data.get(id);
                  const li = caseItem(x.c, { state: true });
                  const places = list(x.where.get(m.fingerprint));
                  li.append(
                    h('span', { class: 'fp-places' }, places.flatMap((p, i) => [i ? ', ' : ' · ', h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => open(x.c, p.path, m.fingerprint) }, `${p.path} (${num(p.count)})`)])),
                  );
                  return li;
                }),
              ),
            ),
          ),
        )
      : h('p', { class: 'hint', id: 'fp-nothing' }, here ? 'Kein anderer Fall hat einen dieser Fingerprints.' : 'Kein Fall hat einen dieser Fingerprints.'),
    list(r.common).length
      ? h('p', { class: 'hint', id: 'fp-common' }, 'Zu häufig, um etwas zu sagen (in mehr als ', num(r.ceiling), ' Fällen): ', nt(r.common.map((x) => `${x.fingerprint} (${num(x.cases)})`).join(', ')))
      : null,
    h('p', {}, h('button', { type: 'button', id: 'fp-reread', onclick: () => {
      fpCache = null;
      showElsewhere(what);
    } }, 'Fälle neu lesen')),
  );
}

// ── similar cases and their solutions ────────────────────────────────────────────────────────────────────────────
// As :Case similar and :Cases solutions: the cases of the work repo most like this one by their title, Summary.md and
// Notes.md (TF-IDF), and the solutions of the cases for a query. The tokens, the weighting, which file is a solution
// and the order come from the core (door `similar`, casedesk.web.similar).

/** What the searches need of each case, once read: `{ cases: st.cases, at, data: Map<id, {c, tf, title, solution}>, skipped }`. */
let simCache = null;

/** The id of a case for the searches: its path in the work repo, so a tie is ordered as Neovim orders it (by folder). */
const simId = (c) => st.cases?.paths?.get(caseKey(c)) ?? fpId(c);

/** The files of a case the searches read: Summary.md, Notes.md and the Markdown a solution may be (the core picks). */
async function similarFiles(handle) {
  const out = [];
  for (const name of ['Summary.md', 'Notes.md', 'Solution.md']) {
    const f = await childFile(handle, name).catch(() => null);
    if (f) out.push({ path: name, handle: f });
  }
  for (const dir of ['Solution', 'Solutions']) {
    const d = await childFolder(handle, dir).catch(() => null);
    if (d) {
      for await (const e of d.values()) if (e.kind === 'file' && /\.md$/i.test(e.name)) out.push({ path: `${dir}/${e.name}`, handle: e });
    }
  }
  return out;
}

/** Read every case once (shown in `status`); false when the dialog closed meanwhile. */
async function similarIndex(status, bar, alive) {
  if (simCache && simCache.cases === st.cases) return true;
  const all = [];
  for (const a of list(st.cases?.areas)) for (const g of list(a.groups)) for (const c of list(g.cases)) all.push(c);
  const data = new Map();
  bar.max = Math.max(1, all.length);
  let skipped = 0;
  for (const [i, c] of all.entries()) {
    if (!alive()) return false;
    status.textContent = `Fälle lesen: ${num(i)} von ${num(all.length)} …`;
    bar.value = i;
    const handle = st.cases.handles.get(caseKey(c));
    if (!handle) continue;
    const params = { op: 'case', files: [] };
    const blobs = [];
    try {
      const meta = await (await childFile(handle, '.case.json'))?.getFile();
      if (meta && meta.size <= MAX_META_BYTES) params.meta = blobs.push(new Uint8Array(await meta.arrayBuffer()));
    } catch {
      // a case without a readable sidecar has no title
    }
    for (const f of await similarFiles(handle).catch(() => [])) {
      try {
        const file = await f.handle.getFile();
        if (file.size > SEARCH_MAX_BYTES) {
          skipped++;
          continue;
        }
        params.files.push({ path: f.path, text: blobs.push(new Uint8Array(await file.arrayBuffer())) });
      } catch {
        // a file that went away is not read
      }
    }
    const r = await door('similar', params, blobs);
    data.set(simId(c), { c, tf: r.tf, title: r.title ?? '', solution: r.solution ?? null });
  }
  simCache = { cases: st.cases, at: Date.now(), data, skipped };
  return true;
}

/** Open a file of another case (or of this one) from the dialog. */
function openSimilarFile(c, path) {
  $('dialog').close();
  openSearchHit(c, path, null);
}

/** "Ähnliche Fälle und Lösungen …" from the overview of a case of the work repo. */
async function showSimilar() {
  const f = st.folder;
  const title = 'Ähnliche Fälle und Lösungen';
  const here = f?.case?.repoPath;
  if (!here || !st.cases?.handles) return dialog(title, h('p', { class: 'hint', id: 'sim-no-work' }, 'Nur für einen Fall aus dem Arbeits-Repo: erst auf der Startseite das Arbeits-Repo wählen und den Fall dort öffnen.'));
  const status = h('p', { class: 'hint', id: 'sim-status', role: 'status' }, 'Fälle lesen …');
  const bar = h('progress', { id: 'sim-progress', value: 0, max: 1, 'aria-labelledby': 'sim-status' });
  const out = h('div', { id: 'sim-results' });
  const body = h('div', { class: 'similar' }, status, bar, out);
  dialog(title, body);
  const alive = () => body.isConnected && $('dialog').open;
  if (!(await similarIndex(status, bar, alive))) return;
  bar.remove();
  const data = simCache.data;
  const left = simCache.skipped ? `, ${num(simCache.skipped)} Dateien über ${size(SEARCH_MAX_BYTES)} ausgelassen` : '';
  status.textContent = `${num(data.size)} Fälle gelesen (${formatWhen(simCache.at, pageLocale())})${left}.`;

  const r = await door('similar', { op: 'rank', cases: [...data].map(([id, x]) => ({ id, tf: x.tf })), id: here, n: 5 });
  if (!alive()) return;
  const solutionButton = (x) => (x.solution ? h('button', { type: 'button', class: 'link sim-solution', translate: 'no', onclick: () => openSimilarFile(x.c, x.solution.path) }, x.solution.path) : null);
  const reasons = {
    thin: `Zu wenig Text in Titel, Summary.md und Notes.md zum Vergleichen (${num(r.terms ?? 0)} verschiedene Begriffe, nötig ${num(r.min_terms)}).`,
    lonely: 'Kein Begriff dieses Falls ist selten genug, um zu vergleichen.',
    unknown: 'Dieser Fall ist nicht unter den gelesenen.',
  };
  const hits = list(r.hits);
  const similarPart = h(
    'section',
    { 'aria-labelledby': 'sim-cases-heading' },
    h('h3', { id: 'sim-cases-heading' }, 'Ähnliche Fälle'),
    r.error
      ? h('p', { class: 'hint', id: 'sim-cases-none' }, reasons[r.error] ?? r.error)
      : hits.length
        ? h(
            'ul',
            { class: 'case-list', id: 'sim-cases' },
            hits.map((hit) => {
              const x = data.get(hit.id);
              const li = caseItem(x.c, { state: true });
              li.dataset.id = hit.id;
              const sol = solutionButton(x);
              li.append(
                h('span', { class: 'dim' }, ` · ${num(Math.round(hit.permille / 10))} %`),
                h('span', { class: 'sim-terms' }, ' · gemeinsam: ', nt(list(hit.terms).join(', '))),
                sol ? h('span', {}, ' · Lösung: ', sol) : null,
              );
              return li;
            }),
          )
        : h('p', { class: 'hint', id: 'sim-cases-none' }, 'Kein anderer Fall teilt genug seltene Begriffe mit diesem.'),
  );

  const query = h('input', { type: 'search', id: 'sim-query', name: 'q', value: data.get(here)?.title ?? '' });
  const found = h('div', { id: 'sim-solutions-out' });
  const runSolutions = async () => {
    const docs = [];
    for (const [id, x] of data) {
      if (x.solution) docs.push({ id, short: String(x.c.short ?? ''), title: x.title, keywords: list(x.solution.keywords), text: x.solution.text, unconfirmed: x.solution.unconfirmed === true });
    }
    const a = await door('similar', { op: 'solutions', cases: docs, query: query.value });
    if (!alive()) return;
    const shown = list(a.hits).slice(0, 10);
    found.replaceChildren(
      a.error
        ? h('p', { class: 'hint', id: 'sim-solutions-none' }, 'In den Fällen gibt es noch keine Lösung.')
        : shown.length
          ? h(
              'ul',
              { class: 'case-list', id: 'sim-solutions' },
              shown.map((hit) => {
                const x = data.get(hit.id);
                const li = caseItem(x.c, { state: true });
                li.dataset.id = hit.id;
                li.append(
                  ' · ',
                  solutionButton(x),
                  hit.wanted ? h('span', { class: 'dim' }, ` · ${num(hit.matched)} von ${num(hit.wanted)} Begriffen`) : null,
                  hit.terms.length && hit.wanted ? h('span', { class: 'sim-terms' }, ': ', nt(hit.terms.join(', '))) : null,
                  hit.unconfirmed ? h('span', { class: 'dim sim-unconfirmed' }, ' · unbestätigt') : null,
                );
                return li;
              }),
            )
          : h('p', { class: 'hint', id: 'sim-solutions-none' }, 'Keine Lösung passt.'),
      list(a.hits).length > shown.length ? h('p', { class: 'hint' }, `die besten ${num(shown.length)} von ${num(list(a.hits).length)}`) : null,
    );
  };
  const solutionsPart = h(
    'section',
    { 'aria-labelledby': 'sim-solutions-heading' },
    h('h3', { id: 'sim-solutions-heading' }, 'Lösungen'),
    h(
      'search',
      {},
      h(
        'form',
        { id: 'sim-solutions-form', 'aria-labelledby': 'sim-solutions-heading', onsubmit: (ev) => (ev.preventDefault(), runSolutions()) },
        h('label', { for: 'sim-query' }, 'Lösungen suchen nach (wie ', nt(':Cases solutions'), ')'),
        h('div', { class: 'sim-query-row' }, query, ' ', h('button', { type: 'submit', id: 'sim-solutions-run' }, 'Suchen')),
      ),
    ),
    found,
  );
  out.replaceChildren(
    similarPart,
    solutionsPart,
    h('p', {}, h('button', { type: 'button', id: 'sim-reread', onclick: () => {
      simCache = null;
      showSimilar();
    } }, 'Fälle neu lesen')),
  );
  await runSolutions();
}

// ── the view ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** What is open and where the cursor is, to restore after a new view. */
function snapshot() {
  const open = [];
  const walk = (nodes) => {
    for (const n of nodes) {
      if (n.open) {
        open.push(n.id);
        walk(n.children ?? []);
      }
    }
  };
  walk(st.rows);
  return { open, cursor: st.flat[st.cursor]?.id };
}

async function refreshView({ keep = true } = {}) {
  if (!st.open) return;
  const snap = keep ? snapshot() : { open: [], cursor: null };
  const s = st.settings;
  const v = await door('view', {
    time: viewTime(),
    repeats: s.repeats,
    filters: st.filters,
    delta_ms: s.delta_ms,
    gap_minutes: s.gap_minutes,
  });
  // the timeline does not change with the filters: asked again for another clock or another log
  if (s.timeline && st.timelineKey !== viewTime()) {
    st.timeline = (await door('timeline', { tz: viewTime() })).timeline;
    st.timelineKey = viewTime();
  }
  st.byId = new Map();
  st.rows = list(v.rows).map((r) => node(r, 0, null));
  st.groups = v.groups;
  st.status = v.status;
  st.flat = [...st.rows];
  // unfold again what was open, level by level
  let todo = snap.open.filter((id) => st.byId.has(id));
  const done = new Set();
  while (todo.length) {
    const nodes = todo.map((id) => st.byId.get(id)).filter((n) => n && n.expandable);
    if (!nodes.length) break;
    await loadChildren(nodes);
    for (const n of nodes) {
      n.open = true;
      done.add(n.id);
    }
    todo = snap.open.filter((id) => !done.has(id) && st.byId.has(id));
  }
  st.flat = flatten(st.rows);
  const at = snap.cursor ? st.flat.findIndex((n) => n.id === snap.cursor) : -1;
  st.cursor = at >= 0 ? at : 0;
  renderLog();
  renderSidebar();
  renderStatus();
}

function node(r, depth, parent) {
  const n = { ...r, depth, parent, open: false, children: null };
  st.byId.set(n.id, n);
  return n;
}

function flatten(nodes, out = []) {
  for (const n of nodes) {
    out.push(n);
    if (n.open && n.children) flatten(n.children, out);
  }
  return out;
}

/** Load the children of `nodes` that have none yet, in one call. */
async function loadChildren(nodes, force = false) {
  const need = nodes.filter((n) => n.expandable && (force || !n.children));
  if (!need.length) return;
  const r = await door('children', { ids: need.map((n) => n.id), mode: st.settings.mode });
  const byId = new Map(need.map((n) => [n.id, n]));
  for (const { id, children } of list(r.nodes)) {
    const n = byId.get(id);
    if (n) n.children = list(children).map((c) => node({ ...c, type: 'body' }, n.depth + 1, n));
  }
}

// ── rendering ────────────────────────────────────────────────────────────────────────────────────────────────────

function renderWhere() {
  const parts = [];
  if (st.folder) parts.push(st.folder.caseName);
  if (st.open) parts.push(st.open.paths.map((p) => p.split('/').at(-1)).join(' + '));
  $('where').textContent = parts.join(' · ');
  // the title goes into the browser's history with every entry: it names the view, the case stays on the page
  document.title = viewTitle(navShown);
}

function renderStart() {
  const recent = st.recentList ?? [];
  $('log').replaceChildren(
    h(
      'div',
      { class: 'start' },
      h('h1', {}, 'casedesk — Lesekopie von Fall-Logs'),
      h(
        'p',
        { class: 'hint' },
        'Fallordner wählen, dann ein Log aus assets/. Die Seite liest nur den gewählten Ordner, schickt nichts ins Netz ' +
          'und speichert keine Inhalte im Browser (nur den Ordner-Verweis und Ansichtseinstellungen).',
      ),
      pendingNotice(),
      h('button', { type: 'button', id: 'pick', class: 'primary', onclick: () => chooseFolder() }, 'Fallordner wählen …'),
      casesSection(),
      recent.length
        ? h(
            'div',
            { class: 'recent' },
            h('h2', {}, 'Zuletzt benutzt'),
            h('ul', {}, recent.map((r) => h('li', {}, h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => openRecent(r) }, r.name)))),
          )
        : null,
      h('p', { class: 'hint small', translate: 'no' }, `Build ${PAGE.build} · ${PAGE.engine}`),
    ),
  );
  renderSidebar();
  renderStatus();
}

/** After a reload into a view whose folder the browser asks for again: one click gives the view back. */
function pendingNotice() {
  const r = navPending && (st.recentList ?? []).find((x) => x.id === navPending.folder);
  if (!r) return null;
  return h(
    'div',
    { class: 'pending', role: 'status' },
    h('p', {}, 'Die Ansicht vor dem Neuladen braucht den Zugriff auf ', nt(r.name), ' wieder.'),
    h('button', { type: 'button', id: 'grant-pending', class: 'primary', onclick: () => grantPending() }, 'Zugriff erlauben und weiter'),
  );
}

function lnumWidth() {
  let max = 1;
  for (const r of st.rows) if (r.src > max) max = r.src;
  return String(max).length;
}

function rowEl(n, width) {
  const mark = n.expandable ? (n.open ? '▾' : '▸') : ' ';
  const attrs = { class: 'row', role: 'treeitem', dataset: { id: n.id }, 'aria-level': String(n.depth + 1) };
  if (n.expandable) attrs['aria-expanded'] = String(n.open);
  if (n.type === 'gap') {
    attrs.class += ' gap';
    return h('div', attrs, h('span', { class: 'lnum' }, ' '.repeat(width)), ' ', h('span', { class: 'gapline' }, n.label));
  }
  if (n.type === 'entry') {
    attrs.class += ' entry' + (n.class ? ` lvl-${n.class}` : '') + (st.marks.includes(n.pos) ? ' marked' : '');
    const known = list(n.known);
    const items = st.open?.summary.catalog ? list(st.open.summary.catalog.items) : [];
    const first = known.length ? items.find((x) => x.index === known[0]) : null;
    return h(
      'div',
      attrs,
      h('span', { class: 'lnum' }, String(n.src).padStart(width)),
      ' ',
      h('span', { class: 'mark', onclick: (ev) => (ev.stopPropagation(), toggle(n)) }, mark),
      ' ',
      h('span', { class: 'time' }, n.time ?? ''),
      '  ',
      h('span', { class: 'kind' }, n.kind ?? ''),
      '  ',
      n.tag ? h('span', { class: 'tag' }, n.tag + '  ') : null,
      n.rep ? h('span', { class: 'rep' }, n.rep + '  ') : null,
      n.source ? h('span', { class: 'source' }, n.source + '  ') : null,
      st.marks.includes(n.pos) ? markSign() : null,
      h('span', { class: 'text' }, n.text),
      n.note ? h('span', { class: 'note' }, '  ⚠ ' + n.note) : null,
      n.delta ? h('span', { class: 'delta' }, '  ' + n.delta) : null,
      first ? h('span', { class: 'known', title: first.explain }, `  ⚑ known: ${first.title}${known.length > 1 ? ` +${known.length - 1}` : ''}`) : null,
    );
  }
  attrs.class += ' body';
  const label = h('span', { class: 'label' + (n.hl ? ' hl-' + n.hl : '') });
  for (const p of pieces(n.label, n.spans)) label.append(p.group ? h('span', { class: 'hl-' + p.group }, p.text) : p.text);
  return h(
    'div',
    attrs,
    h('span', { class: 'lnum' }, ' '.repeat(width)),
    ' '.repeat(1 + 2 * (n.depth - 1)) + ' ',
    h('span', { class: 'mark', onclick: (ev) => (ev.stopPropagation(), toggle(n)) }, mark),
    ' ',
    label,
  );
}

function renderLog() {
  const log = $('log');
  if (!st.open) return showLogPicker();
  const width = lnumWidth();
  const s = st.open.summary;
  const head = h(
    'div',
    { class: 'loghead' },
    h('span', { class: 'format', translate: 'no' }, s.known || s.merged ? s.format.label : 'unknown format'),
    s.confidence && !s.merged ? h('span', { class: 'dim' }, ` (${s.confidence})`) : null,
    h('span', { class: 'dim' }, ` · ${num(s.lines)} Zeilen · ${num(s.entries)} ${s.report ? 'Abschnitte' : 'Einträge'}`),
    s.header ? h('span', { class: 'dim', translate: 'no' }, ` · ${s.header}`) : null,
  );
  const rows = h('div', { class: 'rows', id: 'rows', translate: 'no' });
  for (const n of st.flat) {
    n.el = rowEl(n, width);
    rows.append(n.el);
  }
  log.replaceChildren(head, ...(st.settings.timeline && st.timeline ? [timelineEl(st.timeline)] : []), ...(st.range ? [rangeNote()] : []), rows);
  if (!st.flat.length) rows.append(h('div', { class: 'empty' }, 'Kein Eintrag (Filter?)'));
  rows.onclick = (ev) => {
    const el = ev.target.closest('.row');
    if (!el) return;
    const i = st.flat.findIndex((n) => n.id === el.dataset.id);
    if (i >= 0) setCursor(i);
  };
  rows.ondblclick = (ev) => {
    const el = ev.target.closest('.row');
    const n = el && st.byId.get(el.dataset.id);
    if (n) toggle(n);
  };
  setCursor(Math.min(st.cursor, Math.max(0, st.flat.length - 1)), false);
}

function setCursor(i, scroll = true) {
  if (!st.flat.length) return;
  i = Math.max(0, Math.min(st.flat.length - 1, i));
  st.flat[st.cursor]?.el?.classList.remove('cursor');
  st.cursor = i;
  const el = st.flat[i].el;
  if (el) {
    el.classList.add('cursor');
    if (scroll) el.scrollIntoView({ block: 'nearest' });
  }
}

/** Re-draw one node's row and its open subtree in place. */
function redraw(n) {
  const width = lnumWidth();
  const at = st.flat.indexOf(n);
  if (at < 0) return;
  // the rows below n that belong to it
  let end = at + 1;
  while (end < st.flat.length && isBelow(st.flat[end], n)) end++;
  for (let k = at + 1; k < end; k++) st.flat[k].el?.remove();
  const fresh = flatten([n]);
  const old = n.el;
  for (const m of fresh) m.el = rowEl(m, width);
  old.replaceWith(...fresh.map((m) => m.el));
  st.flat.splice(at, end - at, ...fresh);
  // the cursor stays on its row: below the subtree it moves by what the subtree grew, inside a folded one it goes to n
  const cur = st.cursor;
  if (cur >= end) st.cursor = cur + fresh.length - (end - at);
  else if (cur > at && cur >= at + fresh.length) st.cursor = at;
  for (const el of document.querySelectorAll('#rows .row.cursor')) el.classList.remove('cursor');
  st.flat[st.cursor]?.el?.classList.add('cursor');
}

function isBelow(m, n) {
  for (let p = m.parent; p; p = p.parent) if (p === n) return true;
  return false;
}

async function toggle(n, want) {
  if (!n?.expandable) return;
  const open = want ?? !n.open;
  if (open === n.open) return;
  if (open) {
    await busy(() => loadChildren([n]));
    // a failed load leaves the row folded (the status line says why)
    if (!n.children) return;
  }
  n.open = open;
  redraw(n);
}

/** The entry row a row belongs to (itself for an entry). */
function entryOf(n) {
  let e = n;
  while (e?.parent) e = e.parent;
  return e;
}

async function openAll() {
  if (!st.open) return;
  const nodes = st.rows.filter((n) => n.expandable);
  if (nodes.length > MAX_OPEN_ALL) return say(`Mehr als ${MAX_OPEN_ALL} Einträge: erst filtern, dann aufklappen`);
  await busy(async () => {
    await loadChildren(nodes);
    for (const n of nodes) n.open = true;
    const cur = st.flat[st.cursor];
    st.flat = flatten(st.rows);
    st.cursor = Math.max(0, st.flat.indexOf(cur));
    renderLog();
  });
}

function closeAll() {
  if (!st.open) return;
  const walk = (nodes) => {
    for (const n of nodes) {
      n.open = false;
      if (n.children) walk(n.children);
    }
  };
  const cur = entryOf(st.flat[st.cursor]);
  walk(st.rows);
  st.flat = flatten(st.rows);
  st.cursor = Math.max(0, st.flat.indexOf(cur));
  renderLog();
}

function renderSidebar() {
  const side = $('side-body');
  if (!side) return;
  if ((!st.open || !st.groups) && st.docLinks) {
    side.replaceChildren(docLinksPanel(st.docLinks));
    return;
  }
  if (!st.open || !st.groups) {
    side.replaceChildren(h('div', { class: 'side-empty' }, h('h2', {}, 'Treffer'), h('p', { class: 'hint' }, 'Ein Log öffnen, dann stehen hier Fehler, Warnungen, Exceptions, Lücken, Wiederholungen und bekannte Meldungen. Beim Ansehen einer Datei stehen hier ihre Links.')));
    return;
  }
  const out = [h('h2', {}, 'Treffer')];
  for (const [key, title] of GROUPS) {
    const entries = list(st.groups[key]);
    if (key === 'known' && !st.open.summary.catalog) {
      out.push(h('details', { class: 'group', dataset: { group: key } }, h('summary', {}, `${title} (kein Katalog)`), h('p', { class: 'hint' }, 'Katalog → Katalog-Datei wählen …')));
      continue;
    }
    const count = key === 'known' ? entries.reduce((n, g) => n + list(g.rows).length, 0) : entries.length;
    const details = h('details', { class: 'group', dataset: { group: key }, open: count > 0 && key !== 'repeats' ? true : undefined }, h('summary', {}, `${title} (${num(count)})`));
    if (count === 0) {
      details.append(h('p', { class: 'hint' }, 'Keine Treffer.'));
    } else if (key === 'known') {
      for (const g of entries) details.append(knownBlock(g));
    } else {
      const ul = h('ul', {});
      for (const r of entries) ul.append(h('li', {}, jumpButton(r.id, r.time ? `${r.time}  ${r.text ?? r.label}` : (r.text ?? r.label))));
      details.append(ul);
    }
    out.push(details);
  }
  side.replaceChildren(...out);
}

/**
 * The links of the file on show, for the side bar: those of a drawn document (Markdown, Word, PowerPoint) taken from the
 * drawing, so a click does what a click in the document does; the `http(s)` addresses of a text. `null` clears them.
 * @param {string | null} name
 * @param {{ box?: Element, text?: string }} from
 */
function setDocLinks(name, { box = null, text = null } = {}) {
  if (name === null) {
    st.docLinks = null;
    return renderSidebar();
  }
  const links = [];
  const seen = new Set();
  const add = (key, link) => {
    if (seen.has(key)) return;
    seen.add(key);
    links.push(link);
  };
  if (box) {
    for (const a of box.querySelectorAll('a')) {
      const label = a.textContent.trim() || a.title || a.getAttribute('href');
      // each target once, under the label it has first
      if (a.classList.contains('doc-ref')) add(`ref ${a.title}`, { text: label, target: a.title, follow: () => a.click() });
      else if (a.getAttribute('href')) add(`href ${a.getAttribute('href')}`, { text: label, href: a.getAttribute('href') });
    }
  }
  if (text) {
    for (const m of text.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)) {
      // the sentence's comma or full stop after an address is not part of it
      const url = m[0].replace(/[.,;:!?]+$/, '');
      add(`href ${url}`, { text: url, href: url });
    }
  }
  st.docLinks = { name, links };
  renderSidebar();
}

/** The links of the file the preview `pane` shows: its drawn document, else the addresses of its text. */
function showPaneLinks(pane, path) {
  setDocLinks(path, { box: pane.querySelector('.doc-body'), text: pane.querySelector('pre.asset-text')?.textContent ?? null });
}

function docLinksPanel(d) {
  const items = d.links.map((l) =>
    h(
      'li',
      {},
      l.href
        ? h('a', { href: l.href, target: '_blank', rel: 'noopener noreferrer', translate: 'no', title: l.href }, l.text)
        : h('button', { type: 'button', class: 'jump', translate: 'no', title: l.target, onclick: () => l.follow() }, l.text),
    ),
  );
  return h(
    'div',
    { class: 'doc-links', id: 'doc-links' },
    h('h2', {}, `Links (${num(d.links.length)})`),
    h('p', { class: 'hint', translate: 'no' }, d.name),
    items.length ? h('ul', {}, items) : h('p', { class: 'hint' }, 'Die Datei enthält keine Links.'),
  );
}

function jumpButton(id, label) {
  return h('button', { type: 'button', class: 'jump', title: label, translate: 'no', onclick: () => jumpTo(id) }, label);
}

function knownBlock(g) {
  const links = list(g.links).map((l) => {
    const k = linkKind(l);
    if (k.kind === 'url') return h('a', { href: k.href, target: '_blank', rel: 'noopener noreferrer' }, k.text);
    return h('span', { class: k.kind }, k.kind === 'case' ? `Fall ${k.text}` : k.text);
  });
  const refs = knownRefs(g).map((r) =>
    h(
      'div',
      { class: 'ref' },
      `${r.label}: `,
      r.kind === 'url' ? h('a', { href: r.href, target: '_blank', rel: 'noopener noreferrer' }, r.text) : h('span', { class: r.kind }, r.text),
    ),
  );
  const block = h(
    'div',
    { class: `known-item sev-${g.severity}`, dataset: { known: g.id } },
    h(
      'div',
      { class: 'known-title' },
      `✱ ${g.title}`,
      h('span', { class: 'dim' }, ` · ${g.severity}`),
      catalogWritable() ? h('button', { type: 'button', class: 'known-change', 'aria-label': `Eintrag ${g.id} ändern`, onclick: () => showChangeKnown(g.id) }, 'Ändern …') : null,
    ),
    g.explain ? h('div', { class: 'explain' }, g.explain) : null,
    links.length ? h('div', { class: 'links' }, ...links.flatMap((a, i) => (i ? [' · ', a] : [a]))) : null,
    ...refs,
  );
  const ul = h('ul', {});
  for (const r of list(g.rows)) ul.append(h('li', {}, jumpButton(r.id, `${r.time}  ${r.text}`)));
  block.append(ul);
  return block;
}

function renderStatus() {
  const bar = $('status');
  if (!bar) return;
  const parts = [];
  const s = st.status;
  if (st.open && s) {
    parts.push(st.open.summary.format.label);
    parts.push(`${num(s.shown)}/${num(s.total)} Einträge`);
    if (s.filter) parts.push(`Filter: ${s.filter}`);
    const t = TIME_MODES.find(([m]) => m === s.time)?.[1] ?? s.time;
    parts.push(`Zeit: ${t}${s.unzoned ? ` (${num(s.unzoned)} ohne Zone, wie geschrieben)` : ''}`);
    parts.push(`Seitenquelltext: ${st.settings.mode}`);
    if (!st.settings.repeats) parts.push('ungefaltet');
  }
  bar.replaceChildren(h('span', { class: 'facts' }, parts.join(' · ')), h('span', { class: 'message', id: 'message' }, st.message));
}

// ── actions ──────────────────────────────────────────────────────────────────────────────────────────────────────

async function setTime(m) {
  st.timeOverride = null;
  st.settings.time = m;
  saveSettings();
  await busy(() => refreshView());
}

async function toggleRepeats() {
  st.settings.repeats = !st.settings.repeats;
  saveSettings();
  await busy(() => refreshView());
}

/** A new page source mode: every page source node loaded so far gets its rows again, the folded ones too. */
async function setMode(m) {
  st.settings.mode = m;
  saveSettings();
  if (!st.open) return renderStatus();
  await busy(async () => {
    const loaded = [...st.byId.values()].filter((n) => n.pagesource && n.children);
    if (loaded.length) {
      // drop what hangs below them, then load in the new mode
      for (const n of loaded) {
        for (const c of n.children) forget(c);
      }
      await loadChildren(loaded, true);
      for (const n of loaded) if (n.open && n.el?.isConnected) redraw(n);
    } else {
      await door('children', { ids: [], mode: m });
    }
    renderStatus();
  });
  say(`Seitenquelltext: ${m}`);
}

function forget(n) {
  st.byId.delete(n.id);
  for (const c of n.children ?? []) forget(c);
}

/** Add a clause and show the view; true when the core took it. A refusal goes to `onError`, else to the status line. */
async function addFilter(clause, onError) {
  const before = st.filters;
  st.filters = [...before, clause];
  const shown = await busy(async () => {
    await refreshView();
    return true;
  }, onError);
  // a filter the core refuses would make every later view fail: it goes again (the message says why)
  if (!shown) st.filters = before;
  return Boolean(shown);
}

async function popFilter() {
  if (!st.filters.length) return say('Kein Filter zum Zurücknehmen');
  st.filters = st.filters.slice(0, -1);
  await busy(() => refreshView());
}

async function clearFilters() {
  if (!st.filters.length) return say('Kein Filter aktiv');
  st.filters = [];
  await busy(() => refreshView());
}

function toggleSidebar() {
  st.settings.sidebar = !st.settings.sidebar;
  saveSettings();
  applySidebar();
}

/** Move to the row `id` (a side bar jump): its entry is a top-level row, always shown. */
// ── the time range ───────────────────────────────────────────────────────────────────────────────────────────────
//
// Only the entries between two times (`gz` in Neovim, door `range`, `lib.lua.logview.range`): typed as the core reads
// it, or a click on a column of the timeline. The range holds until another log is opened; the timeline then shows the
// columns of the range, so a click there zooms in.

/** Set a range (`{ text, cursor, tz }` or `{ from, to, tz }`) and show it; a refusal of the core throws. */
async function setRange(params) {
  const r = await door('range', params);
  st.range = r.range;
  st.timelineKey = null;
  await refreshView();
  say(`Zeitraum ${st.range.label}: ${num(st.range.kept)} von ${num(st.range.total)} Einträgen`);
}

async function clearRange() {
  if (!st.range) return;
  await door('range', { clear: true });
  st.range = null;
  st.timelineKey = null;
  await refreshView();
  say('Zeitraum aufgehoben: alle Einträge');
}

/** The column of the timeline under a click on a lane: its range. */
function rangeFromLane(ev, t) {
  const box = ev.currentTarget.getBoundingClientRect();
  const n = list(t.buckets).length;
  if (!n || box.width <= 0) return;
  const i = Math.min(n - 1, Math.max(0, Math.floor(((ev.clientX - box.left) / box.width) * n)));
  const from = t.buckets[i].from;
  busy(() => setRange({ from, to: from + t.step, tz: t.mode }));
}

/** The range in force, above the rows, with the way back. */
function rangeNote() {
  const r = st.range;
  return h(
    'div',
    { class: 'range-note', id: 'range-note', role: 'status' },
    'Zeitraum ',
    h('strong', { translate: 'no' }, r.label),
    ` · ${num(r.kept)} von ${num(r.total)} Einträgen `,
    h('button', { type: 'button', id: 'range-clear', onclick: () => busy(() => clearRange()) }, 'Zeitraum aufheben'),
  );
}

function showRangeDialog() {
  if (!st.open) return;
  const input = h('input', { id: 'range-text', type: 'text', size: '32', autocomplete: 'off', spellcheck: 'false', translate: 'no' });
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Zeigen');
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      class: 'filter-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        clearFieldError(input);
        const text = input.value.trim();
        if (!text) return fieldErrors([[input, 'Bitte einen Zeitraum eintragen, etwa 00:00-01:00.']]);
        submit.disabled = true;
        let ok = true;
        try {
          await setRange({ text, tz: viewTime(), cursor: st.flat[st.cursor]?.pos ?? null });
        } catch (e) {
          ok = false;
          fieldErrors([[input, errText(e).replace(/^Error: (bad_request: )?/, '')]]);
        }
        submit.disabled = false;
        if (ok) {
          dialogDirty = null;
          $('dialog').close();
        }
      },
    },
    h('label', {}, 'Zeitraum ', input),
    h('p', { class: 'hint' }, 'Wie gz in Neovim, auf der Uhr der Ansicht: 00:00-01:00 (am ersten Tag des Logs), 24:00-25:00 (am Tag danach), 2026-10-30 23:00.. (ab da), +2h (ab dem Eintrag unter dem Cursor).'),
    h('div', { class: 'buttons' }, submit, h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog('Zeitraum', form, () => input.value.trim() !== '');
  input.focus();
}

// ── the timeline ─────────────────────────────────────────────────────────────────────────────────────────────────
//
// What happened when, from the times of the entries (door `timeline`, `lib.lua.logview.timeline`, the same model as
// `gl` in Neovim): the entries of each column as bars, a lane per log of a merge, errors and warnings in their colours,
// the events (errors, known messages, gaps, sessions, slow requests) as marks that jump to their entry.

function toggleTimeline() {
  st.settings.timeline = !st.settings.timeline;
  saveSettings();
  if (st.settings.timeline) st.timelineKey = null;
  if (st.open) refreshView();
}

/** `5 min`, `1 h`, `2 d`: the length of a column. */
function stepText(ms) {
  if (ms % 86400000 === 0) return `${ms / 86400000} d`;
  if (ms % 3600000 === 0) return `${ms / 3600000} h`;
  if (ms % 60000 === 0) return `${ms / 60000} min`;
  return `${Math.round(ms / 1000)} s`;
}

function timelineEl(t) {
  const lay = timelineLayout(t);
  const clock = (ms) => timelineClock(ms, t.mode, { undated: t.undated === true, withDay: true });
  const place = (el, x, w, hgt) => {
    el.style.insetInlineStart = `${x}%`;
    if (w !== undefined) el.style.inlineSize = `max(1px, calc(${w}% - 1px))`;
    if (hgt !== undefined) el.style.blockSize = `${hgt}%`;
    return el;
  };
  const lanes = lay.lanes.map((l) =>
    h(
      'div',
      { class: 'tl-row' },
      h('span', { class: 'tl-label', translate: 'no' }, l.tag ?? 'Einträge'),
      h('div', { class: 'tl-track tl-lane', title: 'Klick: nur die Einträge dieser Spalte', onclick: (ev) => rangeFromLane(ev, t) }, l.bars.map((b) => place(h('span', { class: 'tl-bar', title: `${clock(b.from)}: ${num(b.n)} Einträge` }), b.x, b.w, b.h))),
    ),
  );
  const levels = h(
    'div',
    { class: 'tl-row' },
    h('span', { class: 'tl-label' }, 'Fehler'),
    h('div', { class: 'tl-track tl-levels' }, lay.levels.map((b) => place(h('span', { class: `tl-level kind-${b.kind}`, title: `${num(b.errors)} Fehler, ${num(b.warns)} Warnungen` }), b.x, b.w, b.h))),
  );
  const marks = h(
    'div',
    { class: 'tl-row' },
    h('span', { class: 'tl-label' }, 'Ereignisse'),
    h(
      'div',
      { class: 'tl-track tl-marks' },
      lay.marks.map((ev) => {
        const what = `${TIMELINE_WORDS[ev.kind] ?? ev.kind} ${clock(ev.t)}${ev.tag ? ` (${ev.tag})` : ''}${ev.count > 1 ? `, ${num(ev.count)}×` : ''}: ${ev.text ?? ''}`;
        const b = h('button', { type: 'button', class: `tl-mark kind-${ev.kind}`, title: what, 'aria-label': what, 'data-pos': String(ev.pos), onclick: () => jumpToPos(ev.pos) });
        b.style.insetInlineStart = `calc(${ev.x}% - 12px)`;
        return b;
      }),
    ),
  );
  const axis = h('div', { class: 'tl-row' }, h('span', { class: 'tl-label' }), h('div', { class: 'tl-track tl-axis' }, lay.ticks.map((k) => place(h('span', { class: 'tl-tick' }, k.text), k.x))));
  const facts = [`${num(t.total)} ${t.total === 1 ? 'Eintrag' : 'Einträge'} mit Zeit`, `Spalte ${stepText(t.step)}`, `${num(t.errors)} Fehler`, `${num(t.warns)} ${t.warns === 1 ? 'Warnung' : 'Warnungen'}`];
  if (t.untimed) facts.push(`${num(t.untimed)} ohne Zeit`);
  if (t.events_dropped) facts.push(`${num(t.events_dropped)} Ereignisse nicht gezeigt`);
  return h('figure', { class: 'timeline', id: 'timeline' }, h('figcaption', { class: 'dim' }, `Zeitstrahl (${clock(t.from)} – ${clock(t.to)}) · ${facts.join(' · ')}`), lanes, levels, marks, axis);
}

/** The row of an entry by its position in the log; inside a fold or behind a filter, the row before it. */
function jumpToPos(pos) {
  let best = -1;
  for (let i = 0; i < st.flat.length; i++) {
    const n = st.flat[i];
    if (n.depth === 0 && typeof n.pos === 'number' && n.pos <= pos) best = i;
  }
  if (best < 0) return say('Der Eintrag ist nicht zu sehen (Filter?)');
  jumpTo(st.flat[best].id);
  if (st.flat[best].pos !== pos) say(`Eintrag ${num(pos)} ist gefaltet oder gefiltert: der Eintrag davor`);
}

function jumpTo(id) {
  const i = st.flat.findIndex((n) => n.id === id);
  if (i < 0) return say('Der Eintrag ist nicht zu sehen (Filter?)');
  setCursor(i, false);
  st.flat[i].el?.scrollIntoView({ block: 'center' });
  $('log').focus({ preventScroll: true });
}

const JUMPS = {
  next_error: [1, (n) => n.class === 'error' || n.class === 'fatal', 'Kein weiterer Fehler'],
  prev_error: [-1, (n) => n.class === 'error' || n.class === 'fatal', 'Kein früherer Fehler'],
  next_warn: [1, (n) => n.class === 'warn', 'Keine weitere Warnung'],
  prev_warn: [-1, (n) => n.class === 'warn', 'Keine frühere Warnung'],
  next_request: [1, (n) => n.request === true, 'Kein weiterer Request'],
  prev_request: [-1, (n) => n.request === true, 'Kein früherer Request'],
  next_known: [1, (n) => list(n.known).length > 0, 'Keine weitere bekannte Meldung'],
  prev_known: [-1, (n) => list(n.known).length > 0, 'Keine frühere bekannte Meldung'],
  next_gap: [1, (n) => n.type === 'gap', 'Keine weitere Lücke'],
  prev_gap: [-1, (n) => n.type === 'gap', 'Keine frühere Lücke'],
};

function jump(action) {
  if (!st.open) return;
  const [step, test, none] = JUMPS[action];
  for (let i = st.cursor + step; i >= 0 && i < st.flat.length; i += step) {
    const n = st.flat[i];
    if (n.depth === 0 && test(n)) {
      setCursor(i);
      if (action.endsWith('_known')) explainKnown(n);
      else say('');
      return;
    }
  }
  say(action.endsWith('_known') && !st.open.summary.catalog ? 'Kein Katalog gewählt (Katalog → Katalog-Datei wählen …)' : none);
}

function explainKnown(n) {
  const items = list(st.open?.summary.catalog?.items);
  const texts = list(n.known).map((k) => items.find((x) => x.index === k)).filter(Boolean);
  say(texts.map((x) => `known: ${x.title} [${x.severity}]`).join(' · '));
}

async function showOriginal() {
  const n = st.flat[st.cursor];
  if (!n || !st.open) return;
  const e = entryOf(n);
  const from = n.type === 'body' && typeof n.src === 'number' ? n.src : e.src;
  const to = n.type === 'body' ? from : (e.src_end ?? e.src);
  const r = await busy(() => door('original', { from, to, file: typeof e.file === 'number' ? e.file : 1 }));
  if (!r) return;
  const width = String(r.to).length;
  const text = list(r.lines).map((l, k) => `${String(r.from + k).padStart(width)}  ${l}`).join('\n');
  dialog([nt(r.name), `, Zeilen ${num(r.from)}–${num(r.to)}${r.to - r.from + 1 < to - from + 1 ? ` (von ${num(to - from + 1)})` : ''}`], h('pre', { class: 'original' }, text));
}

// ── log diff ─────────────────────────────────────────────────────────────────────────────────────────────────────
//
// `:Case log diff` (door `log_diff`, `casedesk.web.logdiff`): two logs one line per entry (two ticked in the list of
// the case), or two entries marked with m in the reading copy (gd), in full. IDs, times and numbers are masked; the
// hunks come from the core, so the page counts what Neovim counts. A line of a log jumps into its reading copy.

/** The sign beside the text of an entry marked for the diff: a mark that is not a colour alone. */
function markSign() {
  return h('span', { class: 'marked-sign', title: 'Markiert für den Vergleich (gd)' }, '◆ ');
}

/** Mark the entry of node `n` for the diff, or take its mark away; a third mark pushes the oldest out (as Neovim). */
function toggleMark(n) {
  const e = entryOf(n);
  if (typeof e?.pos !== 'number') return;
  const at = st.marks.indexOf(e.pos);
  if (at >= 0) st.marks.splice(at, 1);
  else {
    st.marks.push(e.pos);
    if (st.marks.length > 2) st.marks.shift();
  }
  for (const x of st.flat) {
    if (x.depth !== 0 || !x.el) continue;
    const on = st.marks.includes(x.pos);
    x.el.classList.toggle('marked', on);
    const sign = x.el.querySelector('.marked-sign');
    if (on && !sign) x.el.querySelector('.text')?.before(markSign());
    if (!on) sign?.remove();
  }
  say(st.marks.length < 2 ? `${num(st.marks.length)} von 2 Einträgen markiert (m)` : '2 Einträge markiert: gd vergleicht sie');
}

/** Compare the two marked entries. */
async function diffMarked(bounds = false) {
  if (!st.open) return;
  if (st.marks.length < 2) return say(`Mit m zuerst zwei Einträge markieren (${num(st.marks.length)} markiert)`);
  const marks = [...st.marks];
  const r = await busy(() => door('log_diff', { op: 'entries', entries: marks, bounds }));
  if (r) showLogDiff(r, { marks, bounds, again: (b) => diffMarked(b) });
}

/** The bytes of a log of the list, with the size checks of `openLogs`. */
async function logBytes(l) {
  if (typeof l.size === 'number' && l.size > MAX_LOG_BYTES) throw new Error(`${l.path}: entpackt größer als ${size(MAX_LOG_BYTES)}`);
  const file = await l.handle.getFile();
  if (file.size > MAX_LOG_BYTES) throw new Error(`${l.path}: größer als ${size(MAX_LOG_BYTES)}`);
  return new Uint8Array(await file.arrayBuffer());
}

/** Compare two logs of the case, one line per entry. */
async function diffLogs(chosen, bounds = false) {
  const r = await busy(async () => {
    const blobs = [];
    for (const l of chosen) blobs.push(await logBytes(l));
    const logs = chosen.map((l, i) => ({ name: l.name ?? l.path.split('/').at(-1), blob: i + 1 }));
    return door('log_diff', { op: 'files', logs, bounds }, blobs);
  });
  if (r) showLogDiff(r, { logs: chosen, bounds, again: (b) => diffLogs(chosen, b) });
}

/** Into the reading copy of `l` (opened unless it is open alone), at entry `pos`. */
async function jumpIntoLog(l, pos) {
  $('dialog').close();
  const open = st.open && st.open.paths.length === 1 && st.open.paths[0] === l.path;
  if (!open) await openLogs([l]);
  if (st.open?.paths[0] === l.path) jumpToPos(pos);
}

const DIFF_KIND = { left: 'nur links', right: 'nur rechts', changed: 'geändert' };

/** The hunks of a `log_diff` answer: the numbers, then each hunk with its lines on two sides. */
function showLogDiff(r, ctx) {
  const c = r.counts;
  const facts = [`${num(c.only_left)} nur links`, `${num(c.only_right)} nur rechts`, `${num(c.changed)} geändert`, `${num(c.same)} gleich`];
  const bounds = h('input', { type: 'checkbox', id: 'logdiff-bounds', checked: ctx.bounds, onchange: () => ($('dialog').close(), ctx.again(bounds.checked)) });
  /** One side of a hunk: its lines, a line of a log a jump into its reading copy. */
  const side = (lines, more, which, sign) => {
    const items = list(lines).map((l) => {
      const text = `${sign} ${l.text}`;
      if (ctx.logs && typeof l.entry === 'number') {
        return h(
          'li',
          {},
          h('button', { type: 'button', class: 'link', translate: 'no', title: `Zeile ${num(l.line)} in der Lesekopie`, onclick: () => jumpIntoLog(ctx.logs[which], l.entry) }, text),
        );
      }
      return h('li', { translate: 'no' }, text);
    });
    if (more > 0) items.push(h('li', { class: 'dim' }, `… ${num(more)} Zeilen mehr`));
    return h('ul', { class: `logdiff-side ${which === 0 ? 'left' : 'right'}`, 'aria-label': which === 0 ? r.names[0] : r.names[1] }, items);
  };
  const hunks = list(r.hunks).map((x) => {
    const where = ctx.logs ? `Eintrag ${num(x.a_count ? x.a_start : x.a_start + 1)} links, ${num(x.b_count ? x.b_start : x.b_start + 1)} rechts` : `Zeile ${num(x.a_count ? x.a_start : x.a_start + 1)} links, ${num(x.b_count ? x.b_start : x.b_start + 1)} rechts`;
    return h(
      'li',
      { class: `logdiff-hunk ${x.kind}` },
      h('p', { class: 'logdiff-where' }, h('strong', {}, DIFF_KIND[x.kind]), ` · ${where}`),
      h('div', { class: 'logdiff-sides' }, side(x.left, x.left_more, 0, '−'), side(x.right, x.right_more, 1, '+')),
    );
  });
  const jumps = ctx.marks
    ? h(
        'p',
        { class: 'buttons' },
        h('button', { type: 'button', id: 'logdiff-to-left', onclick: () => ($('dialog').close(), jumpToPos(ctx.marks[0])) }, 'Zum linken Eintrag'),
        h('button', { type: 'button', id: 'logdiff-to-right', onclick: () => ($('dialog').close(), jumpToPos(ctx.marks[1])) }, 'Zum rechten Eintrag'),
      )
    : null;
  dialog(
    ['Vergleich ', nt(r.names[0]), ' ↔ ', nt(r.names[1])],
    h(
      'div',
      { class: 'logdiff' },
      h('p', { id: 'logdiff-counts' }, facts.join(' · ')),
      h(
        'p',
        { class: 'hint' },
        ctx.logs ? 'Eine Zeile je Eintrag (Art und Text, ohne Zeit); ein Klick auf eine Zeile öffnet die Lesekopie an diesem Eintrag. ' : 'Je Eintrag Kopf, JSON als Pfad: Wert, ein Seitenquelltext eine Zeile je Element. ',
        'IDs, Datum, Uhrzeit und freistehende Zahlen sind maskiert.',
      ),
      h('p', {}, h('label', { for: 'logdiff-bounds' }, bounds, ' auch Positionen maskieren (--bounds)')),
      r.capped ? h('p', { class: 'hint' }, 'Zu viele Unterschiede: der Teil zwischen dem gleichen Anfang und Ende steht als ein Block da.') : null,
      hunks.length
        ? h('ol', { id: 'logdiff-hunks' }, hunks)
        : h('p', { id: 'logdiff-none' }, `Nach dem Maskieren kein Unterschied (${num(r.sizes[0])} Zeilen auf jeder Seite).`),
      r.more > 0 ? h('p', { class: 'hint' }, `… und ${num(r.more)} weitere Stellen`) : null,
      jumps,
    ),
  );
}

function showHelp() {
  const names = {
    toggle: 'Eintrag/Knoten auf- oder zuklappen',
    open: 'aufklappen',
    close: 'zuklappen',
    close_all: 'alles zuklappen',
    open_all: 'jeden Eintrag eine Stufe aufklappen',
    original: 'Original-Zeilen des Eintrags zeigen',
    mark: 'Eintrag für den Vergleich markieren (zwei; ein dritter verdrängt den ältesten)',
    diff: 'die zwei markierten Einträge vergleichen (maskiert)',
    next_error: 'nächster Fehler',
    prev_error: 'voriger Fehler',
    next_warn: 'nächste Warnung',
    prev_warn: 'vorige Warnung',
    next_request: 'nächster Request',
    prev_request: 'voriger Request',
    next_known: 'nächste bekannte Meldung (Katalog)',
    prev_known: 'vorige bekannte Meldung',
    next_gap: 'nächste Lücke',
    prev_gap: 'vorige Lücke',
    filter: 'Filter hinzufügen',
    range: 'Zeitraum (nur die Einträge darin)',
    filter_pop: 'letzten Filter zurücknehmen',
    filter_clear: 'alle Filter weg',
    tz: 'Zeit: Original → UTC → relativ',
    repeats: 'Wiederholungen falten ↔ alle Einträge',
    mode: 'Seitenquelltext: labelled → all → clickable',
    help: 'diese Tasten',
    down: 'eine Zeile runter',
    up: 'eine Zeile hoch',
    first: 'erste Zeile',
    last: 'letzte Zeile',
    page_down: 'eine Seite runter',
    page_up: 'eine Seite hoch',
  };
  dialog(
    'Tasten (wie in Neovim)',
    h('table', { class: 'keys' }, Object.entries(KEYS).map(([a, seqs]) => h('tr', {}, h('td', {}, h('kbd', { translate: 'no' }, seqs.join(' '))), h('td', {}, names[a] ?? a)))),
  );
}

/** Say at a field what is wrong: the text under its label, `aria-invalid`, the field described by it. */
function fieldError(input, text) {
  clearFieldError(input);
  const id = `${input.id}-error`;
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', id);
  input.closest('label').after(h('p', { class: 'field-error', id, role: 'alert' }, text));
}

function clearFieldError(input) {
  input.removeAttribute('aria-invalid');
  input.removeAttribute('aria-describedby');
  document.getElementById(`${input.id}-error`)?.remove();
}

/** Fields that are wrong: each says so, the focus goes to the first. */
function fieldErrors(problems) {
  for (const [input, text] of problems) fieldError(input, text);
  problems[0]?.[0].focus();
}

function showFilterDialog() {
  if (!st.open) return;
  const field = h('select', { id: 'filter-field' }, FILTER_FIELDS.map(([v, l]) => h('option', { value: v }, l)));
  const input = h('input', { id: 'filter-raw', type: 'text', size: '40', autocomplete: 'off', spellcheck: 'false', translate: 'no' });
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Hinzufügen');
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      class: 'filter-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        clearFieldError(input);
        const raw = input.value.trim();
        if (!raw) return fieldErrors([[input, 'Bitte einen Wert eintragen.']]);
        if (raw === '!') return fieldErrors([[input, 'Nach dem ! fehlt der Text.']]);
        // the dialog stays until the core took the filter: a refusal is said at the field, the button waits meanwhile
        submit.disabled = true;
        const shown = await addFilter({ field: field.value, raw }, (e) => fieldErrors([[input, errText(e)]]));
        submit.disabled = false;
        if (shown) {
          dialogDirty = null;
          $('dialog').close();
        }
      },
    },
    h('label', {}, 'Feld ', field),
    h('label', {}, 'Wert ', input),
    h('p', { class: 'hint' }, 'Teilstring (Groß/klein egal); /…/ = Lua-Muster; ! vorne schließt aus.'),
    h('div', { class: 'buttons' }, submit, h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog('Filter hinzufügen', form, () => input.value.trim() !== '');
  input.focus();
}

function showSettingsDialog() {
  const s = st.settings;
  const delta = h('input', { id: 'set-delta', type: 'number', min: '-1', step: '50', value: String(s.delta_ms) });
  const gap = h('input', { id: 'set-gap', type: 'number', min: '0', step: '1', value: String(s.gap_minutes) });
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Übernehmen');
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      class: 'settings-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        clearFieldError(delta);
        clearFieldError(gap);
        const d = Number(delta.value);
        const g = Number(gap.value);
        const problems = [];
        if (delta.value.trim() === '' || !Number.isFinite(d)) problems.push([delta, 'Eine Zahl in Millisekunden eintragen (−1 = nie).']);
        if (gap.value.trim() === '' || !Number.isFinite(g) || g < 0) problems.push([gap, 'Eine Zahl ab 0 in Minuten eintragen (0 = nie).']);
        if (problems.length) return fieldErrors(problems);
        submit.disabled = true;
        dialogDirty = null;
        $('dialog').close();
        s.delta_ms = Math.round(d);
        s.gap_minutes = g;
        saveSettings();
        await busy(() => refreshView());
      },
    },
    h('label', {}, 'Abstand am Zeilenende ab (ms, −1 = nie) ', delta),
    h('label', {}, 'Lücke als eigene Zeile ab (Minuten, 0 = nie) ', gap),
    h('div', { class: 'buttons' }, submit, h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog('Abstände und Lücken', form, () => delta.value !== String(s.delta_ms) || gap.value !== String(s.gap_minutes));
}

/** Set while the open dialog holds input that would be lost: a function that says whether it differs from what was there. */
let dialogDirty = null;

/** Close the dialog; one with unsaved input asks first (a notice in the dialog, the focus on "Weiter bearbeiten"). */
function requestClose() {
  const d = $('dialog');
  if (!dialogDirty?.()) return d.close();
  const open = d.querySelector('.discard');
  if (open) return open.querySelector('button:last-child').focus();
  const keep = h(
    'button',
    {
      type: 'button',
      onclick: () => {
        notice.remove();
        d.querySelector('input:not([readonly]), select')?.focus();
      },
    },
    'Weiter bearbeiten',
  );
  const notice = h(
    'div',
    { class: 'discard', role: 'alert' },
    h('p', {}, 'Die Eingaben gehen verloren, wenn der Dialog schließt.'),
    h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'primary', onclick: () => ((dialogDirty = null), d.close()) }, 'Verwerfen'), keep),
  );
  d.append(notice);
  keep.focus();
}

/** Show a dialog. `title` is text or nodes; `dirty` (a dialog with input) says whether the input would be lost. */
function dialog(title, body, dirty) {
  const d = $('dialog');
  d.className = 'dialog';
  dialogDirty = dirty ?? null;
  // closedby is new: a browser without it sends `cancel` for Esc, which the handler of layout() turns into the same question
  if (dirty) d.setAttribute('closedby', 'none');
  else d.removeAttribute('closedby');
  d.replaceChildren(
    h('div', { class: 'dialog-head' }, h('h2', {}, title), h('button', { type: 'button', class: 'close', 'aria-label': 'Schließen', onclick: requestClose }, '×')),
    body,
  );
  d.showModal();
}

// ── keys ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const keys = new KeyReader();
let keyTimer = null;

function onKey(ev) {
  if ($('dialog').open) return;
  if (ev.target.closest && ev.target.closest('input, select, textarea, #splitter')) return;
  if (ev.key === 'Escape') {
    closeMenus();
    keys.reset();
    return;
  }
  // inside a menu the browser's own keys (Tab, Enter on a button) work
  if (ev.target.closest && ev.target.closest('.menu')) return;
  const name = keyName(ev);
  if (!name) return;
  const r = keys.feed(name);
  clearTimeout(keyTimer);
  if (r.kind === 'pending') {
    ev.preventDefault();
    keyTimer = setTimeout(() => keys.reset(), 1000);
    return;
  }
  if (r.kind !== 'action') return;
  // <CR> on a focused button is the button's
  if (name === '<CR>' && ev.target.closest && ev.target.closest('button, a')) return;
  ev.preventDefault();
  run(r.action);
}

function pageRows() {
  const row = st.flat[0]?.el;
  const h1 = row ? row.getBoundingClientRect().height || 18 : 18;
  return Math.max(1, Math.floor($('log').clientHeight / h1) - 2);
}

function run(action) {
  const n = st.flat[st.cursor];
  switch (action) {
    case 'toggle':
      return n && toggle(n);
    case 'open':
      return n && toggle(n, true);
    case 'close':
      if (!n) return;
      if (n.expandable && n.open) return toggle(n, false);
      if (n.parent) return toggle(entryOf(n), false).then(() => focusNode(entryOf(n)));
      return;
    case 'close_all':
      return closeAll();
    case 'open_all':
      return openAll();
    case 'original':
      return showOriginal();
    case 'mark':
      return n && toggleMark(n);
    case 'diff':
      return diffMarked();
    case 'filter':
      return showFilterDialog();
    case 'range':
      return showRangeDialog();
    case 'filter_pop':
      return popFilter();
    case 'filter_clear':
      return clearFilters();
    case 'tz': {
      const i = TIME_MODES.findIndex(([m]) => m === viewTime());
      const next = TIME_MODES[(i + 1) % TIME_MODES.length][0];
      return setTime(next).then(() => say(`Zeit: ${TIME_MODES.find(([m]) => m === next)[1]}`));
    }
    case 'repeats':
      return toggleRepeats().then(() => say(st.settings.repeats ? 'Wiederholungen gefaltet' : 'Alle Einträge'));
    case 'mode':
      return setMode(PS_MODES[(PS_MODES.indexOf(st.settings.mode) + 1) % PS_MODES.length]);
    case 'help':
      return showHelp();
    case 'down':
      return setCursor(st.cursor + 1);
    case 'up':
      return setCursor(st.cursor - 1);
    case 'first':
      return setCursor(0);
    case 'last':
      return setCursor(st.flat.length - 1);
    case 'page_down':
      return setCursor(st.cursor + pageRows());
    case 'page_up':
      return setCursor(st.cursor - pageRows());
    default:
      if (JUMPS[action]) return jump(action);
  }
}

function focusNode(n) {
  const i = st.flat.indexOf(n);
  if (i >= 0) setCursor(i);
}

// ── Back and Forward ─────────────────────────────────────────────────────────────────────────────────────────────
//
// Every view the person goes to is an entry of the browser's history (`navCommit`); Back and Forward (keys, mouse
// buttons, Alt+arrow) draw the entry's view again (`popstate` → `restoreView`). A dialog, a menu, a filter or the cursor
// make no entry; Back with a dialog open closes the dialog. The entry holds the case and its files in `history.state`
// only; the address and the title name the view (util.js, `viewHash`, `viewTitle`).

/** The state of the entry on show. */
let navShown = { cd: NAV_VERSION, view: 'start' };
/** Counts the restores: a Back pressed while one runs makes the older one stop. */
let navToken = 0;
/**
 * While above 0 (an entry drawn again, a view read again after a write), the views drawn replace the entry instead of
 * adding one.
 */
let navInPlace = 0;
/** The restores run one after the other: one still reading a folder must not draw over a newer one. */
let navChain = Promise.resolve();
/** An entry that needs the folder's permission again (after a reload): the start page offers the click for it. */
let navPending = null;

/** Make the view on show the entry of the history: a new entry, or the same view drawn again in its place. */
function navCommit(view, extra = {}, { replace = false } = {}) {
  const f = st.folder;
  const caseBound = view !== 'start' && view !== 'area' && view !== 'numbers' && view !== 'time' && view !== 'search' && view !== 'knowledge';
  const raw = { cd: NAV_VERSION, view, ...extra };
  if (caseBound && f) Object.assign(raw, { folder: f.id ?? null, token: f.token ?? null, ident: f.case ?? null });
  const state = readNavState(raw) ?? { cd: NAV_VERSION, view: 'start' };
  const same = sameNavView(history.state, state);
  try {
    if (navInPlace > 0 || replace || same) history.replaceState(state, '', viewHash(state));
    else history.pushState(state, '', viewHash(state));
  } catch (e) {
    // a browser that refuses the entry (too many at once) keeps the view; Back is then the page's
    console.warn(e);
  }
  if (navInPlace === 0 && !same) navPending = null;
  navShown = state;
  document.title = viewTitle(state);
}

/** The folder of an entry: the one open, or the one of the list of folders used, while the browser still allows it. */
async function navFolder(state, my) {
  if (st.folder && state.token && st.folder.token === state.token) return true;
  if (st.folder && state.folder && st.folder.id === state.folder) return true;
  const r = (st.recentList ?? []).find((x) => x.id === state.folder);
  if (!r) {
    say('Der Ordner dieser Ansicht ist nicht mehr in der Liste der zuletzt benutzten Ordner.');
    return false;
  }
  if ((await permissionOf(r.handle, 'read')) !== 'granted') {
    // a request needs a click: the start page offers it, and the view follows
    navPending = state;
    return false;
  }
  if (my !== navToken) return false;
  await useFolder(r.handle, state.ident, r.id);
  return Boolean(st.folder) && my === navToken;
}

/** Run `fn` as a redraw of the view on show: what it draws replaces the entry. */
async function navInPlaceOf(fn) {
  navInPlace++;
  try {
    return await fn();
  } finally {
    navInPlace--;
  }
}

/** Draw the view of an entry again: Back, Forward, a reload. A restore a newer one overtook while it waited is skipped. */
function restoreView(state) {
  const my = ++navToken;
  const run = navChain.then(() => (my === navToken ? navInPlaceOf(() => restoreNow(state, my)) : undefined));
  navChain = run.catch((e) => console.warn(e));
  return run;
}

async function restoreNow(state, my) {
  // a notice of another entry goes: it comes back when this one needs the click too
  navPending = null;
  try {
    closeMenus();
    if (state.view === 'start') return goStart();
    if (state.view === 'area') return st.cases ? showCaseList(state.area) : goStart();
    if (state.view === 'search') return st.cases ? showSearch() : goStart();
    if (state.view === 'knowledge') return showKnowledge({ ask: false });
    if (state.view === 'numbers') return showNumbers({ kind: state.kind, anchor: state.anchor, until: state.until });
    if (state.view === 'time') return showTime({ kind: state.kind, anchor: state.anchor, until: state.until });
    if (!(await navFolder(state, my))) {
      if (my !== navToken) return;
      // the entry stays as it is: a click on the start page (or a Forward) can still bring its view
      st.stream = null;
      closeLog(true);
      dropPreview();
      return renderStart();
    }
    if (my !== navToken) return;
    st.stream = null;
    switch (state.view) {
      case 'case':
        closeLog(true);
        return showLogPicker();
      case 'logs': {
        const chosen = state.logs.map((p) => st.folder.logs.find((l) => l.path === p)).filter(Boolean);
        if (chosen.length !== state.logs.length) {
          say('Ein Log dieser Ansicht ist nicht mehr da: der Fall wird gezeigt.');
          closeLog(true);
          return showLogPicker();
        }
        if (st.open && st.open.paths.join('\n') === state.logs.join('\n')) return navCommit('logs', { logs: state.logs });
        return await openLogs(chosen);
      }
      case 'assets': {
        showAssets(state.section);
        if (!state.file) return;
        const item = [...document.querySelectorAll('#tree li.file')].find((li) => li.dataset.path === state.file);
        const button = item?.querySelector('button');
        if (button) return button.click();
        return say('Die Datei dieser Ansicht ist nicht mehr da.');
      }
      case 'stream':
        return list(st.folder.streams)[state.stream] ? await showStream(state.stream) : showLogPicker();
      case 'boards':
        return showBoards();
    }
  } finally {
    if (my === navToken) $('log')?.focus({ preventScroll: true });
  }
}

function onPopState(ev) {
  // Back with a dialog open closes the dialog (a dialog with input asks first): the view under it keeps its entry
  if ($('dialog').open) {
    history.pushState(navShown, '', viewHash(navShown));
    requestClose();
    return;
  }
  closeMenus();
  restoreView(readNavState(ev.state) ?? { cd: NAV_VERSION, view: 'start' });
}

/**
 * The first entry of the tab: the start page, or -- after a reload -- the view the entry holds. Returns the view to draw
 * once the core runs (`navResume`), or null.
 */
function navStart() {
  const first = readNavState(history.state);
  window.addEventListener('popstate', onPopState);
  if (!first || first.view === 'start') {
    navCommit('start', {}, { replace: true });
    return null;
  }
  navShown = first;
  document.title = viewTitle(first);
  return first;
}

// ── a case handed over by sla.html ───────────────────────────────────────────────────────────────────────────────
//
// sla.html opens a case from its row here (as Enter in Neovim's dashboard): over a channel of the browser
// (`casedesk-web.open`, the origin file:// of both pages) it hands the folder's handle, which this page opens as a folder
// used before. Nothing of the case goes into the address, the title or the storage beyond the handle in the list of
// folders used, as for every case opened. A handle the browser does not let this page read yet needs a click here.

const OPEN_CHANNEL = 'casedesk-web.open';

function listenForCases() {
  if (typeof BroadcastChannel !== 'function') return;
  const channel = new BroadcastChannel(OPEN_CHANNEL);
  const reply = (body) => channel.postMessage({ to: 'sla', from: 'casedesk', ...body });
  channel.addEventListener('message', async (ev) => {
    const d = ev.data;
    if (!d || typeof d !== 'object' || d.to !== 'casedesk') return;
    if (d.type === 'hello') return reply({ type: 'here', id: d.id ?? null });
    if (d.type !== 'open') return;
    const handle = d.handle;
    if (!handle || handle.kind !== 'directory' || typeof handle.values !== 'function') return reply({ type: 'opened', id: d.id, ok: false, error: 'kein Ordner' });
    const short = typeof d.short === 'string' && /^[\w.-]{1,64}$/.test(d.short) ? d.short : null;
    const area = typeof d.area === 'string' && /^[\w.-]{1,64}$/.test(d.area) ? d.area : null;
    const go = async () => {
      const id = await rememberFolder(handle);
      await useFolder(handle, short && area ? { area, short } : null, id);
    };
    if ((await permissionOf(handle, 'read')) === 'granted') {
      await go();
      say(`Fall ${short ?? handle.name} aus sla.html geöffnet`);
      return reply({ type: 'opened', id: d.id, ok: true });
    }
    // the browser asks for the permission only after a click on this page
    const open = h('button', { type: 'button', class: 'primary', id: 'handed-open', onclick: async () => {
      if ((await grantAccess(handle, 'read')) !== 'granted') return say('Zugriff nicht erlaubt: der Fall bleibt zu.');
      $('dialog').close();
      await go();
    } }, 'Fall öffnen');
    dialog('Fall aus sla.html', h('div', {}, h('p', {}, 'sla.html übergibt den Fall ', nt(short ?? handle.name), '. Chrome fragt einmal nach dem Zugriff auf seinen Ordner.'), h('div', { class: 'buttons' }, open)));
    reply({ type: 'opened', id: d.id, ok: false, error: 'permission' });
  });
  // a page that waits for this one learns that it is there
  reply({ type: 'here', id: null });
}

// ── a view in a tab of its own ───────────────────────────────────────────────────────────────────────────────────
//
// "In eigenem Tab öffnen" opens this page again with only a random id in its address (`#view=assets&tab=<id>`). The new
// tab asks over a channel of the browser (`casedesk-web.tab`, the origin file:// of both) for the view behind the id;
// the tab that offered it answers once with the entry of its history (`history.state`: the folder used, the file), which
// the new tab draws as after a reload. Nothing of the case goes into the address or the storage; an offer lives in the
// page's memory for two minutes.

const TAB_CHANNEL = 'casedesk-web.tab';
/** The views offered to a new tab: id -> { state, until }. */
const tabOffers = new Map();
let tabChannel = null;

function listenForTabs() {
  if (typeof BroadcastChannel !== 'function' || tabChannel) return;
  tabChannel = new BroadcastChannel(TAB_CHANNEL);
  tabChannel.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || typeof d !== 'object' || d.type !== 'want' || typeof d.id !== 'string') return;
    const offer = tabOffers.get(d.id);
    if (!offer) return;
    tabOffers.delete(d.id);
    if (offer.until < Date.now()) return;
    tabChannel.postMessage({ type: 'give', id: d.id, state: offer.state });
  });
}

/** Open the view `state` in a new tab of this page. */
function openInOwnTab(state) {
  if (typeof BroadcastChannel !== 'function') return say('Dieser Browser kann keine Ansicht an einen neuen Tab geben.');
  listenForTabs();
  const id = crypto.randomUUID();
  tabOffers.set(id, { state, until: Date.now() + 120_000 });
  const url = new URL(window.location.href);
  url.hash = `view=${state.view}&tab=${id}`;
  if (!window.open(url.href, '_blank')) {
    tabOffers.delete(id);
    say('Der Browser hat keinen neuen Tab geöffnet (Pop-ups für diese Seite erlauben).');
  }
}

/** The id of a view handed over in the address of a new tab, or null. */
function tabAskOf(hash) {
  const m = /[#&]tab=([0-9a-f-]{36})(?:&|$)/.exec(String(hash ?? ''));
  return m ? m[1] : null;
}

/** Ask the tab that opened this one for the view behind `id` and draw it; the start page stays without an answer. */
async function takeTab(id) {
  const state = await new Promise((resolve) => {
    const c = new BroadcastChannel(TAB_CHANNEL);
    const done = (s) => {
      clearTimeout(timer);
      c.close();
      resolve(s);
    };
    const timer = setTimeout(() => done(null), 5000);
    c.addEventListener('message', (ev) => {
      const d = ev.data;
      if (d && typeof d === 'object' && d.type === 'give' && d.id === id) done(readNavState(d.state));
    });
    c.postMessage({ type: 'want', id });
  });
  if (!state || state.view === 'start') return say('Die Ansicht des anderen Tabs kam nicht an (Tab geschlossen oder zu spät): die Startseite bleibt.');
  try {
    history.replaceState(state, '', viewHash(state));
  } catch (e) {
    console.warn(e);
  }
  navShown = state;
  document.title = viewTitle(state);
  await restoreView(state);
}

/** Draw the view of a reload, unless the person went elsewhere while the core started. */
async function navResume(first) {
  if (first && navShown === first) await restoreView(first);
}

/** The view after a reload that waits for the folder's permission: the click of the start page asks for it. */
async function grantPending() {
  const state = navPending;
  const r = (st.recentList ?? []).find((x) => x.id === state?.folder);
  if (!state || !r) return;
  const p = await grantAccess(r.handle, 'read');
  if (p !== 'granted') return say(`${r.name}: kein Zugriff erlaubt`);
  navPending = null;
  await restoreView(state);
}

// ── start ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The icon of the tab and of a page installed from the browser: the markup may name no href, so it comes from here. */
function setIcons() {
  for (const icon of PAGE.icons ?? []) document.head.append(Object.assign(document.createElement('link'), { rel: 'icon', ...icon }));
}

async function main() {
  setIcons();
  layout();
  document.body.dataset.state = 'starting';
  st.kv = idbKeyValue(indexedDB, 'casedesk-web');
  st.recent = new RecentFolders(st.kv);
  await refreshRecent();
  await loadCatalogHandle();
  // the channel to tasks-web from the start: tasks-web may ask this page for the work time (`supplyTime`)
  handoffChannel();
  if (pickerSupport(window) === 'ok') await loadWorkHandle();
  if (pickerSupport(window) === 'ok') await loadWorklogHandle();
  // a tab opened by "In eigenem Tab öffnen": its address names the view to ask for (read before navStart rewrites it)
  const tabAsk = tabAskOf(window.location.hash);
  listenForTabs();
  const first = navStart();
  renderStart();
  say('Lua-Kern startet …');
  try {
    const t0 = performance.now();
    st.engineStart = startEngine();
    st.engine = await st.engineStart;
    say(`Bereit (Lua-Kern in ${Math.round(performance.now() - t0)} ms gestartet)`);
    document.body.dataset.state = 'ready';
  } catch (e) {
    say('Der Lua-Kern startet nicht: ' + errText(e));
    document.body.dataset.state = 'fail';
    return;
  }
  // the cases of the work repo, when the browser still allows reading it (a reload; after a restart it asks: a click)
  if (st.work?.permission === 'granted') await loadCases();
  if (tabAsk && !first) await takeTab(tabAsk);
  else await navResume(first);
  listenForCases();
}

main();
