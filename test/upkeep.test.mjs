// The upkeep of the open case (State.md, SWAT stand, tags, route, SLA log): src/newcase.lua runs casedesk.nvim's own
// modules in the page's VM. The same requests run against casedesk.nvim at the pinned commit in Neovim, and both must
// write the same (CASEDESK_WEB_COMPARE=1 makes a missing nvim an error). Every case here is invented.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LuaFactory } from 'wasmoon';
import { bundle, checkout, gitFiles, readLock } from '../build/bundle.mjs';
import { WebEngine } from '../src/engine.js';

let b;
let engine;

before(async () => {
  b = await bundle();
  engine = await WebEngine.create({ factory: new LuaFactory(), bundle: b });
});

after(() => engine?.close());

function call(params) {
  const all = { name: 'casedesk_newcase', code: 1, sources: 2, ...params };
  const r = engine.call('plugin', JSON.stringify({ params: all }), [b.newCase.lua, b.newCase.sources]);
  assert.equal(r.code, null, r.text);
  return JSON.parse(r.text);
}

// noon UTC, so that no zone moves the day
const MTIME = Date.UTC(2026, 0, 5, 12) / 1000;
const SIDECAR = JSON.stringify({ case: '7', title: 'GPO blocks the agent', links: [], versions: { server: '2025.1' }, extra: {} });
const NOW = Date.UTC(2026, 0, 7, 12, 0, 0) / 1000;
const ZONE = [{ at: NOW - 1e8, offset: 0 }];
const STATE = '# 7 - State\n\n## Angefordert\n\n| Was | Angefordert | Geliefert |\n| --- | --- | --- |\n| TCSupportInfo | 2026-01-02 |  |\n';
const TECH = '# 7 - Technicals\n\n## Stand\n\n- SWAT-1 | open | 2026-01-01\n\n## Else\n';

test('State.md: the two blocks of casedesk rewritten from the files under assets/, the rest as it was', () => {
  const r = call({ op: 'state_md', short: '7', text: STATE, assets: [{ path: 'img/shot.png', mtime: MTIME }, { path: 'a.text.md', mtime: MTIME }] });
  assert.equal(r.name, 'State.md');
  assert.equal(r.created, false);
  assert.equal(r.open, 1);
  assert.ok(r.text.startsWith(STATE.trimEnd()), r.text);
  assert.ok(r.text.includes('| `img/shot.png` | 2026-01-05 |'), r.text);
  assert.ok(!r.text.includes('a.text.md'), 'the notes of casedesk are no attachment');
  assert.ok(r.text.includes('- **TCSupportInfo** (angefordert 2026-01-02)'), r.text);
  const again = call({ op: 'state_md', short: '7', text: r.text, assets: [{ path: 'img/shot.png', mtime: MTIME }] });
  assert.equal(again.unchanged, true);
});

test('SWAT: a ticket line replaced or added, a wrong number refused', () => {
  const r = call({ op: 'swat_set', text: TECH, ticket: ' swat-1 ', state: 'waiting_t2', today: '2026-01-07' });
  assert.equal(r.name, 'SWAT/Technicals.md');
  assert.equal(r.text, TECH.replace('SWAT-1 | open | 2026-01-01', 'SWAT-1 | waiting_t2 | 2026-01-07'));
  assert.match(call({ op: 'swat_set', text: null, ticket: 'abc', state: 'open', today: '2026-01-07' }).error, /keine Ticketnummer/);
  assert.equal(call({ op: 'swat_info', text: r.text }).tickets.length, 1);
});

test('tags: a word outside the vocabulary refuses the input, - clears, every other field stays', () => {
  assert.match(call({ op: 'tags_set', sidecar: SIDECAR, short: '7', input: 'gpo-hardening, nonsense' }).error, /unbekannt: nonsense/);
  const r = call({ op: 'tags_set', sidecar: SIDECAR, short: '7', input: 'GPO hardening; licensing' });
  assert.equal(r.name, '.case.json');
  const doc = JSON.parse(r.text);
  assert.deepEqual(doc.tags, ['gpo-hardening', 'licensing']);
  assert.deepEqual(doc.extra, {});
  assert.deepEqual(doc.links, []);
  assert.equal(doc.versions.server, '2025.1');
  assert.deepEqual(JSON.parse(call({ op: 'tags_set', sidecar: SIDECAR, short: '7', input: '-' }).text).tags, []);
  assert.match(call({ op: 'tags_set', sidecar: '{broken', short: '7', input: '-' }).error, /corrupt/);
  assert.equal(call({ op: 'tags_info', sidecar: SIDECAR, summary: null }).vocabulary.length > 5, true);
});

test('route: only a department casedesk knows', () => {
  const r = call({ op: 'route_set', sidecar: null, short: '7', target: 'PSO' });
  assert.equal(JSON.parse(r.text).routed_to, 'PSO');
  assert.equal(JSON.parse(r.text).case, '7');
  assert.match(call({ op: 'route_set', sidecar: SIDECAR, short: '7', target: 'nobody' }).error, /Abteilung/);
});

test('SLA log: the entry casedesk.nvim writes, a reply moves last_reply_sent, a bad time is refused', () => {
  const r = call({ op: 'sla_log', sidecar: SIDECAR, short: '7', action: 'reply', when: '-20m', now: NOW, zone: ZONE });
  const doc = JSON.parse(r.text);
  assert.deepEqual(doc.sla_log, [{ action: 'reply', at: '2026-01-07T11:40:00Z' }]);
  assert.equal(doc.last_reply_sent, '2026-01-07T11:40:00Z');
  const pending = call({ op: 'sla_log', sidecar: r.text, short: '7', action: 'pending', when: '+3d', now: NOW, zone: ZONE });
  assert.equal(JSON.parse(pending.text).sla_log[1].until, '2026-01-10T08:00:00Z');
  assert.equal(call({ op: 'sla_log', sidecar: null, short: '7', action: 'reply', when: '23:00', now: NOW, zone: ZONE }).at, 'when');
});

test('an empty file is a file: State.md gets the blocks, not the scaffold; an empty .case.json is not written over', () => {
  const r = call({ op: 'state_md', short: '7', text: '', assets: [] });
  assert.equal(r.created, false);
  assert.ok(!r.text.includes('## Getestet'), r.text);
  assert.match(call({ op: 'route_set', sidecar: '', short: '7', target: 'PSO' }).error, /corrupt/);
});

const haveNvim = () => {
  try {
    execFileSync('nvim', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const compare = process.env.CASEDESK_WEB_COMPARE === '1';
test('casedesk.nvim at the pin writes the same in Neovim', { skip: !haveNvim() && !compare && 'nvim is not on PATH' }, () => {
  assert.ok(haveNvim(), 'CASEDESK_WEB_COMPARE=1 needs nvim on PATH');
  const lock = readLock();
  const dir = mkdtempSync(join(tmpdir(), 'casedesk-web-upkeep-'));
  try {
    for (const [envName, name, commit] of [['CASEDESK_NVIM_DIR', 'casedesk.nvim', lock.casedesk_commit], ['LIB_NVIM_DIR', 'lib.nvim', lock.lib_commit]]) {
      for (const [path, bytes] of gitFiles(checkout(envName, name), commit, ['lua'])) {
        const file = join(dir, 'src', name, path);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, bytes);
      }
    }
    const caseDir = join(dir, 'case');
    mkdirSync(join(caseDir, 'assets', 'img'), { recursive: true });
    writeFileSync(join(caseDir, 'assets', 'img', 'shot.png'), 'x');
    utimesSync(join(caseDir, 'assets', 'img', 'shot.png'), MTIME, MTIME);
    writeFileSync(join(caseDir, '.case.json'), SIDECAR);
    writeFileSync(join(dir, 'in.json'), JSON.stringify({ state: STATE, tech: TECH, now: NOW }));
    const script = join(dir, 'run.lua');
    writeFileSync(
      script,
      [
        'local dir = _G.arg[1]',
        'for _, r in ipairs({ "casedesk.nvim", "lib.nvim" }) do',
        '  package.path = dir .. "/src/" .. r .. "/lua/?.lua;" .. dir .. "/src/" .. r .. "/lua/?/init.lua;" .. package.path',
        'end',
        'local function read(p) local f = assert(io.open(p, "rb")); local t = f:read("*a"); f:close(); return t end',
        'local in_ = vim.json.decode(read(dir .. "/in.json"))',
        'local case = dir .. "/case"',
        'local meta = require("casedesk.meta")',
        'local out = {}',
        'local sf = require("casedesk.state_file")',
        'out.state = sf.update(in_.state, sf.attachments(case))',
        'out.swat = require("casedesk.swats").set(in_.tech, "SWAT-1", "waiting_t2", "2026-01-07")',
        'assert(meta.patch(case, "7", { tags = require("casedesk.tags").parse("GPO hardening; licensing") }))',
        'assert(meta.patch(case, "7", { routed_to = "PSO" }))',
        'local actions = require("casedesk.sla.actions")',
        'local calendar = require("casedesk.sla.calendar")',
        'calendar.use(calendar.from_transitions({ { at = 0, offset = 0 } }, in_.now))',
        'assert(actions.record({ dir = case, short = "7" }, "reply", { at = actions.parse_when("-20m", in_.now) }))',
        'out.sidecar = read(case .. "/.case.json")',
        'local f = assert(io.open(dir .. "/out.json", "wb")); f:write(vim.json.encode(out)); f:close()',
      ].join('\n'),
    );
    execFileSync('nvim', ['--clean', '--headless', '-n', '-i', 'NONE', '-l', script, dir.replaceAll('\\', '/')], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const nvim = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));

    const state = call({ op: 'state_md', short: '7', text: STATE, assets: [{ path: 'img/shot.png', mtime: MTIME }] });
    assert.equal(state.text, nvim.state);
    assert.equal(call({ op: 'swat_set', text: TECH, ticket: 'SWAT-1', state: 'waiting_t2', today: '2026-01-07' }).text, nvim.swat);
    let sidecar = call({ op: 'tags_set', sidecar: SIDECAR, short: '7', input: 'GPO hardening; licensing' }).text;
    sidecar = call({ op: 'route_set', sidecar, short: '7', target: 'PSO' }).text;
    sidecar = call({ op: 'sla_log', sidecar, short: '7', action: 'reply', when: '-20m', now: NOW, zone: ZONE }).text;
    // lib.nvim in Neovim reads `{}` and writes it as `[]`; the page's cjson shim keeps it an object
    const plain = (text) => JSON.parse(text, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0 ? [] : v));
    assert.deepEqual(plain(sidecar), plain(nvim.sidecar));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
