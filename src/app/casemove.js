// The view `casemove` of casedesk.html, packed apart (LAZY_VIEWS): a case folder moved to another state folder of the work repo, through the File
// System Access API. A browser cannot rename a folder, so the move is a copy, and it must never leave a case half:
//
//   1. the copy is made beside its mark (`mark_in`, written before the first file),
//   2. the copy is checked against the original, byte for byte, and the original must not have changed meanwhile,
//   3. the original gets its mark (`mark_out`): it names the copy and means nothing while the copy has its own,
//   4. the mark of the copy is removed: this one step, which cannot stop half way, decides the move,
//   5. the original goes, file by file and only what still is as it was copied (its mark last).
//
// Which folder is the case say the rules (src/casemove.lua, asked as `door('case_move', params)`, op `kind` and
// `next`), never this file: the original until step 4, the copy after it, at every moment exactly one. A move that
// stopped anywhere (the tab closed, the drive gone, an error) is settled by `settleCaseMove`: before step 3 the copy
// is thrown away, between step 3 and 4 the deciding step is taken (the copy was checked), after it the rest of the
// original goes. One run at a time: two over the same folders would undo each other's work.

/* global CASEMOVE_CSS, CASEMOVE_LUA, CASEMOVE_RULES, h, st, say, door, list, errText, dialog, grantAccess, loadCases, openCase, searchCases, goStart, trashName, afterMove */

/** Bytes compared at a time. */
const CHUNK = 4 * 1024 * 1024;

/** A move that the rules stop: nothing was changed by the call that throws it (but what `settle` had to tidy). */
export class MoveStopped extends Error {}

/** A run is at work in this page. */
let running = false;

/**
 * Run `fn` as the only move of the page, or refuse. The flag holds within the page; the Web Lock, where the browser has
 * one, holds across its other tabs.
 */
async function alone(fn) {
  const busy = () => new MoveStopped('another move is running');
  if (running) throw busy();
  running = true;
  try {
    if (!globalThis.navigator?.locks) return await fn();
    return await navigator.locks.request('casedesk-case-move', { ifAvailable: true }, (lock) => {
      if (!lock) throw busy();
      return fn();
    });
  } finally {
    running = false;
  }
}

/** The folder at `parts` below `root`, made when `create`; null when it is not there. */
async function dirAt(root, parts, create = false) {
  let dir = root;
  for (const part of parts) {
    try {
      dir = await dir.getDirectoryHandle(part, { create });
    } catch (e) {
      if (!create && e?.name === 'NotFoundError') return null;
      throw e;
    }
  }
  return dir;
}

/** The child folder `name` of `parent`, or null. */
async function childDir(parent, name) {
  if (!parent) return null;
  try {
    return await parent.getDirectoryHandle(name);
  } catch (e) {
    if (e?.name === 'NotFoundError') return null;
    throw e;
  }
}

/** The names in a folder. */
async function names(dir) {
  const out = [];
  for await (const handle of dir.values()) out.push(handle.name);
  return out.sort();
}

/** What the folder `name` in `parent` is, as the rules say it (op `kind`). */
async function kindOf(parent, name, plan, door) {
  const dir = await childDir(parent, name);
  if (!dir) return 'missing';
  const inside = await names(dir);
  const out = inside.includes(plan.mark_out) ? await (await (await dir.getFileHandle(plan.mark_out)).getFile()).text() : null;
  return (await door('case_move', { op: 'kind', names: inside, out })).is;
}

/** Every file below `dir` but the marks at its top: `[{ path, handle, size, modified }]`, sorted by path. */
async function filesOf(dir, marks, prefix = '') {
  const out = [];
  for await (const handle of dir.values()) {
    const name = handle.name;
    const path = prefix + name;
    if (handle.kind === 'directory') out.push(...(await filesOf(handle, marks, `${path}/`)));
    else if (prefix !== '' || !marks.includes(name)) {
      const file = await handle.getFile();
      out.push({ path, handle, size: file.size, modified: file.lastModified });
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Every folder below `dir`, as paths (an empty folder is part of a case too). */
async function foldersOf(dir, prefix = '') {
  const out = [];
  for await (const handle of dir.values()) {
    const name = handle.name;
    if (handle.kind !== 'directory') continue;
    out.push(prefix + name, ...(await foldersOf(handle, `${prefix}${name}/`)));
  }
  return out.sort();
}

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Whether two files hold the same bytes. */
async function sameBytes(a, b) {
  if (a.size !== b.size) return false;
  for (let at = 0; at < a.size; at += CHUNK) {
    const [x, y] = await Promise.all([a.slice(at, at + CHUNK).arrayBuffer(), b.slice(at, at + CHUNK).arrayBuffer()]);
    const u = new Uint8Array(x);
    const v = new Uint8Array(y);
    if (u.length !== v.length) return false;
    for (let i = 0; i < u.length; i++) if (u[i] !== v[i]) return false;
  }
  return true;
}

/** Write a small text file new. */
async function writeText(dir, name, text) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(text);
  await w.close();
}

/** Copy what is in `from` into `to` (folders first made, each file whole), but the marks at the top. */
async function copyInto(from, to, marks, prefix = '') {
  for await (const handle of from.values()) {
    const name = handle.name;
    if (handle.kind === 'directory') {
      await copyInto(handle, await to.getDirectoryHandle(name, { create: true }), marks, `${prefix}${name}/`);
    } else if (prefix || !marks.includes(name)) {
      let w;
      try {
        w = await (await to.getFileHandle(name, { create: true })).createWritable();
      } catch (e) {
        // Chrome makes no file of some kinds through this interface (a shortcut, .lnk or .url, among them) and says
        // so with a TypeError or NotAllowedError: such a case cannot be moved by a copy
        if (e?.name === 'TypeError' || e?.name === 'NotAllowedError') throw new MoveStopped(`the browser does not make the file ${prefix}${name}`);
        throw e;
      }
      await w.write(await handle.getFile());
      await w.close();
    }
  }
}

/** Why `copy` is not what `from` holds (files, folders, bytes; the marks aside), or null when it is. */
async function differs(from, copy, marks) {
  const have = await filesOf(from, marks);
  const made = await filesOf(copy, marks);
  const paths = (list) => list.map((f) => f.path);
  if (!sameList(paths(have), paths(made)) || !sameList(await foldersOf(from), await foldersOf(copy))) return 'the copy does not hold what the case holds';
  for (let i = 0; i < have.length; i++) {
    if (!(await sameBytes(await have[i].handle.getFile(), await made[i].handle.getFile()))) return `the copy of ${have[i].path} is not the file`;
  }
  return null;
}

/** Remove the folder `name` of `parent`: what is in it first, its mark last, then the folder. */
async function removeMarked(parent, name, mark) {
  const dir = await childDir(parent, name);
  if (!dir) return;
  const inside = await names(dir);
  // a folder with files and no mark is not a copy any more but the case
  if (inside.length && !inside.includes(mark)) throw new MoveStopped('the move was decided meanwhile');
  for (const n of inside) if (n !== mark) await dir.removeEntry(n, { recursive: true });
  if (inside.includes(mark)) await dir.removeEntry(mark);
  await parent.removeEntry(name);
}

/** What a listing of `filesOf` says about each file: path, size and time of the last change. */
const keyOf = (list) => list.map((f) => `${f.path}\n${f.size}\n${f.modified}`);

/** The file at `path` below `dir`, or null. */
async function fileAt(dir, path) {
  try {
    const parts = path.split('/');
    let at = dir;
    for (const part of parts.slice(0, -1)) at = await at.getDirectoryHandle(part);
    return await (await at.getFileHandle(parts.at(-1))).getFile();
  } catch (e) {
    if (e?.name === 'NotFoundError' || e?.name === 'TypeMismatchError') return null;
    throw e;
  }
}

/** Remove from `dir` each file `gone(path, handle)` allows and each folder that is empty then; the paths that stay. */
async function clear(dir, mark, gone, prefix = '') {
  const inside = [];
  for await (const handle of dir.values()) inside.push([handle.name, handle]);
  const left = [];
  for (const [name, handle] of inside.sort(([a], [b]) => (a < b ? -1 : 1))) {
    const path = prefix + name;
    if (handle.kind === 'directory') {
      const below = await clear(handle, mark, gone, `${path}/`);
      if (below.length) left.push(...below);
      else await dir.removeEntry(name);
    } else if (prefix === '' && name === mark) {
      continue;
    } else if (await gone(path, handle)) await dir.removeEntry(name);
    else left.push(path);
  }
  return left;
}

/**
 * Remove the original `name` of `parent` after the move was decided, file by file: a file goes only if `gone` allows
 * it (it still is what was copied). What does not, and what came new, stays beside the mark, and its paths are the
 * answer; with nothing left the mark goes last and then the folder.
 */
async function removeOriginal(parent, name, mark, gone) {
  const dir = await childDir(parent, name);
  if (!dir) return [];
  const left = await clear(dir, mark, gone);
  if (left.length) return left;
  await dropFile(dir, mark);
  await parent.removeEntry(name);
  return [];
}

/** `gone` for `removeOriginal`: the file is as a listing of `filesOf` saw it (size and time). */
function asListed(list) {
  const seen = new Map(list.map((f) => [f.path, f]));
  return async (path, handle) => {
    const was = seen.get(path);
    const file = await handle.getFile();
    return !!was && was.size === file.size && was.modified === file.lastModified;
  };
}

/** `gone` for `removeOriginal`: the folder `copy` holds a file of this path with these bytes. */
const asCopied = (copy) => async (path, handle) => {
  const there = await fileAt(copy, path);
  return !!there && (await sameBytes(await handle.getFile(), there));
};

/** Remove a file of a folder if it is there. */
async function dropFile(dir, name) {
  if (dir && (await names(dir)).includes(name)) await dir.removeEntry(name);
}

/**
 * Before the deciding step: stops when the copy is gone or has lost its mark (decided by somebody else), and answers
 * whether it still is what `listed` saw before the bytes were compared.
 */
async function copyStands(toDir, name, plan, listed) {
  const copy = await childDir(toDir, name);
  const inside = copy ? await names(copy) : [];
  if (!inside.length) throw new MoveStopped('the copy is not there any more');
  if (!inside.includes(plan.mark_in)) throw new MoveStopped('the move was decided meanwhile');
  return sameList(keyOf(listed), keyOf(await filesOf(copy, [plan.mark_in, plan.mark_out])));
}

/**
 * The deciding step and what follows it: the mark of the copy goes (the copy is the case), then of the original what
 * `gone` allows. Answers the paths of the original that stayed. An error after the deciding step (a file another
 * program holds open) carries `decided`: the case is at the new place all the same.
 */
async function finish(fromDir, toDir, name, plan, gone) {
  await dropFile(await childDir(toDir, name), plan.mark_in);
  try {
    return await removeOriginal(fromDir, name, plan.mark_out, gone);
  } catch (e) {
    e.decided = true;
    throw e;
  }
}

/** The copy of a move that is not taken goes, and the mark of the original with it: the case stays where it was. */
async function dropCopy(fromDir, toDir, name, plan) {
  await removeMarked(toDir, name, plan.mark_in);
  await dropFile(await childDir(fromDir, name), plan.mark_out);
}

/** What the two folders are, and the step the core names for them. */
async function look(root, plan, name, door) {
  const fromDir = await dirAt(root, plan.from);
  const toDir = await dirAt(root, plan.to);
  const old = await kindOf(fromDir, name, plan, door);
  const neu = await kindOf(toDir, name, plan, door);
  const next = await door('case_move', { op: 'next', old, new: neu });
  return { fromDir, toDir, old, new: neu, step: next.step, where: next.where ?? null, why: next.why ?? null };
}

/** A folder with nothing in it that a move left: gone. */
async function dropEmpty(parent, name) {
  const dir = await childDir(parent, name);
  if (dir && !(await names(dir)).length) await parent.removeEntry(name);
}

/**
 * Settle a move that stopped: throw away a copy that was never decided, or finish one that was. Starts no copy.
 * `plan` is the answer of door `case_move`, op `plan`. Answers `{ step, where }`: the step done (`none` without one)
 * and where the case is now (`from`, `to`, or null when the rules stop: then `why` says it). Of an original whose
 * move was decided only those files go that the copy holds byte for byte: what was changed or added there since stays
 * beside its mark, and `left` names it (nothing is deleted in doubt).
 */
export function settleCaseMove(run) {
  return alone(() => settleNow(run));
}

async function settleNow({ root, plan, name, door }) {
  const at = await look(root, plan, name, door);
  const marks = [plan.mark_in, plan.mark_out];
  if (at.step === 'drop_new') {
    await dropCopy(at.fromDir, at.toDir, name, plan);
    return { step: 'drop_new', where: 'from' };
  }
  if (at.step === 'finish') {
    const from = await childDir(at.fromDir, name);
    const copy = await childDir(at.toDir, name);
    let gone = asCopied(copy);
    if (at.where === 'from') {
      // not decided yet, and the original may have been worked on since (Neovim does not know the marks): the copy
      // is taken only if it still is the case, and the case was not written while the two were compared
      const before = await filesOf(from, marks);
      const made = await filesOf(copy, marks);
      const why = await differs(from, copy, marks);
      const after = await filesOf(from, marks);
      if (why || !sameList(keyOf(before), keyOf(after)) || !(await copyStands(at.toDir, name, plan, made))) {
        await dropCopy(at.fromDir, at.toDir, name, plan);
        return { step: 'drop_new', where: 'from' };
      }
      gone = asListed(after);
    }
    const left = await finish(at.fromDir, at.toDir, name, plan, gone);
    return { step: 'finish', where: 'to', ...(left.length ? { left } : {}) };
  }
  if (at.step === 'unmark') {
    await dropEmpty(at.toDir, name);
    await dropFile(await childDir(at.fromDir, name), plan.mark_out);
    return { step: 'unmark', where: 'from' };
  }
  if (at.step === 'done') {
    await dropEmpty(at.fromDir, name);
    return { step: 'none', where: 'to' };
  }
  if (at.step === 'copy') {
    await dropEmpty(at.toDir, name);
    return { step: 'none', where: 'from' };
  }
  return { step: 'none', where: null, why: at.why };
}

/**
 * Move the case `name` as `plan` says. Settles an earlier move of it first; a move that the rules stop, a case that
 * changed while it was copied and a copy that is not the original throw `MoveStopped`, and the case is then whole
 * where it was. `now` is the time for the marks (ISO), `onStep` hears `copy`, `check`, `decide`, `remove`. `left` in
 * the answer names files of the original that were written after the last look and so were not removed.
 */
export function moveCase(run) {
  return alone(() => moveNow(run));
}

async function moveNow({ root, plan, name, door, now, onStep = () => {} }) {
  const settled = await settleNow({ root, plan, name, door });
  if (settled.where === 'to') return { moved: settled.step === 'finish', files: 0, ...(settled.left ? { left: settled.left } : {}) };
  if (settled.where === null) throw new MoveStopped(settled.why ?? 'the case cannot be moved');
  const from = await childDir(await dirAt(root, plan.from), name);
  if (!from) throw new MoveStopped('the case is not there');
  const mark = async (role) => (await door('case_move', { op: 'mark', role, from: plan.from, to: plan.to, at: now })).text;

  onStep('copy');
  const marks = [plan.mark_in, plan.mark_out];
  const before = await filesOf(from, marks);
  const toDir = await dirAt(root, plan.to, true);
  const copy = await toDir.getDirectoryHandle(name, { create: true });
  // the mark before the first file: from here on the copy is known as one, whatever happens
  await writeText(copy, plan.mark_in, await mark('incoming'));
  const giveUp = async (why) => {
    await removeMarked(toDir, name, plan.mark_in);
    throw new MoveStopped(why);
  };
  try {
    await copyInto(from, copy, marks);
  } catch (e) {
    // a file the browser refuses to make: no copy can be whole, so what was copied goes and the case stays
    if (e instanceof MoveStopped) await removeMarked(toDir, name, plan.mark_in);
    throw e;
  }

  onStep('check');
  const after = await filesOf(from, marks);
  if (!sameList(keyOf(before), keyOf(after))) await giveUp('the case changed while it was copied');
  // the copy as it is compared now: the deciding step is taken only while it still is that
  const made = await filesOf(copy, marks);
  const why = await differs(from, copy, marks);
  if (why) await giveUp(why);

  // the original is given up for this copy; that counts only once the copy has lost its own mark
  onStep('decide');
  await writeText(from, plan.mark_out, await mark('outgoing'));
  // comparing took its time: a case that was written meanwhile is not moved
  const last = await filesOf(from, marks);
  if (!sameList(keyOf(before), keyOf(last))) {
    await dropCopy(await dirAt(root, plan.from), toDir, name, plan);
    throw new MoveStopped('the case changed while its copy was checked');
  }

  // the deciding step (the mark of the copy goes), then of the original what still is as it was listed
  onStep('remove');
  if (!(await copyStands(toDir, name, plan, made))) {
    await dropCopy(await dirAt(root, plan.from), toDir, name, plan);
    throw new MoveStopped('the copy does not hold what the case holds');
  }
  const left = await finish(await dirAt(root, plan.from), toDir, name, plan, asListed(last));
  if (left.length) return { moved: true, files: after.length, left };
  return { moved: true, files: after.length };
}

// ── the page: asking, showing, and the two dialogs ───────────────────────────────────────────────────────────────

/** The rules, asked through the door `plugin`: src/casemove.lua with the core's casedesk.web.lifecycle. */
const rules = (_method, params) => {
  const enc = new TextEncoder();
  return door('plugin', { name: 'casedesk_casemove', code: 1, rules: 2, ...params }, [enc.encode(CASEMOVE_LUA), enc.encode(CASEMOVE_RULES)]);
};

/** What the status line says while a move runs. */
const STEPS = {
  copy: 'Der Ordner wird kopiert …',
  check: 'Die Kopie wird mit dem Original verglichen, Byte für Byte …',
  decide: 'Der Umzug wird entschieden …',
  remove: 'Der alte Ordner wird entfernt …',
};

/** Why a move was stopped, for a person (the rules and this file say it in English). */
const WHY = [
  [/does not make the file (.+)$/, 'Chrome legt eine Datei dieser Art nicht an (etwa eine Verknüpfung, .lnk oder .url): $1. Die Kopie wurde verworfen, der Fall liegt unverändert am alten Ort. Ohne diese Datei lässt er sich verschieben.'],
  [/another move is running/, 'Ein anderer Umzug läuft gerade (auch in einem zweiten Tab). Bitte warten, bis er fertig ist.'],
  [/decided meanwhile/, 'Der Umzug wurde inzwischen an anderer Stelle entschieden. Es wurde nichts entfernt; „Papierkorb und Umzüge“ zeigt den Stand.'],
  [/copy is not there/, 'Die Kopie ist verschwunden, bevor der Umzug entschieden war. Der Fall liegt unverändert am alten Ort.'],
  [/changed while/, 'Der Fall wurde während des Umzugs geändert. Er liegt unverändert am alten Ort; bitte noch einmal versuchen, wenn niemand mehr daran schreibt.'],
  [/copy (does not hold|of .* is not the file)/, 'Die Kopie stimmt nicht mit dem Original überein. Sie wurde verworfen, der Fall liegt unverändert am alten Ort.'],
  [/in both folders/, 'Den Fall gibt es an beiden Orten. Das räumt die Seite nicht selbst auf: bitte die zwei Ordner von Hand vergleichen.'],
  [/earlier move left/, 'Am Ziel liegt noch der Rest eines früheren Umzugs (siehe „Papierkorb und Umzüge“).'],
  [/both marks/, 'Ein Ordner trägt beide Markierungen eines Umzugs. Das räumt die Seite nicht selbst auf.'],
  [/not there|nothing to move/, 'Der Fall liegt nicht (mehr) an diesem Ort.'],
];
const whyOf = (message) => {
  const [re, text] = WHY.find(([r]) => r.test(message)) ?? [];
  return re ? text.replace('$1', () => message.match(re)[1] ?? '') : message;
};
const whyText = (e) => (e instanceof MoveStopped ? whyOf(e.message) : `${errText(e)}. Der Fall liegt weiter ganz an einem Ort; „Papierkorb und Umzüge“ zeigt, was aufzuräumen ist.`);

/** What stayed of the original, as a sentence (empty without). */
const leftText = (left) => (list(left).length ? ` Nicht entfernt, weil seit dem Kopieren geändert oder neu: ${list(left).join(', ')} (der Rest liegt mit Markierung am alten Ort).` : '');

const closeDialog = () => document.getElementById('dialog').close();
const pathText = (parts, name) => `${[...list(parts), name].join('/')}/`;

/** What to say when the move was decided and the old folder could not be removed whole. */
const heldText = (plan, short, e) => `Fall ${short} liegt jetzt unter ${pathText(plan.to, short)}. Der alte Ordner ließ sich nicht ganz entfernen (${errText(e)}): „Papierkorb und Umzüge“ räumt den Rest ab, sobald keine Datei mehr offen ist.`;

/** Writing below the work repo, asked inside a click (Chrome grants it only there). */
async function mayWrite() {
  return (await grantAccess(st.work.handle, 'readwrite')) === 'granted';
}

/** Read the cases again after a move and show the case where it is now (the start page after the trash). */
async function shown(c, stays) {
  st.cases = null;
  await loadCases();
  const now = stays ? searchCases().find((x) => x.area === c.area && x.short === c.short) : null;
  if (now) await openCase(now);
  else goStart();
}

/** Datei → Fall verschieben …: the open case to another state of its area or into the trash of the area. */
async function ask() {
  const c = st.folder?.case;
  if (!st.settings.caseMove) return say('Das Verschieben von Fällen ist ausgeschaltet (Einstellungen → Fälle verschieben).');
  if (!st.work || !c?.area || !c.short || !c.state) return say('Verschieben geht nur für einen Fall, der über die Startseite aus dem Arbeits-Repo geöffnet wurde.');
  const layout = await door('case_layout');
  const area = list(layout.areas).find((a) => a.name === c.area);
  if (!area) return say(`Bereich ${c.area}: nicht bekannt`);
  const trash = await trashName();
  const targets = [...list(area.states).filter((s) => s !== c.state).map((s) => [s, s === area.open ? `${s} (wieder öffnen)` : s]), ['trash', `Papierkorb des Bereichs (${trash})`]];
  let moving = false;
  const status = h('p', { id: 'move-status', role: 'status' });
  const error = h('p', { id: 'move-error', class: 'field-error', role: 'alert' });
  const bar = h('progress', { id: 'move-progress', 'aria-label': 'Der Umzug läuft', hidden: true });
  const choice = h(
    'fieldset',
    { id: 'move-targets' },
    h('legend', {}, 'Wohin?'),
    targets.map(([to, label]) => h('label', {}, h('input', { type: 'radio', name: 'move-to', value: to }), ' ', h('span', { translate: to === 'trash' ? 'yes' : 'no' }, label))),
  );
  const cancel = h('button', { type: 'button', id: 'move-cancel', autofocus: true, onclick: closeDialog }, 'Abbrechen');
  const go = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      id: 'move-go',
      onclick: async () => {
        const to = choice.querySelector('input:checked')?.value;
        error.textContent = '';
        if (!to) return void (error.textContent = 'Bitte ein Ziel wählen.');
        // the permission first: Chrome grants it only inside a click
        if (!(await mayWrite())) return void (error.textContent = 'Kein Schreibrecht für das Arbeits-Repo: Chrome hat es nicht erlaubt.');
        moving = true;
        go.disabled = cancel.disabled = choice.disabled = true;
        bar.hidden = false;
        let plan;
        /** The case is at its new place: show it there, say so, ask what `:Case close` asks. */
        const moved = async (text) => {
          moving = false;
          closeDialog();
          await shown(c, to !== 'trash');
          say(text);
          if (to !== 'trash') await afterMove(to);
        };
        try {
          plan = await rules('case_move', { op: 'plan', area: c.area, state: c.state, short: c.short, to });
          const r = await moveCase({ root: st.work.handle, plan, name: c.short, door: rules, now: new Date().toISOString(), onStep: (s) => (status.textContent = STEPS[s] ?? s) });
          await moved(`Fall ${c.short} liegt jetzt unter ${pathText(plan.to, c.short)}${r.files ? ` (${r.files} Dateien kopiert und verglichen)` : ''}.${leftText(r.left)}`);
        } catch (e) {
          if (e?.decided) return moved(heldText(plan, c.short, e));
          moving = false;
          go.disabled = cancel.disabled = choice.disabled = false;
          bar.hidden = true;
          status.textContent = '';
          error.textContent = `Nicht verschoben. ${whyText(e)}`;
        }
      },
    },
    'Verschieben',
  );
  dialog(
    ['Fall ', h('span', { translate: 'no' }, c.short), ' verschieben'],
    h(
      'div',
      { id: 'move-case' },
      h('style', {}, CASEMOVE_CSS),
      h('p', {}, 'Jetzt: ', h('span', { translate: 'no' }, pathText([...list(area.dir), c.state], c.short))),
      choice,
      h('p', { class: 'hint' }, 'Der Browser kann keinen Ordner umbenennen: der Fall wird kopiert, die Kopie Byte für Byte verglichen und erst dann der alte Ordner entfernt. Währenddessen bitte nicht am Fall schreiben. Endgültig gelöscht wird nichts. Die Dateien der Kopie tragen den Zeitpunkt des Umzugs als Änderungszeit: der Fall steht danach bei „zuletzt“ oben, die alten Zeiten gehen verloren.'),
      bar,
      status,
      error,
      h('div', { class: 'buttons' }, go, cancel),
    ),
    () => moving,
  );
}

/**
 * What lies below the work repo of moves and of the trash: `stopped` (a folder with a mark: `{ area, state, short,
 * where, plan }`, plan null when the rules know no move for what the mark says) and `trashed` (`{ area, state, short,
 * plan }`, the plan of the way back).
 */
async function findMoves() {
  const root = st.work.handle;
  const layout = await door('case_layout');
  const trash = await trashName();
  const marks = await rules('case_move', { op: 'kind', names: [] });
  const out = { stopped: [], trashed: [] };
  const planOf = (area, state, short, to) => rules('case_move', { op: 'plan', area, state, short, to }).catch(() => null);
  const same = (a, b) => list(a).join('/') === list(b).join('/');
  for (const area of list(layout.areas)) {
    const base = await dirAt(root, list(area.dir));
    if (!base) continue;
    const places = [...list(area.states).map((state) => ({ state, parts: [state], bin: false })), ...list(area.states).map((state) => ({ state, parts: [trash, state], bin: true }))];
    for (const place of places) {
      const dir = await dirAt(base, place.parts);
      if (!dir) continue;
      const here = [...list(area.dir), ...place.parts];
      for await (const folder of dir.values()) {
        if (folder.kind !== 'directory') continue;
        const short = folder.name;
        const inside = await names(folder);
        const mark = [marks.mark_in, marks.mark_out].find((m) => inside.includes(m));
        if (!mark) {
          const plan = place.bin ? await planOf(area.name, place.state, short, 'restore') : null;
          if (plan) out.trashed.push({ area: area.name, state: place.state, short, plan });
          continue;
        }
        // which move the mark is of: one the rules know for this area, with the folders the mark names
        const said = (await rules('case_move', { op: 'read', text: await (await (await folder.getFileHandle(mark)).getFile()).text() })).mark;
        let plan = null;
        if (said && same(mark === marks.mark_in ? said.to : said.from, here)) {
          const tries = list(area.states).flatMap((s) => [...list(area.states).filter((t) => t !== s), 'trash', 'restore'].map((to) => [s, to]));
          for (const [s, to] of tries) {
            const p = await planOf(area.name, s, short, to);
            if (p && same(p.from, said.from) && same(p.to, said.to)) {
              plan = p;
              break;
            }
          }
        }
        out.stopped.push({ area: area.name, state: place.state, short, where: pathText(here, short), plan });
      }
    }
  }
  return out;
}

/** Datei → Papierkorb und Umzüge …: moves that stopped (settled here) and the cases in the trash (taken back here). */
async function showMoves() {
  if (!st.work) return goStart();
  const allowed = Boolean(st.settings.caseMove);
  const found = await findMoves();
  const error = h('p', { id: 'moves-error', class: 'field-error', role: 'alert' });
  const act = (label, id, move, fn) => {
    // the button by name: after the first await an event has no currentTarget any more
    const button = h(
      'button',
      {
        type: 'button',
        id,
        disabled: !allowed,
        onclick: async () => {
          error.textContent = '';
          if (!st.settings.caseMove) return;
          if (!(await mayWrite())) return void (error.textContent = 'Kein Schreibrecht für das Arbeits-Repo: Chrome hat es nicht erlaubt.');
          button.disabled = true;
          const reread = async (text) => {
            st.cases = null;
            await loadCases();
            await showMoves();
            say(text);
          };
          try {
            await reread(await fn());
          } catch (e) {
            if (e?.decided) return reread(heldText(move.plan, move.short, e));
            button.disabled = false;
            error.textContent = `Nicht fertig geworden. ${whyText(e)}`;
          }
        },
      },
      label,
    );
    return button;
  };
  const stopped = found.stopped.map((m, i) =>
    h(
      'li',
      {},
      h('span', { translate: 'no' }, m.where),
      m.plan ? h('span', { class: 'dim' }, ' · Umzug ', h('span', { translate: 'no' }, `${pathText(m.plan.from, m.short)} → ${pathText(m.plan.to, m.short)}`)) : null,
      ' ',
      m.plan
        ? act('Bereinigen', `moves-settle-${i}`, m, async () => {
            const r = await settleCaseMove({ root: st.work.handle, plan: m.plan, name: m.short, door: rules });
            if (!r.where) throw new MoveStopped(r.why ?? 'nothing to move');
            return `Fall ${m.short} liegt ganz unter ${pathText(r.where === 'to' ? m.plan.to : m.plan.from, m.short)}${leftText(r.left)}`;
          })
        : h('span', { class: 'dim' }, '(die Markierung nennt keinen Umzug, den die Seite kennt: bitte von Hand ansehen)'),
    ),
  );
  const trashed = found.trashed.map((t, i) =>
    h(
      'li',
      {},
      h('span', { translate: 'no' }, `${t.area} ${t.short}`),
      h('span', { class: 'dim' }, ' · war ', h('span', { translate: 'no' }, t.state)),
      ' ',
      act('Zurückholen', `moves-restore-${i}`, t, async () => {
        const r = await moveCase({ root: st.work.handle, plan: t.plan, name: t.short, door: rules, now: new Date().toISOString() });
        return `Fall ${t.short} liegt wieder unter ${pathText(t.plan.to, t.short)}${leftText(r.left)}`;
      }),
    ),
  );
  dialog(
    'Papierkorb und Umzüge der Fälle',
    h(
      'div',
      { id: 'case-moves' },
      h('style', {}, CASEMOVE_CSS),
      allowed ? null : h('p', { class: 'hint', id: 'moves-readonly' }, 'Das Verschieben von Fällen ist ausgeschaltet (Einstellungen → Fälle verschieben): hier wird nur gezeigt, nichts geändert.'),
      h('h3', {}, 'Unterbrochene Umzüge'),
      stopped.length ? h('ul', { id: 'moves-stopped' }, stopped) : h('p', { class: 'dim' }, 'Keiner.'),
      h('h3', {}, 'Papierkorb'),
      trashed.length ? h('ul', { id: 'moves-trashed' }, trashed) : h('p', { class: 'dim' }, 'Leer.'),
      error,
      h('div', { class: 'buttons' }, h('button', { type: 'button', id: 'moves-close', autofocus: true, onclick: closeDialog }, 'Schließen')),
    ),
  );
}

const VIEW = { ask, showMoves };
