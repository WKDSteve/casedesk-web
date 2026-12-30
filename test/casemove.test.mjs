// SPIKE: the move of a case folder (src/app/casemove.js) with its rules (src/casemove.lua, run by the door `plugin` in
// the same VM as the pages), on a file system in
// memory that can die at any write. The claim checked here: wherever the move stops, exactly one folder is the case
// (whole, byte for byte), and settling it leaves the case in one place and nothing in the other. Every name and text
// is invented.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { LuaFactory } from 'wasmoon';
import { bundle } from '../build/bundle.mjs';
import { WebEngine } from '../src/engine.js';
import { MoveStopped, moveCase, settleCaseMove } from '../src/app/casemove.js';

// ── a folder tree in memory, with the calls of the File System Access API the move uses ───────────────────────────

class Dead extends Error {}
const notFound = (name) => Object.assign(new Error(`${name} is not there`), { name: 'NotFoundError' });

/** The disk: counts every call that changes it and dies at the call numbered `dieAt` (then nothing answers any more). */
class Disk {
  constructor() {
    this.root = new Map();
    this.writes = 0;
    this.dieAt = 0;
    this.dead = false;
    this.clock = 1000;
    /** Called before a file is read, with its path: a test changes the disk under the move with it. */
    this.onRead = null;
    /** Names of files this disk refuses to make, as Chrome refuses a shortcut. */
    this.refuse = [];
  }
  alive() {
    if (this.dead) throw new Dead('the disk is gone');
  }
  change() {
    this.alive();
    this.writes += 1;
    if (this.writes === this.dieAt) {
      this.dead = true;
      throw new Dead(`died at write ${this.writes}`);
    }
  }
}

class FileHandle {
  kind = 'file';
  constructor(disk, dir, name, path) {
    Object.assign(this, { disk, dir, name, path });
  }
  async getFile() {
    this.disk.alive();
    this.disk.onRead?.(this.path);
    const f = this.dir.get(this.name);
    if (!f || f instanceof Map) throw notFound(this.name);
    const bytes = f.bytes;
    const blob = (b) => ({ size: b.length, lastModified: f.modified, arrayBuffer: async () => b.slice().buffer, text: async () => Buffer.from(b).toString('utf8'), slice: (s, e) => blob(b.subarray(s, e)), bytes: b });
    return blob(bytes);
  }
  async createWritable() {
    this.disk.alive();
    let pending = new Uint8Array(0);
    return {
      // a write goes to a file of the browser's own; the file of the folder changes on close
      write: async (data) => {
        this.disk.change();
        pending = typeof data === 'string' ? new Uint8Array(Buffer.from(data, 'utf8')) : new Uint8Array(data.bytes);
      },
      close: async () => {
        this.disk.change();
        this.dir.set(this.name, { bytes: pending, modified: (this.disk.clock += 1) });
      },
    };
  }
}

class DirHandle {
  kind = 'directory';
  constructor(disk, map, name = '', path = '') {
    Object.assign(this, { disk, map, name, path });
  }
  at(name) {
    return this.path ? `${this.path}/${name}` : name;
  }
  async getDirectoryHandle(name, { create = false } = {}) {
    this.disk.alive();
    let d = this.map.get(name);
    if (d && !(d instanceof Map)) throw Object.assign(new Error(`${name} is a file`), { name: 'TypeMismatchError' });
    if (!d) {
      if (!create) throw notFound(name);
      this.disk.change();
      d = new Map();
      this.map.set(name, d);
    }
    return new DirHandle(this.disk, d, name, this.at(name));
  }
  async getFileHandle(name, { create = false } = {}) {
    this.disk.alive();
    const f = this.map.get(name);
    if (f instanceof Map) throw Object.assign(new Error(`${name} is a folder`), { name: 'TypeMismatchError' });
    if (!f) {
      if (!create) throw notFound(name);
      if (this.disk.refuse.includes(name)) throw new TypeError('Name is not allowed.');
      this.disk.change();
      this.map.set(name, { bytes: new Uint8Array(0), modified: (this.disk.clock += 1) });
    }
    return new FileHandle(this.disk, this.map, name, this.at(name));
  }
  async removeEntry(name, { recursive = false } = {}) {
    this.disk.alive();
    const x = this.map.get(name);
    if (!x) throw notFound(name);
    if (x instanceof Map && x.size && !recursive) throw Object.assign(new Error(`${name} is not empty`), { name: 'InvalidModificationError' });
    // a folder goes entry by entry, as on a real disk: a death in the middle leaves the rest
    if (x instanceof Map) for (const child of [...x.keys()].sort()) await new DirHandle(this.disk, x, name, this.at(name)).removeEntry(child, { recursive: true });
    this.disk.change();
    this.map.delete(name);
  }
  async *values() {
    this.disk.alive();
    for (const [name, x] of [...this.map.entries()]) yield x instanceof Map ? new DirHandle(this.disk, x, name, this.at(name)) : new FileHandle(this.disk, this.map, name, this.at(name));
  }
}

/** Fill a disk from `{ path: text }`; a path ending in `/` is an empty folder. */
function diskOf(tree) {
  const disk = new Disk();
  for (const [path, text] of Object.entries(tree)) {
    const parts = path.split('/').filter(Boolean);
    let at = disk.root;
    for (const part of path.endsWith('/') ? parts : parts.slice(0, -1)) {
      if (!at.has(part)) at.set(part, new Map());
      at = at.get(part);
    }
    if (!path.endsWith('/')) at.set(parts.at(-1), { bytes: new Uint8Array(Buffer.from(text, 'utf8')), modified: (disk.clock += 1) });
  }
  return disk;
}

/** The disk as `{ path: text }` again (an empty folder as `path/`), read without the handles: a dead disk shows too. */
function treeOf(map, prefix = '') {
  const out = {};
  for (const [name, x] of [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!(x instanceof Map)) out[prefix + name] = Buffer.from(x.bytes).toString('utf8');
    else if (!x.size) out[`${prefix}${name}/`] = '';
    else Object.assign(out, treeOf(x, `${prefix}${name}/`));
  }
  return out;
}

// ── the cases ────────────────────────────────────────────────────────────────────────────────────────────────

const AREA = 'Cases/SAP_Support/Cases';
const MARK_IN = '.casedesk-incoming.json';
const MARK_OUT = '.casedesk-outgoing.json';
/** An invented case: a sidecar, notes, a folder in a folder, an empty folder, a file with bytes that are no text. */
const CASE = {
  '.case.json': JSON.stringify({ case: '300001', title: 'Ein erfundener Fall' }),
  'Notes.md': '# Notizen\n\nZeile eins\n',
  'Research/01_Notes.md': 'gelesen',
  'Research/Diagrams/a.drawio': '<mxfile/>',
  'assets/app.log': 'x'.repeat(5000),
  'assets/empty/': '',
  '_Papierkorb/assets/old.log': 'weg',
};
const under = (state, tree = CASE) => Object.fromEntries(Object.entries(tree).map(([p, t]) => [`${AREA}/${state}/300001/${p}`, t]));
const OTHER = { [`${AREA}/Open/300002/.case.json`]: '{"case":"300002"}', [`${AREA}/Closed/300003/Notes.md`]: 'another one' };

let engine;
before(async () => {
  packed = await bundle();
  engine = await WebEngine.create({ factory: new LuaFactory(), bundle: packed });
});
after(() => engine?.close());

let packed;
/** The rules of the move, as the page asks them: the door `plugin` runs src/casemove.lua with the rules of the core. */
const call = (method, params) => {
  assert.equal(method, 'case_move');
  const enc = new TextEncoder();
  const r = engine.call('plugin', JSON.stringify({ params: { name: 'casedesk_casemove', code: 1, rules: 2, ...params } }), [enc.encode(packed.caseMove.lua), enc.encode(packed.caseMove.rules)]);
  return { code: r.code, doc: JSON.parse(r.text) };
};
const door = async (method, params) => {
  const { code, doc } = call(method, params);
  if (code !== null) throw new Error(`${method}: ${doc.message}`);
  return doc;
};
const planOf = (to, state = 'Open') => door('case_move', { op: 'plan', area: 'SAP', state, short: '300001', to });
const run = (disk, plan) => moveCase({ root: new DirHandle(disk, disk.root), plan, name: '300001', door, now: '2026-12-24T12:00:00Z' });
const settle = (disk, plan) => settleCaseMove({ root: new DirHandle(disk, disk.root), plan, name: '300001', door });

/** The files of the folder `300001` at one end of the plan, read from the disk as it lies (`{}`: not there). */
function folderOn(disk, plan, where) {
  const prefix = `${plan[where].join('/')}/300001/`;
  return Object.fromEntries(Object.entries(treeOf(disk.root)).filter(([p]) => p.startsWith(prefix)).map(([p, t]) => [p.slice(prefix.length), t]));
}

/**
 * What a reader takes for the case on the disk as it lies, by the rules of the core alone: the kind of each of the two
 * folders from the names at its top, then the folder the core names. `{ where, files }`, `where` null when none is.
 */
async function caseOn(disk, plan) {
  const kind = {};
  const files = {};
  for (const where of ['from', 'to']) {
    files[where] = folderOn(disk, plan, where);
    const names = [...new Set(Object.keys(files[where]).map((p) => p.split('/')[0]).filter(Boolean))];
    kind[where] = (await door('case_move', { op: 'kind', names, out: files[where][MARK_OUT] ?? null })).is;
  }
  const where = (await door('case_move', { op: 'next', old: kind.from, new: kind.to })).where;
  if (!where) return { where: null, kind };
  const { [MARK_OUT]: _out, ...rest } = files[where];
  return { where, files: rest, kind };
}

describe('the move of a case folder (spike)', () => {
  test('the plan: the folders of a state, the open state, the trash and the way back; what the core refuses', async () => {
    const closed = await planOf('Closed');
    assert.deepEqual([closed.from, closed.to, closed.mark_in, closed.mark_out, closed.label], [[...AREA.split('/'), 'Open'], [...AREA.split('/'), 'Closed'], MARK_IN, MARK_OUT, 'Closed']);
    assert.deepEqual((await planOf('open', 'Solved')).to, [...AREA.split('/'), 'Open']);
    const bin = await planOf('trash', 'Closed');
    assert.deepEqual(bin.to, [...AREA.split('/'), '_Papierkorb', 'Closed'], 'the trash keeps the state the case had');
    const back = await planOf('restore', 'Closed');
    assert.deepEqual([back.from, back.to], [bin.to, bin.from]);
    // CS has no state T2; a case is not moved to where it is; a name that is no case number
    assert.equal(call('case_move', { op: 'plan', area: 'CS', state: 'Open', short: '300001', to: 'T2' }).code, 'bad_request');
    assert.equal(call('case_move', { op: 'plan', area: 'SAP', state: 'Open', short: '300001', to: 'Open' }).code, 'bad_request');
    assert.equal(call('case_move', { op: 'plan', area: 'SAP', state: 'Open', short: '../x', to: 'Closed' }).code, 'bad_request');
    assert.equal(call('case_move', { op: 'plan', area: 'Nowhere', state: 'Open', short: '300001', to: 'Closed' }).code, 'bad_request');
    assert.equal(call('case_move', { op: 'plan', area: 'SAP', state: 'Gone', short: '300001', to: 'Closed' }).code, 'bad_request');
  });

  test('what a folder is, the next step for two folders, and which of them is the case', async () => {
    const kind = async (names, out) => (await door('case_move', { op: 'kind', names, out })).is;
    assert.equal(await kind(null), 'missing');
    assert.equal(await kind([]), 'missing', 'a folder with nothing in it is no case');
    assert.equal(await kind(['.case.json', 'Notes.md']), 'case');
    assert.equal(await kind([MARK_IN]), 'incoming');
    assert.equal(await kind([MARK_IN, 'Notes.md']), 'incoming');
    const mark = async (role) => (await door('case_move', { op: 'mark', role, from: ['a'], to: ['b'], at: 'now' })).text;
    assert.equal(await kind([MARK_OUT, 'Notes.md'], await mark('outgoing')), 'outgoing');
    // a mark of the original that is still being written, or that says something else, gives nothing up
    for (const text of ['', '{', '[]', '{"role":"gone"}', '{"role":7}', await mark('incoming'), null]) assert.equal(await kind([MARK_OUT, 'Notes.md'], text), 'deciding', String(text));
    assert.equal(await kind([MARK_IN, MARK_OUT], await mark('outgoing')), 'unknown');
    assert.equal(call('case_move', { op: 'mark', role: 'gone' }).code, 'bad_request');

    const next = async (old, neu) => {
      const r = await door('case_move', { op: 'next', old, new: neu });
      return `${r.step} ${r.where}`;
    };
    assert.equal(await next('case', 'missing'), 'copy from');
    assert.equal(await next('deciding', 'missing'), 'unmark from');
    assert.equal(await next('case', 'incoming'), 'drop_new from');
    assert.equal(await next('deciding', 'incoming'), 'drop_new from');
    assert.equal(await next('outgoing', 'incoming'), 'finish from', 'checked, the deciding step still to take');
    assert.equal(await next('outgoing', 'case'), 'finish to');
    assert.equal(await next('outgoing', 'missing'), 'unmark from');
    assert.equal(await next('missing', 'case'), 'done to');
    for (const [old, neu] of [['case', 'case'], ['deciding', 'case'], ['incoming', 'missing'], ['missing', 'missing'], ['unknown', 'incoming'], ['case', 'unknown'], ['outgoing', 'unknown'], ['missing', 'incoming'], ['case', 'outgoing'], ['outgoing', 'outgoing'], ['incoming', 'incoming']]) {
      assert.equal(await next(old, neu), 'stop null', `${old}, ${neu}`);
    }
  });

  test('a move that runs through: the case is at the new place, byte for byte, nothing stays behind, other cases untouched', async () => {
    const disk = diskOf({ ...under('Open'), ...OTHER });
    const r = await run(disk, await planOf('Closed'));
    assert.deepEqual(r, { moved: true, files: 6 });
    assert.deepEqual(treeOf(disk.root), { ...under('Closed'), ...OTHER });
    // and back again, into the open state
    await run(disk, await planOf('open', 'Closed'));
    assert.deepEqual(treeOf(disk.root), { ...under('Open'), ...OTHER });
  });

  test('a death at every single write: one folder is the case, whole; settling leaves it in one place', async () => {
    const plan = await planOf('Closed');
    const whole = diskOf({ ...under('Open'), ...OTHER });
    await run(whole, plan);
    const writes = whole.writes;
    assert.ok(writes > 30, `the move takes ${writes} writes`);
    const ends = { from: 0, to: 0 };
    for (let dieAt = 1; dieAt <= writes; dieAt++) {
      const disk = diskOf({ ...under('Open'), ...OTHER });
      disk.dieAt = dieAt;
      await assert.rejects(run(disk, plan), Dead, `write ${dieAt}`);
      // the disk as the death left it: exactly one folder a reader takes for the case, and it is the case
      const found = await caseOn(disk, plan);
      assert.ok(found.where, `write ${dieAt}: no folder is the case (${JSON.stringify(found.kind)})`);
      const where = found.where;
      assert.deepEqual(found.files, CASE, `write ${dieAt}: the case at ${where}`);
      // the other folder is none: not there, empty, or a copy with its mark
      const other = folderOn(disk, plan, where === 'from' ? 'to' : 'from');
      if (where === 'from') assert.ok(!Object.keys(other).some((p) => p !== '') || MARK_IN in other, `write ${dieAt}: a copy without its mark`);
      else assert.ok(!Object.keys(other).some((p) => p !== '') || /"role":"outgoing"/.test(other[MARK_OUT] ?? ''), `write ${dieAt}: an original without its mark`);
      // the page comes back: the move is settled, never started again by itself
      disk.dead = false;
      disk.dieAt = 0;
      const s = await settle(disk, plan);
      // settling never takes the case back: where it was the case it stays, or the checked copy is taken
      if (where === 'to') assert.equal(s.where, 'to', `write ${dieAt}`);
      assert.ok(s.where, `write ${dieAt}: ${JSON.stringify(s)}`);
      assert.deepEqual(treeOf(disk.root), { ...under(s.where === 'from' ? 'Open' : 'Closed'), ...OTHER }, `write ${dieAt}: nothing left over`);
      ends[s.where] += 1;
      // settling once more changes nothing, and the move asked again ends at the new place
      const again = disk.writes;
      await settle(disk, plan);
      assert.equal(disk.writes, again, `write ${dieAt}: settled twice`);
      await run(disk, plan);
      assert.deepEqual(treeOf(disk.root), { ...under('Closed'), ...OTHER }, `write ${dieAt}: moved after all`);
    }
    assert.ok(ends.from > 10 && ends.to > 5, `both ends are reached: ${JSON.stringify(ends)}`);
  });

  test('a move that stopped just before it was decided: settling takes the copy only if it still is the case', async () => {
    const plan = await planOf('Closed');
    const mark = async (role) => (await door('case_move', { op: 'mark', role, from: plan.from, to: plan.to, at: 'now' })).text;
    const stopped = async (original) => diskOf({ ...under('Open', { ...original, [MARK_OUT]: await mark('outgoing') }), ...under('Closed', { ...CASE, [MARK_IN]: await mark('incoming') }) });
    // untouched since: the checked copy is taken
    const same = await stopped(CASE);
    assert.deepEqual(await settle(same, plan), { step: 'finish', where: 'to' });
    assert.deepEqual(treeOf(same.root), { ...under('Closed'), [`${AREA}/Open/`]: '' });
    // worked on since (an editor that does not know the marks): the copy is stale, the case stays with what was written
    for (const [what, edited] of [['a line more', { ...CASE, 'Notes.md': `${CASE['Notes.md']}spaeter geschrieben\n` }], ['a file more', { ...CASE, 'Research/02_New.md': 'neu' }], ['the same size', { ...CASE, 'Notes.md': CASE['Notes.md'].replace('eins', 'zwei') }]]) {
      const disk = await stopped(edited);
      assert.deepEqual(await settle(disk, plan), { step: 'drop_new', where: 'from' }, what);
      assert.deepEqual(treeOf(disk.root), { ...under('Open', edited), [`${AREA}/Closed/`]: '' }, what);
    }
  });

  /** The folder of the invented case in a state folder, as the map of the disk. */
  const folderOf = (disk, state) => disk.root.get('Cases').get('SAP_Support').get('Cases').get(state).get('300001');
  const put = (disk, dir, name, text) => dir.set(name, { bytes: new Uint8Array(Buffer.from(text, 'utf8')), modified: (disk.clock += 1) });
  const LATER = CASE['Notes.md'].replace('eins', 'zwei');

  test('a case written after its copy was compared is not moved: what was written stays, the copy goes', async () => {
    const plan = await planOf('Closed');
    for (const change of ['edit', 'add', 'remove']) {
      const disk = diskOf(under('Open'));
      const onStep = (step) => {
        // the comparison of the bytes is over, the deciding step not taken yet
        if (step !== 'decide') return;
        if (change === 'edit') put(disk, folderOf(disk, 'Open'), 'Notes.md', LATER);
        if (change === 'add') put(disk, folderOf(disk, 'Open'), 'New.md', 'neu');
        if (change === 'remove') folderOf(disk, 'Open').get('Research').delete('01_Notes.md');
      };
      await assert.rejects(moveCase({ root: new DirHandle(disk, disk.root), plan, name: '300001', door, now: 'now', onStep }), (e) => e instanceof MoveStopped && /changed while its copy was checked/.test(e.message), change);
      const { 'Research/01_Notes.md': _gone, ...less } = CASE;
      const expected = { edit: { ...CASE, 'Notes.md': LATER }, add: { ...CASE, 'New.md': 'neu' }, remove: less }[change];
      assert.deepEqual(treeOf(disk.root), { ...under('Open', expected), [`${AREA}/Closed/`]: '' }, change);
    }
  });

  test('the original goes only as it was copied: a file written after the decision stays beside the mark and is named', async () => {
    const plan = await planOf('Closed');
    const disk = diskOf(under('Open'));
    const root = new DirHandle(disk, disk.root);
    const onStep = (step) => {
      if (step !== 'remove') return;
      put(disk, folderOf(disk, 'Open'), 'Notes.md', LATER);
      put(disk, folderOf(disk, 'Open').get('Research'), '02_New.md', 'neu');
    };
    const r = await moveCase({ root, plan, name: '300001', door, now: 'now', onStep });
    assert.deepEqual(r, { moved: true, files: 6, left: ['Notes.md', 'Research/02_New.md'] });
    const rest = folderOn(disk, plan, 'from');
    assert.deepEqual(Object.keys(rest).sort(), [MARK_OUT, 'Notes.md', 'Research/02_New.md']);
    assert.equal(rest['Notes.md'], LATER);
    assert.deepEqual(folderOn(disk, plan, 'to'), CASE);
    assert.equal((await caseOn(disk, plan)).where, 'to');
    // settling again deletes nothing and names the same files; so does another move
    const before = treeOf(disk.root);
    assert.deepEqual(await settle(disk, plan), { step: 'finish', where: 'to', left: ['Notes.md', 'Research/02_New.md'] });
    assert.deepEqual(await run(disk, plan), { moved: true, files: 0, left: ['Notes.md', 'Research/02_New.md'] });
    assert.deepEqual(treeOf(disk.root), before);
    // the way back is stopped while the rest lies there
    await assert.rejects(run(disk, await planOf('Open', 'Closed')), (e) => e instanceof MoveStopped && /an earlier move left/.test(e.message));
    assert.deepEqual(treeOf(disk.root), before);
    // once somebody took the files away, the rest goes
    folderOf(disk, 'Open').delete('Notes.md');
    folderOf(disk, 'Open').delete('Research');
    assert.deepEqual(await settle(disk, plan), { step: 'finish', where: 'to' });
    assert.deepEqual(treeOf(disk.root), { ...under('Closed'), [`${AREA}/Open/`]: '' });
  });

  test('settling a decided move compares with the copy: what differs on either side stays', async () => {
    const plan = await planOf('Closed');
    const out = (await door('case_move', { op: 'mark', role: 'outgoing', from: plan.from, to: plan.to, at: 'now' })).text;
    // the original was written after the decision
    const a = diskOf({ ...under('Open', { ...CASE, 'Notes.md': LATER, [MARK_OUT]: out }), ...under('Closed') });
    assert.deepEqual(await settle(a, plan), { step: 'finish', where: 'to', left: ['Notes.md'] });
    assert.deepEqual(treeOf(a.root), { ...under('Open', { 'Notes.md': LATER, [MARK_OUT]: out }), ...under('Closed') });
    // the copy, the case now, was worked on since: the old file of the original is not proven a copy, it stays
    const { 'Research/01_Notes.md': _moved, ...worked } = { ...CASE, 'Notes.md': LATER };
    const b = diskOf({ ...under('Open', { ...CASE, [MARK_OUT]: out }), ...under('Closed', worked) });
    assert.deepEqual(await settle(b, plan), { step: 'finish', where: 'to', left: ['Notes.md', 'Research/01_Notes.md'] });
    assert.deepEqual(treeOf(b.root), { ...under('Open', { 'Notes.md': CASE['Notes.md'], 'Research/01_Notes.md': 'gelesen', [MARK_OUT]: out }), ...under('Closed', worked) });
  });

  test('settling before the decision: a case written while it is compared with its copy keeps what was written', async () => {
    const plan = await planOf('Closed');
    const mark = async (role) => (await door('case_move', { op: 'mark', role, from: plan.from, to: plan.to, at: 'now' })).text;
    const disk = diskOf({ ...under('Open', { ...CASE, [MARK_OUT]: await mark('outgoing') }), ...under('Closed', { ...CASE, [MARK_IN]: await mark('incoming') }) });
    let reads = 0;
    disk.onRead = (path) => {
      // the last file of the copy is read twice: listed, then compared. After that the bytes of both were equal.
      if (!path.endsWith('Closed/300001/assets/app.log') || (reads += 1) !== 2) return;
      put(disk, folderOf(disk, 'Open'), '.case.json', CASE['.case.json'].replace('erfundener', 'geaenderter'));
    };
    assert.deepEqual(await settle(disk, plan), { step: 'drop_new', where: 'from' });
    assert.equal(reads >= 2, true);
    assert.deepEqual(treeOf(disk.root), { ...under('Open', { ...CASE, '.case.json': CASE['.case.json'].replace('erfundener', 'geaenderter') }), [`${AREA}/Closed/`]: '' });
  });

  test('a death while a stopped move is settled: still one case, and settling again ends it', async () => {
    const plan = await planOf('Closed');
    const probe = diskOf(under('Open'));
    await run(probe, plan);
    for (const first of [3, Math.floor(probe.writes / 2), probe.writes - 2]) {
      for (let second = 1; second < 60; second++) {
        const disk = diskOf(under('Open'));
        disk.dieAt = first;
        await assert.rejects(run(disk, plan), Dead);
        disk.dead = false;
        disk.dieAt = disk.writes + second;
        const died = await settle(disk, plan).then(() => false, (e) => e instanceof Dead);
        const found = await caseOn(disk, plan);
        assert.ok(found.where, `${first}, ${second}: ${JSON.stringify(found.kind)}`);
        assert.deepEqual(found.files, CASE, `${first}, ${second}`);
        if (!died) break;
        disk.dead = false;
        disk.dieAt = 0;
        const s = await settle(disk, plan);
        // the state folder the move made may stay, empty
        const { [`${AREA}/Closed/`]: _made, [`${AREA}/Open/`]: _left, ...rest } = treeOf(disk.root);
        assert.deepEqual(rest, under(s.where === 'from' ? 'Open' : 'Closed'), `${first}, ${second}`);
      }
    }
  });

  test('a case that changes while it is copied is not moved: the copy goes, the case stays as it is now', async () => {
    const plan = await planOf('Closed');
    for (const change of ['edit', 'add', 'remove']) {
      const disk = diskOf(under('Open'));
      const dir = disk.root.get('Cases').get('SAP_Support').get('Cases').get('Open').get('300001');
      let done = false;
      disk.onRead = (path) => {
        // once, while the copy reads the last file of the case
        if (done || !path.endsWith('Open/300001/assets/app.log') || !disk.root.get('Cases').get('SAP_Support').get('Cases').has('Closed')) return;
        done = true;
        if (change === 'edit') dir.set('Notes.md', { bytes: new Uint8Array(Buffer.from('# Notizen\n\nZeile zwei\n')), modified: (disk.clock += 1) });
        if (change === 'add') dir.set('New.md', { bytes: new Uint8Array([1]), modified: (disk.clock += 1) });
        if (change === 'remove') dir.get('Research').delete('01_Notes.md');
      };
      await assert.rejects(run(disk, plan), (e) => e instanceof MoveStopped && /changed while it was copied/.test(e.message), change);
      assert.ok(done, change);
      const now = treeOf(disk.root);
      assert.ok(Object.keys(now).every((p) => p.startsWith(`${AREA}/Open/300001/`) || p === `${AREA}/Closed/`), `${change}: only the case where it was`);
      assert.equal((await caseOn(disk, plan)).where, 'from', change);
    }
  });

  test('a file the browser refuses to make stops the move: the copy goes, the file is named, the case stays', async () => {
    const plan = await planOf('Closed');
    const tree = under('Open');
    const disk = diskOf(tree);
    disk.root.get('Cases').get('SAP_Support').get('Cases').get('Open').get('300001').get('Research').set('Portal.url', { bytes: new Uint8Array([91]), modified: (disk.clock += 1) });
    const was = treeOf(disk.root);
    disk.refuse = ['Portal.url'];
    await assert.rejects(run(disk, plan), (e) => e instanceof MoveStopped && /does not make the file Research\/Portal\.url$/.test(e.message));
    // the case as it was; of the move only the empty state folder is left
    assert.deepEqual(treeOf(disk.root), { ...was, 'Cases/SAP_Support/Cases/Closed/': '' });
    // without the file the case moves
    disk.root.get('Cases').get('SAP_Support').get('Cases').get('Open').get('300001').get('Research').delete('Portal.url');
    assert.equal((await run(disk, plan)).moved, true);
  });

  test('a copy that is not the original is not taken: the same size with other bytes stops the move', async () => {
    const plan = await planOf('Closed');
    const disk = diskOf(under('Open'));
    let done = false;
    disk.onRead = (path) => {
      // the copy of the log is damaged after it was written, before it is checked
      const copy = disk.root.get('Cases').get('SAP_Support').get('Cases').get('Closed')?.get('300001')?.get('assets')?.get('app.log');
      if (done || !copy || copy.bytes.length !== 5000 || !path.endsWith('Closed/300001/.case.json')) return;
      done = true;
      copy.bytes = new Uint8Array(copy.bytes);
      copy.bytes[4999] = 0x79;
    };
    await assert.rejects(run(disk, plan), (e) => e instanceof MoveStopped && /assets\/app\.log is not the file/.test(e.message));
    assert.ok(done);
    assert.deepEqual(treeOf(disk.root), { ...under('Open'), [`${AREA}/Closed/`]: '' }, 'the state folder made for the copy stays, empty');
  });

  test('what the rules stop, and what they repair: both folders a case, an original given up without its copy, both marks', async () => {
    const plan = await planOf('Closed');
    const both = diskOf({ ...under('Open'), ...under('Closed', { 'Notes.md': 'another case of the same number' }) });
    const before = treeOf(both.root);
    await assert.rejects(run(both, plan), (e) => e instanceof MoveStopped && /in both folders/.test(e.message));
    assert.deepEqual(treeOf(both.root), before);
    assert.equal(both.writes, 0);

    // given up for a copy that is not there: nothing is deleted on the word of a mark, the mark goes and the case stays
    const out = (await door('case_move', { op: 'mark', role: 'outgoing', from: plan.from, to: plan.to, at: 'now' })).text;
    const lonely = diskOf(under('Open', { ...CASE, [MARK_OUT]: out }));
    assert.deepEqual(await settle(lonely, plan), { step: 'unmark', where: 'from' });
    assert.deepEqual(treeOf(lonely.root), under('Open'));
    assert.equal(lonely.writes, 1);

    const odd = diskOf({ ...under('Open'), ...under('Closed', { [MARK_IN]: '', [MARK_OUT]: out, 'Notes.md': 'half' }) });
    const oddBefore = treeOf(odd.root);
    await assert.rejects(run(odd, plan), (e) => e instanceof MoveStopped && /both marks/.test(e.message));
    assert.deepEqual(treeOf(odd.root), oddBefore);
    assert.equal(odd.writes, 0);
  });

  test('the trash and the way back are the same move', async () => {
    const disk = diskOf({ ...under('Closed'), ...OTHER });
    await run(disk, await planOf('trash', 'Closed'));
    assert.deepEqual(treeOf(disk.root), { ...Object.fromEntries(Object.entries(CASE).map(([p, t]) => [`${AREA}/_Papierkorb/Closed/300001/${p}`, t])), ...OTHER });
    await run(disk, await planOf('restore', 'Closed'));
    assert.deepEqual(treeOf(disk.root), { ...under('Closed'), [`${AREA}/_Papierkorb/Closed/`]: '', ...OTHER });
  });

  /** A door that holds the answer of one `next` back until `release` is called: a run that looked, then got slow. */
  function slowNext() {
    let release;
    let looked;
    const held = new Promise((r) => (release = r));
    const seen = new Promise((r) => (looked = r));
    const slow = async (method, params) => {
      const answer = await door(method, params);
      if (params.op === 'next') {
        looked();
        await held;
      }
      return answer;
    };
    return { door: slow, release, seen };
  }

  test('a second run of the same case is refused while one is at work: it neither copies nor cleans up', async () => {
    const plan = await planOf('Closed');
    const disk = diskOf(under('Open'));
    const slow = slowNext();
    const first = moveCase({ root: new DirHandle(disk, disk.root), plan, name: '300001', door: slow.door, now: 'now' });
    await slow.seen;
    await assert.rejects(run(disk, plan), (e) => e instanceof MoveStopped && /another move is running/.test(e.message));
    await assert.rejects(settle(disk, plan), (e) => e instanceof MoveStopped && /another move is running/.test(e.message));
    assert.equal(disk.writes, 0);
    slow.release();
    assert.deepEqual(await first, { moved: true, files: 6 });
    // and the next one is free to run again
    assert.deepEqual(await settle(disk, plan), { step: 'none', where: 'to' });
  });

  test('a run that looked before the move was decided never removes the copy that is the case by now', async () => {
    const plan = await planOf('Closed');
    const mark = async (role) => (await door('case_move', { op: 'mark', role, from: plan.from, to: plan.to, at: 'now' })).text;
    const disk = diskOf({ ...under('Open', { ...CASE, [MARK_OUT]: await mark('outgoing') }), ...under('Closed', { ...CASE, [MARK_IN]: await mark('incoming') }) });
    const slow = slowNext();
    const late = settleCaseMove({ root: new DirHandle(disk, disk.root), plan, name: '300001', door: slow.door });
    await slow.seen;
    // somebody else (another browser, another machine on a synced folder) decides and removes part of the original
    folderOf(disk, 'Closed').delete(MARK_IN);
    folderOf(disk, 'Open').delete('Notes.md');
    slow.release();
    await assert.rejects(late, (e) => e instanceof MoveStopped && /decided meanwhile/.test(e.message));
    assert.deepEqual(folderOn(disk, plan, 'to'), CASE);
  });

  test('a copy that is gone just before the decision: the original is not removed', async () => {
    const plan = await planOf('Closed');
    const disk = diskOf(under('Open'));
    const onStep = (step) => {
      if (step === 'remove') disk.root.get('Cases').get('SAP_Support').get('Cases').get('Closed').delete('300001');
    };
    await assert.rejects(moveCase({ root: new DirHandle(disk, disk.root), plan, name: '300001', door, now: 'now', onStep }), (e) => e instanceof MoveStopped && /the copy is not there/.test(e.message));
    const { [MARK_OUT]: _out, ...rest } = folderOn(disk, plan, 'from');
    assert.deepEqual(rest, CASE);
  });

  test('a file of the original that another program holds: the case is moved, and the error says that it was', async () => {
    const plan = await planOf('Closed');
    const disk = diskOf(under('Open'));
    const root = new DirHandle(disk, disk.root);
    const { removeEntry } = DirHandle.prototype;
    DirHandle.prototype.removeEntry = async function (name, options) {
      if (this.path.endsWith('Open/300001/assets') && name === 'app.log') throw Object.assign(new Error('the file is held open'), { name: 'NoModificationAllowedError' });
      return removeEntry.call(this, name, options);
    };
    try {
      const held = (e) => e.name === 'NoModificationAllowedError' && e.decided === true;
      await assert.rejects(moveCase({ root, plan, name: '300001', door, now: 'now' }), held);
      assert.deepEqual(folderOn(disk, plan, 'to'), CASE);
      assert.equal((await caseOn(disk, plan)).where, 'to');
      await assert.rejects(settle(disk, plan), held);
    } finally {
      DirHandle.prototype.removeEntry = removeEntry;
    }
    assert.deepEqual(await settle(disk, plan), { step: 'finish', where: 'to' });
    assert.deepEqual(treeOf(disk.root), { ...under('Closed'), [`${AREA}/Open/`]: '' });
  });

  test('what a move into the trash left behind is no case in the list; anything less certain stays one', async () => {
    const mark = async (to) => (await door('case_move', { op: 'mark', role: 'outgoing', from: (await planOf('trash')).from, to: (await planOf(to)).to, at: 'now' })).text;
    const listed = (extra) => {
      const found = [{ area: 'SAP', state: 'Open', name: '300001', files: [['.casedesk-outgoing.json', 1], ['late.md', 2]], ...extra }];
      const r = engine.call('cases', JSON.stringify({ params: { found } }), []);
      const doc = JSON.parse(r.text);
      return [doc.areas.reduce((n, a) => n + a.count, 0), doc.moving];
    };
    const out = await mark('trash');
    assert.deepEqual(listed({ out, bin: ['.case.json', 'Notes.md'] }), [0, 1]);
    // no case in the trash, a copy there that was not decided, a mark that names another target, a broken one
    for (const extra of [{}, { out }, { out, bin: [] }, { out, bin: [MARK_IN, 'Notes.md'] }, { out: await mark('Closed'), bin: ['Notes.md'] }, { out: '{', bin: ['Notes.md'] }]) {
      assert.deepEqual(listed(extra), [1, 0], JSON.stringify(extra));
    }
  });

  test('a copy that is gone while a stopped move is settled: the original is not removed', async () => {
    const plan = await planOf('Closed');
    const mark = async (role) => (await door('case_move', { op: 'mark', role, from: plan.from, to: plan.to, at: 'now' })).text;
    const disk = diskOf({ ...under('Open', { ...CASE, [MARK_OUT]: await mark('outgoing') }), ...under('Closed', { ...CASE, [MARK_IN]: await mark('incoming') }) });
    let reads = 0;
    disk.onRead = (path) => {
      // the last file of the original is read three times: listed, compared, listed again
      if (!path.endsWith('Open/300001/assets/app.log') || (reads += 1) !== 3) return;
      disk.root.get('Cases').get('SAP_Support').get('Cases').get('Closed').delete('300001');
    };
    await assert.rejects(settle(disk, plan), (e) => e instanceof MoveStopped && /the copy is not there/.test(e.message));
    const { [MARK_OUT]: _out, ...rest } = folderOn(disk, plan, 'from');
    assert.deepEqual(rest, CASE);
  });

  const otherFolder = (disk) => disk.root.get('Cases').get('SAP_Support').get('Cases').get('Closed').get('300001');

  test('a copy that lost a file after it was compared is not taken: the original stays whole, the copy goes', async () => {
    const plan = await planOf('Closed');
    const disk = diskOf(under('Open'));
    const onStep = (step) => {
      if (step === 'remove') otherFolder(disk).delete('Notes.md');
    };
    await assert.rejects(moveCase({ root: new DirHandle(disk, disk.root), plan, name: '300001', door, now: 'now', onStep }), (e) => e instanceof MoveStopped && /copy does not hold/.test(e.message));
    assert.deepEqual(treeOf(disk.root), { ...under('Open'), [`${AREA}/Closed/`]: '' });
  });

  test('settling takes no copy that lost a file while it was compared', async () => {
    const plan = await planOf('Closed');
    const mark = async (role) => (await door('case_move', { op: 'mark', role, from: plan.from, to: plan.to, at: 'now' })).text;
    const disk = diskOf({ ...under('Open', { ...CASE, [MARK_OUT]: await mark('outgoing') }), ...under('Closed', { ...CASE, [MARK_IN]: await mark('incoming') }) });
    let reads = 0;
    disk.onRead = (path) => {
      // the third look at the last file of the original comes after the bytes were compared
      if (path.endsWith('Open/300001/assets/app.log') && (reads += 1) === 3) otherFolder(disk).delete('Notes.md');
    };
    assert.deepEqual(await settle(disk, plan), { step: 'drop_new', where: 'from' });
    assert.deepEqual(treeOf(disk.root), { ...under('Open'), [`${AREA}/Closed/`]: '' });
  });

  test('a move that was decided elsewhere is called that, not a copy that is gone', async () => {
    const plan = await planOf('Closed');
    const disk = diskOf(under('Open'));
    const onStep = (step) => {
      if (step === 'remove') otherFolder(disk).delete(MARK_IN);
    };
    await assert.rejects(moveCase({ root: new DirHandle(disk, disk.root), plan, name: '300001', door, now: 'now', onStep }), (e) => e instanceof MoveStopped && /decided meanwhile/.test(e.message));
    assert.deepEqual(folderOn(disk, plan, 'to'), CASE);
    const { [MARK_OUT]: _out, ...rest } = folderOn(disk, plan, 'from');
    assert.deepEqual(rest, CASE);
  });
});
