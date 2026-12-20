// The view References of casedesk.html: every link of the texts of all cases of the work repo, one row per target, as
// the core finds and groups them (door `refs`, `casedesk.web.refs`, the list of `:Cases refs` in Neovim). build/pack.mjs
// packs this file apart (part `view-refs`, gzip) and main.js runs it the first time the view is wanted (`showRefs`): the
// page loads nothing, it only unpacks what it carries. The build wraps it into `window.casedeskView = (ctx) => ...`:
// the names of the comment `global` below (but REFS_CSS) come from main.js in `ctx`, `VIEW` is what it gives back. The page counts nothing itself: kinds, places, groups, counts are the core's; it only
// shows the rows the filters leave and sorts them by the number of cases.
/* global REFS_CSS, h, nt, num, list, $, st, door, say, searchCases, caseKey, listTree, openSearchHit, openCaseFile, SEARCH_MAX_BYTES */

const REFS_KINDS = { docs: 'Doku', kb: 'KB', jira: 'Jira', sap: 'SAP', ticket: 'Ticket', microsoft: 'Microsoft', other: 'Sonstige' };
const REFS_PLACES = { links: 'Links.md', summary: 'Summary', replies: 'Replies', research: 'Research', stream: 'Activity', note: 'Notiz' };
/** What the filters stand on; kept in the page's memory, as the search keeps its form. */
const refsFilter = { kind: '', place: '', kase: '', text: '' };
/** A case as the view names it (`SAP/1268054`), and as the door gets it. */
const refsCase = (c) => `${c.area}/${c.short ?? c.name}`;

/** The view on show: `own` the open case alone (Fall → Referenzen), else every case of the work repo; and its answer. */
let refsNow = { own: false, doc: null };

/** The texts of every case (or of the open one), read one case after the other (no `assets/`), and the door's answer. */
async function refsRead(status, own) {
  const cases = own ? [st.folder.case ?? { area: '', name: st.folder.name }] : searchCases();
  const files = [];
  const blobs = [];
  let tosca;
  for (const [i, c] of cases.entries()) {
    status.textContent = `${num(i)} von ${num(cases.length)} Fällen gelesen …`;
    const handle = own ? st.folder.handle : st.cases?.handles.get(caseKey(c));
    const entries = handle ? (await listTree(handle).catch(() => [])).filter((e) => e.kind === 'file' && !e.path.startsWith('assets/')) : [];
    if (!entries.length) continue;
    // the version the customer runs: the sidecar of the open case says it (no text file for the door), the core compares
    const side = own ? entries.find((e) => e.path === '.case.json') : null;
    if (side) {
      try {
        const file = await side.handle.getFile();
        if (file.size <= SEARCH_MAX_BYTES) tosca = JSON.parse(await file.text()).tosca_version;
      } catch {
        // a sidecar that is no JSON names no version
      }
    }
    const keep = new Set(list((await door('search', { op: 'readable', paths: entries.map((e) => e.path), assets: false })).paths));
    for (const e of entries) {
      if (!keep.has(e.path)) continue;
      try {
        const file = await e.handle.getFile();
        if (file.size > SEARCH_MAX_BYTES) continue;
        const bytes = new Uint8Array(await file.arrayBuffer());
        files.push({ path: e.path, case: refsCase(c), blob: blobs.push(bytes) });
      } catch {
        // a file that went away has no links
      }
    }
  }
  const doc = await door('refs', { files, tosca_version: typeof tosca === 'string' ? tosca : undefined }, blobs);
  doc.hasLinks = files.some((f) => f.path === 'Links.md');
  return doc;
}

/** A row's title: its link text, else the path of the page. */
function refsTitle(g) {
  if (g.text) return g.text;
  try {
    const u = new URL(g.url);
    return u.host + (u.pathname === '/' ? '' : u.pathname);
  } catch {
    return g.url;
  }
}

const refsWeb = (u) => /^https?:\/\//i.test(u);

/** The right-click menu of a row (also Shift+F10): open in a new tab, copy, show in the case. Navigation only, no request. */
function refsMenu(ev, g, first, open) {
  ev.preventDefault();
  ev.stopPropagation();
  document.getElementById('context-menu')?.remove();
  const web = refsWeb(g.url);
  const copy = (text, what) => navigator.clipboard.writeText(text).then(() => say(`${what} kopiert`), () => say('Nicht kopiert: der Browser verweigert die Zwischenablage'));
  const esc = (s) => s.replace(/[[\]\\]/g, '\\$&');
  const items = [
    ['In neuem Tab öffnen', () => window.open(g.url, '_blank', 'noopener,noreferrer'), !web],
    ['Adresse kopieren', () => copy(g.url, 'Adresse')],
    ['Als Markdown-Link kopieren', () => copy(`[${esc(refsTitle(g))}](${g.url.replace(/[()]/g, encodeURIComponent)})`, 'Markdown-Link')],
    ['Im Fall zeigen', first, !first],
    [g.cases > 1 ? 'Andere Fälle mit dieser Referenz' : 'Stellen zeigen', open],
  ];
  const panel = h('div', { class: 'menu-panel context-menu', role: 'menu', id: 'context-menu', 'aria-label': 'Kontextmenü' }, items.map(([label, run, off]) => h('button', { type: 'button', class: 'menu-item', role: 'menuitem', disabled: off, onclick: run }, label)));
  const wrap = h('div', { class: 'menu context-wrap' }, panel);
  document.body.append(wrap);
  const r = ev.target.getBoundingClientRect();
  const x = ev.clientX || r.left + 8;
  const y = ev.clientY || r.bottom;
  panel.style.left = `${Math.max(4, Math.min(x, innerWidth - panel.offsetWidth - 4))}px`;
  panel.style.top = `${Math.max(4, Math.min(y, innerHeight - panel.offsetHeight - 4))}px`;
  const close = () => {
    wrap.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => {
    const b = [...panel.querySelectorAll('button:not([disabled])')];
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      ev.target.focus?.();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      b[(b.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : b.length - 1)) % b.length]?.focus();
    }
  };
  document.addEventListener('keydown', onKey, true);
  panel.addEventListener('click', close, true);
  setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
  panel.querySelector('button:not([disabled])')?.focus();
}

function refsDraw(doc) {
  const out = $('refs-rows');
  if (!out) return;
  const own = refsNow.own;
  // the open case alone has no filter by case
  const f = own ? { ...refsFilter, kase: '' } : refsFilter;
  const text = f.text.trim().toLowerCase();
  const all = list(doc.refs);
  const groups = list(doc.groups)
    .map((g, i) => ({ g, i }))
    .sort((a, b) => (own ? Math.min(...list(a.g.refs)) - Math.min(...list(b.g.refs)) : b.g.cases - a.g.cases || a.i - b.i))
    .map(({ g }) => g);
  const rows = [];
  // the open case: the entries of Links.md first under their headings, with their purpose; the other links below by kind
  const heads = new Map();
  const head = (key, title) => {
    if (!heads.has(key)) heads.set(key, { title, rows: [] });
    return heads.get(key).rows;
  };
  for (const g of groups) {
    if (f.kind && g.kind !== f.kind) continue;
    if (text && !`${refsTitle(g)} ${g.url}`.toLowerCase().includes(text)) continue;
    const at = list(g.refs)
      .map((n) => all[n - 1])
      .filter((r) => r && (!f.place || r.place.kind === f.place) && (!f.kase || r.place.case === f.kase))
      .map((r) => ({ r, c: own ? st.folder : searchCases().find((x) => refsCase(x) === r.place.case) }));
    if (!at.length) continue;
    const spot = at.find((s) => s.c);
    const open = (s) => (own ? openCaseFile(s.r.place.path, { pattern: s.r.url, mode: 'plain', nth: 0 }) : openSearchHit(s.c, s.r.place.path));
    const listed = own ? list(g.refs).map((n) => all[n - 1]).find((r) => r?.place.kind === 'links') : null;
    const details = h(
      'details',
      { class: 'ref' },
      h(
        'summary',
        {},
        // a click on the title goes to the page (a new tab, no request of this page); the rest of the row unfolds it
        refsWeb(g.url) ? h('a', { class: 'ref-title', href: g.url, target: '_blank', rel: 'noopener noreferrer', translate: 'no' }, refsTitle(g)) : h('span', { class: 'ref-title', translate: 'no' }, refsTitle(g)),
        ' ',
        h('span', { class: `ref-kind kind-${g.kind}` }, REFS_KINDS[g.kind] ?? g.kind),
        h('span', { class: 'dim' }, ` · ${num(g.cases)} ${g.cases === 1 ? 'Fall' : 'Fälle'} · ${num(g.count)} ${g.count === 1 ? 'Stelle' : 'Stellen'}`, list(g.versions).length ? ` · Versionen ${list(g.versions).join(', ')}` : ''),
        listed?.place.purpose ? h('span', { class: 'ref-purpose' }, ` – ${listed.place.purpose}`) : null,
      ),
      h('p', { class: 'ref-url small', translate: 'no' }, g.url),
      h(
        'ul',
        { class: 'ref-places' },
        at.map((s) => {
          const { r, c } = s;
          const where = `${own ? '' : `${r.place.case} · `}${r.place.path}:${r.line}`;
          return h(
            'li',
            {},
            c ? h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => open(s) }, where) : nt(where),
            ` ${REFS_PLACES[r.place.kind] ?? r.place.kind}`,
            r.place.purpose ? h('span', { class: 'dim' }, ` – ${r.place.purpose}`) : null,
          );
        }),
      ),
    );
    details.addEventListener('contextmenu', (ev) => refsMenu(ev, g, spot && (() => open(spot)), () => (details.open = true)));
    const li = h('li', {}, details);
    if (!own) rows.push(li);
    else if (listed) head(`0${listed.place.group ?? ''}`, listed.place.group ?? 'Links.md').push(li);
    else head(`1${Object.keys(REFS_KINDS).indexOf(g.kind)}`, REFS_KINDS[g.kind] ?? g.kind).push(li);
  }
  for (const [, { title, rows: items }] of [...heads].sort(([a], [b]) => (a[0] !== b[0] || a[0] === '0' ? (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) : a < b ? -1 : 1))) rows.push(h('li', { class: 'refs-head' }, h('h2', {}, title)), ...items);
  out.replaceChildren(...rows);
  const shown = rows.filter((li) => !li.classList.contains('refs-head')).length;
  $('refs-count').textContent = `${num(shown)} von ${num(groups.length)} Zielen`;
}

/** The view, drawn into `#log`; the door's answer is kept for the cases it was read from. `own`: the open case alone. */
async function refsShow(own = false) {
  const status = h('p', { class: 'hint', role: 'status', id: 'refs-count' }, own ? 'Der Fall wird gelesen …' : 'Die Fälle werden gelesen …');
  const choice = (key, label, values, words) =>
    h(
      'label',
      {},
      `${label} `,
      h(
        'select',
        {
          id: `refs-${key}`,
          onchange: (ev) => {
            refsFilter[key] = ev.target.value;
            refsDraw(refsNow.doc);
          },
        },
        h('option', { value: '' }, 'alle'),
        values.map(([v, n]) => h('option', { value: v, selected: refsFilter[key] === v }, n === null ? (words[v] ?? v) : `${words[v] ?? v} (${num(n)})`)),
      ),
    );
  const form = h('div', { class: 'refs-filters', id: 'refs-filters' });
  const note = h('p', { class: 'hint', id: 'refs-nolinks', hidden: true });
  $('log').replaceChildren(h('div', { class: 'refs', id: 'refs-view' }, h('h1', {}, own ? 'Referenzen dieses Falls' : 'Referenzen der Fälle'), form, status, note, h('ul', { class: 'refs-rows', id: 'refs-rows' })));
  try {
    // the open case is read each time (it may have changed); the cases of the work repo once per list of cases
    if (own || st.refs?.cases !== st.cases) {
      const doc = await refsRead(status, own);
      if (!own) st.refs = { cases: st.cases, doc };
      refsNow = { own, doc };
    } else refsNow = { own, doc: st.refs.doc };
  } catch (e) {
    status.textContent = 'Nicht gelesen.';
    return say(`Referenzen: ${e.message}`);
  }
  const doc = refsNow.doc;
  if (!$('refs-rows')) return;
  if (own && !doc.hasLinks) {
    note.hidden = false;
    note.append('Dieser Fall hat keine ', nt('Links.md'), '. In Neovim legt ', nt(':Case links add'), ' sie an; die Seite schreibt sie nicht.');
  }
  const links = own ? doc.doc_links : null;
  const wrong = links ? list(links.mismatches) : [];
  if (wrong.length) {
    // the doc links on another Tosca version than the customer's: the core found them, the page names them
    note.after(
      h(
        'div',
        { class: 'hint warn', id: 'refs-doclinks' },
        h('p', {}, `${num(wrong.length)} ${wrong.length === 1 ? 'Doku-Link' : 'Doku-Links'} auf andere Tosca-Version (Kunde: ${links.customer_version}, Quelle: ${links.customer_source})`),
        h('ul', {}, wrong.map((m) => h('li', {}, h('a', { href: m.url, target: '_blank', rel: 'noopener noreferrer', translate: 'no' }, m.url), h('span', { class: 'dim' }, ` – ${m.found_version} in `), nt(m.file)))),
      ),
    );
  }
  const kases = [...new Set(list(doc.refs).map((r) => r.place.case))].sort();
  form.replaceChildren(
    choice('kind', 'Art', list(doc.kinds).map((k) => [k, doc.counts.kinds[k] ?? 0]), REFS_KINDS),
    choice('place', 'Fundort', list(doc.places).map((p) => [p, doc.counts.places[p] ?? 0]), REFS_PLACES),
    own ? null : choice('kase', 'Fall', kases.map((k) => [k, null]), {}),
    h(
      'label',
      {},
      'Text ',
      h('input', {
        type: 'search',
        id: 'refs-text',
        value: refsFilter.text,
        oninput: (ev) => {
          refsFilter.text = ev.target.value;
          refsDraw(doc);
        },
      }),
    ),
  );
  refsDraw(doc);
}

document.head.append(h('style', {}, REFS_CSS));

const VIEW = { show: refsShow };
