// The view "Eintrag/Log in anderen Fällen" of casedesk.html: the error fingerprints of the entry under the cursor or of the
// whole log and the other cases that carry them (`:Case fingerprint`). build/pack.mjs packs this file apart (part
// `view-fingerprints`, gzip) and main.js runs it the first time it is wanted (`showElsewhere`). The names of the comment
// `global` below (but FINGERPRINTS_CSS) come from main.js; `VIEW` is what it gives back.
/* global FINGERPRINTS_CSS, h, nt, num, list, $, st, say, door, size, dialog, childFile, childFolder, caseKey, caseItem, entryUnderCursor, formatWhen, pageLocale, openSearchHit, SEARCH_MAX_BYTES */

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
  const log = st.open;
  let params = { op: 'log' };
  if (what === 'entry') {
    const row = entryUnderCursor();
    if (!row) return say('Kein Eintrag unter dem Cursor.');
    params = { op: 'entry', entry: row.id };
  }
  const prints = list((await door('fingerprints', params)).prints);
  // a late answer: another log is open by now, or a dialog that must not be replaced
  if (st.open !== log || $('dialog').open) return;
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

document.head.append(h('style', {}, FINGERPRINTS_CSS));

const VIEW = { show: showElsewhere };
