// The view Nachschlagen of casedesk.html: the commands of casedesk.nvim and the cheat sheets and workflows around it, to
// look up fast. Nothing is packed into the page: every text is read at run time from folders the person picks (a checkout
// of casedesk.nvim, the tasks vault, the nvim configuration). The texts stay in the page's memory, IndexedDB holds the
// three handles. build/pack.mjs packs this file apart (part `view-lookup`) and main.js runs it the first time the view is
// wanted (`showLookup`). The names of the comment `global` below (but LOOKUP_CSS) come from main.js.
/* global LOOKUP_CSS, h, nt, num, $, st, door, say, size, errText, goStart, grantAccess, closeLog, navCommit, dropPreview, shownView, renderSidebar, renderStatus, childFile, childFolder, listTree, busy, docNodes, mdSwitch, pickFolder, permissionOf, displayName */

/** The folders to pick, and what of each is read: files, and folders with every Markdown file below them. */
const LOOKUP_SOURCES = [
  {
    id: 'casedesk',
    label: 'casedesk.nvim',
    hint: 'der Checkout von casedesk.nvim',
    files: ['docs/commands.md', 'CHEATSHEET.md', 'docs/logview-cheatsheet.md', 'docs/WORKFLOW.md'],
    folders: ['docs/workflows'],
  },
  { id: 'vault', label: 'Cheat Sheets (tasks-vault)', hint: 'der Ordner tasks-vault', files: [], folders: ['casedesk.nvim/Backlog/CHEATSHEETS'] },
  { id: 'nvim', label: 'Notizen (nvim-Config)', hint: 'der Ordner der nvim-Konfiguration', files: [], folders: ['docs/NOTES/Casedesk', 'docs/NOTES/LogViewer', 'docs/NOTES/TESTING-WORKFLOW'] },
];
const LOOKUP_FILE_MAX = 1024 * 1024;
const LOOKUP_ALL_MAX = 8 * 1024 * 1024;
/** Hits drawn at most: a one-letter search would otherwise draw everything twice. */
const LOOKUP_SHOWN = 300;

const lookupKey = (id) => `lookup:${id}`;
/** The folders picked: id -> `{ handle, name, permission }`. */
const lookupDirs = new Map();
/** What was read: `{ commands: [{ group, invocation, text }], docs: [{ source, path, title, text }], missing: [] }`. */
let lookupRead = null;
/** What was last typed: in the page's memory only. */
let lookupTyped = '';

async function loadLookupDirs() {
  for (const s of LOOKUP_SOURCES) {
    if (lookupDirs.has(s.id)) continue;
    try {
      const handle = (await st.kv.get(lookupKey(s.id)))?.handle;
      if (handle && handle.kind === 'directory' && typeof handle.values === 'function') {
        lookupDirs.set(s.id, { handle, name: displayName(handle.name), permission: await permissionOf(handle, 'read') });
      }
    } catch {
      // nothing kept
    }
  }
}

async function chooseLookupDir(id) {
  const r = await pickFolder(window, { id: `casedesk-web-lookup-${id}`, mode: 'read' });
  if (r.kind === 'cancelled') return;
  if (r.kind !== 'picked') return say(`Ordner nicht gewählt: ${r.message}`);
  lookupDirs.set(id, { handle: r.handle, name: displayName(r.handle.name), permission: 'granted' });
  await busy(() => st.kv.put(lookupKey(id), { handle: r.handle }));
  await showLookup({ again: true });
}

async function forgetLookupDir(id) {
  lookupDirs.delete(id);
  await busy(() => st.kv.put(lookupKey(id), null));
  await showLookup({ again: true });
}

/** The folder or file at `path` below `dir`, or null. */
async function lookupAt(dir, path, kind) {
  const parts = path.split('/');
  const last = parts.pop();
  let at = dir;
  for (const p of parts) at = at && (await childFolder(at, p));
  if (!at) return null;
  return kind === 'file' ? childFile(at, last) : childFolder(at, last);
}

/** The table rows of docs/commands.md: `| `invocation` | description |` under `## <command>`; `\|` is a pipe. */
function commandRows(text) {
  const rows = [];
  let group = '';
  for (const line of text.split('\n')) {
    const head = /^## +(.+?)\s*$/.exec(line);
    if (head) group = head[1];
    const m = /^\| *`((?:\\\||[^`])+)` *\| *(.*?) *\|\s*$/.exec(line);
    if (m && group) rows.push({ group, invocation: m[1].replaceAll('\\|', '|'), text: m[2].replaceAll('\\|', '|') });
  }
  return rows;
}

/** A document in pieces by its headings of level 1 and 2, a fence not being a heading. */
function docPieces(text, name) {
  const out = [];
  let title = name;
  let lines = [];
  let fence = false;
  const close = () => {
    // a heading with nothing below it is nothing to look up
    if (lines.some((l) => l.trim() && !/^#{1,2} /.test(l))) out.push({ title, text: lines.join('\n') });
    lines = [];
  };
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const head = fence ? null : /^#{1,2} +(.+?)\s*$/.exec(line);
    if (head) {
      close();
      title = head[1];
    }
    lines.push(line);
  }
  close();
  return out;
}

async function readLookup() {
  const out = { commands: [], docs: [], missing: [] };
  let total = 0;
  const read = async (source, path, handle) => {
    const file = await handle.getFile();
    if (file.size > LOOKUP_FILE_MAX || total + file.size > LOOKUP_ALL_MAX) return void out.missing.push(`${path}: zu groß (${size(file.size)})`);
    total += file.size;
    const text = (await file.text()).replaceAll('\r\n', '\n');
    if (path === 'docs/commands.md') {
      out.commands = commandRows(text);
      return;
    }
    for (const piece of docPieces(text, path)) out.docs.push({ source: source.label, path, ...piece });
  };
  for (const source of LOOKUP_SOURCES) {
    const dir = lookupDirs.get(source.id);
    if (!dir || dir.permission !== 'granted') continue;
    try {
      for (const path of source.files) {
        const handle = await lookupAt(dir.handle, path, 'file');
        if (handle) await read(source, path, handle);
        else out.missing.push(`${path} fehlt in ${dir.name}`);
      }
      for (const path of source.folders) {
        const folder = await lookupAt(dir.handle, path, 'directory');
        if (!folder) {
          out.missing.push(`${path}/ fehlt in ${dir.name}`);
          continue;
        }
        for (const e of await listTree(folder, 4, { prefix: path })) {
          if (e.kind === 'file' && /\.md$/i.test(e.name)) await read(source, e.path, e.handle);
        }
      }
    } catch (e) {
      out.missing.push(`${source.label}: ${errText(e)}`);
    }
  }
  return out;
}

/** Every word of `typed` is in `text`, case aside. */
const lookupHit = (words, text) => {
  const low = text.toLowerCase();
  return words.every((w) => low.includes(w));
};

async function copyInvocation(text) {
  try {
    await navigator.clipboard.writeText(text);
    say(`Kopiert: ${text}`);
  } catch (e) {
    say(`Nicht kopiert: ${errText(e)}`);
  }
}

/** The body of a document piece, drawn when it is first opened: the core's Markdown reader, or the source. */
async function drawPiece(piece, target) {
  if (!target.isConnected) return;
  if (!st.settings.mdRendered) return void target.replaceChildren(h('pre', { class: 'asset-text', translate: 'no' }, piece.text));
  if (piece.view === undefined) {
    if (!st.engine) st.engine = await st.engineStart;
    piece.view = await door('doc_view', { name: 'piece.md', blob: 1 }, [new TextEncoder().encode(piece.text)]).catch(() => null);
  }
  if (!target.isConnected) return;
  if (piece.view) target.replaceChildren(...docNodes(piece.view, { entry: { path: piece.path, name: piece.path }, entries: [] }));
  else target.replaceChildren(h('pre', { class: 'asset-text', translate: 'no' }, piece.text));
}

function pieceItem(piece) {
  const body = h('div', { class: 'doc-body' });
  const details = h('details', { class: 'lookup-piece' }, h('summary', {}, h('span', { translate: 'no' }, piece.title), ' ', h('span', { class: 'hint', translate: 'no' }, piece.path)), body);
  details.addEventListener('toggle', () => {
    if (details.open && !body.firstChild) drawPiece(piece, body);
  });
  return details;
}

function commandItem(c) {
  return h(
    'li',
    { class: 'lookup-command' },
    h('code', { translate: 'no' }, c.invocation),
    h('button', { type: 'button', class: 'lookup-copy', 'aria-label': `Befehl kopieren: ${c.invocation}`, onclick: () => copyInvocation(c.invocation) }, 'Kopieren'),
    h('p', {}, c.text),
  );
}

function drawHits() {
  const box = $('lookup-list');
  if (!box || !lookupRead) return;
  const words = $('lookup-text').value.toLowerCase().split(/\s+/).filter(Boolean);
  lookupTyped = $('lookup-text').value;
  const commands = lookupRead.commands.filter((c) => lookupHit(words, `${c.invocation} ${c.text}`));
  const docs = lookupRead.docs.filter((d) => lookupHit(words, `${d.title} ${d.path} ${d.text}`));
  const out = [];
  let shown = 0;
  const groups = new Map();
  for (const c of commands) {
    if (shown >= LOOKUP_SHOWN) break;
    shown++;
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups.get(c.group).push(c);
  }
  for (const [group, rows] of groups) out.push(h('h2', { translate: 'no' }, group), h('ul', { class: 'lookup-commands' }, rows.map(commandItem)));
  const sources = new Map();
  for (const d of docs) {
    if (shown >= LOOKUP_SHOWN) break;
    shown++;
    if (!sources.has(d.source)) sources.set(d.source, []);
    sources.get(d.source).push(d);
  }
  for (const [source, pieces] of sources) out.push(h('h2', {}, source), ...pieces.map(pieceItem));
  box.replaceChildren(...out);
  const found = commands.length + docs.length;
  $('lookup-status').textContent = `${num(commands.length)} Befehle, ${num(docs.length)} Abschnitte${found > shown ? `, die ersten ${num(shown)} gezeigt` : ''}`;
}

function sourceRow(s) {
  const dir = lookupDirs.get(s.id);
  const actions = [h('button', { type: 'button', id: `lookup-pick-${s.id}`, onclick: () => chooseLookupDir(s.id) }, dir ? 'Anderen Ordner wählen …' : 'Ordner wählen …')];
  if (dir && dir.permission !== 'granted') {
    actions.push(
      h(
        'button',
        {
          type: 'button',
          id: `lookup-grant-${s.id}`,
          onclick: async () => {
            dir.permission = await grantAccess(dir.handle, 'read');
            await showLookup({ again: true });
          },
        },
        'Zugriff erlauben',
      ),
    );
  }
  if (dir) actions.push(h('button', { type: 'button', id: `lookup-forget-${s.id}`, onclick: () => forgetLookupDir(s.id) }, 'Vergessen'));
  const state = !dir ? `fehlt: ${s.hint}` : dir.permission === 'granted' ? dir.name : `${dir.name} (der Browser fragt erst wieder nach dem Zugriff)`;
  return h('li', {}, h('strong', {}, `${s.label}: `), h('span', { translate: 'no' }, state), ' ', ...actions);
}

/** The view. `again` reads the folders anew. */
async function showLookup({ again = false } = {}) {
  await loadLookupDirs();
  closeLog(true);
  navCommit('lookup', {}, { replace: shownView() === 'lookup' });
  dropPreview();
  const head = [
    h('h1', {}, 'Nachschlagen'),
    h('p', { class: 'hint' }, 'Befehle, Cheat Sheets und Workflows aus gewählten Ordnern, nur lesend und nur im Speicher der Seite.'),
    h('ul', { class: 'lookup-sources' }, LOOKUP_SOURCES.map(sourceRow)),
  ];
  const root = h('div', { class: 'lookup', id: 'lookup' }, head, h('p', { class: 'hint', role: 'status' }, 'Die Ordner werden gelesen …'));
  $('log').replaceChildren(root);
  if (again || !lookupRead) lookupRead = await readLookup();
  if (shownView() !== 'lookup' || !root.isConnected) return;
  const redraw = () => {
    for (const d of document.querySelectorAll('.lookup-piece')) d.querySelector('.doc-body').replaceChildren();
    drawHits();
  };
  root.replaceChildren(
    ...head,
    h(
      'search',
      {},
      h(
        'form',
        { 'aria-label': 'Nachschlagen', onsubmit: (ev) => ev.preventDefault() },
        h('label', { for: 'lookup-text' }, 'Suchen (alle Wörter)'),
        h('input', { type: 'search', id: 'lookup-text', value: lookupTyped, oninput: drawHits, autocomplete: 'off', spellcheck: 'false' }),
        h('button', { type: 'button', id: 'lookup-reload', onclick: () => showLookup({ again: true }) }, 'Neu lesen'),
        mdSwitch('lookup-rendered', redraw),
      ),
    ),
    lookupRead.missing.length ? h('ul', { class: 'hint', id: 'lookup-missing' }, lookupRead.missing.map((m) => h('li', {}, m))) : '',
    h('p', { id: 'lookup-status', class: 'hint', role: 'status' }),
    h('div', { id: 'lookup-list' }),
  );
  drawHits();
  renderSidebar();
  renderStatus();
  $('lookup-text').focus();
}

document.head.append(h('style', {}, LOOKUP_CSS));

const VIEW = { show: showLookup };
