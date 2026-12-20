// The view "Ähnliche Fälle und Lösungen" of casedesk.html (`:Case similar`, `:Cases solutions`). build/pack.mjs packs this
// file apart (part `view-similar`, gzip) and main.js runs it the first time it is wanted (`showSimilar`). The names of the
// comment `global` below (but SIMILAR_CSS) come from main.js; `VIEW` is what it gives back.
/* global SIMILAR_CSS, h, nt, num, list, $, st, door, size, dialog, childFile, childFolder, caseKey, caseItem, formatWhen, pageLocale, openSearchHit, MAX_META_BYTES, SEARCH_MAX_BYTES */
// As :Case similar and :Cases solutions: the cases of the work repo most like this one by their title, Summary.md and
// Notes.md (TF-IDF), and the solutions of the cases for a query. The tokens, the weighting, which file is a solution
// and the order come from the core (door `similar`, casedesk.web.similar).

/** What the searches need of each case, once read: `{ cases: st.cases, at, data: Map<id, {c, tf, title, solution}>, skipped }`. */
let simCache = null;

/** The id of a case for the searches: its path in the work repo, so a tie is ordered as Neovim orders it (by folder). */
const simId = (c) => st.cases?.paths?.get(caseKey(c)) ?? `${c.area}/${c.short ?? c.name}`;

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

document.head.append(h('style', {}, SIMILAR_CSS));

const VIEW = { show: showSimilar };
