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
};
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
  filters: [],
  timeOverride: null, // 'utc' while a merged view shows UTC without the setting saying so
  catalog: null, // { handle, name, text?, permission }
  work: null, // the root of the work repo: { handle, name, permission }
  cases: null, // the door's `cases` answer, `handles` (case key -> folder handle) and `missing` (area folders not found)
  casesBusy: null, // { done, total } while the case folders are read
  stream: null, // the Activity Stream shown: { index, view, plain, newestFirst }; memory only, gone with the case
  rows: [], // top-level nodes of the view
  flat: [], // visible nodes in order
  byId: new Map(),
  cursor: 0,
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
      h('aside', { id: 'sidebar', class: 'sidebar', 'aria-label': 'Treffer' }),
    ),
    h('footer', { id: 'status', class: 'status' }),
    h('dialog', { id: 'dialog', class: 'dialog' }),
  );
  applySidebar();
  splitter();
  document.addEventListener('keydown', onKey);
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
  const side = $('sidebar');
  side.hidden = !st.settings.sidebar;
  $('splitter').hidden = !st.settings.sidebar;
  setSidebarWidth(st.settings.sidebarWidth);
}

const SIDE_MIN = 200;

/** The side bar's width, kept inside the window; the separator says it to a screen reader. */
function setSidebarWidth(w) {
  const max = Math.max(SIDE_MIN, window.innerWidth - 300);
  const width = Math.round(Math.max(SIDE_MIN, Math.min(max, w)));
  st.settings.sidebarWidth = width;
  $('sidebar').style.width = width + 'px';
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
  const out = [item('Fallordner wählen …', () => chooseFolder()), item('Startseite', () => goStart())];
  for (const a of list(st.cases?.areas)) out.push(item(`${a.name} Cases …`, () => showCaseList(a.name)));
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
    item('Export nach Research/ …', () => {}, {
      disabled: true,
      title: 'Schreiben in den Fallordner kommt mit einer eigenen Stufe',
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
    item('Activity Stream …', () => showStream(), {
      disabled: !list(f?.streams).length,
      title: 'Research/NN_ActivityStream.md als Kacheln, eine je Nachricht',
    }),
    sep(),
    item('Logs …', () => showLogPicker(), { disabled: !f }),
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
    item('Original zeigen', () => showOriginal(), { key: 'gO', disabled: !st.open }),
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
  out.push(item('Als bekannt markieren …', () => {}, { disabled: true, title: 'Katalogeinträge schreiben kommt mit einer eigenen Stufe' }));
  return out;
}

function settingsMenu() {
  return [
    item('Abstände und Lücken …', () => showSettingsDialog()),
    item('Zuletzt benutzte Ordner vergessen', () => forgetRecent(), { disabled: !(st.recentList ?? []).length }),
    ...(pickerSupport(window) === 'ok'
      ? [item('Arbeits-Repo wählen …', () => chooseWork()), item('Arbeits-Repo vergessen', () => forgetWork(), { disabled: !st.work })]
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
  if (pickerSupport(window) === 'ok') {
    const r = await pickFolder(window, { id: 'casedesk-web', mode: 'read' });
    if (r.kind === 'cancelled') return;
    if (r.kind !== 'picked') return say(`Ordner nicht gewählt: ${r.message}`);
    handle = r.handle;
    await busy(async () => {
      await st.recent.remember(handle, Date.now());
      await refreshRecent();
    });
  } else {
    const r = await pickFolderByInput(document);
    if (r.kind === 'cancelled') return;
    if (r.kind !== 'picked') return say(`Ordner nicht gewählt (${r.kind})`);
    handle = r.folder;
  }
  await useFolder(handle);
}

async function openRecent(r) {
  const p = await grantAccess(r.handle, 'read');
  if (p === 'gone') return say(`${r.name}: der Ordner ist nicht mehr da`);
  if (p !== 'granted') return say(`${r.name}: kein Zugriff erlaubt`);
  await busy(async () => {
    await st.recent.remember(r.handle, Date.now());
    await refreshRecent();
  });
  await useFolder(r.handle);
}

async function forgetRecent() {
  await busy(async () => {
    for (const r of st.recentList ?? []) await st.recent.forget(r.id);
    await refreshRecent();
  });
  if (!st.folder) renderStart();
  say('Die Liste der zuletzt benutzten Ordner ist leer.');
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

async function useFolder(handle) {
  await busy(async () => {
    const assets = await childFolder(handle, ASSETS);
    const dir = assets ?? handle;
    const logs = await listLogs(dir, await logExtensions());
    // everything under assets/ and the drawings of Research/Diagrams/: handles only, nothing is read yet
    const tree = assets ? await listTree(assets) : [];
    // Research/ is extra: a folder there that cannot be read leaves the case readable, without drawings or stream
    const research = await childFolder(handle, 'Research');
    let diagrams = [];
    try {
      const drawings = research ? await childFolder(research, DIAGRAMS_DIR) : null;
      diagrams = drawings ? (await listTree(drawings)).filter((e) => e.kind === 'file') : [];
    } catch (e) {
      console.warn(e);
    }
    const streams = research ? await findStreams(research) : [];
    st.stream = null;
    st.folder = { handle, name: displayName(handle.name), caseName: await caseName(handle), logs, assets: Boolean(assets), tree, diagrams, streams };
    closeLog(true);
    renderWhere();
    showLogPicker();
  });
}

function showLogPicker() {
  const f = st.folder;
  if (!f) return renderStart();
  dropPreview();
  const log = $('log');
  const checks = [];
  const rows = f.logs.map((l, i) => {
    const box = h('input', { type: 'checkbox', 'aria-label': `${l.path} zusammenlegen`, dataset: { index: String(i) } });
    checks.push(box);
    return h(
      'tr',
      {},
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
  log.replaceChildren(
    h(
      'div',
      { class: 'picker' },
      h('h1', {}, 'Fall ', nt(f.caseName)),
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
      f.logs.length > 1 ? mergeButton : null,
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
      const file = await l.handle.getFile();
      const cell = log.querySelector(`td.size[data-index="${i}"]`);
      if (cell) cell.textContent = size(file.size);
    } catch {
      // a file that went away shows no size; opening it says why
    }
  });
}

// ── assets and diagrams ──────────────────────────────────────────────────────────────────────────────────────────

/** The blob URL of the picture on show (revoked when another file or view replaces it). */
let previewUrl = null;
/** The blob URLs of the pictures inside a document on show (revoked with it). */
let previewUrls = [];
/** Counts the previews: an answer for an older click is dropped. */
let previewSeq = 0;

function dropPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  for (const u of previewUrls) URL.revokeObjectURL(u);
  previewUrls = [];
}

/**
 * The folders and files of the case: `assets` (everything under `assets/`) or `diagrams` (`Research/Diagrams/`).
 * A click on a file shows it where it can be shown (picture, text); a log opens as the reading copy; the rest is
 * a copy for the system app. The page reads a file only when it is clicked.
 * @param {'assets' | 'diagrams'} section
 */
function showAssets(section = 'assets') {
  const f = st.folder;
  if (!f) return renderStart();
  closeLog(true);
  dropPreview();
  previewSeq++;
  const entries = section === 'diagrams' ? f.diagrams : f.tree;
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
    list.append(h('li', { class: 'file', style }, button, cell));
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
        : h('p', { class: 'hint' }, f.assets ? 'Der Ordner assets/ ist leer.' : ['Kein Ordner ', nt(`${ASSETS}/`), ' in ', nt(f.name), '.']);
  }
  $('log').replaceChildren(
    h(
      'div',
      { class: 'assets' },
      h('h1', {}, 'Fall ', nt(f.caseName)),
      h('div', { class: 'tabs', role: 'tablist' }, tab('assets', 'Assets', f.tree.filter((e) => e.kind === 'file').length), tab('diagrams', 'Diagramme', f.diagrams.length)),
      empty,
      files.length
        ? h('div', { class: 'assets-body' }, list, h('section', { class: 'assets-preview', id: 'asset-preview', 'aria-live': 'polite' }, h('p', { class: 'hint' }, 'Eine Datei anklicken.')))
        : null,
    ),
  );
  renderSidebar();
  renderStatus();
  // the drawings are what one came for: the first one is shown at once
  if (section === 'diagrams') {
    const first = files.find((e) => fileKind(e.name).kind === 'image');
    if (first) previewAsset(first, section, buttons.get(first));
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

async function previewAsset(e, section, button) {
  const pane = $('asset-preview');
  if (!pane) return;
  const seq = ++previewSeq;
  dropPreview();
  for (const b of document.querySelectorAll('#tree .link[aria-current]')) b.removeAttribute('aria-current');
  if (button) button.setAttribute('aria-current', 'true');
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
  const log = section === 'assets' && st.folder?.assets ? st.folder.logs.find((l) => l.path === e.path) : null;
  if (log) actions.append(h('button', { type: 'button', id: 'as-log', onclick: () => openLogs([log]) }, 'Als Lesekopie öffnen'));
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
  if (kind === 'image') {
    if (file.size > MAX_IMAGE_BYTES) {
      out.push(h('p', { class: 'hint' }, `Größer als ${size(MAX_IMAGE_BYTES)}: nur als Kopie.`));
    } else {
      // an <img> only: a picture, an SVG too, runs no script of the page
      previewUrl = URL.createObjectURL(new Blob([file], { type: mime }));
      out.push(h('img', { class: 'asset-image', src: previewUrl, alt: e.name }));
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
    };
    if (view) {
      out.push(
        h('label', { class: 'switch' }, h('input', { type: 'checkbox', switch: true, role: 'switch', id: 'md-rendered', checked: true, onchange: (ev) => draw(ev.target.checked) }), ' Gerendert'),
      );
    }
    out.push(target);
    draw(Boolean(view));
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
  } else if (kind === 'archive') {
    out.push(h('p', { class: 'hint' }, 'Gepackte Dateien öffnet die Seite nicht: Kopie speichern und entpacken.'));
  } else if (kind === 'pdf') {
    out.push(h('p', { class: 'hint' }, 'PDF: im neuen Tab (Viewer von Chrome) oder als Kopie.'));
  } else {
    out.push(h('p', { class: 'hint' }, 'Keine Vorschau für diese Art: Kopie speichern.'));
  }
  pane.replaceChildren(...out);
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
        return h(`h${Math.min(6, (Number(b.level) || 1) + 2)}`, { class: 'doc-h' }, inlineNodes(list(b.inl), ctx));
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
    // the core lets only http(s) and mailto through
    if (r.href) node = h('a', { href: r.href, target: '_blank', rel: 'noopener noreferrer' }, node);
    return node;
  });
}

/** A picture: shown once its bytes are there, else a note with its name. */
function imageNode(image, ctx) {
  const name = image.alt || String(image.part ?? image.src ?? '').split('/').at(-1) || 'Bild';
  const img = h('img', { class: 'doc-image', alt: name });
  imageUrl(image, ctx)
    .then((url) => {
      if (!url) throw new Error('no picture');
      if (ctx.seq !== previewSeq) return URL.revokeObjectURL(url);
      previewUrls.push(url);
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
  // Markdown: a file of the same case, by its path from the document
  const f = st.folder;
  const path = ctx.entry && relativePath(ctx.entry.path, image.src ?? '');
  if (!f || path === null || path === undefined) return null;
  const entries = ctx.section === 'diagrams' ? f.diagrams : f.tree;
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
      const file = await l.handle.getFile();
      if (file.size > MAX_LOG_BYTES) throw new Error(`${l.path}: größer als ${size(MAX_LOG_BYTES)}`);
      files.push(new Uint8Array(await file.arrayBuffer()));
    }
    const params = { logs: chosen.map((l, i) => ({ name: l.path.split('/').at(-1), blob: i + 1 })) };
    const blobs = [...files];
    if (catalog !== null) {
      blobs.push(catalog);
      params.catalog = { blob: blobs.length };
    }
    const t0 = performance.now();
    const summary = await door('open', params, blobs);
    // a merged view starts in UTC (as :Case log merge), without changing the setting
    st.timeOverride = summary.merged && st.settings.time === 'original' ? 'utc' : null;
    st.open = { paths: chosen.map((l) => l.path), files: chosen, summary };
    st.filters = [];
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
      const blobs = [];
      const params = todo.map((f, i) => {
        let meta = null;
        if (read[i].meta) meta = blobs.push(read[i].meta);
        return { area: f.area, state: f.state, name: f.name, meta, files: read[i].files };
      });
      const answer = await door('cases', { found: params }, blobs);
      // another work repo chosen (or this one forgotten) while these were read: their cases are not the ones wanted
      if (st.work !== w) return;
      st.cases = { ...answer, missing, handles: new Map(todo.map((f) => [caseKey(f), f.handle])) };
      const counts = list(answer.areas).map((a) => `${a.name} ${num(a.count)}`).join(', ');
      say(`Fälle gelesen: ${counts}${missing.length ? ` (nicht gefunden: ${missing.join(', ')})` : ''}`);
    },
    (e) => say('Fälle nicht gelesen: ' + errText(e)),
  );
  st.casesBusy = null;
  // the work repo chosen meanwhile is read now (its permission came with the choice)
  if (st.work && st.work !== w && !st.cases) return loadCases();
  refreshCaseViews();
}

/** The start page or the list of cases again, when one of them is shown (after reading the cases). */
function refreshCaseViews() {
  const log = $('log');
  if (log.querySelector(':scope > .start')) renderStart();
  const shown = log.querySelector(':scope > .caselist');
  if (shown) showCaseList(shown.dataset.area);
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
  await busy(async () => {
    await st.recent.remember(handle, Date.now());
    await refreshRecent();
  });
  await useFolder(handle);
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
    );
  } else {
    const c = st.cases;
    const recent = list(c.recent);
    out.push(
      h('h3', {}, 'Zuletzt berührt'),
      recent.length ? h('ol', { class: 'case-list', id: 'recent-cases' }, recent.map((r) => caseItem(r, { state: true }))) : h('p', { class: 'hint' }, 'Kein Fall mit Dateien gefunden.'),
      h('p', { class: 'hint small' }, 'Wie ', nt(':Cases recent'), ' in Neovim: es zählt die jüngste Datei im Fallordner, ', nt('.json'), '-Dateien nicht.'),
      h(
        'div',
        { class: 'buttons' },
        list(c.areas).map((a) => h('button', { type: 'button', id: `cases-${a.name}`, onclick: () => showCaseList(a.name) }, `${a.name} Cases (${num(a.count)})`)),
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
  dropPreview();
  renderStart();
}

/** All cases of an area, by state (in the order of casedesk.nvim), each a link that opens it. */
function showCaseList(name) {
  const a = list(st.cases?.areas).find((x) => x.name === name);
  if (!a) return goStart();
  closeLog(true);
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
      { class: 'tile' },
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
      v.title ? h('p', { class: 'hint', translate: 'no' }, v.title) : null,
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
      tiles.length ? h('div', { class: 'tiles', id: 'tiles' }, tiles) : h('p', { class: 'hint' }, 'Der Stream ist leer.'),
    ),
  );
  if (focused) $(focused)?.focus();
  renderWhere();
  renderSidebar();
  renderStatus();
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

async function forgetCatalog() {
  st.catalog = null;
  await busy(() => st.kv.put(CATALOG_KEY, null));
  if (st.open) await openLogs(st.open.files);
  else say('Kein Katalog mehr');
}

function showProblems(problems) {
  dialog('Probleme im Katalog', h('ul', { class: 'problems' }, problems.map((p) => h('li', {}, p))));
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
  document.title = parts.length ? `${parts.join(' · ')} — casedesk` : 'casedesk';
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
    attrs.class += ' entry' + (n.class ? ` lvl-${n.class}` : '');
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
  log.replaceChildren(head, rows);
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
  const side = $('sidebar');
  if (!side) return;
  if (!st.open || !st.groups) {
    side.replaceChildren(h('div', { class: 'side-empty' }, h('h2', {}, 'Treffer'), h('p', { class: 'hint' }, 'Ein Log öffnen, dann stehen hier Fehler, Warnungen, Exceptions, Lücken, Wiederholungen und bekannte Meldungen.')));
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
    h('div', { class: 'known-title' }, `✱ ${g.title}`, h('span', { class: 'dim' }, ` · ${g.severity}`)),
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

function showHelp() {
  const names = {
    toggle: 'Eintrag/Knoten auf- oder zuklappen',
    open: 'aufklappen',
    close: 'zuklappen',
    close_all: 'alles zuklappen',
    open_all: 'jeden Eintrag eine Stufe aufklappen',
    original: 'Original-Zeilen des Eintrags zeigen',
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
    case 'filter':
      return showFilterDialog();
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
  if (pickerSupport(window) === 'ok') await loadWorkHandle();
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
}

main();
