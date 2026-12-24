// SPIKE (not packed into a page yet): a case folder moved to another state folder of the work repo, through the File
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
// original goes.

/** Bytes compared at a time. */
const CHUNK = 4 * 1024 * 1024;

/** A move that the rules stop: nothing was changed by the call that throws it (but what `settle` had to tidy). */
export class MoveStopped extends Error {}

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
  for await (const name of dir.keys()) out.push(name);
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
  for await (const [name, handle] of dir.entries()) {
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
  for await (const [name, handle] of dir.entries()) {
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
async function copyInto(from, to, marks, top = true) {
  for await (const [name, handle] of from.entries()) {
    if (handle.kind === 'directory') {
      await copyInto(handle, await to.getDirectoryHandle(name, { create: true }), marks, false);
    } else if (!(top && marks.includes(name))) {
      const w = await (await to.getFileHandle(name, { create: true })).createWritable();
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
  for await (const entry of dir.entries()) inside.push(entry);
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
 * The deciding step and what follows it: the mark of the copy goes (the copy is the case), then of the original what
 * `gone` allows. Answers the paths of the original that stayed.
 */
async function finish(fromDir, toDir, name, plan, gone) {
  await dropFile(await childDir(toDir, name), plan.mark_in);
  return removeOriginal(fromDir, name, plan.mark_out, gone);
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
export async function settleCaseMove({ root, plan, name, door }) {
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
      const why = await differs(from, copy, marks);
      const after = await filesOf(from, marks);
      if (why || !sameList(keyOf(before), keyOf(after))) {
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
export async function moveCase({ root, plan, name, door, now, onStep = () => {} }) {
  const settled = await settleCaseMove({ root, plan, name, door });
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
  await copyInto(from, copy, marks);

  onStep('check');
  const after = await filesOf(from, marks);
  if (!sameList(keyOf(before), keyOf(after))) await giveUp('the case changed while it was copied');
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
  const left = await finish(await dirAt(root, plan.from), toDir, name, plan, asListed(last));
  if (left.length) return { moved: true, files: after.length, left };
  return { moved: true, files: after.length };
}
