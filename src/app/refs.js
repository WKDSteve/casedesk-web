// The view References of casedesk.html: every link of the texts of all cases of the work repo, one row per target, as
// the core finds and groups them (door `refs`, `casedesk.web.refs`, the list of `:Cases refs` in Neovim). build/pack.mjs
// packs this file apart (part `view-refs`, gzip) and main.js runs it the first time the view is wanted (`showRefs`): the
// page loads nothing, it only unpacks what it carries. The build wraps it into `window.casedeskView = (ctx) => ...`:
// the names of the comment `global` below (but REFS_CSS) come from main.js in `ctx`, `VIEW` is what it gives back. The page counts nothing itself: kinds, places, groups, counts are the core's; it only
// shows the rows the filters leave and sorts them by the number of cases.
/* global REFS_CSS, h, nt, num, list, $, st, door, say, searchCases, caseKey, listTree, openSearchHit, SEARCH_MAX_BYTES */

const REFS_KINDS = { docs: 'Doku', kb: 'KB', jira: 'Jira', sap: 'SAP', ticket: 'Ticket', microsoft: 'Microsoft', other: 'Sonstige' };
const REFS_PLACES = { links: 'Links.md', summary: 'Summary', replies: 'Replies', research: 'Research', stream: 'Activity', note: 'Notiz' };
/** What the filters stand on; kept in the page's memory, as the search keeps its form. */
const refsFilter = { kind: '', place: '', kase: '', text: '' };
/** A case as the view names it (`SAP/1268054`), and as the door gets it. */
const refsCase = (c) => `${c.area}/${c.short ?? c.name}`;

/** The texts of every case, read one case after the other (no `assets/`), and the door's answer over all of them. */
async function refsRead(status) {
  const cases = searchCases();
  const files = [];
  const blobs = [];
  for (const [i, c] of cases.entries()) {
    status.textContent = `${num(i)} von ${num(cases.length)} Fällen gelesen …`;
    const handle = st.cases?.handles.get(caseKey(c));
    const entries = handle ? (await listTree(handle).catch(() => [])).filter((e) => e.kind === 'file' && !e.path.startsWith('assets/')) : [];
    if (!entries.length) continue;
    const keep = new Set(list((await door('search', { op: 'readable', paths: entries.map((e) => e.path), assets: false })).paths));
    for (const e of entries) {
      if (!keep.has(e.path)) continue;
      try {
        const file = await e.handle.getFile();
        if (file.size <= SEARCH_MAX_BYTES) files.push({ path: e.path, case: refsCase(c), blob: blobs.push(new Uint8Array(await file.arrayBuffer())) });
      } catch {
        // a file that went away has no links
      }
    }
  }
  return door('refs', { files }, blobs);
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

function refsDraw(doc) {
  const out = $('refs-rows');
  if (!out) return;
  const f = refsFilter;
  const text = f.text.trim().toLowerCase();
  const all = list(doc.refs);
  const groups = list(doc.groups)
    .map((g, i) => ({ g, i }))
    .sort((a, b) => b.g.cases - a.g.cases || a.i - b.i)
    .map(({ g }) => g);
  const rows = [];
  for (const g of groups) {
    if (f.kind && g.kind !== f.kind) continue;
    if (text && !`${refsTitle(g)} ${g.url}`.toLowerCase().includes(text)) continue;
    const at = list(g.refs).map((n) => all[n - 1]).filter((r) => r && (!f.place || r.place.kind === f.place) && (!f.kase || r.place.case === f.kase));
    if (!at.length) continue;
    rows.push(
      h(
        'li',
        {},
        h(
          'details',
          { class: 'ref' },
          h(
            'summary',
            {},
            h('span', { class: 'ref-title', translate: 'no' }, refsTitle(g)),
            ' ',
            h('span', { class: `ref-kind kind-${g.kind}` }, REFS_KINDS[g.kind] ?? g.kind),
            h('span', { class: 'dim' }, ` · ${num(g.cases)} ${g.cases === 1 ? 'Fall' : 'Fälle'} · ${num(g.count)} ${g.count === 1 ? 'Stelle' : 'Stellen'}`, list(g.versions).length ? ` · Versionen ${list(g.versions).join(', ')}` : ''),
          ),
          h('p', { class: 'ref-url small', translate: 'no' }, g.url),
          h(
            'ul',
            { class: 'ref-places' },
            at.map((r) => {
              const c = searchCases().find((x) => refsCase(x) === r.place.case);
              const where = `${r.place.case} · ${r.place.path}:${r.line}`;
              return h(
                'li',
                {},
                c ? h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => openSearchHit(c, r.place.path) }, where) : nt(where),
                ` ${REFS_PLACES[r.place.kind] ?? r.place.kind}`,
                r.place.purpose ? h('span', { class: 'dim' }, ` – ${r.place.purpose}`) : null,
              );
            }),
          ),
        ),
      ),
    );
  }
  out.replaceChildren(...rows);
  $('refs-count').textContent = `${num(rows.length)} von ${num(groups.length)} Zielen`;
}

/** The view, drawn into `#log`; the door's answer is kept for the cases it was read from. */
async function refsShow() {
  const status = h('p', { class: 'hint', role: 'status', id: 'refs-count' }, 'Die Fälle werden gelesen …');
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
            refsDraw(st.refs.doc);
          },
        },
        h('option', { value: '' }, 'alle'),
        values.map(([v, n]) => h('option', { value: v, selected: refsFilter[key] === v }, n === null ? (words[v] ?? v) : `${words[v] ?? v} (${num(n)})`)),
      ),
    );
  const form = h('div', { class: 'refs-filters', id: 'refs-filters' });
  $('log').replaceChildren(h('div', { class: 'refs', id: 'refs-view' }, h('h1', {}, 'Referenzen der Fälle'), form, status, h('ul', { class: 'refs-rows', id: 'refs-rows' })));
  if (st.refs?.cases !== st.cases) {
    try {
      st.refs = { cases: st.cases, doc: await refsRead(status) };
    } catch (e) {
      status.textContent = 'Nicht gelesen.';
      return say(`Referenzen: ${e.message}`);
    }
  }
  const doc = st.refs.doc;
  if (!$('refs-rows')) return;
  const kases = [...new Set(list(doc.refs).map((r) => r.place.case))].sort();
  form.replaceChildren(
    choice('kind', 'Art', list(doc.kinds).map((k) => [k, doc.counts.kinds[k] ?? 0]), REFS_KINDS),
    choice('place', 'Fundort', list(doc.places).map((p) => [p, doc.counts.places[p] ?? 0]), REFS_PLACES),
    choice('kase', 'Fall', kases.map((k) => [k, null]), {}),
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
