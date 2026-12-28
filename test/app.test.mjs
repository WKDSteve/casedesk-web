// The parts of casedesk.html that do not need a browser (src/app/util.js). Which extensions are logs and how a
// file's bytes become text the Lua core answers; test/engine.test.mjs checks those through the door.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { monthMarkdown, monthSummary } from '../src/app/util.js';
import { absolutePath, baseOf, SHAPES, shapeStrokes, columnName, fileKind, fitScale, joinPath, parentOf, zoomStep, fileTimes, findCaseFolders, findWorkRepos, formatNumber, formatSize, formatWhen, inPool, relativePath, listTree, pageLocale, KeyReader, keyName, knownRefs, linkKind, listFiles, pieces, readNavState, viewHash, viewTitle, sameNavView, NAV_VERSION, rangeOf, shiftAnchor, dayOffsets, hoursText, dayDate, zipRows, timeRangeOf, clockMinutes, workMinutes, chosenDoc, timeMatches, timeExportRows, timeCsv, timeMarkdown, MAX_TIME_DAYS, shiftFree, timeRequest, timelineLayout, timelineClock } from '../src/app/util.js';


describe('the files of a folder', () => {
  test('listFiles walks the folders, sorted by path; which are logs says the core', async () => {
    const file = (name) => ({ kind: 'file', name });
    const dir = (name, kids) => ({
      kind: 'directory',
      name,
      async *values() {
        yield* kids;
      },
    });
    const root = dir('assets', [file('b.log'), dir('sub', [file('a.txt'), file('x.png')]), file('a.log.gz'), file('a.log')]);
    assert.deepEqual((await listFiles(root)).map((l) => l.path), ['a.log', 'a.log.gz', 'b.log', 'sub/a.txt', 'sub/x.png']);
    assert.deepEqual((await listFiles(root, 0)).map((l) => l.path), ['a.log', 'a.log.gz', 'b.log']);
  });
});

describe('pieces', () => {
  test('byte spans over multi-byte text', () => {
    // "→" is three bytes: the span of "Scan" starts after it
    const label = '→ "Scan" #scan';
    assert.deepEqual(pieces(label, [[4, 10, 'CaselogText'], [11, 16, 'CaselogId']]), [
      { text: '→ ', group: null },
      { text: '"Scan"', group: 'CaselogText' },
      { text: ' ', group: null },
      { text: '#scan', group: 'CaselogId' },
    ]);
  });
  test('no spans, spans out of range, overlapping (the later wins)', () => {
    assert.deepEqual(pieces('abc', []), [{ text: 'abc', group: null }]);
    assert.deepEqual(pieces('abc', [[1, 99, 'X']]), [
      { text: 'a', group: null },
      { text: 'bc', group: 'X' },
    ]);
    assert.deepEqual(pieces('abcd', [[0, 4, 'A'], [1, 2, 'B']]), [
      { text: 'a', group: 'A' },
      { text: 'b', group: 'B' },
      { text: 'cd', group: 'A' },
    ]);
  });
  test('a span that cuts a character keeps the character whole', () => {
    assert.deepEqual(pieces('ä', [[0, 1, 'A']]), [{ text: 'ä', group: 'A' }]);
  });
});

describe('keys as Neovim reads them', () => {
  test('sequences, prefixes, a wrong second key starts over', () => {
    const k = new KeyReader();
    assert.deepEqual(k.feed(']'), { kind: 'pending' });
    assert.deepEqual(k.feed('e'), { kind: 'action', action: 'next_error' });
    assert.deepEqual(k.feed('z'), { kind: 'pending' });
    assert.deepEqual(k.feed('R'), { kind: 'action', action: 'open_all' });
    assert.deepEqual(k.feed('j'), { kind: 'action', action: 'down' });
    assert.deepEqual(k.feed('G'), { kind: 'action', action: 'last' });
    assert.deepEqual(k.feed('g'), { kind: 'pending' });
    assert.deepEqual(k.feed('g'), { kind: 'action', action: 'first' });
    assert.deepEqual(k.feed('<CR>'), { kind: 'action', action: 'toggle' });
    // `g` then `j`: no `gj`, so `j` alone counts
    k.feed('g');
    assert.deepEqual(k.feed('j'), { kind: 'action', action: 'down' });
    assert.deepEqual(k.feed('x'), { kind: 'none' });
    k.feed('t');
    k.reset();
    assert.deepEqual(k.feed('z'), { kind: 'pending' });
  });
  test('key names of keyboard events', () => {
    assert.equal(keyName({ key: 'Enter' }), '<CR>');
    assert.equal(keyName({ key: 'G', shiftKey: true }), 'G');
    assert.equal(keyName({ key: 'd', ctrlKey: true }), '<C-d>');
    assert.equal(keyName({ key: 'Shift' }), null);
    assert.equal(keyName({ key: 'e', altKey: true }), null);
    assert.equal(keyName({ key: 'F5' }), null);
  });
});

test('catalog links: URL, case, reference', () => {
  assert.deepEqual(linkKind('https://example.invalid/kb/1'), { kind: 'url', text: 'https://example.invalid/kb/1', href: 'https://example.invalid/kb/1' });
  assert.deepEqual(linkKind('case:4711'), { kind: 'case', text: '4711' });
  assert.deepEqual(linkKind('KB0012345'), { kind: 'ref', text: 'KB0012345' });
  assert.deepEqual(linkKind('javascript:alert(1)'), { kind: 'ref', text: 'javascript:alert(1)' });
});

test('catalog task and ticket: the task by its id, the ticket as a link or text', () => {
  assert.deepEqual(knownRefs({ task: 'casedesk.nvim/fix-x', ticket: 'TOSCA-00001' }), [
    { label: 'Task', kind: 'ref', text: 'casedesk.nvim/fix-x' },
    { label: 'Ticket', kind: 'ref', text: 'TOSCA-00001' },
  ]);
  assert.deepEqual(knownRefs({ ticket: 'https://example.invalid/browse/T-1' }), [
    { label: 'Ticket', kind: 'url', text: 'https://example.invalid/browse/T-1', href: 'https://example.invalid/browse/T-1' },
  ]);
  assert.deepEqual(knownRefs({ title: 'no refs' }), []);
});

describe('numbers and sizes', () => {
  test('are written as the language of the page writes them, not with a fixed point', () => {
    assert.equal(formatNumber(12345, 'de'), '12.345');
    assert.equal(formatNumber(12345, 'en'), '12,345');
    assert.equal(formatSize(1234567, 'de'), '1,2 MB');
    assert.equal(formatSize(1234567, 'en'), '1.2 MB');
    assert.equal(formatSize(1536, 'de'), '1,5 kB');
    assert.equal(formatSize(1023, 'de'), '1.023 B');
    assert.equal(formatSize(0, 'de'), '0 B');
  });
  test('the language is the one of the markup, German without one', () => {
    assert.equal(pageLocale({ documentElement: { lang: 'en' } }), 'en');
    assert.equal(pageLocale({ documentElement: { lang: '' } }), 'de');
    assert.equal(pageLocale(null), 'de');
  });
});

describe('the asset view', () => {
  test('fileKind: what is shown, what is only a copy', () => {
    assert.deepEqual(fileKind('screen.PNG'), { kind: 'image', mime: 'image/png', ext: 'png' });
    assert.equal(fileKind('01_architecture.svg').mime, 'image/svg+xml');
    assert.equal(fileKind('ToscaSupportInfo.txt').kind, 'text');
    assert.equal(fileKind('Error Details.docx').kind, 'office');
    assert.equal(fileKind('AnalysisReport(EditCase)_1.pdf').kind, 'pdf');
    assert.equal(fileKind('trace.zip').kind, 'archive');
    assert.equal(fileKind('noext').kind, 'other');
    // a name that is a key of Object.prototype is no type
    assert.equal(fileKind('x.constructor').kind, 'other');
  });

  test('listTree: folders before their files, numbers by value, no reading', async () => {
    const file = (name) => ({ kind: 'file', name });
    const dir = (name, kids) => ({
      kind: 'directory',
      name,
      async *values() {
        yield* kids;
      },
    });
    const root = dir('assets', [dir('10_x', [file('b.png')]), dir('2_x', [file('a.pdf'), dir('sub', [file('z.txt')])]), file('top.log')]);
    const tree = await listTree(root);
    assert.deepEqual(
      tree.map((e) => `${e.depth}:${e.path}`),
      ['0:2_x', '1:2_x/a.pdf', '1:2_x/sub', '2:2_x/sub/z.txt', '0:10_x', '1:10_x/b.png', '0:top.log'],
    );
    assert.equal(tree[0].kind, 'directory');
    assert.equal((await listTree(root, 0)).length, 3);
  });

  test('listTree: names that differ only by an accent keep their own files', async () => {
    const file = (name) => ({ kind: 'file', name });
    const dir = (name, kids) => ({
      kind: 'directory',
      name,
      async *values() {
        yield* kids;
      },
    });
    const tree = await listTree(dir('r', [dir('résumé', [file('y')]), dir('resume', [file('x')])]));
    const paths = tree.map((e) => e.path);
    // each folder is followed by its own file, never by the other's
    assert.equal(paths.indexOf('resume/x'), paths.indexOf('resume') + 1);
    assert.equal(paths.indexOf('résumé/y'), paths.indexOf('résumé') + 1);
  });
});

describe('the cases of the work repo', () => {
  const file = (name, lastModified = 0, fail = false) => ({
    kind: 'file',
    name,
    async getFile() {
      if (fail) throw Object.assign(new Error('gone'), { name: 'NotFoundError' });
      return { lastModified };
    },
  });
  const dir = (name, kids) => ({
    kind: 'directory',
    name,
    async *values() {
      yield* kids;
    },
  });
  const AREAS = [
    { name: 'SAP', dir: ['Cases', 'SAP_Support', 'Cases'], states: ['Open', 'Closed', 'T2'] },
    { name: 'CS', dir: ['Cases', 'CS'], states: ['Open', 'Closed', 'Solved'] },
  ];

  test('findCaseFolders: every folder below a state folder of each area, a missing area named', async () => {
    const root = dir('WKDBook-Tricentis', [
      dir('Cases', [
        dir('SAP_Support', [
          dir('Notes', [dir('999', [])]),
          dir('Cases', [dir('Open', [dir('1268054', []), file('README.md'), dir('_archive', [])]), dir('T2', [dir('1100000', [])]), dir('Elsewhere', [dir('5', [])])]),
        ]),
      ]),
      dir('Workflow', []),
    ]);
    const { found, missing } = await findCaseFolders(root, AREAS);
    assert.deepEqual(found.map((f) => `${f.area}/${f.state}/${f.name}`), ['SAP/Open/1268054', 'SAP/Open/_archive', 'SAP/T2/1100000']);
    assert.equal(found[0].handle.name, '1268054');
    assert.deepEqual(missing, ['Cases/CS']);
  });

  test('findWorkRepos: the work repo, a folder above it, and never a case', async () => {
    const repo = dir('Work', [dir('Cases', [dir('CS', [])]), dir('Workflow', [])]);
    const names = async (d) => (await findWorkRepos(d, AREAS, '.case.json')).map((x) => x.name);
    assert.deepEqual(await names(repo), ['Work']);
    assert.deepEqual(await names(dir('repos', [dir('other', [dir('Cases', [])]), repo])), ['Work']);
    assert.deepEqual(await names(dir('disk', [dir('repos', [repo])])), ['Work']);
    // a folder that cannot be read hides neither the repo beside it nor a case
    const locked = { kind: 'directory', name: 'locked', async *values() { throw new Error('locked'); } };
    assert.deepEqual(await names(dir('repos', [locked, repo])), ['Work']);
    assert.deepEqual(await names(dir('1268054', [])), []);
    assert.deepEqual(await names(dir('1268054', [dir('assets', [file('a.log')])])), []);
    assert.deepEqual(await names(dir('1268054', [dir('Cases', [dir('Open', [])])])), []);
    // the sidecar says that it is a case, whatever lies in it
    assert.deepEqual(await names(dir('1268054', [file('.case.json'), dir('Cases', [dir('CS', [])])])), []);
  });

  test('fileTimes: every file with its time, deep folders up to the limit, a file that went away left out', async () => {
    const c = dir('1268054', [file('Summary.md', 5), file('.case.json', 9), dir('Research', [file('Notes.md', 7), dir('deep', [file('x.md', 8)])]), file('gone.md', 1, true)]);
    assert.deepEqual(await fileTimes(c), [['Summary.md', 5], ['.case.json', 9], ['Research/Notes.md', 7], ['Research/deep/x.md', 8]]);
    assert.deepEqual(await fileTimes(c, 1), [['Summary.md', 5], ['.case.json', 9], ['Research/Notes.md', 7]]);
  });

  test('inPool: results in order, never more than the limit at once, each one counted', async () => {
    let running = 0;
    let most = 0;
    const counted = [];
    const out = await inPool(
      [5, 1, 4, 2, 3],
      2,
      async (n, i) => {
        running++;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, n));
        running--;
        return `${i}:${n}`;
      },
      (done) => counted.push(done),
    );
    assert.deepEqual(out, ['0:5', '1:1', '2:4', '3:2', '4:3']);
    assert.equal(most, 2);
    assert.deepEqual(counted, [1, 2, 3, 4, 5]);
    assert.deepEqual(await inPool([], 8, async () => 1), []);
  });

  test('formatWhen: date and time as the language of the page writes them', () => {
    const t = Date.UTC(2026, 10, 30, 16, 45);
    assert.match(formatWhen(t, 'de'), /^\d{2}\.\d{2}\.2026, \d{2}:45$/);
    assert.match(formatWhen(t, 'en'), /Nov.*2026/);
  });
});

describe('documents in the preview', () => {
  test('columnName: A, Z, AA, AZ, BA, XFD', () => {
    assert.deepEqual([1, 26, 27, 52, 53, 16384].map(columnName), ['A', 'Z', 'AA', 'AZ', 'BA', 'XFD']);
  });

  test('relativePath: a picture a Markdown file names, seen from its folder; no address, no way out of the root', () => {
    assert.equal(relativePath('notes/a.md', 'img/x.png'), 'notes/img/x.png');
    assert.equal(relativePath('notes/a.md', './img/x.png'), 'notes/img/x.png');
    assert.equal(relativePath('notes/sub/a.md', '../x.png'), 'notes/x.png');
    assert.equal(relativePath('a.md', 'my%20shot.png'), 'my shot.png');
    assert.equal(relativePath('a.md', 'bad%zz.png'), 'bad%zz.png', 'a % that starts no escape stays');
    assert.equal(relativePath('a.md', 'x.png?v=1#top'), 'x.png');
    assert.equal(relativePath('notes/a.md', '/root.png'), 'root.png');
    for (const t of ['https://e.invalid/x.png', 'data:image/png;base64,AA', '//host/x.png', 'javascript:alert(1)', '', '../../x.png']) {
      assert.equal(relativePath('notes/a.md', t), null, t);
    }
  });

  test('absolutePath: Windows form with \\ for a Windows place, / otherwise; nothing without a place or out of the repo', () => {
    const rel = 'SAP-Support/300001/assets/00_a/log.txt';
    assert.equal(absolutePath('E:\\repos\\Work', rel), 'E:\\repos\\Work\\SAP-Support\\300001\\assets\\00_a\\log.txt');
    assert.equal(absolutePath('E:/repos/Work/', rel), 'E:\\repos\\Work\\SAP-Support\\300001\\assets\\00_a\\log.txt', 'a drive letter is Windows, / turned');
    assert.equal(absolutePath('C:\\', 'a/b.log'), 'C:\\a\\b.log');
    assert.equal(absolutePath('\\\\server\\share\\Work', 'a/b.log'), '\\\\server\\share\\Work\\a\\b.log');
    assert.equal(absolutePath('/home/me/Work/', rel), '/home/me/Work/SAP-Support/300001/assets/00_a/log.txt');
    assert.equal(absolutePath('/', 'a/./b.log'), '/a/b.log');
    assert.equal(absolutePath('  /w  ', ''), '/w');
    for (const base of ['', '   ', null, undefined]) assert.equal(absolutePath(base, rel), null, String(base));
    assert.equal(absolutePath('/w', 'a/../../x'), null);
  });
});

describe('writing into the case and zoom', () => {
  test('paths: parent, base, joined', () => {
    assert.equal(parentOf('assets/sub/a.txt'), 'assets/sub');
    assert.equal(parentOf('a.txt'), '');
    assert.equal(baseOf('assets/sub/a.txt'), 'a.txt');
    assert.equal(joinPath('assets', '', 'sub', 'a.txt'), 'assets/sub/a.txt');
  });

  test('zoom steps of a fifth between 5 % and 800 %; the fit never enlarges', () => {
    assert.equal(zoomStep(1, 1), 1.25);
    assert.equal(zoomStep(1, -1), 0.8);
    assert.equal(zoomStep(8, 1), 8);
    assert.equal(zoomStep(0.05, -1), 0.05);
    assert.equal(fitScale(100, 50, 400, 400), 1);
    assert.equal(fitScale(2000, 1000, 500, 500), 0.25);
    assert.equal(fitScale(0, 0, 500, 500), 1);
  });

  test('whiteboard shapes are strokes: a line, a closed rectangle, an arrow as shaft and head', () => {
    const [line] = shapeStrokes('line', 0, 0, 16, 0);
    assert.deepEqual(line, [0, 0, 0.5, 8, 0, 0.5, 16, 0, 0.5]);
    const rect = shapeStrokes('rect', 0, 0, 8, 8);
    assert.equal(rect.length, 1);
    assert.deepEqual(rect[0].slice(0, 3), rect[0].slice(-3), 'the rectangle closes');
    assert.equal(rect[0].length / 3, 5);
    const arrow = shapeStrokes('arrow', 0, 0, 120, 0);
    assert.equal(arrow.length, 2);
    const head = arrow[1];
    assert.ok(head.some((v, i) => i % 3 === 0 && v === 120), 'the head meets the tip');
    assert.ok(head[1] * head.at(-2) < 0, 'one barb on each side');
    assert.deepEqual(shapeStrokes('line', 5, 5, 5, 5), [], 'a click draws no shape');
    assert.deepEqual(shapeStrokes('circle', 0, 0, 9, 9), []);
    assert.deepEqual(SHAPES, ['line', 'rect', 'arrow']);
  });
});

describe('the entries of the browser history', () => {
  const caseState = { cd: NAV_VERSION, view: 'assets', folder: 'f-1', token: 't-1', ident: { area: 'SAP', short: '1571772', repoPath: 'SAP/Open/1571772' }, section: 'diagrams', file: 'Research/Diagrams/flow.png' };

  test('a state comes back as it was written, and only the views the page knows', () => {
    assert.deepEqual(readNavState(caseState), caseState);
    assert.deepEqual(readNavState({ cd: NAV_VERSION, view: 'start', folder: 'f-1' }), { cd: NAV_VERSION, view: 'start' });
    assert.deepEqual(readNavState({ cd: NAV_VERSION, view: 'logs', token: 't', logs: ['a.log', 7, 'b.log'] }), { cd: NAV_VERSION, view: 'logs', folder: null, token: 't', ident: null, logs: ['a.log', 'b.log'] });
    assert.deepEqual(readNavState({ cd: NAV_VERSION, view: 'stream', folder: 'f', stream: -1 }).stream, 0);
    assert.equal(readNavState({ cd: NAV_VERSION, view: 'assets', folder: 'f', section: '../x' }).section, 'assets');
  });

  test('what is not an entry of this page is none', () => {
    for (const raw of [null, 'start', {}, { view: 'start' }, { cd: 2, view: 'start' }, { cd: NAV_VERSION, view: 'settings' }]) assert.equal(readNavState(raw), null);
    // a view of a case without its folder, logs without a log, an area without a name
    assert.equal(readNavState({ cd: NAV_VERSION, view: 'case' }), null);
    // the knowledge: the file on show, nothing of what was looked for, and none of it in the address
    const know = readNavState({ cd: NAV_VERSION, view: 'knowledge', file: 'Workflow/a.md', name: 'x', text: 'y' });
    assert.deepEqual(know, { cd: NAV_VERSION, view: 'knowledge', file: 'Workflow/a.md' });
    assert.equal(viewHash(know), '#view=knowledge');
    assert.equal(readNavState({ cd: NAV_VERSION, view: 'logs', folder: 'f', logs: [] }), null);
    assert.equal(readNavState({ cd: NAV_VERSION, view: 'area', area: '' }), null);
  });

  test('the address and the title name the view, never the case, a path or a file', () => {
    const hash = viewHash(caseState);
    const title = viewTitle(caseState);
    assert.equal(hash, '#view=assets&section=diagrams');
    assert.equal(title, 'casedesk · Diagramme');
    for (const secret of ['1571772', 'SAP', 'flow', 'Research', 'f-1', 't-1']) {
      assert.ok(!hash.includes(secret), `${secret} in ${hash}`);
      assert.ok(!title.includes(secret), `${secret} in ${title}`);
    }
    assert.equal(viewHash({ view: 'area', area: 'SAP' }), '#view=area');
    assert.equal(viewHash({ view: 'assets', section: 'assets' }), '#view=assets');
    assert.equal(viewHash({ view: 'nothing' }), '#view=start');
    assert.equal(viewTitle({ view: 'start' }), 'casedesk');
    assert.equal(viewTitle({ view: 'logs' }), 'casedesk · Logs');
  });

  test('the same view drawn again is the same entry; another file of the assets is another', () => {
    assert.ok(sameNavView(caseState, { ...caseState }));
    assert.ok(!sameNavView(caseState, { ...caseState, file: 'Research/Diagrams/other.png' }));
    assert.ok(!sameNavView(caseState, { ...caseState, token: 't-2' }));
    assert.ok(!sameNavView(null, caseState));
  });
});

describe('the timeline of a log', () => {
  const H = 3600000;
  /** An invented model: four columns of an hour from 22:00 over midnight, two logs, an error and a gap. */
  const T = {
    mode: 'original',
    from: 22 * H,
    to: 26 * H,
    step: H,
    buckets: [
      { from: 22 * H, n: 4, errors: 1, warns: 0, by_tag: { A: 3, B: 1 } },
      { from: 23 * H, n: 0, errors: 0, warns: 0 },
      { from: 24 * H, n: 2, errors: 0, warns: 2, by_tag: { B: 2 } },
      { from: 25 * H, n: 1, errors: 0, warns: 0, by_tag: { A: 1 } },
    ],
    max: 4,
    tags: ['A', 'B'],
    events: [
      { kind: 'error', t: 22 * H + 30 * 60000, pos: 2, text: 'boom', count: 1 },
      { kind: 'gap', t: 22 * H + 45 * 60000, t_end: 24 * H, pos: 4, text: '1 h 15 min', count: 1 },
    ],
    total: 7,
  };

  test('a lane per log with its bars, the errors and warnings, the marks, the axis with the day at midnight', () => {
    const lay = timelineLayout(T, { labels: 4 });
    assert.deepEqual(lay.lanes.map((l) => l.tag), ['A', 'B']);
    assert.deepEqual(lay.lanes[0].bars.map((b) => [b.i, b.n, b.x, b.w, b.h]), [[0, 3, 0, 25, 100], [3, 1, 75, 25, (1 / 3) * 100]]);
    assert.deepEqual(lay.lanes[1].bars.map((b) => [b.i, b.n]), [[0, 1], [2, 2]]);
    assert.deepEqual(lay.levels.map((l) => [l.i, l.kind]), [[0, 'error'], [2, 'warn']]);
    assert.deepEqual(lay.marks.map((m) => [m.kind, m.x, m.pos]), [['error', 12.5, 2], ['gap', 18.75, 4]]);
    assert.deepEqual(lay.ticks.map((k) => k.text), ['01.01. 22:00', '23:00', '02.01. 00:00', '01:00']);
  });

  test('one lane without logs; nothing without columns; a log without dates, and the time since the first entry', () => {
    const one = timelineLayout({ ...T, tags: undefined });
    assert.deepEqual(one.lanes.map((l) => [l.tag, l.bars.length]), [[null, 3]]);
    assert.deepEqual(timelineLayout({ buckets: [] }), { lanes: [], levels: [], marks: [], ticks: [] });
    assert.equal(timelineClock(25 * H, 'original', { undated: true, withDay: true }), 'Tag 2 01:00');
    assert.equal(timelineClock(65 * 60000, 'relative', { withDay: true }), '+1:05');
    assert.equal(timelineClock(22 * H, 'utc'), '22:00');
  });
});

describe('the work time', () => {
  test('a day, its week from Monday, a free range of at most MAX_TIME_DAYS; nothing else', () => {
    assert.deepEqual(timeRangeOf('day', '2026-12-03'), { since: '2026-12-03', until: '2026-12-03' });
    assert.deepEqual(timeRangeOf('week', '2026-12-03'), { since: '2026-11-30', until: '2026-12-06' });
    assert.deepEqual(timeRangeOf('free', '2026-12-01', '2026-12-10'), { since: '2026-12-01', until: '2026-12-10' });
    assert.equal(timeRangeOf('free', '2026-01-01', '2026-03-04'), null, `more than ${MAX_TIME_DAYS} days`);
    assert.deepEqual(timeRangeOf('free', '2026-01-01', '2026-03-03'), { since: '2026-01-01', until: '2026-03-03' }, `exactly ${MAX_TIME_DAYS} days`);
    assert.equal(timeRangeOf('free', '2026-12-10', '2026-12-01'), null);
    assert.equal(timeRangeOf('month', '2026-12-03'), null);
    assert.equal(timeRangeOf('day', '2026-02-30'), null);
  });

  test('a free range moves by its own length, both ends; a day by one day', () => {
    assert.deepEqual(shiftFree('2026-12-01', '2026-12-10', -1), { since: '2026-11-21', until: '2026-11-30' });
    assert.deepEqual(shiftFree('2026-12-01', '2026-12-10', 1), { since: '2026-12-11', until: '2026-12-20' });
    assert.deepEqual(shiftFree('2026-03-01', '2026-03-01', -1), { since: '2026-02-28', until: '2026-02-28' });
    assert.deepEqual(shiftFree('x', '2026-03-01', 1), { since: 'x', until: '2026-03-01' });
  });

  test('a time of day in minutes, 24:00 the end of the day', () => {
    assert.deepEqual(['00:00', '09:15', '24:00'].map(clockMinutes), [0, 555, 1440]);
    for (const bad of ['9:15', '24:01', '10:60', '', null]) assert.equal(clockMinutes(bad), null, String(bad));
  });

  test('counts each minute of work once, however the entries overlap', () => {
    const w = (start, end, type = 'work') => ({ type, start, end });
    assert.equal(workMinutes([]), 0);
    assert.equal(workMinutes([w('09:00', '10:00'), w('11:00', '11:30')]), 90);
    // two entered by hand over each other, one inside another, one touching: 08:00-12:00 once
    assert.equal(workMinutes([w('09:00', '11:00'), w('08:00', '10:00'), w('09:30', '09:45'), w('11:00', '12:00')]), 240);
    // time away and a pause are no work; a broken or empty entry counts nothing
    assert.equal(workMinutes([w('09:00', '10:00'), w('09:00', '12:00', 'away'), w('10:00', '10:00'), w('x', '11:00')]), 60);
    assert.equal(workMinutes([{ type: 'work', all_day: true }, w('09:00', '10:00')]), 1440);
  });

  test('the document of the entries chosen keeps every day of the range', () => {
    const doc = { schema: 'time-blocks/1', source: 'casedesk', days: ['2026-12-02', '2026-12-03'], entries: [{ key: 'a' }, { key: 'b' }, { key: 'c' }] };
    const out = chosenDoc(doc, new Set([0, 2]));
    assert.deepEqual(out.entries.map((e) => e.key), ['a', 'c']);
    assert.deepEqual(out.days, doc.days);
    assert.equal(doc.entries.length, 3, 'the document shown stays as it is');
    assert.deepEqual(chosenDoc(doc, new Set()).entries, []);
  });

  test('the filter: every word in title, case, note or kind, case ignored', () => {
    const e = { type: 'work', title: 'Erfundener Fall', note: 'Anruf Kunde' };
    const words = { work: 'Arbeitszeit' };
    assert.equal(timeMatches(e, 'SAP/2000001', '', words), true);
    assert.equal(timeMatches(e, 'SAP/2000001', '  2000001 anruf ', words), true);
    assert.equal(timeMatches(e, 'SAP/2000001', 'arbeitszeit erfunden', words), true);
    assert.equal(timeMatches(e, 'SAP/2000001', 'anruf cs/42', words), false);
    assert.equal(timeMatches({ type: 'break' }, null, 'pause', { break: 'Pause' }), true);
  });

  test('the export: CSV for a spreadsheet, a formula disarmed; Markdown with its sum', () => {
    const entries = [
      { date: '2026-12-03', start: '09:00', end: '10:30', type: 'work', title: 'Fall eins', certainty: 'measured', note: '=HYPERLINK("x")' },
      { date: '2026-12-03', start: '00:00', end: '24:00', all_day: true, type: 'absence', note: 'Urlaub; ganz | lang' },
      { date: '2026-12-04', start: '13:00', end: '13:45', type: 'work', title: 'Fall zwei', certainty: 'manual', note: 'Zeile\neins' },
    ];
    const rows = timeExportRows(entries, ['SAP/1', null, 'CS/42'], [2, 0, 1], { work: 'Arbeitszeit', absence: 'Abwesenheit' }, { measured: 'gemessen', manual: 'nachgetragen' });
    assert.deepEqual(rows.map((r) => [r.date, r.start, r.minutes, r.case, r.kind, r.certainty]), [
      ['2026-12-04', '13:00', 45, 'CS/42', 'Arbeitszeit', 'nachgetragen'],
      ['2026-12-03', '09:00', 90, 'SAP/1', 'Arbeitszeit', 'gemessen'],
      ['2026-12-03', '', null, '', 'Abwesenheit', ''],
    ]);
    const csv = timeCsv(rows);
    assert.ok(csv.startsWith('\uFEFFDatum;Von;Bis;Minuten;Art;Fall;Titel;Sicherheit;Notiz\r\n'));
    const lines = csv.slice(1).split('\r\n');
    assert.equal(lines.length, 5, 'header, three rows, the empty end');
    assert.equal(lines[1], '2026-12-04;13:00;13:45;45;Arbeitszeit;CS/42;Fall zwei;nachgetragen;"Zeile\neins"');
    assert.equal(lines[2], '2026-12-03;09:00;10:30;90;Arbeitszeit;SAP/1;Fall eins;gemessen;"\'=HYPERLINK(""x"")"');
    assert.equal(lines[3], '2026-12-03;;;;Abwesenheit;;;;"Urlaub; ganz | lang"');
    const md = timeMarkdown(rows, 'Arbeitszeit 3.12.2026 – 4.12.2026');
    assert.match(md, /^# Arbeitszeit 3\.12\.2026 – 4\.12\.2026\n\n\| Datum \| Von \|/);
    assert.match(md, /\| Zeile eins \|/);
    assert.match(md, /\| Urlaub; ganz \\\| lang \|/);
    assert.match(md, /\nSumme: Arbeitszeit 2:15 \(3 Einträge\)\n$/);
  });

  test('the sum of the Markdown export counts a minute once per kind and day, time away apart', () => {
    const e = (date, start, end, type) => ({ date, start, end, type });
    const entries = [
      e('2026-12-03', '09:00', '10:00', 'work'),
      e('2026-12-03', '09:30', '10:30', 'work'),
      e('2026-12-03', '12:00', '15:00', 'away'),
      // the same hours on another day count again
      e('2026-12-04', '09:00', '10:00', 'work'),
    ];
    const rows = timeExportRows(entries, [], [0, 1, 2, 3], { work: 'Arbeitszeit', away: 'Abwesend' });
    assert.match(timeMarkdown(rows, 'x'), /\nSumme: Arbeitszeit 2:30 · Abwesend 3:00 \(4 Einträge\)\n$/);
    assert.match(timeMarkdown([], 'x'), /\nSumme: 0:00 \(0 Einträge\)\n$/);
  });

  test('the entry of the view: a range of days, no case', () => {
    assert.deepEqual(readNavState({ cd: NAV_VERSION, view: 'time', kind: 'week', anchor: '2026-12-03', folder: 'f' }), { cd: NAV_VERSION, view: 'time', kind: 'week', anchor: '2026-12-03' });
    assert.deepEqual(readNavState({ cd: NAV_VERSION, view: 'time', kind: 'year', until: '2026-12-31' }), { cd: NAV_VERSION, view: 'time', kind: 'day' });
    assert.equal(viewHash({ view: 'time' }), '#view=time');
    assert.equal(viewTitle({ view: 'time' }), 'casedesk · Arbeitszeit');
  });
});

describe('the ranges of the numbers', () => {
  test('a week from Monday, a month, a quarter, a year around a day; a free range up to its limit', () => {
    assert.deepEqual(rangeOf('week', '2026-12-10'), { since: '2026-12-07', until: '2026-12-13' });
    assert.deepEqual(rangeOf('week', '2026-12-13'), { since: '2026-12-07', until: '2026-12-13' });
    assert.deepEqual(rangeOf('month', '2026-02-10'), { since: '2026-02-01', until: '2026-02-28' });
    assert.deepEqual(rangeOf('quarter', '2026-11-10'), { since: '2026-10-01', until: '2026-12-31' });
    assert.deepEqual(rangeOf('year', '2026-11-10'), { since: '2026-01-01', until: '2026-12-31' });
    assert.deepEqual(rangeOf('free', '2026-12-01', '2026-12-03'), { since: '2026-12-01', until: '2026-12-03' });
    assert.equal(rangeOf('free', '2026-12-03', '2026-12-01'), null);
    assert.equal(rangeOf('free', '2020-01-01', '2026-12-01'), null, 'more than 1,100 days');
    assert.equal(rangeOf('month', '2026-02-30'), null);
    assert.equal(rangeOf('decade', '2026-12-01'), null);
    assert.equal(dayDate('1.12.2026'), null);
  });

  test('one range back and on', () => {
    assert.equal(shiftAnchor('week', '2026-12-10', -1), '2026-12-03');
    assert.equal(shiftAnchor('month', '2026-01-31', -1), '2025-12-01');
    assert.equal(shiftAnchor('quarter', '2026-11-10', 1), '2027-01-01');
    assert.equal(shiftAnchor('year', '2026-11-10', -1), '2025-01-01');
    assert.equal(shiftAnchor('free', '2026-12-01', 1, '2026-12-03'), '2026-12-04');
  });

  test('an offset for every day, and hours of minutes', () => {
    const o = dayOffsets('2026-12-01', '2026-12-03');
    assert.deepEqual(Object.keys(o), ['2026-12-01', '2026-12-02', '2026-12-03']);
    for (const v of Object.values(o)) assert.ok(Number.isInteger(v));
    assert.equal(hoursText(150), '2:30');
    assert.equal(hoursText(5), '0:05');
    assert.equal(hoursText(-3), '0:00');
  });
});

describe('the rows of a zip', () => {
  test('each folder once before its first member, members at their depth', () => {
    const rows = zipRows([{ path: 'a/b/c.txt' }, { path: 'a/b/d.txt' }, { path: 'a/e.txt' }, { path: 'f.txt' }]);
    assert.deepEqual(
      rows.map((r) => `${r.kind[0]} ${r.depth} ${r.name}`),
      ['d 0 a', 'd 1 b', 'f 2 c.txt', 'f 2 d.txt', 'f 1 e.txt', 'f 0 f.txt'],
    );
    assert.equal(rows[2].entry.path, 'a/b/c.txt');
    assert.deepEqual(zipRows([]), []);
  });
});

describe('timeRequest: a request of tasks-web for the work time, field by field', () => {
  test('a day, a range, the defaults; every field that is wrong is named', () => {
    assert.deepEqual(timeRequest({ what: 'time-entries', since: '2026-12-03', until: '2026-12-03' }), {
      ok: true, since: '2026-12-03', until: '2026-12-03', mode: 'merged', away: false, breaks: false, notes: false,
    });
    assert.deepEqual(timeRequest({ what: 'time-entries', since: '2026-12-01', until: '2026-12-07', mode: 'exact', away: true, breaks: true, notes: true }), {
      ok: true, since: '2026-12-01', until: '2026-12-07', mode: 'exact', away: true, breaks: true, notes: true,
    });
    const bad = (d) => timeRequest({ what: 'time-entries', since: '2026-12-01', until: '2026-12-01', ...d }).message;
    assert.match(bad({ what: 'tasks' }), /^what/);
    assert.match(bad({ since: '2026-02-30' }), /^since/);
    assert.match(bad({ until: '1.12.2026' }), /^until/);
    assert.match(bad({ since: '2026-12-02' }), /range/, 'until before since');
    assert.match(bad({ since: '2026-01-01', until: '2026-03-04' }), new RegExp(String(MAX_TIME_DAYS)));
    assert.match(bad({ mode: 'fine' }), /^mode/);
    assert.match(bad({ notes: 'yes' }), /^notes/);
    assert.match(bad({ away: 1 }), /^away/);
    assert.equal(timeRequest(null).ok, false);
  });
});

test('monthSummary: cases, hours and hours per case of hand-written entries', () => {
  const e = (start, end, title) => ({ start, end, title });
  const entries = [e('09:00', '11:00', 'Case123456'), e('11:00', '12:00', 'Meeting'), e('13:00', '14:00', 'Case654321'), e('14:00', '15:00', 'x')];
  const cases = [null, null, 'SAP/654321', 'SAP/123456'];
  assert.deepEqual(monthSummary(entries, cases), { cases: 2, minutes: 300, perCase: 120, byCase: [['123456', 180], ['654321', 60]] });
  assert.match(monthMarkdown(entries, cases, 'Juli.md'), /- Fälle: 2\n- Stunden gesamt: .*\n- Schnitt je Fall: /);
  assert.equal(monthSummary([], []).perCase, 0);
});

