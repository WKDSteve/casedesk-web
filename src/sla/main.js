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
  settings: SLA_DEFAULTS,
  timer: 0,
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
  const out = { id: dir.name };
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
  const open = await childDir(root, sla.settings.open);
  if (!open) return { at: Date.now(), cases: [], missing: sla.settings.open };
  const dirs = [];
  for await (const e of open.values()) if (e.kind === 'directory' && isCaseFolder(e.name)) dirs.push(e);
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const cases = [];
  for (let i = 0; i < Math.min(dirs.length, MAX_SLA_CASES); i += SLA_READERS) {
    cases.push(...(await Promise.all(dirs.slice(i, i + SLA_READERS).map(readCase))));
  }
  return { at: Date.now(), cases, more: Math.max(0, dirs.length - MAX_SLA_CASES) };
}

// ── reckoning and drawing ────────────────────────────────────────────────────────────────────────────────────────

/** The zone of the browser over the years the cases may span: three years back, one ahead. */
function zone(nowS) {
  const year = 365 * 86400;
  return zoneTransitions(nowS - 3 * year, nowS + year, (ms) => -new Date(ms).getTimezoneOffset());
}

async function reckon() {
  if (!sla.read || !sla.engine) return;
  const nowS = Math.floor(Date.now() / 1000);
  const blobs = [];
  // copies: the call hands its blobs to the worker (transferred, so detached here), and the same files are reckoned
  // again every minute and with every change of the view
  const cases = sla.read.cases.map((c) => {
    const out = { id: c.id };
    if (c.sidecar) out.sidecar = blobs.push(c.sidecar.slice());
    if (c.stream) out.stream = blobs.push(c.stream.slice());
    return out;
  });
  const s = sla.settings;
  const r = await sla.engine.call('sla', { now: nowS, zone: zone(nowS), cases, view: { priorities: s.priorities, hide_waiting: s.hideWaiting, sort: s.sort } }, blobs);
  const doc = JSON.parse(r.text);
  if (r.code) throw new Error(`${r.code}: ${doc.message}`);
  sla.answer = doc;
  draw();
}

function cell(c) {
  const bar = cellBar(c);
  return h('td', { class: `cell hl-${c.hl}` }, h('span', { class: 'glyph', 'aria-hidden': 'true' }, c.glyph), ' ', h('span', { class: 'text' }, cellText(c)), bar ? h('span', { class: 'bar', 'aria-hidden': 'true' }, ` ${bar}`) : null);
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
  const summary = `${s.priorities.map((d) => `P${d}`).join(' ') || 'keine Priorität'} · ${s.hideWaiting ? 'Wartende ausgeblendet' : 'Wartende sichtbar'} · ${SLA_SORTS[s.sort]}`;
  const details = h(
    'details',
    { id: 'sla-settings', open: s.expanded ? true : undefined, ontoggle: (ev) => {
      s.expanded = ev.target.open;
      saveSettings();
    } },
    h('summary', {}, 'Einstellungen ', h('span', { class: 'dim', id: 'sla-settings-summary' }, summary), h('span', { class: 'dim' }, ' (s)')),
    h('div', { class: 'settings-body' }, prios, h('span', { class: 'dim' }, '(1–4)'), waiting, h('span', { class: 'dim' }, '(w)'), h('label', { for: 'sla-sort' }, 'Reihenfolge '), sort, h('span', { class: 'dim' }, '(o)'), h('label', { for: 'sla-open' }, 'Ordner der offenen Fälle '), open),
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
        ? h('tr', { class: 'broken', 'data-id': r.id }, h('td', { class: 'dim' }, '–'), h('td', { translate: 'no' }, r.id), h('td', { colspan: '7', class: 'hl-over' }, `nicht lesbar: ${r.error}`))
        : h(
            'tr',
            { 'data-id': r.id },
            h('td', { class: r.digit ? 'pr' : 'pr dim' }, r.digit ? `P${r.digit}` : 'P?'),
            h('td', { translate: 'no', title: r.title || undefined }, r.id),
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
    out.push(countsLine(), ...table(), h('p', { class: 'dim legend' }, 'PF: Update im Takt für Produktfehler · ✓ erfüllt · ● im Plan · ▲ knapp · ✖ überfällig · ⏸ steht'));
  }
  main.replaceChildren(...out);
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
    sla.read = await readTree();
    await reckon();
    say(`Gelesen ${new Date(sla.read.at).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}; die Uhren laufen jede Minute weiter.`);
  } catch (e) {
    say(`Nicht gelesen: ${errText(e)}`);
    draw();
  } finally {
    delete document.body.dataset.busy;
  }
}

/** The same files, the clock moved on or the view changed. */
async function redraw() {
  try {
    if (sla.read) await reckon();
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
  // the clocks move on: every minute, and at once when the tab comes back
  sla.timer = window.setInterval(() => {
    if (document.visibilityState === 'visible') redraw();
  }, 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') redraw();
  });
  if (sla.folder?.permission === 'granted') await refresh();
}

main();
