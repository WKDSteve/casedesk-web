// The view Wissen of casedesk.html: what lies in the work repo beside the cases (Workflow/, Terminologie/, MyDomains/, Notes/),
// as `:Cases wordings`, `:Cases terminology` and `:Tricentis links` know them in Neovim. build/pack.mjs packs this file
// apart (part `view-knowledge`, gzip) and main.js runs it the first time the view is wanted (`showKnowledge`). The names of
// the comment `global` below (but KNOWLEDGE_CSS) come from main.js; `VIEW` is what it gives back.
/* global KNOWLEDGE_CSS, h, nt, num, list, $, st, door, say, size, errText, goStart, grantAccess, closeLog, navCommit, dropPreview, bumpPreview, isPreview, setPreviewUrl, dropPreviewUrls, shownView, renderSidebar, renderStatus, childFile, childFolder, listTree, SEARCH_MODES, searchHow, SEARCH_MAX_BYTES, SEARCH_MAX_SHOWN, fileKind, copyControls, copyText, saveCopy, MAX_IMAGE_BYTES, MAX_PREVIEW_TEXT, busy, docNodes, showPaneLinks, mdSwitch, markInPreview, openFileWindow, openInOwnTab, readNavState, NAV_VERSION, saveSettings */
//
// The core (door `knowledge`, casedesk.web.knowledge) names the areas and says which entries of a folder the page may
// list; a folder it leaves out is never opened, so `Notes/Credentials` is neither listed nor read. The view only reads;
// a copy of a template or a wording goes to the clipboard in the format chosen, `<<customer>>` the contact of the case
// open.

/** The folders a walk of an area goes down at most. */
const KNOW_DEPTH = 10;
/** Files of the full text handed to the core in one call. */
const KNOW_BATCH = 40;
/** How long the typing has to rest before the full text starts (ms): it reads files, the filter by name does not. */
const KNOW_PAUSE = 300;
/** Bytes of the files searched that stay in the page's memory, so that the next letter reads none of them again. */
const KNOW_HELD = 32 * 1024 * 1024;
/** Up to this many entries a tree (or a folder found) starts unfolded. */
const KNOW_UNFOLDED = 100;

/**
 * The areas as read from the work repo `work`: `{ work, areas: [{ name, dir, found, entries, error }], texts, held }`;
 * `texts` are the files the full text read (path -> `{ bytes, modified, size }`, no bytes for one too big), `held` their
 * bytes together. "Neu lesen" and another work repo start anew.
 */
let knowRead = null;
/** What the view was asked last: in the page's memory only (the history names the view, not what was looked for). */
let knowLast = { area: null, name: '', text: '', mode: 'sub' };
/** The search under way: a newer one takes its place, and the older one then shows nothing more (`cancelled`: the button). */
let knowRun = null;
/** The full text that waits for the typing to rest. */
let knowTimer = null;
/** The folders folded or unfolded by hand (path, or `hit:<path>` among the hits) -> open, as long as the page is open. */
const knowFolds = new Map();
/** The path of the file in the preview. */
let knowShown = null;

/** Whatever is searched for, or waits to be, is not wanted any more. */
function stopKnowledge() {
  clearTimeout(knowTimer);
  knowRun = null;
  hideCancel();
}

/** The button *Abbrechen* goes; the focus on it moves to the button beside it. */
function hideCancel() {
  const cancel = $('know-cancel');
  if (!cancel) return;
  if (document.activeElement === cancel) $('know-run').focus();
  cancel.hidden = true;
}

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
  return { work: w, areas, texts: new Map(), held: 0 };
}

/**
 * The view of the knowledge: a tab per area, its tree, a filter by name and a full text, the file in the preview.
 * `again` reads the folders anew; `ask` is false on a restore from the history (no click there to ask for access), and
 * `file` is the file its entry had on show.
 */
async function showKnowledge({ area = null, again = false, ask = true, file = null } = {}) {
  const w = st.work;
  if (!w) return goStart();
  if (w.permission !== 'granted') {
    if (!ask) {
      goStart();
      return say(`Wissen: der Browser fragt erst wieder nach dem Zugriff auf ${w.name} (Wissen … öffnen)`);
    }
    w.permission = await grantAccess(w.handle, 'read');
    if (w.permission !== 'granted') {
      say(w.permission === 'gone' ? `${w.name}: der Ordner ist nicht mehr da` : `${w.name}: kein Zugriff erlaubt`);
      return;
    }
  }
  stopKnowledge();
  const focus = knowFocus();
  closeLog(true);
  // another area, or the folders read anew: the same view, no step of its own
  navCommit('knowledge', file ? { file } : {}, { replace: shownView() === 'knowledge' });
  dropPreview();
  bumpPreview();
  if (area) knowLast = { ...knowLast, area };
  if (again || !knowRead || knowRead.work !== w) {
    $('log').replaceChildren(h('div', { class: 'knowledge', id: 'knowledge' }, h('h1', {}, 'Wissen des Arbeits-Repos'), h('p', { class: 'hint', role: 'status' }, 'Die Ordner werden gelesen …')));
    try {
      const read = await readKnowledge(w);
      // another work repo chosen meanwhile: this one is not wanted any more
      if (st.work !== w) return;
      if (knowRead?.work !== w) knowFolds.clear();
      knowRead = read;
    } catch (e) {
      say('Wissen nicht gelesen: ' + errText(e));
      return goStart();
    }
    // another view chosen while the folders were read
    if (shownView() !== 'knowledge') return;
  }
  const k = knowRead;
  const wanted = file ? k.areas.flatMap((a) => a.entries.map((e) => ({ a, e }))).find((x) => x.e.kind === 'file' && x.e.path === file) : null;
  if (wanted) {
    knowLast.area = wanted.a.name;
    // the folders above the file are open: it is there to see
    for (let i = file.indexOf('/'); i > 0; i = file.indexOf('/', i + 1)) knowFolds.set(file.slice(0, i), true);
  }
  knowShown = null;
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
      h('div', { class: 'search-field' }, h('label', { for: 'know-name' }, 'Datei- oder Ordnername'), h('input', { type: 'text', id: 'know-name', oninput: typedKnowledge, oncompositionend: typedKnowledge, value: knowLast.name, autocomplete: 'off', spellcheck: 'false', translate: 'no' })),
      h('div', { class: 'search-field' }, h('label', { for: 'know-text' }, 'Volltext (Markdown und Text)'), h('input', { type: 'search', id: 'know-text', oninput: typedKnowledge, oncompositionend: typedKnowledge, value: knowLast.text, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search' })),
      h('div', { class: 'search-field' }, h('label', { for: 'know-mode' }, 'Vergleich'), h('select', { id: 'know-mode', onchange: () => runKnowledge() }, SEARCH_MODES.map(([v, label]) => h('option', { value: v, selected: v === knowLast.mode }, label)))),
    ),
    h(
      'div',
      { class: 'buttons' },
      h('button', { type: 'submit', id: 'know-run', class: 'primary' }, 'Suchen'),
      h('button', { type: 'button', id: 'know-cancel', hidden: true, onclick: () => knowRun && (knowRun.cancelled = true) }, 'Abbrechen'),
      h('button', { type: 'button', id: 'know-all', onclick: allKnowledge }, 'Alle Dateien'),
      h('button', { type: 'button', id: 'know-reload', onclick: () => showKnowledge({ again: true }) }, 'Neu lesen'),
    ),
  );
  let missing = null;
  if (!cur || !cur.found) missing = h('p', { class: 'hint' }, 'Kein Ordner ', nt(`${cur?.dir ?? ''}/`), ' in ', nt(w.name), '.');
  else if (cur.error) missing = h('p', { class: 'hint' }, nt(`${cur.dir}/`), ` nicht gelesen: ${cur.error}`);
  // the search and the list fold to a strip with their button, as the side bar on the right does
  const body = h(
    'div',
    { class: 'assets-body', id: 'know-body' },
    h(
      'div',
      { class: 'know-side' },
      h('button', { type: 'button', id: 'know-fold', class: 'side-toggle', 'aria-controls': 'know-find', onclick: () => foldKnowledge(!st.settings.knowSide) }),
      h('div', { id: 'know-find' }, h('search', {}, form), h('p', { id: 'know-status', class: 'hint', role: 'status' }), h('div', { id: 'know-list' }, missing)),
    ),
    h('section', { class: 'assets-preview', id: 'asset-preview', 'aria-live': 'polite' }, missing ? null : h('p', { class: 'hint' }, 'Eine Datei anklicken.')),
  );
  $('log').replaceChildren(
    h(
      'div',
      { class: 'knowledge', id: 'knowledge' },
      h('h1', {}, 'Wissen des Arbeits-Repos'),
      h('p', { class: 'hint' }, 'Vorlagen, Wordings, Begriffe und Notizen aus ', nt(w.name), ', nur lesend; wie ', nt(':Cases wordings'), ' und ', nt(':Cases terminology'), ' in Neovim. ', nt('Notes/Credentials'), ' liest die Seite nie.'),
      h('div', { class: 'tabs', role: 'tablist' }, k.areas.map(tab)),
      body,
    ),
  );
  foldKnowledge(st.settings.knowSide);
  renderSidebar();
  renderStatus();
  runKnowledge({ typed: true });
  focus();
  if (wanted) await knowPreview(wanted.e, [...document.querySelectorAll('#know-tree li.file')].find((li) => li.dataset.path === file)?.querySelector('button') ?? null);
  else if (file) say('Die Datei dieser Ansicht ist nicht mehr da.');
}

/** What has the focus in the view (and the cursor in a field), as a function that gives it back after a redraw. */
function knowFocus() {
  const el = document.activeElement?.closest('#knowledge') ? document.activeElement : null;
  if (!el?.id) return () => {};
  const at = el.tagName === 'INPUT' ? [el.selectionStart, el.selectionEnd] : null;
  return () => {
    const now = $(el.id);
    now?.focus({ preventScroll: true });
    if (at && now) now.setSelectionRange(...at);
  };
}

/** Fold or unfold the search and the list on the left; the button stays where the focus is. */
function foldKnowledge(open) {
  if (st.settings.knowSide !== open) {
    st.settings.knowSide = open;
    saveSettings();
  }
  $('know-find').hidden = !open;
  $('know-body').classList.toggle('folded', !open);
  const button = $('know-fold');
  const label = open ? 'Suche und Liste einklappen' : 'Suche und Liste ausklappen';
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-label', label);
  button.title = label;
  button.textContent = open ? '«' : '»';
}

/**
 * The rows of `entries` (a folder comes before what is in it), a folder the button that folds it. `scope` goes in front
 * of a folder's path where its fold is kept, `head` is a folder found by its name, named with its whole path above them.
 */
function knowRows(entries, { scope = '', head = null } = {}) {
  const unfolded = entries.length <= KNOW_UNFOLDED;
  const isOpen = (e) => knowFolds.get(scope + e.path) ?? unfolded;
  const all = head ? [head, ...entries] : entries;
  const top = head ? head.depth : 0;
  const rows = all.map((e, i) => {
    const attrs = { style: `--depth:${e.depth - top}`, dataset: { path: e.path } };
    if (e.kind !== 'directory') return { e, li: h('li', { class: 'file', ...attrs }, fileButton(e, e.name)) };
    const name = `${e === head ? e.path : e.name}/`;
    // nothing in it: nothing to fold
    if (!all[i + 1]?.path.startsWith(`${e.path}/`)) return { e, li: h('li', { class: 'dir', ...attrs }, nt(name)) };
    const button = h('button', { type: 'button', class: 'know-dir', translate: 'no', 'aria-expanded': String(isOpen(e)) }, name);
    button.addEventListener('click', () => {
      knowFolds.set(scope + e.path, !isOpen(e));
      button.setAttribute('aria-expanded', String(isOpen(e)));
      fold();
    });
    return { e, li: h('li', { class: 'dir', ...attrs }, button) };
  });
  // a row is hidden, not taken out: the focus, the scroll and the file marked stay as they are
  const fold = () => {
    let shut = null;
    for (const { e, li } of rows) {
      li.hidden = shut !== null && e.path.startsWith(shut);
      if (!li.hidden) shut = e.kind === 'directory' && !isOpen(e) ? `${e.path}/` : null;
    }
  };
  fold();
  return rows.map((r) => r.li);
}

/** The button that shows a file, marked while the preview has it. */
function fileButton(e, label) {
  const button = h('button', { type: 'button', class: 'link', translate: 'no', 'aria-current': e.path === knowShown ? 'true' : null, onclick: () => knowPreview(e, button) }, label);
  return button;
}

const knowTree = (rows) => h('ul', { class: 'tree', id: 'know-tree' }, rows);

/** A letter typed: the filter by name follows at once, the full text once the typing rests; what ran is dropped. */
function typedKnowledge(ev) {
  // a word an input method is still composing is none yet (its end comes as `compositionend`)
  if (ev.isComposing) return;
  stopKnowledge();
  const text = $('know-text').value;
  knowLast = { ...knowLast, name: $('know-name').value.trim(), text };
  if (text) knowTimer = setTimeout(() => runKnowledge({ typed: true }), KNOW_PAUSE);
  else runKnowledge({ typed: true });
}

/** Both fields empty: the whole tree again. */
function allKnowledge() {
  $('know-name').value = '';
  $('know-text').value = '';
  runKnowledge();
}

/**
 * The bytes of a file for the full text, a copy the door may take; null for one that is too big or gone. A file read
 * before comes from the page's memory; `fresh` looks at the disk whether it changed.
 */
async function knowBytes(k, e, fresh) {
  const had = k.texts.get(e.path);
  if (had && !fresh) return had.bytes?.slice() ?? null;
  const file = await e.handle.getFile();
  if (had && had.modified === file.lastModified && had.size === file.size) return had.bytes?.slice() ?? null;
  const bytes = file.size > SEARCH_MAX_BYTES ? null : new Uint8Array(await file.arrayBuffer());
  // asked anew: a search stopped meanwhile may have kept the same file
  k.held -= k.texts.get(e.path)?.bytes?.length ?? 0;
  k.texts.delete(e.path);
  if (k.held + (bytes?.length ?? 0) > KNOW_HELD) return bytes;
  k.held += bytes?.length ?? 0;
  k.texts.set(e.path, { bytes, modified: file.lastModified, size: file.size });
  return bytes?.slice() ?? null;
}

/**
 * The files and folders of the area on show by name, or the lines of their text that match, as the form asks. `typed`
 * is a search the typing started: it takes the files as read before, Enter and the button look at the disk again.
 */
async function runKnowledge({ typed = false } = {}) {
  stopKnowledge();
  const k = knowRead;
  const cur = k?.areas.find((a) => a.name === knowLast.area);
  const box = $('know-list');
  if (!cur?.found || cur.error || !box) return;
  const s = { area: cur.name, name: $('know-name').value.trim(), text: $('know-text').value, mode: $('know-mode').value };
  knowLast = s;
  const status = $('know-status');
  if (!s.name && !s.text) {
    status.textContent = '';
    box.replaceChildren(knowTree(knowRows(cur.entries)));
    return;
  }
  const run = { cancelled: false };
  knowRun = run;
  // a newer search, or another view: this one has nothing to show any more
  const live = () => knowRun === run && box.isConnected;
  const how = searchHow(s.mode);
  let files = cur.entries.filter((e) => e.kind === 'file');
  const folders = [];
  try {
    if (s.name) {
      const named = new Set(list((await door('knowledge', { op: 'names', pattern: s.name, paths: cur.entries.map((e) => e.path), ...how })).paths));
      if (!live()) return;
      // a folder found, not once more the ones found inside it (they follow it in the entries)
      for (const e of cur.entries) if (e.kind === 'directory' && named.has(e.path) && !e.path.startsWith(`${folders.at(-1)?.path}/`)) folders.push(e);
      const inFolder = (e) => folders.some((d) => e.path.startsWith(`${d.path}/`));
      // the full text reads what lies in a folder found, too
      files = files.filter((e) => named.has(e.path) || (s.text && inFolder(e)));
    }
  } catch (e) {
    if (live()) status.textContent = 'Nicht gesucht: ' + errText(e);
    return;
  }
  if (!s.text) {
    knowRun = null;
    const count = [folders.length ? `${num(folders.length)} Ordner` : null, files.length || !folders.length ? `${num(files.length)} ${files.length === 1 ? 'Datei' : 'Dateien'}` : null].filter(Boolean);
    status.textContent = `${count.join(', ')} ${folders.length + files.length === 1 ? 'passt' : 'passen'}.`;
    const rows = folders.flatMap((d) => knowRows(cur.entries.filter((e) => e.path.startsWith(`${d.path}/`)), { scope: 'hit:', head: d }));
    for (const e of files) rows.push(h('li', { class: 'file', style: '--depth:0', dataset: { path: e.path } }, fileButton(e, e.path)));
    box.replaceChildren(rows.length ? knowTree(rows) : h('p', { class: 'hint' }, 'Keine Datei und kein Ordner passt.'));
    return;
  }
  $('know-cancel').hidden = false;
  const hits = h('ul', { class: 'search-hits', id: 'know-hits' });
  const n = { total: 0, files: 0, shown: 0, done: 0, skipped: 0, todo: 0 };
  const report = () => {
    const left = n.skipped ? `, ${num(n.skipped)} Dateien über ${size(SEARCH_MAX_BYTES)} ausgelassen` : '';
    status.textContent = `${num(n.done)} von ${num(n.todo)} Dateien durchsucht: ${num(n.total)} Treffer in ${num(n.files)} Dateien${left}`;
  };
  try {
    const readable = new Set(list((await door('knowledge', { op: 'readable', paths: files.map((e) => e.path) })).paths));
    if (!live()) return;
    const todo = files.filter((e) => readable.has(e.path));
    const byPath = new Map(todo.map((e) => [e.path, e]));
    n.todo = todo.length;
    report();
    for (let i = 0; i < todo.length && !run.cancelled; i += KNOW_BATCH) {
      const params = [];
      const blobs = [];
      const part = todo.slice(i, i + KNOW_BATCH);
      // a file that went away is not searched
      const read = await Promise.all(part.map((e) => knowBytes(k, e, !typed).catch(() => undefined)));
      if (!live()) return;
      read.forEach((bytes, j) => {
        if (bytes === null) n.skipped++;
        else if (bytes) params.push({ id: part[j].path, path: part[j].path, text: blobs.push(bytes) });
      });
      if (params.length) {
        const r = await door('knowledge', { op: 'grep', pattern: s.text, files: params, ...how }, blobs);
        if (!live()) return;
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
        // the hits of the search before stay until this one has its first
        if (n.shown && !hits.isConnected) box.replaceChildren(hits);
      }
      n.done = Math.min(todo.length, i + KNOW_BATCH);
      report();
    }
    if (run.cancelled) status.textContent += ' (abgebrochen)';
    if (!n.total) box.replaceChildren(h('p', { class: 'hint' }, run.cancelled ? 'Kein Treffer bis hierher.' : 'Kein Treffer.'));
    else if (!run.cancelled && n.total > n.shown) hits.append(h('li', { class: 'hint small' }, `… und ${num(n.total - n.shown)} weitere Treffer`));
  } catch (e) {
    if (live()) status.textContent = 'Suche abgebrochen: ' + errText(e);
  } finally {
    // the button is this run's only while no newer one took over
    if (knowRun === run) {
      knowRun = null;
      hideCancel();
    }
  }
}

/** What a copy does with `<<customer>>`, under the file in the preview and in its window. */
function copyNote() {
  return h(
    'p',
    { class: 'hint small' },
    'Kopiert im gewählten Format; ',
    nt('<<customer>>'),
    st.folder ? [' wird zum Kontakt von Fall ', nt(st.folder.caseName), '.'] : ' bleibt stehen, solange kein Fall offen ist.',
  );
}

/** A file of the knowledge in the preview: Markdown drawn, text, a picture, a PDF to open; `mark` a hit to show. */
async function knowPreview(e, button = null, mark = null) {
  const pane = $('asset-preview');
  if (!pane || !e) return;
  // the entry of the view names the file on show, as the file view of a case does: a reload and a tab of its own find it
  navCommit('knowledge', { file: e.path }, { replace: true });
  const seq = bumpPreview();
  dropPreview();
  knowShown = e.path;
  for (const b of document.querySelectorAll('#knowledge .link[aria-current]')) b.removeAttribute('aria-current');
  button?.setAttribute('aria-current', 'true');
  let file;
  try {
    file = await e.handle.getFile();
  } catch (err) {
    if (isPreview(seq)) pane.replaceChildren(h('p', { class: 'hint' }, nt(e.path), `: nicht lesbar (${errText(err)})`));
    return;
  }
  if (!isPreview(seq)) return;
  const { kind, mime } = fileKind(e.name);
  const actions = h('div', { class: 'asset-actions' });
  const area = knowRead?.areas.find((a) => e.path === a.dir || e.path.startsWith(`${a.dir}/`));
  const copyable = /\.(md|txt)$/i.test(e.name);
  if (copyable) actions.append(copyControls('know-copy', (format) => copyKnowledge(e, format)));
  if (kind === 'text' || kind === 'image') {
    const opts = () => ({ entries: area?.entries ?? [], copy: copyable ? (format) => copyKnowledge(e, format) : null, note: copyable ? copyNote() : null });
    actions.append(h('button', { type: 'button', id: 'as-window', onclick: () => openFileWindow(e, null, opts()) }, 'Im Fenster öffnen'));
  }
  const state = readNavState({ cd: NAV_VERSION, view: 'knowledge', file: e.path });
  actions.append(h('button', { type: 'button', id: 'as-own-tab', title: 'Wissen mit dieser Datei in einem neuen Tab', onclick: () => openInOwnTab(state) }, 'In eigenem Tab öffnen'));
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
  if (copyable) out.push(copyNote());
  if (kind === 'image') {
    if (file.size > MAX_IMAGE_BYTES) out.push(h('p', { class: 'hint' }, `Größer als ${size(MAX_IMAGE_BYTES)}: nur als Kopie.`));
    else {
      const previewUrl = setPreviewUrl(URL.createObjectURL(new Blob([file], { type: mime })));
      out.push(h('img', { class: 'asset-image', src: previewUrl, alt: e.name, draggable: 'false' }));
    }
  } else if (kind === 'text' && /\.(md|markdown)$/i.test(e.name) && file.size <= MAX_PREVIEW_TEXT) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    const view = await busy(() => door('doc_view', { name: e.name, blob: 1 }, [bytes]), () => {});
    if (!isPreview(seq)) return;
    const target = h('div', { class: 'doc-body', id: 'doc-body' });
    const draw = (rendered) => {
      dropPreviewUrls();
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
    if (!isPreview(seq)) return;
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

document.head.append(h('style', {}, KNOWLEDGE_CSS));

// `copy` and `copyNote`: a document of the knowledge opened over a link copies as the view does (main.js, openWorkDoc)
const VIEW = { show: showKnowledge, copy: copyKnowledge, copyNote };
