// The view Wissen of casedesk.html: what lies in the work repo beside the cases (Workflow/, Terminologie/, MyDomains/, Notes/),
// as `:Cases wordings`, `:Cases terminology` and `:Tricentis links` know them in Neovim. build/pack.mjs packs this file
// apart (part `view-knowledge`, gzip) and main.js runs it the first time the view is wanted (`showKnowledge`). The names of
// the comment `global` below (but KNOWLEDGE_CSS) come from main.js; `VIEW` is what it gives back.
/* global KNOWLEDGE_CSS, h, nt, num, list, $, st, door, say, size, errText, goStart, grantAccess, closeLog, navCommit, dropPreview, bumpPreview, isPreview, setPreviewUrl, dropPreviewUrls, shownView, renderSidebar, renderStatus, childFile, childFolder, listTree, SEARCH_MODES, searchHow, SEARCH_MAX_BYTES, SEARCH_MAX_SHOWN, fileKind, copyControls, copyText, saveCopy, MAX_IMAGE_BYTES, MAX_PREVIEW_TEXT, busy, docNodes, showPaneLinks, mdSwitch, markInPreview, openFileWindow, openInOwnTab, readNavState, NAV_VERSION */
//
// The core (door `knowledge`, casedesk.web.knowledge) names the areas and says which entries of a folder the page may
// list; a folder it leaves out is never opened, so `Notes/Credentials` is neither listed nor read. The view only reads;
// a copy of a template or a wording goes to the clipboard in the format chosen, `<<customer>>` the contact of the case
// open.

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
  if (knowRun) knowRun.cancelled = true;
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
  if (wanted) knowLast.area = wanted.a.name;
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
  if (wanted) await knowPreview(wanted.e, [...document.querySelectorAll('#know-tree li.file')].find((li) => li.dataset.path === file)?.querySelector('button') ?? null);
  else if (file) say('Die Datei dieser Ansicht ist nicht mehr da.');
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

const VIEW = { show: showKnowledge };
