// The Lua core in wasmoon (Lua 5.4), in Node: the same VM, shim and bundle as the pages, with the stock VM factory.
// Then the same door in Neovim (LuaJIT), the answers compared: CASEDESK_WEB_COMPARE=1 makes a missing nvim an error.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync, inflateRawSync } from 'node:zlib';
import { docx, pptx, rels, xlsx, zipOf } from './office-fixtures.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { LuaFactory } from 'wasmoon';
import { bundle, checkout, fixtures, gitFiles, readLock, reportFixtures, root, slaRequests } from '../build/bundle.mjs';
import { slaDoor } from './sla-fixtures.mjs';
import { WebEngine } from '../src/engine.js';

const CATALOG = readFileSync(join(root, 'e2e', 'fixtures', 'log-patterns.conf'), 'utf8');

/** Invented texts for the fingerprints: a log, the files of a case, and the prints of twelve cases. */
const FP = (() => {
  const log = ['10:00:01 INFO start', '10:00:02 ERROR RdpConnectionException: lost', '   at 0x80070524', '10:00:03 ERROR TRICENTIS_ERROR_CALL_X'].join('\n');
  const cases = [];
  for (let i = 1; i <= 12; i++) cases.push({ id: `SAP/${i}`, prints: i <= 3 ? ['CommonException', 'RareException'] : ['CommonException'] });
  return {
    log,
    case: {
      op: 'case',
      files: [
        { path: 'Summary.md', text: 1 },
        { path: 'assets/a.log', text: 2 },
        { path: 'Research/01_ActivityStream.md', text: 3 },
      ],
    },
    caseBlobs: ['RdpConnectionException twice: RdpConnectionException', 'LogOnlyException', 'Failed: 0x80070524 and RdpConnectionException'],
    lookup: { op: 'lookup', cases, prints: ['CommonException', 'RareException', 'Nope'], exclude: 'SAP/1' },
  };
})();

/** Invented cases for the lexical searches: the files of one case, the term counts of four, and three solutions. */
const SIM = (() => {
  const eight = Object.fromEntries(['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'].map((t) => [t, 1]));
  return {
    case: {
      op: 'case',
      meta: 1,
      files: [
        { path: 'Summary.md', text: 2 },
        { path: 'Solution/Solution.md', text: 3 },
        { path: 'Solution/DRAFT-Solution.md', text: 4 },
        { path: 'assets/a.log', text: 5 },
      ],
    },
    caseBlobs: [
      JSON.stringify({ case: '100001', title: 'Unmapped Control' }),
      'Unmapped Control seit Update, der DEX agent',
      '# 100001 Solution\n\n## Status\nGelöst\n\n## Lösung\nXScan neu installiert\n\n## Schlagworte\nUnmapped Control, Fiori',
      '## Lösung\nein Entwurf',
      'LogOnlyException',
    ],
    rank: { op: 'rank', id: 'c', n: 5, cases: [{ id: 'c', tf: eight }, { id: 'b', tf: eight }, { id: 'a', tf: eight }, { id: 'z', tf: { other: 1 } }] },
    solutions: (query) => ({
      op: 'solutions',
      query,
      cases: [
        { id: 'S/1', short: '1', title: 'Fiori', keywords: ['Unmapped Control'], text: 'XScan neu installiert', unconfirmed: false },
        { id: 'S/2', short: '2', title: 'GPO', keywords: [], text: 'GPO Ausnahme gesetzt', unconfirmed: true },
        { id: 'S/3', short: '3', title: 'Agent', keywords: [], text: 'Team agent neu gestartet', unconfirmed: false },
      ],
    }),
  };
})();

/** An invented case for the overview: its file times, sidecar, State.md, Task.md and ToscaSupportInfo. */
const OVERVIEW = (() => {
  const t0 = 1764572400;
  const files = [
    { path: 'Summary.md', mtime: t0 },
    { path: 'State.md', mtime: t0 + 1200 },
    { path: 'assets/ToscaSupportInfo.txt', mtime: t0 + 2400 },
    // a bulk stamp: three files on one second (git pull)
    { path: 'Task.md', mtime: t0 + 14400 },
    { path: 'assets/ToscaSupportInfo (2).txt', mtime: t0 + 14400 },
    { path: 'Research/01_ActivityStream.md', mtime: t0 + 14400 },
  ];
  const meta = JSON.stringify({
    case: '123456',
    year: 2026,
    title: 'Login\nfails',
    company: 'Example AG',
    priority: '2 - High',
    tosca_version: '2025.1',
    name: 'Ann Example',
    links: [
      ' https://support-hub.tricentis.com/now/x_ttng2_sapresolve_case/0123456789abcdef0123456789abcdef ',
      'https://resolve.sap.com/site#resolve-Display/Incident/002075129400001234_123456_2026',
      'https://www.w3.org/2001/XMLSchema',
      7,
    ],
    tags: [' Config '],
  });
  const state = [
    '# State',
    '',
    '## Problem in einem Satz',
    'Login fails after the update.',
    '',
    '## Stand der Bearbeitung',
    '<!-- what was done -->',
    'one',
    'two',
    'three',
    'four',
    'five',
    '',
    '## Angefordert',
    '| Was | Angefordert | Geliefert |',
    '| --- | --- | --- |',
    '| Agent log | 2026-12-01 | |',
    '| Screenshot | 2026-11-30 | 2026-12-02 |',
  ].join('\r\n');
  const task = '# Task\n\n## Ziel\n\nLogin works again.\n\n## Ausdrücklich nicht gewollt\n\n- No reinstall.\n';
  const supportinfo = [
    'TCSupportInfo Version 1.2.3',
    'Report created 2026-08-05 12:00:00',
    'Tosca Testsuite Version: 25.1.7',
    'Entry Assembly: TCShell.exe',
    'Tricentis Home Directory: C:\\Tricentis',
    'Commander Home Directory: C:\\Tricentis\\Commander',
    'Tbox Home Directory: C:\\Tricentis\\Commander\\TBox',
    '',
    'C:\\Tricentis\\Commander\\TBox',
    '    Tricentis.AutomationBase.dll',
    '    Version: 34.8.0.280 (280)',
    '    Tricentis.Automation.Api.Core.dll',
    '    Version: 34.8.0.280 (280)',
    '    WebDriver.dll',
    '    Version: 4.1.0',
    '    Example_Custom_Controls.dll',
  ].join('\r\n');
  return {
    t0,
    files,
    card: { op: 'card', short: '123456', area: 'SAP', case_state: 'Open', meta: 1, state: 2, task: 3, supportinfo: 4 },
    blobs: [meta, state, task, supportinfo],
  };
})();

/**
 * What the page finds below an invented work repo: names, file times (ms) and sidecars (blobs by number, UTF-16 one
 * among them, as a sidecar written by a Windows tool may be). `_archive` is no case, `Gone` no state.
 */
const FOUND = [
  { area: 'SAP', state: 'Open', name: '1268054', meta: 1, files: [['Summary.md', 1764500000123], ['.case.json', 1764999999999]] },
  { area: 'SAP', state: 'Open', name: '99', meta: 2, files: [['Research/Notes.md', 1764400000000]] },
  { area: 'SAP', state: 'T2', name: '1100000', meta: 3, files: [['a.md', 1764600000000]] },
  { area: 'SAP', state: 'Closed', name: '1000001', files: [] },
  { area: 'CS', state: 'Solved', name: '42', meta: 4, files: [['assets/x.log', 1764600000000]] },
  { area: 'SAP', state: 'Open', name: '_archive', files: [['x.md', 1765000000000]] },
  { area: 'SAP', state: 'Gone', name: '1', files: [] },
];
/** An invented Activity Stream as `:Case anonymize` files it, and its mapping (both invented). */
const DIV = '-'.repeat(40);
const STREAM = [
  '# 100001 - `An invented problem` - 01_ActivityStream',
  '',
  DIV,
  '',
  '[Person 1]',
  'Comment',
  '2026-11-25 09:15:00',
  '',
  'Hello [Person 2], the host [Host] answers.',
  '',
  DIV,
  '',
  'Customer added a memo',
  'at: 2026-11-24 21:27:42 GMT',
  'from: [Person 2]',
  '',
  'Mail to [E-Mail], Grüße',
].join('\r\n');
const MAPPING = [
  'Zuordnung der Platzhalter · Klartext: nie kopieren, senden oder weitergeben',
  'Personen (2)',
  '  [Person 1]  Erika Musterfrau · Erika',
  '  [Person 2]  Max Beispiel',
  'Firmen (0)',
  '  (keine)',
  'E-Mail-Adressen (2)',
  '  erika@beispiel.example',
  '  max@beispiel.example',
  'Ersetzte Werte (1)',
  '  [Host]  srv01.beispiel.example  (×2)',
].join('\n');

/** Texts of two invented cases for the door `refs`: a docs page in two versions, Links.md with a purpose, code, assets. */
const REFS = (() => {
  const texts = [
    ['Links.md', 'CS/1', ['# Links', '', '## Docs', '', '- [Settings](https://docs.tricentis.com/tosca-2026.1/en-us/content/settings.htm) — what the setting does', ''].join('\n')],
    [
      'Replies/01_Reply.md',
      'CS/1',
      ['Hello,', '', 'see https://support-hub.tricentis.com/kb?id=kb_article_view&sysparm_article=KB0000042', '', '```', 'https://example.test/in-code', '```', 'and `https://example.test/in-code-span`, not http://localhost:8080/x', ''].join('\n'),
    ],
    ['Summary.md', 'CS/2', ['# Summary', '', 'Read [the page](https://docs.tricentis.com/tosca-2025.2/en-us/content/settings.htm#top).', ''].join('\r\n')],
    ['assets/agent.log', 'CS/2', 'GET https://example.test/from-assets 200\n'],
    ['Research/notes.md', 'CS/2', 'Nothing linked here.\n'],
  ];
  return {
    params: { files: texts.map(([path, kase], i) => ({ path, case: kase, blob: i + 1 })) },
    blobs: texts.map(([, , text]) => text),
  };
})();

/** A picture's bytes: not valid PNG, but bytes the test can find again after the page's cut and unpack. */
const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...Array.from({ length: 300 }, (_, i) => i % 7)]);
const DOCX = docx(PICTURE);

/** An invented worklog of one day (CET): two sittings of one case, another case, a pause, time away, time by hand. */
const TIME_LOG = [
  '{"v":1,"kind":"span","t":"2026-12-02T09:00:00+01:00","to":"2026-12-02T10:00:00+01:00","case":"SAP/11"}',
  '{"v":1,"kind":"span","t":"2026-12-02T10:20:00+01:00","to":"2026-12-02T10:40:00+01:00","case":"SAP/11"}',
  '{"v":1,"kind":"break","t":"2026-12-02T12:00:00+01:00","to":"2026-12-02T12:30:00+01:00"}',
  '{"v":1,"kind":"span","t":"2026-12-02T13:00:00+01:00","to":"2026-12-02T14:00:00+01:00","case":"CS/12"}',
  '{"v":1,"kind":"manual","t":"2026-12-02T15:30:00+01:00","minutes":30,"case":"SAP/11","note":"call with the customer"}',
  '{"v":1,"kind":"away","t":"2026-12-02T16:00:00+01:00","to":"2026-12-02T16:20:00+01:00"}',
].join('\n');
/** The requests of op `sla` of casedesk.nvim's tests (invented cases), at the pin. */
const SLA = slaRequests();
/** An invented sla-dashboard.json of Neovim: P3 changed, a broken P9 and P4, a threshold, a view with a stray value. */
const SLA_FILE = JSON.stringify({
  sla: { 3: { first_response: 7200, cadence: [86400, 604800], fix: 1209600 }, 9: { fix: 60 }, 4: { fix: 'soon' } },
  warn_at: 0.4,
  view: { priorities: ['1', '3', '7'], hide_waiting: true, sort: 'company', expanded: true },
});
/**
 * Invented cases for door `sla_report` in UTC, the way sla.html reads them from every state's folder: r1 replied in
 * time, r2 200 s late (P1, 2 business hours), r3 of 2025 without a reply, r4 a sidecar that is no JSON.
 */
const REPORT = (() => {
  const T0 = Date.UTC(2026, 0, 5, 8) / 1000;
  const iso = (s) => new Date(s * 1000).toISOString().replace(/\.000Z$/, 'Z');
  const stream = (s) => ['Activity', '', '1 total activities.', '', 'Field changes', iso(s).slice(0, 19).replace('T', ' '), 'Assigned to', 'Jane Agent was Empty', ''].join('\n');
  const cases = [
    { id: 'r1', sidecar: { year: '2026', priority: '1 - Very High', last_reply_sent: iso(T0 + 1800) }, stream_text: stream(T0) },
    { id: 'r2', sidecar: { year: '2026', priority: '1 - Very High', last_reply_sent: iso(T0 + 7200 + 200) }, stream_text: stream(T0) },
    { id: 'r3', sidecar: { year: 2025, priority: '2 - High' }, stream_text: stream(T0 - 20 * 86400) },
    { id: 'r4', sidecar: '{ not json', stream_text: stream(T0) },
  ];
  return slaDoor({ now: T0 + 30 * 86400, zone: [{ at: 0, offset: 0 }], cases });
})();
const TIME_PARAMS = { since: '2026-12-02', until: '2026-12-03', offset: 60, offsets: { '2026-12-02': 60, '2026-12-03': 60 }, worklogs: [1] };
const XLSX = xlsx();
const PPTX = pptx();

const FOUND_BLOBS = [
  JSON.stringify({ case: '1268054', title: 'Anmeldung schlägt fehl', company: 'ACME' }),
  '{ broken',
  new Uint8Array([0xff, 0xfe, ...Buffer.from(JSON.stringify({ title: 'Über UTF-16', company: 1234567890123456 }), 'utf16le')]),
  JSON.stringify({ title: 'Ein CS-Fall' }),
];

/** Cases of a search (invented), the page's index as their id: open P1, open P4 in UTF-16, closed, open without sidecar. */
const SEARCH_NOW = Date.UTC(2026, 11, 6, 12);
const SEARCH_DAY = 86_400_000;
const utf16 = (s) => new Uint8Array([0xff, 0xfe, ...Buffer.from(s, 'utf16le')]);
const SEARCH = {
  cases: [
    { id: 0, state: 'Open', open: true, meta: 1, touched: SEARCH_NOW - 2 * SEARCH_DAY },
    { id: 1, state: 'Open', open: true, meta: 2, touched: SEARCH_NOW - 9 * SEARCH_DAY },
    { id: 2, state: 'Closed', open: false, meta: 3, touched: SEARCH_NOW - 99 * SEARCH_DAY },
    { id: 3, state: 'Open', open: true, meta: null },
  ],
  blobs: [
    JSON.stringify({ company: 'Acme Corp', priority: '1 - Very High', tags: ['Licensing'] }),
    utf16(JSON.stringify({ company: 4711, name: 'Ann', priority: 'P4' })),
    JSON.stringify({ company: 'acme', tosca_version: '16.0' }),
  ],
};
const SEARCH_FILES = {
  files: [
    { id: 0, path: 'Summary.md', text: 1 },
    { id: 1, path: 'Research/01_Notes.md', text: 2 },
  ],
  blobs: ['# Summary\r\n  a needle here  \r\nnothing', utf16('Nadel: needle in UTF-16\n')],
};

let b;
let fx;
let engine;

before(async () => {
  b = await bundle();
  fx = fixtures();
  engine = await WebEngine.create({ factory: new LuaFactory(), bundle: b });
});

after(() => engine?.close());

const call = (method, params, blobs) => {
  const r = engine.call(method, params === undefined ? null : JSON.stringify({ params }), blobs);
  return { code: r.code, doc: JSON.parse(r.text) };
};
const ok = (method, params, blobs) => {
  const { code, doc } = call(method, params, blobs);
  assert.equal(code, null, JSON.stringify(doc));
  return doc;
};
const list = (x) => (Array.isArray(x) ? x : []);

describe('the door in wasmoon', () => {
  test('hello names Lua 5.4 and the version of casedesk.web.api', () => {
    const doc = ok('hello');
    assert.equal(doc.kind, 'casedesk-web.hello');
    assert.equal(doc.lua, 'Lua 5.4');
    assert.equal(doc.api, 2);
  });

  test('logfiles: the extensions and the tier words of the pure core', () => {
    const doc = ok('logfiles');
    assert.equal(doc.kind, 'casedesk-web.logfiles');
    assert.deepEqual(doc.extensions, ['csv', 'json', 'jsonl', 'log', 'ndjson', 'out', 'txt', 'xml']);
    assert.equal(doc.tiers.length, 2);
    assert.ok(doc.tiers[0].includes('error') && doc.tiers[1].includes('warn'));
  });

  test("a file's bytes as casedesk.nvim reads a log: UTF-8, UTF-16, Windows-1252, NUL refused", () => {
    const text = (bytes) => ok('reading_copy', { name: 'x.log', blob: 1 }, [bytes]).entries.map((e) => e.text);
    const enc = (s) => new TextEncoder().encode(s);
    assert.deepEqual(text(enc('Grüße')), ['Grüße'], 'UTF-8');
    assert.deepEqual(text(new Uint8Array([0xef, 0xbb, 0xbf, ...enc('ä')])), ['ä'], 'UTF-8 with BOM');
    assert.deepEqual(text(new Uint8Array([0xff, 0xfe, ...Buffer.from('ab\r\nc', 'utf16le')])), ['ab', 'c'], 'UTF-16 LE by BOM');
    assert.deepEqual(text(new Uint8Array(Buffer.from('2026-11-17 line one\n', 'utf16le'))), ['2026-11-17 line one'], 'UTF-16 LE by its zero bytes');
    assert.deepEqual(text(new Uint8Array([0xfe, 0xff, ...Buffer.from('xy', 'utf16le').swap16()])), ['xy'], 'UTF-16 BE by BOM');
    assert.deepEqual(text(new Uint8Array([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x80])), ['Grüße€'], 'Windows-1252');
    // every byte reaches Lua as it is: a NUL in the middle, a byte over 0x7F (a JS string would be cut or re-encoded)
    const refused = call('reading_copy', { name: 'x.log', blob: 1 }, [new Uint8Array([0, 0, 0, 0x41, 0, 0, 0, 0x42])]);
    assert.equal(refused.code, 'bad_request');
    assert.match(refused.doc.message, /NUL/);
    // a catalog that is no text leaves the log readable: shown without a catalog, the reason named
    const binaryCatalog = ok('open', { logs: [{ name: 'x.log', blob: 1 }], catalog: { blob: 2 } }, [enc('one line'), new Uint8Array(64)]);
    assert.equal(binaryCatalog.entries, 1);
    assert.equal(binaryCatalog.catalog, null);
    assert.match(binaryCatalog.catalog_error, /NUL/);
    assert.equal(ok('open', { logs: [{ name: 'x.log', blob: 1 }] }, ['one line']).catalog_error, null);
  });

  test('case_layout: the areas and states of casedesk.nvim, relative to the work repo', () => {
    const doc = ok('case_layout');
    assert.equal(doc.kind, 'casedesk-web.case_layout');
    assert.equal(doc.meta, '.case.json');
    assert.equal(doc.recent, 25);
    assert.deepEqual(
      doc.areas.map((a) => [a.name, a.dir.join('/'), a.states.join(',')]),
      [
        ['SAP', 'Cases/SAP_Support/Cases', 'Open,Closed,Reassigned,Solved,Assigned,Unassigned,OtherAgent,T2'],
        ['CS', 'Cases/CS', 'Open,Closed,Solved'],
      ],
    );
  });

  test('cases: by state, newest number first, the ones touched last as :Cases recent, sidecars read as logs are', () => {
    const doc = ok('cases', { found: FOUND }, FOUND_BLOBS);
    assert.equal(doc.kind, 'casedesk-web.cases');
    assert.equal(doc.skipped, 2, '_archive is no case, Gone no state');
    const [sap, cs] = doc.areas;
    assert.equal(sap.count, 4);
    assert.deepEqual(sap.groups.map((g) => [g.state, g.cases.map((c) => c.short).join(',')]), [
      ['Open', '1268054,99'],
      ['Closed', '1000001'],
      ['T2', '1100000'],
    ]);
    const first = sap.groups[0].cases[0];
    assert.deepEqual([first.title, first.company, first.problem], ['Anmeldung schlägt fehl', 'ACME', null]);
    assert.equal(sap.groups[0].cases[1].problem, 'not JSON');
    assert.deepEqual([sap.groups[2].cases[0].title, sap.groups[2].cases[0].company], ['Über UTF-16', '1234567890123456']);
    assert.equal(cs.count, 1);
    // .case.json of 1268054 is the newest file, but a .json file does not count; 1000001 has no file
    assert.deepEqual(doc.recent.map((c) => `${c.area}/${c.short}`), ['SAP/1100000', 'CS/42', 'SAP/1268054', 'SAP/99']);
    assert.equal(doc.recent[2].touched, 1764500000123);
    assert.equal(ok('cases', { found: FOUND, n: 1 }, FOUND_BLOBS).recent.length, 1);
    // a sidecar that is no text shows nothing, the rest stays
    const binary = ok('cases', { found: [{ area: 'CS', state: 'Open', name: '7', meta: 1, files: [] }] }, [new Uint8Array(8)]);
    assert.equal(binary.areas[1].groups[0].cases[0].title, null);
    // a work repo of thousands of cases: every sidecar a file of its own beside the request
    const many = Array.from({ length: 3000 }, (_, i) => ({ area: 'SAP', state: 'Closed', name: String(1000000 + i), meta: i + 1, files: [['a.md', i]] }));
    const manyBlobs = many.map((_, i) => JSON.stringify({ title: `case ${i}` }));
    const big = ok('cases', { found: many }, manyBlobs);
    assert.equal(big.areas[0].count, 3000);
    assert.deepEqual(big.recent.map((c) => c.title), Array.from({ length: 25 }, (_, k) => `case ${2999 - k}`));
    assert.equal(call('cases', {}).code, 'bad_request');
    assert.equal(call('cases', { found: [], n: -1 }).code, 'bad_request');
    assert.equal(call('cases', { found: ['x'] }).code, 'bad_request');
    assert.equal(call('cases', { found: [{ area: 'CS', state: 'Open', name: '7', meta: 9 }] }).code, 'bad_request');
  });

  test('search: fields, values, stale, readable files and full text as :Cases does it, sidecars read as logs are', () => {
    const { cases, blobs } = SEARCH;
    const ids = (params) => ok('search', { op: 'fields', cases, ...params }, blobs).ids;
    assert.deepEqual(ids({ kv: { company: 'acme' } }), [0, 2]);
    assert.deepEqual(ids({ kv: { company: 'acme' }, exact: true }), [2]);
    assert.deepEqual(ids({ kv: { company: '4711' } }), [1], 'a number as its digits, from a sidecar in UTF-16');
    assert.deepEqual(ids({ kv: { contact: 'ann', account: '' } }), [1], 'the aliases of ServiceNow');
    assert.deepEqual(ids({ kv: { tag: 'licensing' } }), [0]);
    assert.deepEqual(ids({ kv: { state: 'closed' } }), [2]);
    assert.deepEqual(ids({ kv: { company: '^A' }, re: true }), [0]);
    assert.deepEqual(list(ids({ kv: {} })), [], 'no criterion finds nothing');
    assert.deepEqual(
      ok('search', { op: 'values', cases, field: 'account' }, blobs).values,
      [
        { value: '4711', count: 1 },
        { value: 'acme', count: 1 },
        { value: 'Acme Corp', count: 1 },
      ],
    );
    const stale = (params) => ok('search', { op: 'stale', cases, now: SEARCH_NOW, ...params }, blobs).rows;
    assert.deepEqual(
      stale({}).map((r) => [r.id, r.days_idle, r.threshold_days]),
      [[0, 2, 1]],
      'a P1 two days quiet is stale, a P4 nine days not yet, a closed case never',
    );
    assert.deepEqual(stale({ days: 1 }).map((r) => r.id), [1, 0], 'one cutoff for all, oldest first');
    const readable = (assets) => ok('search', { op: 'readable', paths: ['Summary.md', 'Replies/01.TXT', 'assets/agent.log', 'assets/a.md', 'shot.png'], assets }).paths;
    assert.deepEqual(readable(false), ['Summary.md', 'Replies/01.TXT']);
    assert.deepEqual(readable(true), ['Summary.md', 'Replies/01.TXT', 'assets/agent.log', 'assets/a.md']);
    // the files of a case by their name, the rule of the full text on the last part of the path
    const names = (pattern, how = {}) => ok('search', { op: 'names', pattern, paths: ['assets/Agent.log', 'assets/run/agent.LOG', 'agent/x.png', 'Summary.md'], ...how }).paths;
    assert.deepEqual(names('agent'), ['assets/Agent.log', 'assets/run/agent.LOG']);
    assert.deepEqual(names('agent.log', { exact: true }), ['assets/Agent.log', 'assets/run/agent.LOG']);
    assert.deepEqual(list(names('^a%a+%.log$', { re: true })), []);
    assert.deepEqual(names('%.LOG$', { re: true }), ['assets/run/agent.LOG']);
    assert.equal(call('search', { op: 'names', paths: [] }).code, 'bad_request');
    const grep = ok('search', { op: 'grep', pattern: 'NEEDLE', files: SEARCH_FILES.files }, SEARCH_FILES.blobs);
    assert.deepEqual(grep.hits, [
      { id: 0, path: 'Summary.md', line: 2, text: 'a needle here' },
      { id: 1, path: 'Research/01_Notes.md', line: 1, text: 'Nadel: needle in UTF-16' },
    ]);
    assert.equal(grep.total, 2);
    assert.equal(grep.files, 2);
    assert.equal(ok('search', { op: 'grep', pattern: '', files: SEARCH_FILES.files }, SEARCH_FILES.blobs).total, 0);
    // a file that is no text finds nothing, the others are still searched
    const binary = ok('search', { op: 'grep', pattern: 'x', files: [{ id: 0, path: 'a.md', text: 1 }, { id: 0, path: 'b.md', text: 2 }] }, [new Uint8Array(8), 'x']);
    assert.deepEqual(binary.hits.map((h) => h.path), ['b.md']);
    for (const bad of [{}, { op: 'nope' }, { op: 'fields', cases }, { op: 'fields', cases, kv: ['x'] }, { op: 'fields', kv: {} }, { op: 'stale', cases }, { op: 'stale', cases, now: 1, days: -1 }, { op: 'values', cases }, { op: 'readable' }, { op: 'grep' }, { op: 'grep', files: [{ id: 0 }] }]) {
      assert.equal(call('search', bad, blobs).code, 'bad_request', JSON.stringify(bad));
    }
  });

  test('knowledge: the areas, never Notes/Credentials, a wording copied with the contact of the case', () => {
    assert.deepEqual(
      ok('knowledge', { op: 'layout' }).areas.map((a) => a.dir),
      ['Workflow', 'Terminologie', 'MyDomains', 'Notes'],
    );
    const paths = ['Workflow/Templates', 'Notes/Team', 'Notes/Credentials', 'notes/CREDENTIALS.md', 'Notes/Credentials.tar.gz', 'Notes/../Notes/Credentials/x.md', 'Cases/SAP_Support', 'MyDomains/Tosca/guide.pdf'];
    assert.deepEqual(ok('knowledge', { op: 'shown', paths }).paths, ['Workflow/Templates', 'Notes/Team', 'MyDomains/Tosca/guide.pdf']);
    assert.deepEqual(ok('knowledge', { op: 'readable', paths: ['Workflow/a.md', 'Notes/b.TXT', 'MyDomains/c.pdf', 'Notes/Credentials/d.md'] }).paths, ['Workflow/a.md', 'Notes/b.TXT']);
    assert.deepEqual(ok('knowledge', { op: 'names', pattern: 'cred', paths: ['Notes/Credentials.md', 'Notes/Team/cred-howto.md'] }).paths, ['Notes/Team/cred-howto.md']);
    // the full text drops what it may not read, whatever the page sent
    const grep = ok(
      'knowledge',
      {
        op: 'grep',
        pattern: 'needle',
        files: [
          { id: 'a', path: 'Notes/Team/list.md', text: 1 },
          { id: 'b', path: 'Notes/Credentials/vpn.md', text: 2 },
        ],
      },
      ['a needle', 'needle secret'],
    );
    assert.deepEqual(grep.hits, [{ id: 'a', path: 'Notes/Team/list.md', line: 1, text: 'a needle' }]);
    // a copy: cleaned as :Case clipboard cleans, the placeholder filled from the sidecar (here in UTF-16) or left
    const wording = '\uFEFFHello <<customer>>,\r\n\r\nbye  \r\n';
    const filled = ok('knowledge', { op: 'copy', path: 'Workflow/Templates/Close.md', text: 1, meta: 2 }, [wording, utf16(JSON.stringify({ name: 'Ann Example' }))]);
    assert.deepEqual([filled.text, filled.left, filled.filled], ['Hello Ann Example,\n\nbye', false, true]);
    const left = ok('knowledge', { op: 'copy', path: 'Workflow/Templates/Close.md', text: 1, meta: 2 }, [wording, '{"name":""}']);
    assert.deepEqual([left.text, left.left, left.filled], ['Hello <<customer>>,\n\nbye', true, false]);
    const plain = ok('knowledge', { op: 'copy', path: 'Terminologie/TBox.md', text: 1 }, ['# TBox\r\n']);
    assert.deepEqual([plain.text, plain.left, plain.filled], ['# TBox', false, false]);
    for (const bad of [{}, { op: 'nope' }, { op: 'shown' }, { op: 'names', paths: [] }, { op: 'grep' }, { op: 'copy', path: 'Notes/Credentials/vpn.md', text: 1 }, { op: 'copy', path: 'MyDomains/a.pdf', text: 1 }]) {
      assert.equal(call('knowledge', bad, ['x']).code, 'bad_request', JSON.stringify(bad));
    }
  });

  test('clip: rich text, links written out, as it is -- the rules of :Markdown copy of markdown.nvim', () => {
    const md = [
      'See [the docs](https://example.com/a.htm#X) and [x](https://b.org).',
      'Same: [https://c.org](https://c.org), empty: [](https://d.org), auto: <https://e.org>.',
      'Image: ![shot](./img/a.png), path: [notes](./notes.md), angled: [<https://h.org>](https://h.org)',
      '```',
      '[kept](https://f.org) <https://g.org>',
      '```',
      '~~~',
      '![kept too](a.png)',
      '~~~',
      'after [y](<https://i.org>) and [no target]() stays',
    ].join('\n');
    const plain = ok('clip', { format: 'plain', text: 1 }, [md]);
    assert.equal(plain.kind, 'casedesk-web.clip');
    assert.equal(plain.html, null);
    assert.equal(
      plain.text,
      [
        'See the docs (https://example.com/a.htm#X) and x (https://b.org).',
        'Same: https://c.org, empty: https://d.org, auto: https://e.org.',
        'Image: shot (./img/a.png), path: notes (./notes.md), angled: https://h.org',
        '```',
        '[kept](https://f.org) <https://g.org>',
        '```',
        '~~~',
        '![kept too](a.png)',
        '~~~',
        'after y (https://i.org) and [no target]() stays',
      ].join('\n'),
    );
    // a bracket before a link is no part of it, a target keeps its parentheses and loses its title, code stays
    assert.equal(
      ok('clip', { format: 'plain', text: 1 }, [
        'See [Ticket 123] and [docs](https://x.org/a), [Foo](https://w.org/wiki/Foo_(bar)), [t](https://y.org "Title") `[c](https://z.org)`',
      ]).text,
      'See [Ticket 123] and docs (https://x.org/a), Foo (https://w.org/wiki/Foo_(bar)), t (https://y.org) `[c](https://z.org)`',
    );
    // CRLF of a file written on Windows: the lines come out joined with LF
    assert.equal(ok('clip', { format: 'plain', text: 1 }, ['[a](https://a.org)\r\nb']).text, 'a (https://a.org)\nb');

    const raw = ok('clip', { format: 'raw', text: 1 }, ['[a](https://a.org)\r\n']);
    assert.deepEqual([raw.text, raw.html], ['[a](https://a.org)\r\n', null]);

    const rich = ok('clip', { format: 'html', text: 1 }, ['# T\n\nSee [the docs](https://example.com).\n\n- one']);
    assert.equal(rich.text, '# T\n\nSee [the docs](https://example.com).\n\n- one', 'the Markdown as the plain text beside');
    assert.match(rich.html, /<h1>T<\/h1>/);
    assert.match(rich.html, /<a href="https:\/\/example\.com">the docs<\/a>/);
    assert.match(rich.html, /<li>one<\/li>/);

    for (const bad of [{}, { format: 'rtf', text: 1 }, { format: 'raw' }]) {
      assert.equal(call('clip', bad, ['x']).code, 'bad_request', JSON.stringify(bad));
    }
  });

  test('overview: the card as :Case info, the versions as :Case versions, the sessions as :Case timeline', () => {
    const files = ok('overview', { op: 'files', files: OVERVIEW.files });
    assert.equal(files.supportinfo, 'assets/ToscaSupportInfo (2).txt');
    // two sittings and a bulk stamp: 09:00-09:40, then 13:00 with three files on one second
    assert.deepEqual(
      files.sessions.map((s) => [s.start, s.finish, s.files, s.artifact]),
      [
        [OVERVIEW.t0, OVERVIEW.t0 + 2400, 3, false],
        [OVERVIEW.t0 + 14400, OVERVIEW.t0 + 14400, 3, true],
      ],
    );
    assert.equal(files.gap_minutes, 120);
    assert.equal(ok('overview', { op: 'files', files: [{ path: 'a.md', mtime: 1 }] }).supportinfo, null);

    const card = ok('overview', OVERVIEW.card, OVERVIEW.blobs);
    const row = (key) => card.rows.find((r) => r.key === key)?.value;
    assert.equal(row('case'), '123456 (SAP0000 123456 2026)');
    assert.equal(row('state'), 'Open');
    assert.equal(row('title'), 'Login fails');
    assert.equal(row('name'), 'Ann Example');
    assert.equal(row('notes'), '—');
    // the w3.org namespace is extractor junk, not a link
    assert.equal(row('links'), '2');
    assert.equal(row('cause'), 'config');
    assert.equal(card.rows.some((r) => r.key === 'outcome'), false);
    assert.match(card.snow, /^https:\/\/support-hub\.tricentis\.com\//);
    assert.match(card.resolve, /^https:\/\/resolve\.sap\.com\//);
    assert.equal(card.problem, null);
    assert.equal(card.state.file, 'State.md');
    assert.deepEqual(
      card.state.parts.map((p) => [p.heading, p.line, p.lines, p.more]),
      [
        ['Problem in einem Satz', 3, ['Login fails after the update.'], 0],
        ['Stand der Bearbeitung', 6, ['one', 'two', 'three', 'four'], 1],
      ],
    );
    assert.deepEqual(card.state.open, [{ what: 'Agent log', requested: '2026-12-01' }]);
    assert.deepEqual(
      card.task.parts.map((p) => [p.heading, p.lines]),
      [
        ['Ziel', ['Login works again.']],
        ['Ausdrücklich nicht gewollt', ['No reinstall.']],
      ],
    );
    assert.deepEqual(
      [card.versions.testsuite, card.versions.tbox_build, card.versions.api_core],
      ['25.1.7', '34.8.0.280 (280)', '34.8.0.280 (280)'],
    );
    assert.deepEqual(card.versions.watched, [{ name: 'WebDriver.dll', version: '4.1.0' }]);
    assert.deepEqual(card.versions.unusual, [{ name: 'Example_Custom_Controls.dll', version: null }]);

    // no files of the case: an empty card, no parts, no versions
    const bare = ok('overview', { op: 'card', short: '7', area: 'CS' });
    assert.equal(bare.rows.find((r) => r.key === 'case').value, '7');
    assert.deepEqual([bare.state, bare.task, bare.versions, bare.snow, bare.resolve, bare.problem], [null, null, null, null, null, null]);
    assert.equal(ok('overview', { op: 'card', short: '7', meta: 1 }, ['[1]']).problem, 'the sidecar is no JSON object');
    for (const bad of [{}, { op: 'nope' }, { op: 'files' }, { op: 'card' }, { op: 'card', short: '' }]) {
      assert.equal(call('overview', bad).code, 'bad_request', JSON.stringify(bad));
    }
  });

  test('fingerprints: of an entry and of the log, of the files of a case, and the other cases as :Case fingerprint finds them', () => {
    ok('open', { logs: [{ name: 'x.log', blob: 1 }] }, [FP.log]);
    assert.deepEqual(ok('fingerprints', { op: 'entry', from: 2, to: 3 }).prints, ['RdpConnectionException', '0x80070524']);
    assert.deepEqual(ok('fingerprints', { op: 'log' }).prints, ['RdpConnectionException', '0x80070524', 'TRICENTIS_ERROR_CALL_X']);
    assert.deepEqual(ok('fingerprints', { op: 'text', text: 'no SettingsError here' }).prints, ['SettingsError']);
    // only Summary.md, Notes.md and Research/*.md count; where each occurs and how often
    const c = ok('fingerprints', FP.case, FP.caseBlobs);
    assert.deepEqual(c.prints, ['RdpConnectionException', '0x80070524']);
    assert.deepEqual(c.where, [
      { fingerprint: 'RdpConnectionException', places: [{ path: 'Summary.md', count: 2 }, { path: 'Research/01_ActivityStream.md', count: 1 }] },
      { fingerprint: '0x80070524', places: [{ path: 'Research/01_ActivityStream.md', count: 1 }] },
    ]);
    const r = ok('fingerprints', FP.lookup);
    assert.deepEqual(r.matches, [{ fingerprint: 'RareException', cases: ['SAP/2', 'SAP/3'] }]);
    assert.deepEqual(r.common, [{ fingerprint: 'CommonException', cases: 12 }]);
    assert.deepEqual([r.cases, r.ceiling], [12, 5]);
    // nothing found: lists, not objects
    const none = ok('fingerprints', { op: 'lookup', cases: [], prints: [] });
    assert.deepEqual([none.matches, none.common], [[], []]);
    for (const bad of [{}, { op: 'nope' }, { op: 'text' }, { op: 'case' }, { op: 'case', files: [{ path: 1 }] }, { op: 'lookup', cases: [] }, { op: 'entry' }]) {
      assert.equal(call('fingerprints', bad).code, 'bad_request', JSON.stringify(bad));
    }
  });

  test('similar: a case from its files, the cases most like one as :Case similar, the solutions as :Cases solutions', () => {
    // the title from the sidecar, once in the text and boosted; the synonyms folded; a log does not count
    const c = ok('similar', SIM.case, SIM.caseBlobs);
    assert.equal(c.title, 'Unmapped Control');
    assert.deepEqual(c.tf, { unmapped: 4, control: 4, seit: 1, update: 1, distributed: 1, execution: 1, agent: 1 });
    // the canonical solution file wins over a draft beside it
    assert.deepEqual(c.solution, {
      path: 'Solution/Solution.md',
      canonical: true,
      status: 'Gelöst',
      keywords: ['Unmapped Control', 'Fiori'],
      text: 'Status\nGelöst\n\nLösung\nXScan neu installiert\n\nSchlagworte\nUnmapped Control, Fiori',
      unconfirmed: false,
    });
    assert.equal(ok('similar', { op: 'case', files: [{ path: 'Summary.md', text: 1 }] }, ['x']).solution, null);
    // a tie goes by id; the score as whole per mille, the reasons the first five shared terms
    const r = ok('similar', SIM.rank);
    assert.deepEqual(r.hits, [
      { id: 'a', permille: 1000, terms: ['alpha', 'bravo', 'charlie', 'delta', 'echo'] },
      { id: 'b', permille: 1000, terms: ['alpha', 'bravo', 'charlie', 'delta', 'echo'] },
    ]);
    assert.equal(r.error, null);
    const thin = ok('similar', { ...SIM.rank, id: 'z' });
    assert.deepEqual([thin.hits, thin.error, thin.terms, thin.min_terms], [[], 'thin', 1, 8]);
    assert.equal(ok('similar', { ...SIM.rank, id: 'nope' }).error, 'unknown');
    // the solutions: the keywords count, an unconfirmed one is marked, a synonym of the query finds its variant
    const s = ok('similar', SIM.solutions('unmapped control'));
    // both terms weigh the same: a tie goes by the term
    assert.deepEqual(s.hits, [{ id: 'S/1', terms: ['control', 'unmapped'], matched: 2, wanted: 2, phrase: false, unconfirmed: false }]);
    assert.deepEqual(ok('similar', SIM.solutions('GPO')).hits.map((x) => [x.id, x.unconfirmed]), [['S/2', true]]);
    const dex = ok('similar', SIM.solutions('DEX agent')).hits;
    assert.deepEqual([dex[0].id, dex[0].matched, dex[0].wanted], ['S/3', 3, 3]);
    assert.deepEqual(ok('similar', SIM.solutions('')).hits.map((x) => x.id), ['S/1', 'S/2', 'S/3']);
    assert.equal(ok('similar', { op: 'solutions', cases: [], query: 'x' }).error, 'none');
    for (const bad of [{}, { op: 'nope' }, { op: 'case' }, { op: 'case', files: [{ path: 1 }] }, { op: 'rank', cases: [] }, { op: 'solutions' }]) {
      assert.equal(call('similar', bad).code, 'bad_request', JSON.stringify(bad));
    }
  });

  test('goal: the cases of each day, the time worked, the month against a band; a case carries its created', () => {
    const created = ok('cases', { found: [{ area: 'CS', state: 'Open', name: '7', meta: 1, files: [] }] }, [JSON.stringify({ created: '2026-12-01T09:00:00+01:00' })]);
    assert.equal(created.areas[1].groups[0].cases[0].created, '2026-12-01T09:00:00+01:00');
    // invented cases and an invented worklog of two files, one of them with a torn line
    const log1 = '{"v":1,"kind":"span","t":"2026-12-02T09:00:00+01:00","to":"2026-12-02T10:30:00+01:00","case":"SAP/11"}\n';
    const log2 = '{ torn\n{"v":1,"kind":"state","t":"2026-12-03T12:00:00+01:00","case":"CS/12","from_state":"Open","to_state":"Closed"}\n';
    const offsets = { '2026-12-01': 60, '2026-12-02': 60, '2026-12-03': 60 };
    const doc = ok(
      'goal',
      {
        since: '2026-12-01',
        until: '2026-12-03',
        today: '2026-12-03',
        offset: 60,
        offsets,
        cases: [
          { area: 'SAP', short: '11', state: 'Open', created: '2026-12-01T08:00:00+01:00' },
          { area: 'CS', short: '12', state: 'Closed', created: '2026-12-02' },
        ],
        worklogs: [1, 2],
        target: [25, 30],
        holidays: 'AT',
      },
      [log1, log2],
    );
    assert.equal(doc.kind, 'casedesk-web.goal');
    const day = (d) => doc.days.find((x) => x.date === d);
    assert.deepEqual(day('2026-12-01').assigned.map((c) => c.case), ['SAP/11']);
    assert.deepEqual(day('2026-12-02').worked.map((c) => c.case), ['SAP/11']);
    assert.equal(day('2026-12-02').minutes, 90);
    assert.deepEqual(day('2026-12-03').closed.map((c) => c.case), ['CS/12']);
    // the worklog begins on the 2nd: the 1st is unknown to it, never a zero
    assert.equal(doc.worklog_since, '2026-12-02');
    assert.equal(day('2026-12-01').known, false);
    assert.equal(doc.months[0].counts.assigned, 2);
    assert.equal(doc.months[0].counts.closed, false);
    assert.deepEqual([doc.months[0].pace.assigned.target, doc.months[0].pace.assigned.high], [25, 30]);
    assert.deepEqual(doc.band, { low: 25, high: 30 });
    assert.equal(call('goal', {}).code, 'bad_request');
    assert.equal(call('goal', { cases: [], since: '1.12.', until: '2026-12-01', target: 30 }).code, 'bad_request');
    assert.equal(call('goal', { cases: [], since: '2026-12-01', until: '2026-12-01', target: 0 }).code, 'bad_request');
    assert.equal(call('goal', { cases: [], since: '2026-12-01', until: '2026-12-01', target: 30, worklogs: [4] }).code, 'bad_request');
  });

  test('catalog proposals: the fingerprints of two or more cases the catalog does not name, the too common left out', () => {
    const cases = [];
    for (let i = 1; i <= 12; i++) cases.push({ id: `SAP/${i}`, prints: ['CommonException', ...(i <= 2 ? ['RareException', 'KnownError'] : []), ...(i === 1 ? ['OnceError'] : [])] });
    const catalog = ['[known]', 'literal = "KnownError"', 'title = "known already"', 'severity = "error"', ''].join('\n');
    const r = ok('plugin', { name: 'casedesk_catalogseed', code: 1, catalog: 2, cases }, [readFileSync(join(root, 'src', 'catalogseed.lua'), 'utf8'), catalog]);
    assert.deepEqual(r.items, [{ literal: 'RareException', links: ['case:SAP/1', 'case:SAP/2'], cases: 2 }]);
  });

  test('time_manual: the lines of a hand-written month as manual entries, what is not read with its line', () => {
    const file = [
      '# Zeitaufzeichnung Juli 2026',
      '',
      '## KW 28',
      'Mo, 13.07.:',
      '08:30',
      '  - Case123456:        2h 30m',
      '  - Call mit dem Team:  0h 45m',
      '  -',
      '13:00 - 14:15 Meeting',
      '17:00',
      'etwas ohne Zeit',
      'Di, 14.07.:',
      '  - Case123456: 45m',
      'Mi, 32.07.:',
      '  - Case123456: 1h',
    ].join('\r\n');
    const r = ok('plugin', { name: 'casedesk_worklines', code: 1, file: 2, year: 1999, areas: { 123456: 'SAP' } }, [readFileSync(join(root, 'src', 'worklines.lua'), 'utf8'), file]);
    assert.deepEqual(
      r.entries.map((e) => [e.date, e.start, e.end, e.title, e.certainty]),
      [
        ['2026-07-13', '08:30', '11:00', 'Case123456', 'manual'],
        ['2026-07-13', '11:00', '11:45', 'Call mit dem Team', 'manual'],
        ['2026-07-13', '13:00', '14:15', 'Meeting', 'manual'],
        ['2026-07-14', '09:00', '09:45', 'Case123456', 'manual'],
      ],
    );
    assert.deepEqual(r.cases, ['SAP/123456', null, null, 'SAP/123456']);
    assert.deepEqual(r.entries[0].tags, ['sap-123456']);
    assert.deepEqual(r.days, ['2026-07-13', '2026-07-14']);
    assert.deepEqual(r.problems.map((p) => p.line), [11, 14, 15]);
    assert.equal(new Set(r.entries.map((e) => e.key)).size, 4);
  });

  test('time_minutes: the sums of the entries as shown, each minute once, a day of work at 24 hours', () => {
    const e = (date, start, end, type = 'work') => ({ date, start, end, type });
    const r = ok('time_minutes', { entries: [
      e('2026-12-01', '09:00', '11:00'), e('2026-12-01', '08:00', '10:00'), e('2026-12-01', '09:00', '12:00', 'away'),
      { date: '2026-12-02', type: 'work', all_day: true }, e('2026-12-02', '09:00', '10:00'),
    ] });
    assert.deepEqual(r.days, { '2026-12-01': 180, '2026-12-02': 1440 });
    assert.deepEqual(r.total, { work: 1620, away: 180 });
  });

  test('time_blocks: a day of the worklog as calendar entries, merged or exact, away and pauses on request', () => {
    const merged = ok('time_blocks', TIME_PARAMS, [TIME_LOG]);
    assert.equal(merged.kind, 'casedesk-web.time_blocks');
    assert.equal(merged.doc.schema, 'time-blocks/1');
    assert.deepEqual(merged.doc.days, ['2026-12-02', '2026-12-03']);
    // two sittings of SAP/11 with a gap of 20 minutes are one block, its ends rounded to 15 minutes; CS/12 its own
    const rows = merged.doc.entries.map((e) => [e.date, e.start, e.end, e.type, e.title, e.tags.join(','), e.certainty]);
    assert.deepEqual(rows, [
      ['2026-12-02', '09:00', '10:45', 'work', 'SAP 11', 'sap-11', 'likely'],
      ['2026-12-02', '13:00', '14:00', 'work', 'CS 12', 'cs-12', 'measured'],
      ['2026-12-02', '15:00', '15:30', 'work', 'SAP 11', 'sap-11', 'manual'],
    ]);
    assert.deepEqual(merged.cases, ['SAP/11', 'CS/12', 'SAP/11'], 'the case of each entry, for the click');
    assert.equal(merged.minutes.work, 195);
    assert.equal(merged.worklog_since, '2026-12-02');
    assert.equal(merged.doc.entries.some((e) => e.note), false, 'notes only when asked for');

    const exact = ok('time_blocks', { ...TIME_PARAMS, mode: 'exact', away: true, breaks: true, notes: true }, [TIME_LOG]);
    const types = exact.doc.entries.map((e) => `${e.type} ${e.start}-${e.end}`);
    assert.deepEqual(types, ['work 09:00-10:00', 'work 10:20-10:40', 'break 12:00-12:30', 'work 13:00-14:00', 'work 15:00-15:30', 'away 16:00-16:20']);
    assert.equal(exact.doc.entries.find((e) => e.certainty === 'manual').note, 'call with the customer');
    assert.equal(exact.cases[2], null, 'a pause belongs to no case');

    const none = ok('time_blocks', { ...TIME_PARAMS, worklogs: [] }, []);
    assert.deepEqual([none.doc.entries, none.worklog_since], [[], null]);
    assert.equal(call('time_blocks', { ...TIME_PARAMS, since: '2026-12-03', until: '2026-12-02' }).code, 'bad_request');
    assert.equal(call('time_blocks', { ...TIME_PARAMS, since: '2026-01-01', until: '2026-12-31' }).code, 'bad_request');
    assert.equal(call('time_blocks', { ...TIME_PARAMS, mode: 'loose' }).code, 'bad_request');
    assert.equal(call('time_blocks', { ...TIME_PARAMS, worklogs: [4] }).code, 'bad_request');
  });

  test('sla: the requests of casedesk.nvim through the door, each case a row or an error; the refusals', () => {
    assert.ok(SLA.length >= 3, 'the fixture of casedesk.nvim at the pin');
    for (const r of SLA) {
      const { params, blobs } = slaDoor(r.request);
      if (!r.mustBeOk) {
        assert.equal(call('sla', params, blobs).code, 'bad_request', r.name);
        continue;
      }
      const doc = ok('sla', params, blobs);
      assert.equal(doc.kind, 'casedesk-web.sla', r.name);
      assert.equal(doc.counts.total, r.request.cases.length, r.name);
      assert.equal(doc.rows.length + doc.hidden, r.request.cases.length, `${r.name}: every case shown, hidden or an error`);
      for (const row of doc.rows) {
        assert.ok(r.request.cases.some((c) => c.id === row.id), row.id);
        if (row.error) continue;
        for (const k of ['first', 'update', 'fix']) assert.match(row[k].glyph, /^[✓●▲✖·⏸]$/u, `${row.id} ${k}`);
        assert.ok(['us', 'customer', 'pending', 'development', 'none'].includes(row.ball.kind), row.id);
      }
    }
    // a sidecar that is no text is a row with its error, a stream that is none is left out
    const first = slaDoor(SLA[0].request);
    const broken = ok('sla', { ...first.params, cases: [{ id: 'x1', sidecar: 1, stream: 2 }] }, [new Uint8Array([0x41, 0, 0x42]), new Uint8Array([0])]);
    assert.equal(broken.rows[0].id, 'x1');
    assert.equal(typeof broken.rows[0].error, 'string');
    assert.equal(call('sla', {}).code, 'bad_request');
    assert.equal(call('sla', { ...first.params, cases: [{ sidecar: 1 }] }, ['{}']).code, 'bad_request');
    assert.equal(call('sla', { ...first.params, cases: [{ id: '1', sidecar: 9 }] }).code, 'bad_request');
  });

  test('sla_report: the counts of :Cases sla report per priority, anchor and month, the misses, the years; the refusals', () => {
    const { params, blobs } = REPORT;
    const all = ok('sla_report', params, blobs);
    assert.equal(all.kind, 'casedesk-web.sla-report');
    assert.deepEqual(all.years, ['2025', '2026']);
    assert.equal(all.cases, 3, 'the cases with a priority, of every year');
    assert.deepEqual(all.broken.map((b) => b.id), ['r4']);
    const y2026 = ok('sla_report', { ...params, year: '2026' }, blobs);
    // opened and assigned at the same moment: both anchors, one met and one missed each, the quote in whole per mille
    assert.deepEqual(
      y2026.groups.map((g) => [g.digit, g.label, g.met, g.missed, g.nodata, g.permille]),
      [
        ['1', 'ab Ticket-Eingang', 1, 1, 0, 500],
        ['1', 'ab Zuweisung', 1, 1, 0, 500],
      ],
    );
    assert.deepEqual([...new Set(y2026.months.map((m) => m.month))], ['2026-01']);
    assert.deepEqual(y2026.outliers.map((o) => `${o.id} ${o.label} ${o.delta}`), ['r2 ab Ticket-Eingang 200', 'r2 ab Zuweisung 200']);
    const y2025 = ok('sla_report', { ...params, year: '2025' }, blobs);
    assert.deepEqual(y2025.groups.map((g) => [g.digit, g.met, g.missed, g.nodata, g.permille ?? null]), [
      ['2', 0, 0, 1, null],
      ['2', 0, 0, 1, null],
    ]);
    assert.deepEqual([...new Set(y2025.months.map((m) => m.month))], ['2025-12']);
    assert.equal(ok('sla_report', { ...params, year: '1999' }, blobs).groups.length, 0);
    // the same cases as door `sla` takes them, and its own values count here too
    const own = ok('sla_report', { ...params, year: '2026', overrides: { 1: { first_response: 3 * 3600 } } }, blobs);
    assert.deepEqual(own.groups.map((g) => [g.met, g.missed]), [
      [2, 0],
      [2, 0],
    ]);
    for (const year of [2026, 'x', '26', '']) assert.equal(call('sla_report', { ...params, year }, blobs).code, 'bad_request', String(year));
    assert.equal(call('sla_report', {}).code, 'bad_request');
  });

  test('timeline: the columns, the dates over midnight, the events with their entries; a lane per log of a merge', () => {
    ok('open', { logs: [{ name: 'twoday-import.log', blob: 1 }], catalog: { blob: 2 } }, [fx['twoday-import.log'], CATALOG]);
    const t = ok('timeline', {}).timeline;
    assert.equal(t.mode, 'original');
    assert.ok(t.buckets.length >= 2 && t.buckets.length <= 60, `${t.buckets.length} columns`);
    assert.equal(t.buckets.reduce((n, b) => n + b.n, 0), t.total, 'every timed entry in a column');
    // the times are on the log's own clock (ms, read as UTC): the first and the last column lie on two days
    assert.notEqual(Math.floor(t.from / 86400000), Math.floor((t.to - 1) / 86400000), 'the log spans midnight');
    assert.equal(t.errors, t.buckets.reduce((n, b) => n + b.errors, 0));
    for (const ev of t.events) {
      assert.ok(['error', 'known', 'gap', 'session_start', 'session_end', 'slow'].includes(ev.kind), ev.kind);
      assert.ok(Number.isInteger(ev.pos) && ev.pos >= 1, 'an event names its entry');
    }
    assert.ok(t.events.some((ev) => ev.kind === 'gap'), 'the night is a gap');
    const few = ok('timeline', { tz: 'utc', columns: 6 }).timeline;
    assert.equal(few.mode, 'utc');
    assert.ok(few.buckets.length <= 6);
    // a merge: a lane per log
    ok('open', { logs: [{ name: 'merge-fileservice.log', blob: 1 }, { name: 'merge-gateway.log', blob: 2 }] }, [fx['merge-fileservice.log'], fx['merge-gateway.log']]);
    const m = ok('timeline', {}).timeline;
    assert.equal(m.tags.length, 2);
    assert.ok(m.buckets.some((b) => b.by_tag && Object.keys(b.by_tag).length));
    assert.equal(call('timeline', { tz: 'local' }).code, 'bad_request');
    assert.equal(call('timeline', { columns: 0 }).code, 'bad_request');
    // a log without a time has no timeline
    ok('open', { logs: [{ name: 'plain.log', blob: 1 }] }, ['no time here\nnor here\n']);
    assert.equal(ok('timeline', {}).timeline, null);
  });

  test('range: a text as gz reads it, the bounds of a column, taken away; view and timeline inside it', () => {
    ok('open', { logs: [{ name: 'twoday-import.log', blob: 1 }] }, [fx['twoday-import.log']]);
    const all = ok('view', {}).rows.filter((r) => r.type !== 'gap').length;
    const t = ok('timeline', {}).timeline;
    // after midnight on the log's own clock
    const night = ok('range', { text: '24:00-25:00' }).range;
    assert.equal(night.mode, 'original');
    assert.match(night.label, /00:00/);
    assert.ok(night.kept > 0 && night.kept < night.total, `${night.kept} of ${night.total}`);
    const rows = ok('view', {}).rows.filter((r) => r.type !== 'gap');
    assert.ok(rows.length > 0 && rows.length < all, `${rows.length} rows inside`);
    const inside = ok('timeline', {}).timeline;
    assert.ok(inside.total < t.total, 'the timeline counts the range only');
    // the first column of the timeline, by its bounds
    const col = ok('range', { from: t.buckets[0].from, to: t.buckets[0].from + t.step, tz: t.mode }).range;
    assert.deepEqual([col.from, col.to], [t.buckets[0].from, t.buckets[0].from + t.step]);
    assert.equal(col.kept, t.buckets[0].n, 'the entries of the column');
    // a text the core cannot read says why; the range before stays
    const bad = call('range', { text: 'gestern' });
    assert.equal(bad.code, 'bad_request');
    assert.ok(bad.doc.message.length > 0);
    assert.equal(call('range', { from: 5, to: 5 }).code, 'bad_request');
    assert.equal(call('range', { text: '00:00-01:00', tz: 'local' }).code, 'bad_request');
    assert.equal(ok('range', { clear: true }).range, null);
    assert.equal(ok('view', {}).rows.filter((r) => r.type !== 'gap').length, all);
  });

  test('export: the reading copy as Markdown under the case H1, the next Research/NN_LogView.md, bodies of the unfolded rows', () => {
    ok('open', { logs: [{ name: 'device.log', blob: 1 }] }, [b.fixture]);
    const v = ok('view', {});
    const first = v.rows.find((r) => r.type === 'entry' && r.expandable);
    const kids = ok('children', { ids: [first.id] }).nodes[0].children;
    const meta = JSON.stringify({ case: '1451858', title: 'Gerät | trennt' });
    const doc = ok('export', { short: '1451858', meta: 1, taken: ['00_Notes.md', '07_KiPrompt.md', 'x_9.md', 'Summary.md'], open: [first.id] }, [meta]);
    assert.equal(doc.kind, 'casedesk-web.export');
    assert.equal(doc.dir, 'Research');
    assert.equal(doc.name, '08_LogView.md', 'one above the largest NN_');
    const lines = doc.text.split('\n');
    assert.equal(lines[0], '# 1451858 - `Gerät | trennt` - 08_LogView', 'the H1 of headline_format');
    assert.equal(lines[1], '');
    assert.equal(lines[2], 'Lesekopie von `device.log`', 'the document heading becomes a line');
    assert.ok(lines.includes('## Einträge'));
    assert.match(doc.text, /\| Datei \| `device\.log` \|/);
    // the unfolded entry has its rows as a fenced block below it, a leaf with two spaces in front
    const fence = lines.findIndex((l) => /^ {2}`{3,}text$/.test(l));
    assert.ok(fence > 0, 'a body block');
    assert.equal(lines[fence + 1], `  ${kids[0].expandable ? '+ ' : '  '}${kids[0].label}`);
    // nothing unfolded, nothing named yet: 00, no body, a case without a sidecar has an empty title
    const bare = ok('export', { short: '7', taken: [] });
    assert.equal(bare.name, '00_LogView.md');
    assert.ok(bare.text.startsWith('# 7 - `` - 00_LogView\n'));
    assert.doesNotMatch(bare.text, /^ {2}`{3,}text$/m);
    // the filter of the page is named in the head, its count too
    const f = ok('export', { short: '7', taken: [], filters: [{ field: 'text', raw: 'RESPONSE' }] });
    assert.match(f.text, /\| Filter \| .*RESPONSE.* \(\d+ von \d+ Einträgen\) \|/);
    // the timeline as a table after the head
    assert.match(ok('export', { short: '7', taken: [], timeline: true }).text, /## Zeitstrahl/);
    assert.equal(call('export', { taken: [] }).code, 'bad_request');
    assert.equal(call('export', { short: '7' }).code, 'bad_request');
    ok('close');
    assert.equal(call('export', { short: '7', taken: [] }).code, 'not_open');
  });

  test('catalog_entry: a new block appended to the catalog as read, read back by the core; refusals', () => {
    const entry = { literal: 'Unknown mobile command', title: 'Mobile command not known', explain: 'two\nlines "quoted"', severity: 'error', links: ['KB0012345', ''] };
    const r = ok('catalog_entry', { blob: 1, entry, added: '2026-12-05' }, [CATALOG]);
    assert.equal(r.kind, 'casedesk-web.catalog_entry');
    assert.equal(r.id, 'mobile-command-not-known');
    assert.ok(r.text.startsWith(CATALOG), 'the file as it was, the block after it');
    const block = r.text.slice(CATALOG.length);
    assert.match(block, /\n\[mobile-command-not-known\]\nliteral {2}= "Unknown mobile command"\n/);
    assert.match(block, /links {4}= \["KB0012345"\]/);
    assert.match(block, /added {4}= "2026-12-05"\n$/);
    // the core reads the new file with one entry more, the new one matching the log
    const before = ok('open', { logs: [{ name: 'device.log', blob: 1 }], catalog: { blob: 2 } }, [b.fixture, CATALOG]).catalog;
    const after = ok('open', { logs: [{ name: 'device.log', blob: 1 }], catalog: { blob: 2 } }, [b.fixture, r.text]).catalog;
    assert.equal(after.size, before.size + 1);
    assert.deepEqual(after.problems, before.problems);
    const mine = after.items.find((it) => it.id === 'mobile-command-not-known');
    assert.ok(mine, JSON.stringify(after.items.map((it) => it.id)));
    assert.equal(mine.explain, 'two\nlines "quoted"');
    const k = after.items.indexOf(mine) + 1;
    assert.ok(ok('view', {}).rows.some((row) => list(row.known).includes(k)), 'a row of the log is known by the new entry');
    // the same title again gets -2; a file without a newline at its end is not glued to the block
    const twice = ok('catalog_entry', { blob: 1, entry, added: '2026-12-05' }, [r.text]);
    assert.equal(twice.id, 'mobile-command-not-known-2');
    assert.match(ok('catalog_entry', { blob: 1, entry, added: '2026-12-05' }, ['# head']).text, /^# head\n\n\[mobile-command-not-known\]\n/);
    // refusals: no title, both or neither of literal and pattern, a pattern the core refuses, no date, not UTF-8
    const refused = (e, blobs = [CATALOG], added = '2026-12-05') => call('catalog_entry', { blob: 1, entry: e, added }, blobs);
    assert.equal(refused({ literal: 'x' }).code, 'bad_request');
    assert.match(refused({ title: 't' }).doc.message, /literal and pattern/);
    assert.match(refused({ title: 't', literal: 'x', pattern: '^x' }).doc.message, /literal and pattern/);
    assert.equal(refused({ title: 't', pattern: '(a' }).code, 'bad_request');
    assert.equal(refused({ title: 't', literal: 'x', severity: 'loud' }).code, 'bad_request');
    assert.equal(refused({ title: 't', literal: 'x' }, [CATALOG], 'heute').code, 'bad_request');
    assert.match(refused({ title: 't', literal: 'x' }, [new Uint8Array([0x23, 0x20, 0xe4, 0x0a])]).doc.message, /UTF-8/);
  });

  test('catalog_change: the block of one entry replaced, the rest of the file byte for byte; refusals', () => {
    const head = '# invented catalog\n\n';
    const first = ['[first]', 'literal = "A message"', 'title = "First"', 'explain = """', 'Looks like a block:', '[second]', '"""', 'added = "2026-01-02"', 'task = "area/fix-a"', 'ticket = "T-1"'].join('\n');
    const tail = '\n\n# the comment before the next block stays\n[second]\nliteral = "B message"\ntitle = "Second"\n';
    const text = head + first + tail;
    const entry = { literal: 'A message, changed', title: 'First, changed', explain: 'one line', severity: 'error', links: ['KB0000001'] };
    const r = ok('catalog_change', { blob: 1, id: 'first', entry }, [text]);
    assert.equal(r.kind, 'casedesk-web.catalog_change');
    assert.equal(r.id, 'first');
    assert.ok(r.text.startsWith(head + '[first]\n'), 'what stands before the block is as it was');
    assert.ok(r.text.endsWith(tail), 'what stands after the block is as it was, the comment included');
    const block = r.text.slice(head.length, r.text.length - tail.length);
    assert.match(block, /^literal {2}= "A message, changed"$/m);
    assert.match(block, /^severity = "error"$/m);
    // the id, the date it was added, its task and its ticket stay
    assert.match(block, /^added {4}= "2026-01-02"$/m);
    assert.match(block, /^task {5}= "area\/fix-a"$/m);
    assert.match(block, /^ticket {3}= "T-1"$/m);
    assert.doesNotMatch(block, /Looks like a block/);
    // read by the core: the same two entries, the first one changed
    const read = ok('open', { logs: [{ name: 'device.log', blob: 1 }], catalog: { blob: 2 } }, [b.fixture, r.text]).catalog;
    assert.deepEqual(read.items.map((it) => it.id), ['first', 'second']);
    assert.deepEqual(read.problems, []);
    assert.equal(read.items[0].title, 'First, changed');
    // the last entry of a file without a newline at its end, and a file with CRLF: their line ends stay
    const last = ok('catalog_change', { blob: 1, id: 'second', entry: { literal: 'B', title: 'Second' } }, [text.replace(/\n$/, '')]);
    assert.ok(!last.text.endsWith('\n'));
    assert.ok(last.text.startsWith(head + first + '\n\n# the comment'));
    const crlf = ok('catalog_change', { blob: 1, id: 'second', entry: { literal: 'B', title: 'Second' } }, [text.replace(/\n/g, '\r\n')]);
    assert.doesNotMatch(crlf.text.replace(/\r\n/g, ''), /\n/, 'every line ends with CRLF');
    // refusals: an id not in the file, no id, a field the core refuses, not UTF-8
    const refused = (p, blobs = [text]) => call('catalog_change', { blob: 1, ...p }, blobs);
    assert.match(refused({ id: 'gone', entry }).doc.message, /\[gone\] is not in the catalog/);
    assert.equal(refused({ entry }).code, 'bad_request');
    assert.equal(refused({ id: 'first', entry: { title: 't', pattern: '(a' } }).code, 'bad_request');
    assert.match(refused({ id: 'first', entry: { title: 't' } }).doc.message, /literal and pattern/);
    assert.match(refused({ id: 'first', entry }, [new Uint8Array([0x23, 0x20, 0xe4, 0x0a])]).doc.message, /UTF-8/);
    // a comment between its keys, a comment after a value, a broken line inside the block: the new block would lose
    // them, so nothing is written
    const own = (lines) => head + ['[first]', ...lines].join('\n') + tail;
    const lost = (lines) => refused({ id: 'first', entry }, [own(lines)]).doc.message;
    assert.match(lost(['literal = "A message"', '# why this entry', 'title = "First"']), /line 5 of \[first\] would be lost/);
    assert.match(lost(['literal = "A message"', 'title = "First" # why']), /line 5 of \[first\] would be lost/);
    assert.match(lost(['literal = "A message"', 'this line is broken', 'title = "First"']), /line 5 of \[first\] would be lost/);
    // a # in a value, written in its own spacing, and a # line inside a text over several lines are kept by the block
    const kept = ok('catalog_change', { blob: 1, id: 'first', entry }, [own(['literal="A #1"', 'title =  "First"', 'explain = """', '# not a comment', '"""'])]);
    assert.ok(kept.text.endsWith(tail));
  });

  test('sla_levels: the shipped values as Neovim writes them, typed values, own values, a file of Neovim', () => {
    const shipped = ok('sla_levels', { op: 'list' }).levels;
    assert.deepEqual(shipped.map((l) => l.digit), ['0', '1', '2', '3', '4']);
    assert.equal(shipped.find((l) => l.digit === '3').text, '12h 1d -', 'the shortest exact spelling, as Neovim');
    assert.equal(shipped.find((l) => l.digit === '2').text, '6h 12h -', 'the playbook names no fix target');
    const fix = ok('sla_levels', { op: 'list', overrides: { 2: { fix: 108000 } } }).levels;
    assert.equal(fix.find((l) => l.digit === '2').text, '6h 12h 3bd', 'a fix in business hours reads as bd');
    assert.ok(shipped.every((l) => l.changed === false));
    const own = ok('sla_levels', { op: 'list', overrides: { 2: { first_response: 3600, fix: 'x' } } }).levels;
    assert.equal(own.find((l) => l.digit === '2').text, '1h 12h -');
    assert.equal(own.find((l) => l.digit === '2').changed, true);
    assert.deepEqual(ok('sla_levels', { op: 'parse', text: '2h 1d/3bd 2w' }).level, { first_response: 7200, cadence: [86400, 108000], fix: 1209600 });
    const bad = call('sla_levels', { op: 'parse', text: '4h' });
    assert.equal(bad.code, 'bad_request');
    assert.match(bad.doc.message, /drei Werte/);
    assert.equal(call('sla_levels', { op: 'parse', text: '4h 1x 6w' }).code, 'bad_request');
    const imported = ok('sla_levels', { op: 'import', blob: 1 }, [SLA_FILE]);
    assert.deepEqual(imported.overrides, { 3: { first_response: 7200, cadence: [86400, 604800], fix: 1209600 } });
    assert.equal(imported.warn_at, 0.4);
    assert.deepEqual(imported.view, { priorities: ['1', '3'], hide_waiting: true, sort: 'company' });
    // priorities of which none is one: no priorities taken, as casedesk.sla.settings keeps the default then
    assert.equal(ok('sla_levels', { op: 'import', blob: 1 }, [JSON.stringify({ view: { priorities: ['7', 'x'] } })]).view.priorities, undefined);
    assert.equal(call('sla_levels', { op: 'import', blob: 1 }, ['[1,2]']).code, 'bad_request');
    assert.equal(call('sla_levels', { op: 'other' }).code, 'bad_request');
    // own values change the reckoning: a fix of two minutes for P2 is overdue
    const { params, blobs } = slaDoor(SLA.find((x) => x.mustBeOk).request);
    const before = ok('sla', params, blobs);
    const after = ok('sla', { ...params, overrides: { 2: { fix: 120 } } }, blobs);
    const p2 = (doc) => doc.rows.filter((r) => r.digit === '2' && !r.error).map((r) => r.fix.state);
    assert.ok(p2(after).includes('over'), JSON.stringify(p2(after)));
    assert.notDeepEqual(p2(before), p2(after));
  });

  test('sla and sla_levels: SAP by the Escalation Playbook: Low without a clock, Sev 0 by hand and its level', () => {
    const list = ok('sla_levels', { op: 'list' }).levels;
    assert.deepEqual(list.map((l) => [l.digit, l.label, l.text]), [
      ['0', 'Sev 0', '1h 1h -'],
      ['1', 'Very High', '2h 4h -'],
      ['2', 'High', '6h 12h -'],
      ['3', 'Medium', '12h 1d -'],
      ['4', 'Low', '- - -'],
    ]);
    const T0 = Date.UTC(2026, 0, 5, 8) / 1000;
    const sidecar = (priority, extra = {}) => ({ priority, created: '2026-01-05T08:00:00Z', ...extra });
    const stream = ['Activity', '', '1 total activities.', '', 'Field changes', '2026-01-05 08:00:00', 'Assigned to', 'Jane Agent was Empty', ''].join('\n');
    const escalated = { escalation: { severity: 'sev0', since: '2026-01-05T08:00:00Z' } };
    const { params, blobs } = slaDoor({ now: T0 + 60, zone: [{ at: 0, offset: 0 }], cases: [
      { id: 'low', sidecar: sidecar('4 - Low'), stream_text: stream },
      { id: 'sev', sidecar: sidecar('2 - High', escalated), stream_text: stream },
      { id: 'plain', sidecar: sidecar('2 - High'), stream_text: stream },
    ] });
    const rows = Object.fromEntries(ok('sla', params, blobs).rows.map((r) => [r.id, r]));
    assert.equal(rows.low.no_clock, true);
    assert.equal(rows.low.digit, '4');
    assert.equal(rows.plain.no_clock ?? false, false);
    assert.equal(rows.sev.sev0, true);
    assert.equal(rows.plain.sev0 ?? false, false);
    assert.ok(rows.sev.first.remaining < rows.plain.first.remaining, 'Sev 0 tightens the clock');
    // the own values of Sev 0 are taken and counted
    const own = { 0: { first_response: 600 } };
    assert.equal(ok('sla_levels', { op: 'list', overrides: own }).levels[0].changed, true);
    const tight = ok('sla', { ...params, overrides: own }, blobs).rows.find((r) => r.id === 'sev');
    assert.equal(tight.first.remaining, 540);
    // no other profile has Sev 0
    assert.ok(ok('sla_levels', { op: 'list', profile: 'gold' }).levels.every((l) => l.digit !== '0'));
  });

  test('sla_levels and sla: the SLA profiles Gold and Platinum besides SAP, a clock typed as -, the window', () => {
    const gold = ok('sla_levels', { op: 'list', profile: 'gold' }).levels;
    assert.deepEqual(gold.map((l) => [l.digit, l.label, l.text]), [['1', 'Critical', '8h 16h -'], ['2', 'High', '16h 32h -'], ['3', 'Moderate', '1d 2d -']]);
    const platinum = ok('sla_levels', { op: 'list', profile: 'platinum' }).levels;
    assert.equal(platinum.find((l) => l.digit === '1').text, '- 8h -', 'no first response: the source is not clear');
    assert.equal(call('sla_levels', { op: 'list', profile: 'bronze' }).code, 'bad_request');
    // a clock typed as - comes back as false, and takes the clock away
    assert.deepEqual(ok('sla_levels', { op: 'parse', text: '- 4h -' }).level, { first_response: false, cadence: [14400], fix: false });
    const own = ok('sla_levels', { op: 'list', profile: 'gold', overrides: { 2: { first_response: false, cadence: [3600], fix: false } } }).levels;
    assert.equal(own.find((l) => l.digit === '2').text, '- 1h -');
    assert.equal(own.find((l) => l.digit === '2').changed, true);
    // a file of Neovim with the own values of Gold and the profile chosen there
    const file = JSON.stringify({ sla: {}, profiles: { gold: { 1: { first_response: 3600, cadence: [7200], fix: false } }, bronze: { 1: { fix: 60 } } }, profile: 'gold' });
    const imported = ok('sla_levels', { op: 'import', blob: 1 }, [file]);
    assert.deepEqual(imported.profiles, { gold: { 1: { first_response: 3600, cadence: [7200], fix: false } } });
    assert.equal(imported.profile, 'gold');
    assert.equal(ok('sla_levels', { op: 'import', blob: 1 }, [JSON.stringify({ profile: 'bronze' })]).profile, null);
    // the profile and the window reach the reckoning: P2 under Gold has no fix clock
    const { params, blobs } = slaDoor(SLA.find((x) => x.mustBeOk).request);
    const fixes = (doc) => doc.rows.filter((r) => r.digit === '2' && !r.error).map((r) => r.fix.state);
    const sap = ok('sla', params, blobs);
    const asGold = ok('sla', { ...params, profile: 'gold' }, blobs);
    // neither SAP (Escalation Playbook) nor Gold names a fix target; the first response differs (6 h, 16 h)
    assert.ok(fixes(sap).every((s) => s === 'none'), JSON.stringify(fixes(sap)));
    assert.ok(fixes(asGold).every((s) => s === 'none'), JSON.stringify(fixes(asGold)));
    const firsts = (doc) => doc.rows.filter((r) => r.digit === '2' && !r.error).map((r) => r.first.remaining);
    assert.notDeepEqual(firsts(sap), firsts(asGold));
    // an own fix on a level that ships without one counts, instead of turning the row into an error
    for (const profile of ['sap', 'gold']) {
      const own = ok('sla', { ...params, profile, overrides: { 2: { fix: 120 } } }, blobs);
      const p2 = own.rows.filter((r) => r.digit === '2');
      assert.ok(p2.length > 0 && p2.every((r) => !r.error && r.fix.state !== 'none'), `${profile}: ${JSON.stringify(own.rows)}`);
    }
    assert.equal(call('sla', { ...params, profile: 'bronze' }, blobs).code, 'bad_request');
    assert.equal(call('sla', { ...params, window: '10x5' }, blobs).code, 'bad_request');
    ok('sla', { ...params, profile: 'gold', window: '24x7', overrides: { 2: { fix: 120 } } }, blobs);
  });
  test('sla: without a profile the area of the cases decides it, as the areas of casedesk.nvim say', () => {
    const { params, blobs } = slaDoor(SLA.find((x) => x.mustBeOk).request);
    const rows = (extra) => ok('sla', { ...params, ...extra }, blobs).rows;
    const sap = rows({ profile: 'sap' });
    const gold = rows({ profile: 'gold' });
    assert.notDeepEqual(sap, gold, 'the fixture tells the two profiles apart');
    assert.deepEqual(rows({ area: 'CS' }), gold, 'a case of the normal support counts by Gold');
    assert.deepEqual(rows({ area: 'SAP' }), sap);
    // no area (a folder picked by hand) and one the door does not know: the default of the core
    assert.deepEqual(rows({}), sap);
    assert.deepEqual(rows({ area: null }), sap);
    assert.deepEqual(rows({ area: 'Elsewhere' }), sap);
    // a profile named by the page wins over the area
    assert.deepEqual(rows({ area: 'CS', profile: 'platinum' }), rows({ profile: 'platinum' }));
    // the door's table is the one of the defaults of casedesk.nvim at the pin (the core bundle does not carry them)
    const lock = readLock();
    const [[, bytes]] = [...gitFiles(checkout('CASEDESK_NVIM_DIR', 'casedesk.nvim'), lock.casedesk_commit, ['lua/casedesk/config/DEFAULTS.lua'])];
    const defaults = bytes.toString('utf8');
    const shipped = Object.fromEntries([...defaults.matchAll(/^ {4}name = "(\w+)",\n(?:(?! {4}name = ")[^\n]*\n)*? {4}sla_profile = "(\w+)",/gm)].map((m) => [m[1], m[2]]));
    assert.deepEqual(shipped, { SAP: 'sap', CS: 'gold' }, 'the areas of the defaults, read from the file');
    for (const [area, profile] of Object.entries(shipped)) assert.deepEqual(rows({ area }), rows({ profile }), area);
  });

  test('zip: its directory, safe names only, the refusals, and where a member lies', () => {
    const DATE = (2026 - 1980) * 512 + 12 * 32 + 1; // 2026-12-01
    const big = 'A'.repeat(3 * 1024 * 1024);
    const bytes = zipOf([
      ['logs/device.log', 'an invented log line\n', true, { date: DATE, time: 9 * 2048 + 30 * 32 }],
      ['readme.txt', 'stored', false],
      ['../evil.txt', 'x', false],
      ['C:/Windows/evil.dll', 'x', false],
      ['secret.txt', 'xxxx', false, { flags: 1 }],
      ['bomb.txt', big, true],
    ]);
    const tail = bytes.slice(Math.max(0, bytes.length - 65557));
    const dir = ok('zip', { op: 'dir', blob: 1 }, [tail]).result;
    const listing = ok('zip', { op: 'entries', blob: 1 }, [bytes.slice(dir.offset, dir.offset + dir.size)]).result;
    assert.deepEqual(listing.entries.map((e) => e.path), ['bomb.txt', 'logs/device.log', 'readme.txt', 'secret.txt']);
    assert.deepEqual(listing.unsafe.map((u) => u.path).sort(), ['../evil.txt', 'C:/Windows/evil.dll']);
    const by = Object.fromEntries(listing.entries.map((e) => [e.path, e]));
    assert.equal(by['logs/device.log'].modified, '2026-12-01 09:30');
    assert.equal(by['readme.txt'].refusal, null);
    assert.match(by['secret.txt'].refusal, /encrypted/);
    assert.match(by['bomb.txt'].refusal, /zip bomb/);
    // where the deflated member lies: its bytes unpack to the content
    const e = by['logs/device.log'];
    const at = ok('zip', { op: 'member', entry: e, blob: 1 }, [bytes.slice(e.offset, e.offset + 30)]).result;
    assert.equal(at.method, 8);
    assert.equal(inflateRawSync(bytes.slice(at.start, at.start + at.packed)).toString(), 'an invented log line\n');
    // what the page hands back is checked again
    assert.equal(call('zip', { op: 'member', entry: { ...e, path: '../x' }, blob: 1 }, [bytes.slice(e.offset, e.offset + 30)]).code, 'unreadable');
    assert.equal(call('zip', { op: 'dir', blob: 1 }, [new Uint8Array(40)]).code, 'unreadable');
    assert.equal(call('zip', { op: 'nope', blob: 1 }, [tail]).code, 'bad_request');
    assert.equal(call('zip', { op: 'dir' }).code, 'bad_request');
  });

  test('log_names and gz: the logs of a folder as :Case log view offers them, and what a .gz declares', () => {
    const named = ok('log_names', { paths: ['a.log', 'b.log.1', 'c.log.gz', 'd.zip', 'e.png', 'f.redacted.log', 'g.md.gz'] }).logs;
    assert.deepEqual(named.map((n) => `${n.path} ${n.kind} ${n.inner}`), ['a.log log a.log', 'b.log.1 log b.log.1', 'c.log.gz gz c.log', 'd.zip zip d.zip']);
    assert.deepEqual(ok('log_names', { paths: ['x.log', 'y.log.gz'], member: true }).logs.map((n) => n.path), ['x.log']);
    assert.equal(call('log_names', {}).code, 'bad_request');
    assert.equal(call('log_names', { paths: [3] }).code, 'bad_request');
    const gz = gzipSync(Buffer.from('an invented line\n'));
    const ends = (b) => new Uint8Array([...b.subarray(0, 10), ...b.subarray(b.length - 4)]);
    assert.equal(ok('zip', { op: 'gz', packed: gz.length, blob: 1 }, [ends(gz)]).result.size, 17);
    assert.equal(call('zip', { op: 'gz', packed: 10, blob: 1 }, [ends(Buffer.from('PK\u0003\u0004 not a gzip'))]).code, 'unreadable');
    assert.equal(call('zip', { op: 'gz', packed: 10, blob: 1 }, [new Uint8Array(3)]).code, 'bad_request');
  });

  test('stream_files: the streams of Research/, each with its mapping when it is there', () => {
    const doc = ok('stream_files', {
      names: ['02_ActivityStream.md', '01_ActivityStream.mapping.md', '00_Research.md', '01_ActivityStream.md', '01_ActivityStream.anonymized.md'],
    });
    assert.deepEqual(doc.streams, [
      { name: '01_ActivityStream.md', mapping: '01_ActivityStream.mapping.md' },
      { name: '02_ActivityStream.md', mapping: null },
    ]);
    assert.equal(call('stream_files', {}).code, 'bad_request');
  });

  test('stream_view: tiles with actor, kind, time; the text cut at the placeholders of the mapping', () => {
    const doc = ok('stream_view', { stream: 1, mapping: 2 }, [STREAM, MAPPING]);
    assert.equal(doc.kind, 'casedesk-web.stream_view');
    assert.equal(doc.title, '100001 - `An invented problem` - 01_ActivityStream');
    assert.equal(doc.format, 'entries');
    assert.equal(doc.mapped, true);
    assert.equal(doc.tiles.length, 2);
    const [first, memo] = doc.tiles;
    assert.deepEqual([first.kind, first.time], ['Comment', '2026-11-25 09:15:00']);
    assert.deepEqual(first.actor, [{ placeholder: '[Person 1]', values: ['Erika Musterfrau'] }]);
    assert.deepEqual(first.body, [
      { text: 'Hello ' },
      { placeholder: '[Person 2]', values: ['Max Beispiel'] },
      { text: ', the host ' },
      { placeholder: '[Host]', values: ['srv01.beispiel.example'] },
      { text: ' answers.' },
    ]);
    assert.deepEqual([memo.kind, memo.time], ['Customer added a memo', '2026-11-24 21:27:42 GMT']);
    // every address stands behind [E-Mail]: all of them, nothing guessed
    assert.deepEqual(memo.body[1], { placeholder: '[E-Mail]', values: ['erika@beispiel.example', 'max@beispiel.example'] });
    assert.equal(memo.body[2].text, ', Grüße');
    // without a mapping: text only, no switch
    const bare = ok('stream_view', { stream: 1 }, [STREAM]);
    assert.equal(bare.mapped, false);
    assert.deepEqual(bare.tiles[0].actor, [{ text: '[Person 1]' }]);
    // a stream in UTF-16 is read as a log is
    const utf16 = new Uint8Array([0xff, 0xfe, ...Buffer.from(STREAM, 'utf16le')]);
    assert.equal(ok('stream_view', { stream: 1 }, [utf16]).tiles.length, 2);
    assert.equal(call('stream_view', {}).code, 'bad_request');
    assert.equal(doc.summary, null, 'no AI summary where the ticket wrote none');
    assert.deepEqual(doc.title_segments, [{ text: doc.title }], 'a title without a placeholder is one piece of text');
  });

  test('stream_view: the title of an anonymized stream cut at the placeholders, as its text', () => {
    const anon = STREAM.replace('`An invented problem`', '`[Person 2] cannot log in`');
    const doc = ok('stream_view', { stream: 1, mapping: 2 }, [anon, MAPPING]);
    assert.deepEqual(doc.title_segments, [
      { text: '100001 - `' },
      { placeholder: '[Person 2]', values: ['Max Beispiel'] },
      { text: ' cannot log in` - 01_ActivityStream' },
    ]);
  });

  test('stream_view: the AI summary above a CS stream as a block of its own, its lines cut at the placeholders', () => {
    const cs = [
      '# 600003 - `Login fails` - 01_ActivityStream',
      '',
      'Case summarized by AI',
      '',
      'Issue:',
      'Login fails for [Person 2].',
      'Key Actions Taken:',
      'The customer opened the case.',
      'Support asked for the log.',
      'Show more',
      'Share',
      'Generated by AI. Check for accuracy.',
      '',
      'Activity',
      '1',
      '1 total activities.',
      '[Person 1]',
      'Comment',
      '2026-12-10 12:20:37',
      'Hi',
      'Show less',
    ].join('\r\n');
    const doc = ok('stream_view', { stream: 1, mapping: 2 }, [cs, MAPPING]);
    assert.equal(doc.tiles.length, 1, 'the summary is no tile');
    assert.deepEqual(
      doc.summary.sections.map((s) => [s.heading, s.items.length]),
      [
        ['Issue', 1],
        ['Key Actions Taken', 2],
      ],
    );
    assert.deepEqual(doc.summary.sections[0].items[0], [{ text: 'Login fails for ' }, { placeholder: '[Person 2]', values: ['Max Beispiel'] }, { text: '.' }]);
    assert.equal(doc.summary.note, 'Generated by AI. Check for accuracy.');
  });

  test('refs: doc_links names the docs links on another Tosca version than the customer\'s, the version from the request', () => {
    const files = [
      ['Replies/01_Reply.md', 'See https://docs.tricentis.com/tosca-2026.1/en-us/content/a.htm and https://docs.tricentis.com/tosca-2025.1/en-us/content/b.htm\n'],
      ['Notes.md', 'Not read for this check: https://docs.tricentis.com/tosca-2023.2/en-us/content/c.htm\n'],
    ];
    const params = { files: files.map(([path], i) => ({ path, blob: i + 1 })), tosca_version: '25.1.7' };
    const doc = ok('refs', params, files.map(([, text]) => text));
    assert.equal(doc.doc_links.customer_version, '2025.1');
    assert.equal(doc.doc_links.customer_source, '.case.json');
    assert.deepEqual(doc.doc_links.mismatches.map((m) => [m.url, m.found_version, m.file]), [['https://docs.tricentis.com/tosca-2026.1/en-us/content/a.htm', '2026.1', 'Replies/01_Reply.md']]);
    // no version known: nothing to compare against
    const none = ok('refs', { files: params.files }, files.map(([, text]) => text));
    assert.deepEqual(none.doc_links.mismatches, []);
  });

  test('refs: the links of the cases by kind and place, a docs page in two versions one group, no code, no assets', () => {
    const doc = ok('refs', REFS.params, REFS.blobs);
    assert.equal(doc.kind, 'casedesk-web.refs');
    assert.deepEqual(doc.kinds, ['docs', 'kb', 'jira', 'sap', 'ticket', 'microsoft', 'other']);
    assert.deepEqual(doc.places, ['links', 'summary', 'replies', 'research', 'stream', 'note']);
    const urls = doc.refs.map((r) => r.url);
    assert.ok(!urls.some((u) => u.includes('in-code')), 'nothing from a fenced code block');
    assert.ok(!urls.some((u) => u.includes('from-assets')), 'nothing from assets/');
    assert.ok(!urls.some((u) => u.includes('localhost')), 'no localhost');
    // Links.md: the heading and the purpose of the entry
    const listed = doc.refs.find((r) => r.place.kind === 'links');
    assert.deepEqual(listed.place, { kind: 'links', path: 'Links.md', case: 'CS/1', group: 'Docs', purpose: 'what the setting does' });
    assert.equal(listed.text, 'Settings');
    // the same docs page in two versions and in two cases: one group, both versions, two cases
    const docs = doc.groups.find((g) => g.kind === 'docs');
    assert.deepEqual(docs.versions, ['2025.2', '2026.1']);
    assert.equal(docs.cases, 2);
    assert.equal(docs.count, 2);
    assert.deepEqual(docs.refs.map((i) => doc.refs[i - 1].place.case).sort(), ['CS/1', 'CS/2']);
    assert.equal(doc.groups[0].key, docs.key, 'the most written first');
    // a bare URL has no text, a reply counts as replies
    const kb = doc.refs.find((r) => r.kind === 'kb');
    assert.equal(kb.text, null);
    assert.equal(kb.place.kind, 'replies');
    assert.equal(doc.counts.kinds.docs, 2);
    assert.equal(doc.counts.places.links, 1);
    assert.equal(doc.counts.places.research, 0);
    assert.equal(call('refs', {}).code, 'bad_request');
    assert.equal(call('refs', { files: [{ blob: 1 }] }, ['x']).code, 'bad_request');
  });

  test('report: the check of casedesk.nvim handed over once, then a month and a year whole, a wrong one with its reasons', () => {
    const rf = reportFixtures();
    const month = rf['2026-12.json'];
    const year = rf['jahr.json'];
    // without the check the door refuses, it does not guess
    const none = call('report', { text: 1 }, [month]);
    assert.equal(none.code, 'bad_request');
    assert.match(none.doc.message ?? JSON.stringify(none.doc), /report_check is not loaded/);
    const m = ok('report', { text: 1, check: 2 }, [month, b.reportCheck]);
    assert.deepEqual(m, { kind: 'casedesk-web.report', schema: m.schema, valid: true, errors: list(m.errors), format: 'zeit-report/1' });
    assert.equal(list(m.errors).length, 0);
    // handed over once: later calls need no check
    assert.equal(ok('report', { text: 1 }, [year]).valid, true);
    assert.equal(ok('report', { text: 1 }, [year]).format, 'zeit-jahr/1');
    const wrong = JSON.parse(month);
    wrong.format = 'zeit-report/2';
    const v2 = ok('report', { text: 1 }, [JSON.stringify(wrong)]);
    assert.equal(v2.valid, false);
    assert.equal(v2.format, 'zeit-report/2');
    assert.ok(v2.errors.length > 0, 'a reason');
    const titled = JSON.parse(month);
    titled.days[0].cases[0].title = 'An invented title';
    const t = ok('report', { text: 1 }, [JSON.stringify(titled)]);
    assert.equal(t.valid, false);
    assert.ok(t.errors.some((e) => e.includes('title')), JSON.stringify(t.errors));
    // the threshold and the mark: `over` at its place is whole; a wrong one, or one without `thresholds`, is refused
    const marked = JSON.parse(month);
    assert.equal(marked.thresholds.diff_min, 30);
    assert.equal(marked.days[0].over, true);
    assert.equal(ok('report', { text: 1 }, [JSON.stringify(marked)]).valid, true);
    const wrongOver = JSON.parse(month);
    wrongOver.days[0].cases[0].over = true; // diff 30 is on the threshold, not over it
    const wo = ok('report', { text: 1 }, [JSON.stringify(wrongOver)]);
    assert.equal(wo.valid, false);
    assert.ok(wo.errors.some((e) => e.includes('over')), JSON.stringify(wo.errors));
    const noThreshold = JSON.parse(month);
    delete noThreshold.thresholds;
    assert.equal(ok('report', { text: 1 }, [JSON.stringify(noThreshold)]).valid, false);
    const old = JSON.parse(month);
    delete old.thresholds;
    for (const x of [old.totals, ...old.days, ...old.days.flatMap((d) => d.cases)]) delete x.over;
    assert.equal(ok('report', { text: 1 }, [JSON.stringify(old)]).valid, true);
    assert.deepEqual(ok('report', { text: 1 }, ['not json']).errors, ['the file is no JSON object']);
    assert.equal(ok('report', { text: 1 }, ['[1, 2]']).valid, false);
    assert.equal(call('report', {}).code, 'bad_request');
  });

  test('doc_view, Word: the document model from deflated parts; the picture lies where the core says', () => {
    const doc = ok('doc_view', { name: 'Invented.docx', blob: 1 }, [DOCX]);
    assert.equal(doc.kind, 'casedesk-web.doc_view');
    assert.equal(doc.doc, 'word');
    assert.equal(doc.blocks[0].t, 'heading');
    assert.equal(doc.blocks[0].inl[0].text, 'Invented title');
    const runs = doc.blocks[1].inl;
    assert.deepEqual(runs.map((r) => r.text), ['Bold', ' ', 'Grüße', ' harmless'], 'the blank between the runs stays');
    assert.equal(runs[0].b, true);
    assert.equal(runs[2].href, 'https://example.invalid/x');
    assert.equal(runs[3].href, undefined, 'a javascript: link is text only');
    assert.deepEqual([doc.blocks[2].t, doc.blocks[2].ordered], ['list', false]);
    assert.equal(doc.blocks[3].t, 'table');
    const img = doc.blocks[4].inl[0].image;
    assert.equal(img.alt, 'An invented screenshot');
    assert.deepEqual([img.part, img.mime], ['word/media/image1.png', 'image/png']);
    const at = doc.images.find((i) => i.part === img.part);
    assert.equal(at.method, 8);
    // what the page does: cut out the packed bytes, unpack them (here zlib, there DecompressionStream)
    const unpacked = inflateRawSync(DOCX.subarray(at.start, at.start + at.packed));
    assert.deepEqual(new Uint8Array(unpacked), PICTURE);
  });

  test('doc_view, Excel and PowerPoint; Markdown; an old .doc is unsupported, a broken file unreadable', () => {
    const x = ok('doc_view', { name: 'Invented.xlsx', blob: 1 }, [XLSX]);
    assert.equal(x.doc, 'excel');
    assert.equal(x.sheets[0].name, 'Invented');
    assert.deepEqual(x.sheets[0].rows.map((r) => r.cells.map((c) => c.text)), [['Datum', 'Wert'], ['2026-11-30', '1.5']]);
    const p = ok('doc_view', { name: 'Invented.pptx', blob: 1 }, [PPTX]);
    assert.equal(p.doc, 'powerpoint');
    assert.equal(p.blocks[0].title, 'Folie 1: Invented slide');
    const md = ok('doc_view', { name: 'Notes.md', blob: 1 }, [new Uint8Array([0xff, 0xfe, ...Buffer.from('# Ü\r\n\r\n- a', 'utf16le')])]);
    assert.equal(md.doc, 'markdown');
    assert.equal(md.blocks[0].inl[0].text, 'Ü', 'a Markdown file in UTF-16 is read as a log is');
    assert.equal(md.blocks[1].t, 'list');
    assert.equal(call('doc_view', { name: 'old.doc', blob: 1 }, [new Uint8Array(8)]).code, 'unsupported');
    const broken = call('doc_view', { name: 'broken.docx', blob: 1 }, [new Uint8Array(64)]);
    assert.equal(broken.code, 'unreadable');
    assert.match(broken.doc.message, /zip/);
    assert.equal(call('doc_view', {}).code, 'bad_request');
  });

  test('doc_view, a large sheet: only its start is unpacked, in reasonable time, and it says it is cut', () => {
    const rows = [];
    for (let i = 1; i <= 120000; i++) rows.push(`<row r="${i}"><c r="A${i}"><v>${i}</v></c><c r="B${i}" t="inlineStr"><is><t>row ${i} of an invented export</t></is></c></row>`);
    const big = zipOf([
      ['_rels/.rels', rels([['r1', 'officeDocument', 'xl/workbook.xml']]), true],
      ['xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="Big" r:id="s1"/></sheets></workbook>', true],
      ['xl/_rels/workbook.xml.rels', rels([['s1', 'worksheet', 'worksheets/sheet1.xml']]), true],
      ['xl/worksheets/sheet1.xml', `<worksheet><sheetData>${rows.join('')}</sheetData></worksheet>`, true],
    ]);
    const t0 = performance.now();
    const x = ok('doc_view', { name: 'big.xlsx', blob: 1 }, [big]);
    const ms = performance.now() - t0;
    assert.equal(x.sheets[0].rows.length, 2000);
    assert.equal(x.sheets[0].cut, true);
    assert.ok(ms < 5000, `took ${Math.round(ms)} ms (was 5 s before the sheet was unpacked in steps)`);
    console.log(`  large sheet (${big.length} B packed): ${Math.round(ms)} ms in wasmoon`);
  });

  test('file_rule: safe and free names, the marked copy, the trash and back, JSON checked', () => {
    assert.equal(ok('file_rule', { op: 'new', name: 'Notiz', kind: 'markdown', taken: ['notiz.md'] }).name, 'Notiz-2.md');
    assert.equal(ok('file_rule', { op: 'free', name: 'a<b>.txt', taken: [] }).name, 'a_b_.txt');
    assert.equal(ok('file_rule', { op: 'marked', name: 'shot.jpg', taken: ['shot.markiert.png'] }).name, 'shot.markiert-2.png');
    const t = ok('file_rule', { op: 'trash', path: 'assets/x/a.docx' });
    assert.equal(t.path, '_Papierkorb/assets/x/a.docx');
    assert.equal(t.trash, '_Papierkorb');
    assert.equal(ok('file_rule', { op: 'restore', path: t.path }).path, 'assets/x/a.docx');
    assert.equal(ok('file_rule', { op: 'json', text: '{"a":1}' }).problem, null);
    assert.equal(typeof ok('file_rule', { op: 'json', text: '{"a":' }).problem, 'string');
    assert.equal(call('file_rule', { op: 'trash', path: '../x' }).code, 'bad_request');
    assert.equal(call('file_rule', { op: 'new', name: '', kind: 'text' }).code, 'bad_request');
    assert.equal(call('file_rule', { op: 'nope' }).code, 'bad_request');
  });

  test('tasklink: the task :Case task new makes, the checks of its texts, the lines and requests for tasks-web', () => {
    const enc = (s) => new TextEncoder().encode(s);
    const c = { area: 'SAP', short: '1268054' };
    const choices = ok('tasklink', { op: 'choices' }).choices;
    assert.equal(choices.vault_areas.SAP, 'SAP-Support');
    assert.ok(choices.kinds.some((k) => k.tag === 'antwort-senden'));
    const sidecar = enc(JSON.stringify({ case: '1268054', title: 'Login fails', company: 'Müller Maschinenbau GmbH', name: 'Rick Roe', priority: 'P3' }));
    const notes = enc('see TOSCA-12345');
    const t = ok(
      'tasklink',
      { op: 'case_task', case: c, title: 'Antwort senden', kind: 'antwort-senden', wait: 'wartet-kunde', acceptance: 'Erika bestätigt', today: '2026-11-30', sidecar: 1, mapping: 2, notes: 3, files: ['Notes.md'] },
      [sidecar, MAPPING, notes],
    );
    assert.equal(t.problem, null);
    assert.equal(t.tag, 'sap-1268054');
    assert.deepEqual(t.request.ops[0].fields, { kind: 'task', tags: ['sap-1268054', 'antwort-senden', 'wartet-kunde', 'p3'], actor: 'pair' });
    assert.match(t.request.ops[0].body, /## Verweise\n\n- TOSCA-12345/);
    assert.equal(t.remind, '+5d');
    assert.ok(t.check.hits.includes('erika'), 'a name of the mapping is seen');
    assert.equal(ok('tasklink', { op: 'case_task', case: c, title: 'login fails', today: '2026-11-30', sidecar: 1 }, [sidecar]).problem.includes('Titel des Falls'), true);
    const line = ok('tasklink', { op: 'ref_line', case: c, path: 'SAP/Open/1268054/assets/00_a/log.txt' }).line;
    assert.equal(line, 'Datei im Fall `sap-1268054`: `SAP/Open/1268054/assets/00_a/log.txt`');
    assert.equal(ok('tasklink', { op: 'ref_line', case: c, path: '../x' }).line, null);
    assert.deepEqual(ok('tasklink', { op: 'note', id: 'SAP-Support/x', line, etag: 'e1' }).request.ops[0], { op: 'append_note', id: 'SAP-Support/x', text: line, if_match: 'e1' });
    const e = ok('tasklink', { op: 'entry', list: '_list-support', case: c, title: 'Log prüfen', text: '', ref: line });
    assert.deepEqual(e.request.ops[0], { op: 'entry_add', list: '_list-support', title: 'Log prüfen', tags: ['sap-1268054'], body: `- ${line}\n` });
    assert.equal(ok('tasklink', { op: 'entry_ref', id: '_list-support/e', body: `- ${line}\n`, line }).request, null);
    const tasks = ok('tasklink', { op: 'case_tasks', case: c, tasks: [{ id: 'A/a', title: 'A', tags: ['sap-1268054'] }, { id: 'A/b', tags: ['sap-1'] }] }).tasks;
    assert.deepEqual(tasks.map((x) => x.id), ['A/a']);
    assert.equal(call('tasklink', { op: 'case_task', case: c, title: 'x' }).code, 'bad_request');
    assert.equal(call('tasklink', { op: 'nope' }).code, 'bad_request');
  });

  test('ink: a new board, the outline of a stroke as tasks-desktop draws it, the eraser, the saved file and preview', () => {
    const fresh = ok('ink', { op: 'open' });
    assert.equal(fresh.doc.schema, 'tasks-ink/1');
    assert.equal(fresh.doc.pages.length, 1);
    const dot = { tool: 'pen', color: 'bad', width: 3, points: [500, 500, 0.5] };
    assert.equal(ok('ink', { op: 'path', stroke: dot }).d, 'M499 500A1 1 0 1 0 501 500A1 1 0 1 0 499 500Z');
    assert.equal(call('ink', { op: 'path', stroke: { tool: 'brush', color: 'bad', width: 3, points: [1, 2, 0.5] } }).code, 'bad_request');
    const far = { tool: 'pen', color: 'text', width: 3, points: [900, 900, 0.5, 950, 950, 0.5] };
    assert.deepEqual(ok('ink', { op: 'erase', strokes: [dot, far], trail: [499, 501], radius: 4 }).kept, [2]);
    const doc = { schema: 'tasks-ink/1', pages: [{ background: 'grid', strokes: [dot] }] };
    const saved = ok('ink', { op: 'save', doc, palette: { colors: { bad: 'rgb(200, 0, 0)' }, paper: '#fff', rule: '#ddd' }, title: 'Invented' });
    const back = ok('ink', { op: 'open', blob: 1 }, [saved.json]);
    assert.deepEqual(back.doc.pages[0].strokes[0].points, [500, 500, 0.5]);
    assert.equal(back.paths[0][0], 'M499 500A1 1 0 1 0 501 500A1 1 0 1 0 499 500Z');
    assert.match(saved.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]*><title>Invented<\/title>/);
    assert.match(saved.svg, /fill="rgb\(200, 0, 0\)"/);
    assert.equal(call('ink', { op: 'open', blob: 1 }, ['{"schema":"other"}']).code, 'unreadable');
    assert.equal(call('ink', { op: 'save', doc: { schema: 'x' } }).code, 'bad_request');
  });

  test('files of a call leave nothing behind: the Lua stack and the staging table stay empty', () => {
    const top = engine.lua.global.lua.lua_gettop(engine.lua.global.address);
    for (let i = 0; i < 100; i++) ok('reading_copy', { name: 'x.log', blob: 1 }, [new Uint8Array([0x61 + (i % 26)])]);
    assert.equal(engine.lua.global.lua.lua_gettop(engine.lua.global.address), top);
    assert.equal(engine.lua.doStringSync('return next(__casedesk_staged) == nil'), true);
  });

  test('the reading copy of the fixture in one piece (the engine check)', () => {
    const doc = ok('reading_copy', { name: 'device.log', blob: 1 }, [b.fixture]);
    assert.equal(doc.kind, 'casedesk-web.reading_copy');
    assert.equal(doc.format, 'browserstack');
    assert.equal(doc.known, true);
    assert.equal(doc.bytes, Buffer.byteLength(b.fixture, 'utf8'));
    assert.equal(doc.entries.length, 11);
    assert.equal(doc.entries[0].time, '07:58:30.904');
    assert.equal(doc.entries.at(-1).level, 'warn');
    const source = doc.entries.find((e) => e.text.startsWith('GET /source → page source · 10 nodes'));
    assert.equal(source?.unfolded, 10);
    assert.match(doc.entries[9].note, /^invalid JSON: Expected value but found unexpected end of string/);
    assert.equal(doc.normalized.length, doc.entries.length);
    assert.equal(doc.normalized[7], 'REQ    POST /element/<n>/click → null (<n> ms)');
  });

  test('log diff: two runs one line per entry, two page sources in full, masked as :Case log diff', () => {
    const lines = b.fixture.split('\n');
    lines.splice(9, 2); // the click request and its response: one entry
    const run2 = lines.join('\n');
    const files = ok('log_diff', { op: 'files', logs: [{ name: 'assets/run1.log', blob: 1 }, { name: 'run2.log', blob: 2 }] }, [b.fixture, run2]);
    assert.equal(files.kind, 'casedesk-web.log_diff');
    assert.deepEqual(files.names, ['run1.log', 'run2.log']);
    assert.deepEqual(files.sizes, [11, 10]);
    assert.deepEqual(files.counts, { only_left: 1, only_right: 0, changed: 0, changed_left: 0, changed_right: 0, same: 10 });
    assert.equal(files.capped, false);
    assert.equal(files.more, 0);
    assert.equal(files.hunks.length, 1);
    const [h] = files.hunks;
    assert.deepEqual([h.kind, h.a_start, h.a_count, h.b_start, h.b_count, h.right], ['left', 8, 1, 7, 0, []]);
    // the line names its entry and the line of the log it starts on: a click jumps into the reading copy
    assert.deepEqual(h.left, [{ text: 'REQ    POST /element/<n>/click → null (<n> ms)', entry: 8, line: 10 }]);
    // the same log twice: nothing differs after the masks
    const same = ok('log_diff', { op: 'files', logs: [{ name: 'a.log', blob: 1 }, { name: 'b.log', blob: 2 }] }, [b.fixture, b.fixture]);
    assert.deepEqual([same.hunks, same.counts.same], [[], 11]);

    // two entries of the open log: the two page sources, one row per element, the counters masked
    ok('open', { logs: [{ name: 'device.log', blob: 1 }] }, [b.fixture]);
    const sources = ok('view', {}).rows.filter((r) => r.pagesource).map((r) => r.pos);
    assert.equal(sources.length, 2);
    const entries = ok('log_diff', { op: 'entries', entries: sources });
    assert.match(entries.names[0], /^device\.log:\d+ REQ$/);
    const left = entries.hunks.flatMap((x) => x.left.map((l) => l.text));
    const right = entries.hunks.flatMap((x) => x.right.map((l) => l.text));
    assert.ok(left.includes('        TextView "Inventory" #title [40,20][600,90]'), left.join('\n'));
    assert.ok(right.includes('        TextView "Home" #title [40,20][600,90]'), right.join('\n'));
    assert.ok(entries.hunks.every((x) => x.left.every((l) => l.entry === undefined)));
    const bounds = ok('log_diff', { op: 'entries', entries: sources, bounds: true });
    assert.ok(bounds.hunks.some((x) => x.right.some((l) => l.text === '        TextView "Home" #title <bounds>')));

    assert.equal(call('log_diff', { op: 'files', logs: [{ name: 'a.log', blob: 1 }] }, [b.fixture]).code, 'bad_request');
    assert.equal(call('log_diff', { op: 'entries', entries: [1, 99] }).code, 'bad_request');
    assert.equal(call('log_diff', { op: 'other' }).code, 'bad_request');
  });

  test('open, view, unfold: rows, side bar groups, the page source in each mode', () => {
    const open = ok('open', { logs: [{ name: 'assets/browserstack-device.log', blob: 1 }] }, [fx['browserstack-device.log']]);
    assert.equal(open.format.id, 'browserstack');
    assert.equal(open.entries, 11);
    assert.equal(open.merged, false);
    assert.equal(open.files[0].name, 'browserstack-device.log', 'a path is cut to its name');
    const v = ok('view', {});
    assert.equal(v.rows.length, 11);
    assert.deepEqual(v.status, { shown: 11, total: 11, filter: '', time: 'original', unzoned: 0, mode: 'labelled' });
    assert.deepEqual(v.groups.errors.map((r) => r.id), ['e6']);
    assert.deepEqual(v.groups.warnings.map((r) => r.id), ['e11']);
    const e7 = v.rows.find((r) => r.id === 'e7');
    assert.equal(e7.request, true);
    assert.equal(e7.pagesource, true);
    assert.equal(e7.delta, '+32,9 s');
    const labelled = ok('children', { ids: ['e7'] }).nodes[0].children;
    assert.equal(labelled[0].label, '10 nodes, 5 with text/id/description · showing 5 (labelled; gs switches)');
    assert.equal(labelled.length, 6);
    // spans are byte ranges of the label with casedesk.nvim's groups
    assert.ok(labelled[2].spans.some((s) => s[2] === 'CaselogClass'));
    const all = ok('children', { ids: ['e7'], mode: 'all' });
    assert.equal(all.mode, 'all');
    assert.match(all.nodes[0].children[0].label, /showing \d+ \(all; gs switches\)/);
    // a later view keeps the mode
    assert.equal(ok('view', {}).status.mode, 'all');
    ok('children', { ids: [], mode: 'labelled' });
    // a nested node: the request part of e6 unfolds to its JSON
    const e6 = ok('children', { ids: ['e6'] }).nodes[0].children;
    assert.deepEqual(e6.map((n) => n.label), ['request', 'response']);
    const req = ok('children', { ids: ['e6/p1'] }).nodes[0].children;
    assert.ok(req.length > 0);
  });

  test('time modes, filters of the core, repeats folded or not', () => {
    ok('open', { logs: [{ name: 'tbox-agent.log', blob: 1 }] }, [fx['tbox-agent.log']]);
    const folded = ok('view', {});
    assert.equal(folded.rows.length, 6);
    assert.equal(folded.rows[1].rep, '×3 (08:00:02 – 08:02:02)');
    assert.deepEqual(folded.groups.repeats.map((r) => r.id), ['e2']);
    assert.deepEqual(folded.groups.exceptions.map((r) => r.text), ['OpenQA.Selenium.WebDriverException']);
    assert.equal(ok('view', { repeats: false }).rows.length, 8);
    assert.equal(ok('view', { time: 'relative' }).rows[0].time, '+00:00:00.000');
    const errorsOnly = ok('view', { filters: [{ field: 'level', raw: '/^[ef][ra][rt]/' }] });
    assert.deepEqual(errorsOnly.rows.map((r) => r.id), ['e7']);
    assert.equal(errorsOnly.status.filter, 'level=~^[ef][ra][rt]');
    const notHeartbeat = ok('view', { filters: [{ field: 'text', raw: '!heartbeat' }] });
    assert.ok(notHeartbeat.rows.every((r) => !/heartbeat/i.test(r.text)));
    assert.equal(notHeartbeat.status.filter, '¬text~heartbeat');
    // a stack trace unfolds as a tree, the foreign frames folded
    const stack = ok('children', { ids: ['e7'] }).nodes[0].children;
    assert.ok(stack.some((n) => n.label === '… 3 foreign frames (OpenQA.Selenium)' && n.expandable));
  });

  test('merged logs: one view by time, a file tag per row, gaps, the original lines of each file', () => {
    const open = ok(
      'open',
      { logs: [{ name: 'merge-fileservice.log', blob: 1 }, { name: 'merge-gateway.log', blob: 2 }] },
      [fx['merge-fileservice.log'], fx['merge-gateway.log']],
    );
    assert.equal(open.merged, true);
    assert.equal(open.format.id, 'merge');
    assert.deepEqual(open.files.map((f) => f.tag), ['merge-fileservice', 'merge-gateway']);
    const v = ok('view', { time: 'utc' });
    assert.deepEqual([...new Set(v.rows.filter((r) => r.type === 'entry').map((r) => r.tag))].sort(), ['merge-fileservice', 'merge-gateway']);
    assert.ok(v.rows.some((r) => r.type === 'gap'));
    const row = v.rows.find((r) => r.type === 'entry' && r.file === 2);
    const orig = ok('original', { from: row.src, to: row.src_end, file: 2 });
    assert.equal(orig.name, 'merge-gateway.log');
    assert.equal(orig.lines.length, row.src_end - row.src + 1);
    assert.equal(orig.lines[0], fx['merge-gateway.log'].split(/\r?\n/)[row.src - 1]);
  });

  test('a compose log of two services: an entry gives its own lines only, the fingerprints read no others', () => {
    ok('open', { logs: [{ name: 'compose.log', blob: 1 }] }, [COMPOSE]);
    const v = ok('view', {});
    const row = v.rows.find((r) => r.type === 'entry' && /request failed/.test(r.text));
    assert.deepEqual([row.src, row.src_end], [2, 6], 'the range covers lines of the other service');
    const o = ok('original', { entry: row.id });
    assert.deepEqual([o.from, o.to, o.count, o.numbers], [2, 6, 3, [2, 4, 6]]);
    assert.ok(o.lines.every((l) => l.startsWith('web-1')), o.lines.join('\n'));
    assert.deepEqual(ok('fingerprints', { op: 'entry', entry: row.id }).prints, ['InventedWebException']);
    // the range as it stands takes the lines between them too
    assert.deepEqual(ok('original', { from: 2, to: 6 }).numbers, [2, 3, 4, 5, 6]);
    assert.ok(ok('fingerprints', { op: 'entry', from: 2, to: 6 }).prints.includes('InventedDbException'));
  });

  test('the original of an entry: a log with one writer gives its range, a long entry is cut and says so', () => {
    ok('open', { logs: [{ name: 'tbox-agent.log', blob: 1 }] }, [fx['tbox-agent.log']]);
    const e7 = ok('view', {}).rows.find((r) => r.id === 'e7');
    const whole = ok('original', { entry: 'e7' });
    assert.ok(e7.src_end > e7.src);
    assert.deepEqual(whole, ok('original', { from: e7.src, to: e7.src_end }));
    assert.equal(whole.count, e7.src_end - e7.src + 1);
    const long = ['ERROR first: InventedException: x', ...Array.from({ length: 450 }, (_, i) => `   at Invented.Deep.Call${i}()`), 'INFO next'];
    ok('open', { logs: [{ name: 'x.log', blob: 1 }] }, [long.map((l, i) => `web-1  | 2026-05-06T10:00:00.${String(i + 1).padStart(9, '0')}Z ${l}`).join('\n')]);
    const row = ok('view', {}).rows.find((r) => r.src === 1);
    const o = ok('original', { entry: row.id });
    assert.deepEqual([o.from, o.to, o.count, o.lines.length], [1, 400, 451, 400]);
    assert.deepEqual([o.numbers[0], o.numbers[399]], [1, 400]);
    for (const bad of [{ entry: 'e999' }, { entry: 'g1' }, {}, { from: 1 }]) assert.equal(call('original', bad).code, 'bad_request', JSON.stringify(bad));
  });

  test('the catalog: items, problems, the rows it names, grouped for the side bar', () => {
    const open = ok('open', { logs: [{ name: 'tbox-agent.log', blob: 1 }], catalog: { blob: 2 } }, [fx['tbox-agent.log'], CATALOG]);
    assert.equal(open.catalog.size, 2);
    assert.equal(open.catalog.problems.length, 1);
    assert.match(open.catalog.problems[0], /example-broken/);
    const v = ok('view', {});
    const e7 = v.rows.find((r) => r.id === 'e7');
    const lost = open.catalog.items.find((i) => i.id === 'example-webdriver');
    assert.deepEqual(e7.known, [lost.index]);
    assert.equal(v.groups.known.length, 1);
    assert.equal(v.groups.known[0].title, 'Invented lost session');
    assert.deepEqual(v.groups.known[0].links, ['SWAT-0001']);
    assert.deepEqual(v.groups.known[0].rows.map((r) => r.id), ['e7']);
  });

  test('errors are answers', () => {
    assert.equal(call('nope').code, 'unknown_method');
    assert.equal(call('open', {}).code, 'bad_request');
    assert.equal(call('open', { logs: [{ name: 'x.log', blob: 3 }] }, ['a']).code, 'bad_request');
    assert.equal(call('reading_copy', {}).code, 'bad_request');
    ok('close');
    assert.equal(call('view', {}).code, 'not_open');
    ok('open', { logs: [{ name: 'x.log', blob: 1 }] }, ['one line']);
    assert.equal(call('view', { time: 'local' }).code, 'bad_request');
    assert.equal(call('view', { filters: [{ field: 'nope', raw: 'x' }] }).code, 'bad_request');
    assert.equal(call('children', { ids: ['e999'] }).code, 'bad_request');
    assert.equal(call('children', { ids: [], mode: 'some' }).code, 'bad_request');
  });
});

// ── the same calls in Neovim ──────────────────────────────────────────────────────────────────────────────────────

/** An invented `docker compose logs`: the entry of web-1 (lines 2, 4, 6) and that of db-1 (3, 5) run into each other. */
const COMPOSE = [
  'web-1  | 2026-05-06T10:00:00.000000001Z INFO listening on 8080',
  'web-1  | 2026-05-06T10:00:01.000000001Z ERROR request failed: InventedWebException: no answer',
  'db-1   | 2026-05-06T10:00:01.000000002Z ERROR query failed: InventedDbException: lock',
  'web-1  | 2026-05-06T10:00:01.000000003Z    at Invented.Web.Handler.Run()',
  'db-1   | 2026-05-06T10:00:01.000000004Z    at Invented.Db.Query.Run()',
  'web-1  | 2026-05-06T10:00:01.000000005Z    at Invented.Web.Program.Main()',
  'db-1   | 2026-05-06T10:00:02.000000001Z INFO ready',
].join('\n');

/** The calls both VMs answer: every fixture opened, viewed in each time mode, unfolded two levels; a merge with a catalog. */
function scenario() {
  const calls = [{ method: 'reading_copy', params: { name: 'device.log', blob: 1 }, blobs: [b.fixture] }];
  // archive/ holds .gz, .zip and the script that makes them: no log the page opens (yet: its own task), and their NUL
  // bytes are refused by the door's decoding, in both VMs alike
  const logs = Object.entries(fx).filter(([name]) => !name.startsWith('archive/'));
  for (const [name, text] of logs.sort()) {
    calls.push({ method: 'open', params: { logs: [{ name, blob: 1 }], catalog: { blob: 2 } }, blobs: [text, CATALOG] });
    calls.push({ method: 'view', params: {}, unfold: 2 });
    calls.push({ method: 'timeline', params: {} });
    calls.push({ method: 'timeline', params: { tz: 'utc', columns: 12 } });
    calls.push({ method: 'view', params: { time: 'utc', repeats: false } });
    calls.push({ method: 'view', params: { time: 'relative', filters: [{ field: 'text', raw: '!/^%s*$/' }] } });
    calls.push({ method: 'children', params: { ids: [], mode: 'all' } });
    calls.push({ method: 'view', params: {}, unfold: 1 });
    calls.push({ method: 'children', params: { ids: [], mode: 'labelled' } });
  }
  calls.push({
    method: 'open',
    params: { logs: [{ name: 'merge-fileservice.log', blob: 1 }, { name: 'merge-gateway.log', blob: 2 }] },
    blobs: [fx['merge-fileservice.log'], fx['merge-gateway.log']],
  });
  calls.push({ method: 'view', params: { time: 'utc' }, unfold: 1 });
  calls.push({ method: 'timeline', params: {} });
  // the export of what was unfolded just now (`openUnfolded`: the ids of the view before), with the timeline
  calls.push({ method: 'export', params: { time: 'utc', short: '1', taken: ['03_x.md'], timeline: true }, blobs: [], openUnfolded: true });
  calls.push({ method: 'original', params: { from: 1, to: 3, file: 2 } });
  calls.push({ method: 'original', params: { entry: 'e2' } });
  calls.push({ method: 'open', params: { logs: [{ name: 'compose.log', blob: 1 }] }, blobs: [COMPOSE] });
  calls.push({ method: 'view', params: {}, unfold: 1 });
  calls.push({ method: 'original', params: { entry: 'e2' } });
  calls.push({ method: 'fingerprints', params: { op: 'entry', entry: 'e2' } });
  // the merge again for the calls below
  calls.push({
    method: 'open',
    params: { logs: [{ name: 'merge-fileservice.log', blob: 1 }, { name: 'merge-gateway.log', blob: 2 }] },
    blobs: [fx['merge-fileservice.log'], fx['merge-gateway.log']],
  });
  // the two logs of the merge compared one line per entry, two entries of the merged view (one of each file) in full
  calls.push({
    method: 'log_diff',
    params: { op: 'files', logs: [{ name: 'merge-fileservice.log', blob: 1 }, { name: 'merge-gateway.log', blob: 2 }] },
    blobs: [fx['merge-fileservice.log'], fx['merge-gateway.log']],
  });
  calls.push({ method: 'log_diff', params: { op: 'entries', entries: [1, 2], bounds: true } });
  calls.push({
    method: 'log_diff',
    params: { op: 'files', logs: [{ name: 'browserstack-device.log', blob: 1 }, { name: 'appium-server.ndjson.log', blob: 2 }] },
    blobs: [fx['browserstack-device.log'], fx['appium-server.ndjson.log']],
  });
  // a range over midnight: as a text, then as the bounds of a column, then taken away
  calls.push({ method: 'open', params: { logs: [{ name: 'twoday-import.log', blob: 1 }] }, blobs: [fx['twoday-import.log']] });
  calls.push({ method: 'range', params: { text: '24:00-25:00' } });
  calls.push({ method: 'view', params: {} });
  calls.push({ method: 'timeline', params: {} });
  calls.push({ method: 'range', params: { from: 0, to: 23 * 3600000, tz: 'utc' } });
  calls.push({ method: 'view', params: { time: 'utc' } });
  calls.push({ method: 'range', params: { clear: true } });
  calls.push({ method: 'view', params: {} });
  calls.push({ method: 'case_layout', params: {} });
  calls.push({ method: 'cases', params: { found: FOUND }, blobs: FOUND_BLOBS });
  for (const params of [
    { op: 'fields', kv: { company: 'acme', tag: '' } },
    { op: 'fields', kv: { company: '^%d+$' }, re: true },
    { op: 'values', field: 'company' },
    { op: 'stale', now: SEARCH_NOW },
    { op: 'stale', now: SEARCH_NOW, days: 5 },
  ]) {
    calls.push({ method: 'search', params: { ...params, cases: SEARCH.cases }, blobs: SEARCH.blobs });
  }
  calls.push({ method: 'search', params: { op: 'readable', paths: ['a.md', 'assets/b.log'], assets: true } });
  calls.push({ method: 'search', params: { op: 'names', pattern: 'AGENT', paths: ['assets/agent.log', 'b.md'] } });
  calls.push({ method: 'search', params: { op: 'grep', pattern: 'needle', files: SEARCH_FILES.files }, blobs: SEARCH_FILES.blobs });
  calls.push({ method: 'overview', params: { op: 'files', files: OVERVIEW.files } });
  calls.push({ method: 'overview', params: OVERVIEW.card, blobs: OVERVIEW.blobs });
  calls.push({ method: 'overview', params: { op: 'card', short: '7', area: 'CS' } });
  calls.push({ method: 'fingerprints', params: { op: 'text', text: FP.log } });
  calls.push({ method: 'fingerprints', params: FP.case, blobs: FP.caseBlobs });
  calls.push({ method: 'fingerprints', params: FP.lookup });
  calls.push({ method: 'similar', params: SIM.case, blobs: SIM.caseBlobs });
  calls.push({ method: 'similar', params: SIM.rank });
  calls.push({ method: 'similar', params: SIM.solutions('unmapped control') });
  calls.push({ method: 'similar', params: SIM.solutions('DEX agent') });
  calls.push({ method: 'stream_files', params: { names: ['01_ActivityStream.md', '01_ActivityStream.mapping.md'] } });
  calls.push({ method: 'stream_view', params: { stream: 1, mapping: 2 }, blobs: [STREAM, MAPPING] });
  calls.push({ method: 'refs', params: REFS.params, blobs: REFS.blobs });
  calls.push({ method: 'report', params: { text: 1, check: 2 }, blobs: [reportFixtures()['2026-12.json'], b.reportCheck] });
  calls.push({ method: 'file_rule', params: { op: 'new', name: 'Notiz', kind: 'markdown', taken: ['Notiz.md', 'notiz-2.md'] } });
  calls.push({ method: 'file_rule', params: { op: 'trash', path: 'assets/a b/c.txt' } });
  calls.push({ method: 'catalog_entry', params: { blob: 1, entry: { pattern: '^Unknown mobile %w+', title: 'Mobile: unknown', links: ['case:1'] }, added: '2026-12-05' }, blobs: [CATALOG] });
  // an entry with a text over several lines changed, and one with CRLF line ends: the same file in both VMs
  calls.push({ method: 'catalog_change', params: { blob: 1, id: 'example-idle', entry: { literal: 'EXAMPLE_IDLE_TIMEOUT', title: 'Idle, changed', explain: 'one\nline more', severity: 'error' } }, blobs: [CATALOG] });
  calls.push({ method: 'catalog_change', params: { blob: 1, id: 'example-webdriver', entry: { pattern: '^WebDriver%w+', title: 'Lost' } }, blobs: [CATALOG.replace(/\n/g, '\r\n')] });
  const stroke = { tool: 'pen', color: 'text', width: 6, points: [10, 10, 0.2, 40, 25, 0.6, 80, 30, 0.9, 120, 80, 0.4, 200, 150, 1] };
  calls.push({ method: 'ink', params: { op: 'path', stroke } });
  for (const r of SLA.filter((x) => x.mustBeOk)) {
    const { params, blobs } = slaDoor(r.request);
    calls.push({ method: 'sla', params, blobs });
  }
  // own SLA values: listed, typed, imported, and reckoned with
  const own = { 2: { first_response: 60, cadence: [3600], fix: 120 } };
  calls.push({ method: 'sla_levels', params: { op: 'list', overrides: own } });
  calls.push({ method: 'sla_levels', params: { op: 'parse', text: '2h 1d/3bd 2w' } });
  calls.push({ method: 'sla_levels', params: { op: 'import', blob: 1 }, blobs: [SLA_FILE] });
  {
    const { params, blobs } = slaDoor(SLA.find((x) => x.mustBeOk).request);
    calls.push({ method: 'sla', params: { ...params, overrides: own, warn_at: 0.5 }, blobs });
  }
  // the report of :Cases sla report: the fixture's cases (summer time in Vienna), the invented ones in UTC by year
  for (const r of SLA.filter((x) => x.mustBeOk)) {
    const { params, blobs } = slaDoor(r.request);
    const { view: _view, warn_at: _warn, ...rest } = params;
    calls.push({ method: 'sla_report', params: rest, blobs });
  }
  for (const year of [undefined, '2026', '2025']) {
    calls.push({ method: 'sla_report', params: { ...REPORT.params, year, overrides: year === '2025' ? own : undefined }, blobs: REPORT.blobs });
  }
  for (const mode of ['merged', 'exact']) {
    calls.push({ method: 'time_blocks', params: { ...TIME_PARAMS, mode, away: true, breaks: true, notes: true }, blobs: [TIME_LOG] });
  }
  calls.push({ method: 'ink', params: { op: 'save', doc: { schema: 'tasks-ink/1', pages: [{ background: 'lines', strokes: [stroke] }] }, palette: { colors: { text: '#111' } }, title: 't' } });
  return calls;
}

/**
 * Run the scenario with `door(method, request, blobs) -> raw answer`: a `view` with `unfold` asks for the children of
 * its expandable rows, `unfold` levels deep. Answers in order, decoded.
 */
function runScenario(door) {
  const out = [];
  let unfolded = [];
  for (const c of scenario()) {
    const params = c.openUnfolded ? { ...c.params, open: unfolded } : c.params;
    const ans = JSON.parse(door(c.method, JSON.stringify({ params }), c.blobs ?? []));
    out.push(ans);
    let ids = c.unfold ? list(ans.rows).filter((r) => r.expandable).map((r) => r.id) : [];
    if (c.unfold) unfolded = [];
    for (let level = 0; level < (c.unfold ?? 0) && ids.length; level++) {
      unfolded.push(...ids);
      const kids = JSON.parse(door('children', JSON.stringify({ params: { ids } }), []));
      out.push(kids);
      ids = list(kids.nodes).flatMap((n) => list(n.children).filter((k) => k.expandable).map((k) => k.id));
    }
  }
  return out;
}

/** An empty JSON object and an empty array are the same table in Lua: the encoders of the VMs may write either. */
function plain(v) {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (keys.length === 0) return [];
    return Object.fromEntries(keys.map((k) => [k, plain(v[k])]));
  }
  return v;
}

function nvim() {
  try {
    execFileSync('nvim', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('wasmoon and Neovim give the same answers', () => {
  const compare = process.env.CASEDESK_WEB_COMPARE === '1';
  const have = nvim();
  test('every fixture, each view, unfolded, the catalog, a merge', { skip: !have && !compare && 'nvim is not on PATH' }, () => {
    assert.ok(have, 'CASEDESK_WEB_COMPARE=1 needs nvim on PATH');
    // the calls of the web side, recorded: Neovim answers the same ones in the same order (which children are asked
    // for depends on the answers before)
    const asked = [];
    const fromWeb = [];
    runScenario((m, req, blobs) => {
      const r = engine.call(m, req, blobs);
      assert.equal(r.code, null, r.text);
      asked.push({ m, req, blobs });
      fromWeb.push(r.text);
      return r.text;
    });
    const dir = mkdtempSync(join(tmpdir(), 'casedesk-web-'));
    try {
      const lua = join(dir, 'lua');
      for (const [name, source] of Object.entries(b.modules)) {
        const file = join(lua, ...name.split('.')) + '.lua';
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, source);
      }
      const blobFiles = [];
      const calls = asked.map(({ m, req, blobs }) => ({
        m,
        req,
        blobs: blobs.map((text) => {
          const f = join(dir, `blob${blobFiles.length + 1}.txt`);
          writeFileSync(f, text);
          blobFiles.push(f);
          return f.replaceAll('\\', '/');
        }),
      }));
      writeFileSync(join(dir, 'calls.json'), JSON.stringify(calls));
      const script = join(dir, 'door.lua');
      writeFileSync(
        script,
        [
          'local dir = _G.arg[1]',
          'package.path = dir .. "/lua/?.lua;" .. dir .. "/lua/?/init.lua;" .. package.path',
          'require("casedesk.web.vim_shim").install()',
          'local door = require("casedesk_web").door',
          'local function read(p) local f = assert(io.open(p, "rb")); local t = f:read("*a"); f:close(); return t end',
          'local calls = vim.json.decode(read(dir .. "/calls.json"))',
          'local out = {}',
          'for i, c in ipairs(calls) do',
          '  local blobs = {}',
          '  for k, p in ipairs(c.blobs) do blobs[k] = read(p) end',
          '  local raw = door(c.m, c.req, unpack(blobs))',
          '  out[i] = raw',
          'end',
          'local f = assert(io.open(dir .. "/out.json", "wb")); f:write(vim.json.encode(out)); f:close()',
        ].join('\n'),
      );
      execFileSync('nvim', ['--clean', '--headless', '-n', '-i', 'NONE', '-l', script, dir.replaceAll('\\', '/')], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 120_000,
      });
      const raw = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
      assert.equal(raw.length, fromWeb.length);
      for (let i = 0; i < raw.length; i++) {
        const nl = raw[i].indexOf('\n');
        assert.equal(raw[i].slice(0, nl), '', `call ${i} (${asked[i].m}) failed in Neovim: ${raw[i]}`);
        const web = JSON.parse(fromWeb[i].slice(fromWeb[i].indexOf('\n') + 1));
        assert.deepEqual(plain(JSON.parse(raw[i].slice(nl + 1))), plain(web), `call ${i}: ${asked[i].m} ${asked[i].req}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
