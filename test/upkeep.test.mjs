// The upkeep of the open case (State.md, SWAT stand, tags, route, SLA log, the solution): src/newcase.lua runs casedesk.nvim's own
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

test('after a move: a case filed away without a solution is asked for it or for its outcome, one handed on for the department', () => {
  const ask = (state, sidecar = SIDECAR, entries = []) => call({ op: 'closing_info', sidecar, short: '7', entries, state });
  // the states of casedesk.nvim's areas (test/engine.test.mjs holds the list)
  const states = ['Open', 'Closed', 'Reassigned', 'Solved', 'Assigned', 'Unassigned', 'OtherAgent', 'T2'];
  const wantSolution = states.filter((s) => ask(s).ask_solution);
  const wantRoute = states.filter((s) => ask(s).ask_route);
  assert.deepEqual(wantSolution, ['Closed', 'Solved']);
  assert.deepEqual(wantRoute, ['Reassigned']);
  // an open case is asked nothing, and a state the page does not name neither
  assert.deepEqual([ask('Open').ask_solution, ask('Open').ask_route, ask(null).ask_solution, ask(null).ask_route], [false, false, false, false]);

  const info = ask('Solved');
  assert.ok(info.outcomes.length > 0);
  assert.deepEqual([info.outcome, info.solution, info.routed_to], [null, null, null]);
  // a solution anywhere the core looks for one answers the question
  const solved = ask('Solved', SIDECAR, ['Solutions/UNCONFIRMED-Solution.md']);
  assert.equal(solved.ask_solution, false);
  assert.equal(solved.solution, 'Solutions/UNCONFIRMED-Solution.md');

  // the outcome goes into the sidecar, every other field stays, and the case is not asked again
  const outcome = info.outcomes[0];
  const set = call({ op: 'outcome_set', sidecar: SIDECAR, short: '7', outcome });
  assert.deepEqual(JSON.parse(set.text), { ...JSON.parse(SIDECAR), outcome });
  assert.equal(ask('Solved', set.text).ask_solution, false);
  assert.equal(ask('Solved', set.text).outcome, outcome);
  // only an outcome casedesk knows, and never over a sidecar that does not read
  assert.match(call({ op: 'outcome_set', sidecar: SIDECAR, short: '7', outcome: 'something else' }).error, /Ausgang/);
  assert.match(call({ op: 'outcome_set', sidecar: '', short: '7', outcome }).error, /corrupt/);
  assert.match(ask('Solved', '').error, /nicht lesbar/);

  // a case that says where it went is not asked for the department again
  const routed = call({ op: 'route_set', sidecar: SIDECAR, short: '7', target: 'PSO' }).text;
  assert.equal(ask('Reassigned', routed).ask_route, false);
  assert.equal(ask('Reassigned', routed).routed_to, 'PSO');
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

const SOLUTION = (status, body) =>
  [
    '# 7 - `GPO blocks the agent` - Solution',
    '',
    '<!-- casedesk:solution — Abschnitte bitte behalten: `:Cases solutions` sucht feldweise darüber. -->',
    '',
    '## Status',
    '',
    status,
    '',
    ...['Problem', 'Ursache', 'Lösung', 'Verifikation', 'Schlagworte', 'Referenzen'].flatMap((label) => [`## ${label}`, '', ...(body[label] ? [body[label], ''] : [])]),
  ]
    .join('\n')
    .replace(/\n+$/, '\n');

test('Solution: the form of a case without one, the file with what was typed under its headings, an existing one never planned', () => {
  const ask = { sidecar: SIDECAR, short: '7' };
  assert.deepEqual(call({ op: 'solution_places' }), { dirs: ['Solution', 'Solutions'], file: 'Solution.md' });

  const info = call({ op: 'solution_info', ...ask, entries: [] });
  assert.equal(info.name, 'Solution/Solution.md');
  assert.deepEqual(info.statuses, ['Gelöst', 'Workaround', 'Offen']);
  assert.equal(info.status, 'Offen');
  assert.deepEqual(info.sections.map((s) => [s.key, s.label]), [['problem', 'Problem'], ['cause', 'Ursache'], ['solution', 'Lösung'], ['verification', 'Verifikation'], ['keywords', 'Schlagworte'], ['references', 'Referenzen']]);

  // the places a solution may be in, as the core picks among them: the name without case, the canonical one first
  assert.deepEqual(call({ op: 'solution_info', ...ask, entries: ['Solutions/b.md', 'solution/SOLUTION.md'] }), { name: 'Solution/Solution.md', exists: 'solution/SOLUTION.md', canonical: true, unconfirmed: false });
  assert.deepEqual(call({ op: 'solution_info', ...ask, entries: ['Solutions/UNCONFIRMED-Solution.md'] }), { name: 'Solution/Solution.md', exists: 'Solutions/UNCONFIRMED-Solution.md', canonical: false, unconfirmed: true });
  assert.equal(call({ op: 'solution_info', ...ask, entries: ['Solution.md'] }).exists, 'Solution.md');

  const typed = { problem: ' \n\nThe agent does not start.\r\n\r\nNo session.  ', solution: 'Set the policy.', keywords: 'gpo, autologon', verification: '', references: '   ' };
  const plan = call({ op: 'solution_plan', ...ask, entries: [], status: 'Gelöst', sections: typed });
  assert.equal(plan.text, SOLUTION('Gelöst', { Problem: 'The agent does not start.\n\nNo session.', Lösung: 'Set the policy.', Schlagworte: 'gpo, autologon' }));
  assert.equal(plan.name, 'Solution/Solution.md');
  assert.equal(plan.status, 'Gelöst');
  assert.deepEqual(plan.keywords, ['gpo', 'autologon']);
  assert.deepEqual(plan.empty, ['Ursache', 'Verifikation', 'Referenzen']);

  // nothing typed: the file `:Case solution` creates
  assert.equal(call({ op: 'solution_plan', ...ask, entries: [], status: 'Offen', sections: {} }).text, SOLUTION('Offen', {}));

  // a line the search would read as a heading ends the section there: refused at its field, for every level
  for (const line of ['# a comment of a script', '## Lösung', '### more']) {
    const refused = call({ op: 'solution_plan', ...ask, entries: [], status: 'Gelöst', sections: { cause: `first\n${line}\nlast` } });
    assert.equal(refused.at, 'cause', line);
    assert.match(refused.error, /Überschrift/);
    assert.equal(refused.text, undefined);
  }
  // indented, or without the space, it is text
  const kept = call({ op: 'solution_plan', ...ask, entries: [], status: 'Gelöst', sections: { cause: 'first\n  # a comment\n#hashtag' } });
  assert.match(kept.text, /## Ursache\n\nfirst\n  # a comment\n#hashtag\n\n## Lösung/);
  // also as the first line of a field: its indent is kept, so the advice of the message works there too
  const first = call({ op: 'solution_plan', ...ask, entries: [], status: 'Gelöst', sections: { solution: '\n  \n    # set by the script\n    reg add x  \n\n' } });
  assert.match(first.text, /## Lösung\n\n    # set by the script\n    reg add x\n\n## Verifikation/);
  assert.equal(call({ op: 'solution_plan', ...ask, entries: [], status: 'Gelöst', sections: { solution: '# set by the script' } }).at, 'solution');
  // a case without a sidecar: the headline of the core with an empty title (`render.headline`), nothing made up
  assert.match(call({ op: 'solution_plan', sidecar: null, short: '7', entries: [], status: 'Offen', sections: {} }).text, /^# 7 - `` - Solution\n/);

  assert.deepEqual(call({ op: 'solution_plan', ...ask, entries: [], status: 'Erledigt', sections: {} }), { error: 'Status wählen', at: 'status' });
  const taken = call({ op: 'solution_plan', ...ask, entries: ['Solutions/old.md'], status: 'Offen', sections: {} });
  assert.match(taken.error, /schon eine Lösung: Solutions\/old\.md/);
  assert.equal(taken.text, undefined);
  // a sidecar that does not read: no headline is made up
  assert.match(call({ op: 'solution_info', sidecar: '', short: '7', entries: [] }).error, /^\.case\.json ist nicht lesbar: /);
  assert.match(call({ op: 'solution_plan', sidecar: '', short: '7', entries: [], status: 'Offen', sections: {} }).error, /^\.case\.json ist nicht lesbar: /);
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
        'out.solution = read(assert(require("casedesk.solution").create({ dir = case, short = "7" })))',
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
    assert.deepEqual(JSON.parse(sidecar), JSON.parse(nvim.sidecar));
    // `:Case solution` on a case without one, and the form of the page left as it opens
    assert.equal(call({ op: 'solution_plan', sidecar: SIDECAR, short: '7', entries: [], status: 'Offen', sections: {} }).text, nvim.solution);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
