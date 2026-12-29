// The pages as the build makes them: the committed files are the build of these sources, the shell loads nothing, the
// policy forbids every request, every part is there; the bundle holds what the core needs and the shim knows every
// `vim.*` name the bundled modules use.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import { LuaFactory } from 'wasmoon';
import { CSP_WASM_WORKER, verify, verifyShell } from 'appkit-web/pack';
import { bundle, moduleName, root, vimNames } from '../build/bundle.mjs';
import { APP_PART_IDS, APP_SCRIPTS, CASE_CSP, CASE_PART_IDS, classic, LAZY_VIEWS, lazyNames, lazySource, lex, PAGES, PART_IDS, pages, significant, slim, slimChecked, sums, iconLinks } from '../build/pack.mjs';
import { WebEngine } from '../src/engine.js';

const built = await pages();

describe('the pages', () => {
  test('the files in the repository are the build of these sources (run "pnpm build")', () => {
    for (const name of PAGES) assert.ok(readFileSync(join(root, name), 'utf8') === built[name], `${name} is out of date`);
    assert.equal(readFileSync(join(root, 'SHA256SUMS'), 'utf8'), sums(built));
  });

  test('the same sources give the same file', async () => {
    const again = await pages();
    for (const name of PAGES) assert.ok(again[name] === built[name], name);
  });

  test('engine-check.html: a shell that loads nothing, the policy of an engine page, every part once', () => {
    const html = built['engine-check.html'];
    assert.deepEqual(verifyShell(html, { partIds: PART_IDS }), []);
    assert.ok(html.includes(`content="${CSP_WASM_WORKER}"`));
    assert.match(CSP_WASM_WORKER, /connect-src 'none'/);
    for (const id of PART_IDS) {
      assert.equal(html.split(`<script id="${id}" type="application/octet-stream">`).length, 2, id);
    }
  });

  test('casedesk.html carries its icon for main.js: the SVG for the tab, the PNG for a page installed from the browser', () => {
    const html = built['casedesk.html'];
    const page = JSON.parse(html.match(/const PAGE = (\{.*?\});\n/)[1]);
    const [svg, png] = page.icons;
    assert.equal(svg.type, 'image/svg+xml');
    assert.equal(decodeURIComponent(svg.href.replace('data:image/svg+xml,', '')), readFileSync(join(root, 'src', 'app', 'favicon.svg'), 'utf8').trim());
    assert.deepEqual([png.type, png.sizes], ['image/png', '192x192']);
    assert.deepEqual(Buffer.from(png.href.replace('data:image/png;base64,', ''), 'base64'), readFileSync(join(root, 'src', 'app', 'icon-192.png')));
    // The kit lets no href into the markup: the links come from the script, the shell still loads nothing.
    assert.deepEqual(verifyShell(html, { partIds: CASE_PART_IDS }), []);
  });

  test('iconLinks makes data: URLs only, and the namespace of the SVG is no URL in the page', () => {
    const links = iconLinks('<svg xmlns="http://www.w3.org/2000/svg"/>\n', Buffer.from([1, 2]));
    assert.ok(links.every((l) => l.href.startsWith('data:')));
    assert.doesNotMatch(links[0].href, /http:\/\//);
    assert.equal(links[1].href, 'data:image/png;base64,AQI=');
  });

  test('casedesk.html: a shell that loads nothing, the policy of an engine page, the three engine parts and the view References', () => {
    const html = built['casedesk.html'];
    assert.deepEqual(verifyShell(html, { partIds: CASE_PART_IDS }), []);
    // the policy of an engine page and nothing more than playing what the page itself read from the disk
    assert.equal(CASE_CSP, `${CSP_WASM_WORKER}; media-src blob:`);
    assert.ok(html.includes(`content="${CASE_CSP}"`));
    for (const id of CASE_PART_IDS) {
      assert.equal(html.split(`<script id="${id}" type="application/octet-stream">`).length, 2, id);
    }
    // no test log in the page: its logs come from the folder picked
    assert.ok(!html.includes('<script id="fixture"'));
    // the page keeps its handles in the one database of casedesk-web
    assert.match(html, /idbKeyValue\(indexedDB, 'casedesk-web'\)/);
  });

  test('the lazy views: each a factory, fed with exactly the names its comment "global" asks main.js for', () => {
    const main = readFileSync(join(root, 'src', 'app', 'main.js'), 'utf8');
    const calls = new Map([...main.matchAll(/lazyView\('(\w+)', \(\) => \(\{ ([^}]+) \}\)\)/g)].map((m) => [m[1], m[2].split(',').map((n) => n.trim())]));
    assert.deepEqual([...calls.keys()].sort(), [...LAZY_VIEWS].sort(), 'main.js opens every lazy view, and only those');
    for (const id of LAZY_VIEWS) {
      const names = lazyNames(id, readFileSync(join(root, 'src', 'app', `${id}.js`), 'utf8'));
      assert.deepEqual(calls.get(id), names, id);
      const source = lazySource(id, { REPORT_CHECK: 'return {}', NEWCASE_LUA: 'return {}', NEWCASE_SOURCES: '{}', CASEMOVE_LUA: 'return {}', CASEMOVE_RULES: 'return {}', WORKLINES_LUA: 'return {}', CATALOGSEED_LUA: 'return {}' });
      assert.match(source, /^window\.casedeskView = \(ctx\) => \{\nconst \{ h, /, id);
      assert.ok(source.includes(`const ${id.toUpperCase()}_CSS = "/* The view `), `${id}: the style is inside`);
      // run with the names it asks for, it gives back its view
      const page = { casedeskView: null };
      new Function('window', 'document', source)(page, { head: { append() {} } });
      const view = page.casedeskView(Object.fromEntries(names.map((n) => [n, n === 'h' ? () => ({}) : undefined])));
      assert.equal(typeof view, 'object', id);
      assert.ok(Object.values(view).every((f) => typeof f === 'function'), `${id}: its VIEW holds functions`);
    }
  });

  test('a lazy view assigns none of the names main.js hands in: they come as constants, the assignment would throw', () => {
    for (const id of LAZY_VIEWS) {
      const js = readFileSync(join(root, 'src', 'app', `${id}.js`), 'utf8');
      for (const n of lazyNames(id, js)) {
        const at = js.match(new RegExp(`(?:^|[^.\\w$])${n.replace('$', '\\$')}\\s*(?:[-+*/]?=(?![=>])|\\+\\+|--)`, 'm'));
        assert.equal(at, null, `${id}.js assigns ${n}`);
      }
    }
  });

  test('main.js uses no name that lives in a lazy view only (a section moved out leaves its helpers behind)', () => {
    const main = readFileSync(join(root, 'src', 'app', 'main.js'), 'utf8');
    const declared = (js) => new Set([...js.matchAll(/^(?:async\s+)?function\s+(\w+)|^const\s+(\w+)\s*=\s*(?:async\s*)?\(/gm)].map((m) => m[1] ?? m[2]));
    const own = declared(main);
    for (const id of LAZY_VIEWS) {
      for (const n of declared(readFileSync(join(root, 'src', 'app', `${id}.js`), 'utf8'))) {
        if (own.has(n) || n === 'VIEW') continue;
        assert.equal(new RegExp(`(?:^|[^.\\w$'])${n}\\(`, 'm').test(main.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '')), false, `main.js uses ${n}, which only ${id}.js declares`);
      }
    }
  });

  test('no element of the page takes the id of a part: getElementById would find it instead of the part', () => {
    const sources = APP_SCRIPTS.map((p) => readFileSync(join(root, ...p), 'utf8')).concat(LAZY_VIEWS.map((id) => readFileSync(join(root, 'src', 'app', `${id}.js`), 'utf8')));
    const ids = new Set(sources.flatMap((js) => [...js.matchAll(/\bid: '([\w-]+)'/g)].map((m) => m[1])));
    assert.ok(ids.has('numbers') && ids.has('refs-view'), 'the scan finds the ids of the views');
    for (const id of CASE_PART_IDS) assert.ok(!ids.has(id), `an element has the id of the part "${id}"`);
  });

  test('probe.html: no URL but the one of its CSP test, a policy that forbids requests', () => {
    const html = built['probe.html'];
    assert.deepEqual(verify(html, { allowUrls: ['https://example.invalid/'] }), []);
    assert.notDeepEqual(verify(html), [], 'without the allowance its CSP test address is refused');
    assert.match(html, /connect-src 'none'/);
    assert.match(html, /indexedDB\.open\("casedesk-web", 1\)/);
  });

  test('every source that goes into a page is checked out with LF on every machine', () => {
    const inputs = [
      'probe/probe.src.html',
      'src/engine-check.css',
      'src/engine-check.js',
      'src/engine.js',
      'src/client.js',
      'src/app/util.js',
      'src/app/main.js',
      'src/app/app.css',
      'src/worker.js',
      'src/casedesk_web.lua',
      'engine.lock',
    ];
    const out = execFileSync('git', ['-C', root, 'check-attr', 'eol', 'text', '--', ...inputs], { encoding: 'utf8' });
    for (const file of inputs) {
      assert.match(out, new RegExp(`^${file.replace(/[.]/g, '\\.')}: eol: lf$`, 'm'), file);
    }
    // and the pages themselves are never converted
    const pagesOut = execFileSync('git', ['-C', root, 'check-attr', 'text', '--', ...PAGES, 'SHA256SUMS'], { encoding: 'utf8' });
    for (const file of [...PAGES, 'SHA256SUMS']) assert.match(pagesOut, new RegExp(`^${file.replace(/[.]/g, '\\.')}: text: unset$`, 'm'));
  });

  test('a page shell that loads a file is refused', () => {
    const bad = built['engine-check.html'].replace('<div id="app"></div>', '<div id="app"></div><img src="x.png">');
    assert.notDeepEqual(verifyShell(bad, { partIds: PART_IDS }), []);
  });
});

describe('classic', () => {
  test('drops imports and export keywords', () => {
    const out = classic("import { a } from './a.js';\nimport {\n  b,\n} from 'b';\nexport const x = 1;\nexport function f() {}\n");
    assert.equal(out.trim(), 'const x = 1;\nfunction f() {}');
  });
  test('refuses what is left', () => {
    assert.throws(() => classic('export * from "x";\n'), /import or export is left/);
  });
});

describe('what the pages carry', () => {
  test('the Lua of this repository goes in without its comments, as the pinned sources do', async () => {
    const b = await bundle();
    for (const [name, source] of [['casedesk_web', b.modules.casedesk_web], ['newcase', b.newCase.lua], ['casemove', b.caseMove.lua], ['worklines', b.manualTime], ['catalogseed', b.catalogSeed]]) {
      assert.doesNotMatch(source, /^\s*--/m, name);
    }
  });
});

describe('slim', () => {
  test('a comment alone on its lines goes, blanks at the ends of lines and empty lines go', () => {
    const js = '// head\n/**\n * a doc\n */\nfunction f(a) {\n\n    // inner\n    return a;   \n}\n';
    assert.equal(slim(js), 'function f(a) {\nreturn a;\n}\n');
  });

  test('a comment after code stays; a line end between tokens stays, so automatic semicolons do not move', () => {
    assert.equal(slim('let a = 1; // one\n'), 'let a = 1; // one\n');
    assert.equal(slim('a\n  // c\n(b)\n'), 'a\n(b)\n');
    assert.equal(slim('x = 1 /* c */\n'), 'x = 1 /* c */\n');
  });

  test('a template keeps its lines as they are, also those that look like comments, and its ${} parts', () => {
    const js = 'const t = `\n  // not a comment\n    /* nor this */\n  ${a ? `in ${ {x: 1}.x } ner` : "}"}\n`;\n// gone\n';
    assert.equal(slim(js), 'const t = `\n  // not a comment\n    /* nor this */\n  ${a ? `in ${ {x: 1}.x } ner` : "}"}\n`;\n');
  });

  test('strings and regular expressions with comment marks, quotes and backticks stay; a slash after a value divides', () => {
    const js = [
      "const s = '// no', d = \"/* no */\";",
      'const r = /\\/\\/[`/]x/g, q = /[*/]/;',
      'const v = a / b / c; // divided',
      'if (x) return /`/.test(y);',
      '',
    ].join('\n');
    assert.equal(slim(js), js);
  });

  test('significant sees a line end that is gone, and slimChecked refuses what does not compile', () => {
    assert.notDeepEqual(significant('a\nb'), significant('a b'));
    assert.deepEqual(significant('\n// c\na\n\n/* x */ b'), significant('a\nb'));
    assert.throws(() => slimChecked('let = ;', 'broken'), SyntaxError);
  });

  test('an open string, template, comment or regular expression is refused, never guessed', () => {
    for (const js of ['"open\n', '`open', '/* open', 'x = /open\n']) assert.throws(() => lex(js), /lex: an open/, js);
  });

  test('casedesk.html carries its scripts slimmed: the same tokens, a fifth smaller at least', () => {
    const html = built['casedesk.html'];
    const js = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1] ?? '';
    const sources = APP_SCRIPTS.map((p) => classic(readFileSync(join(root, ...p), 'utf8'))).join('\n;\n');
    assert.ok(js.length > 100000, 'the script is there');
    assert.ok(js.length < sources.length * 0.8, `${js.length} of ${sources.length}`);
    const page = significant(js);
    const own = significant(sources);
    // the page's script starts with `const PAGE = {...};` and a line end, then the sources
    assert.deepEqual(page.slice(page.length - own.length + 1), own.slice(1));
  });
});

describe('the bundle', () => {
  let b;
  before(async () => {
    b = await bundle();
  });

  test('the entry and the shim of the core, the view modules and the door', () => {
    assert.equal(b.entry, 'casedesk.web.api');
    assert.equal(b.shim, 'casedesk.web.vim_shim');
    for (const name of [b.entry, b.shim, 'casedesk_web', 'lib.nvim.logview.clock', 'lib.nvim.logview.filter', 'lib.nvim.logview.nodes']) {
      assert.ok(b.modules[name], name);
    }
  });

  test('everything the view modules require is in the bundle', () => {
    for (const [mod, requires] of Object.entries(b.viewRequires)) {
      for (const r of requires) assert.ok(b.modules[r], `${mod} requires ${r}`);
    }
  });

  test('every highlight group the unfolded rows carry has a rule in app.css', () => {
    const css = readFileSync(join(root, 'src', 'app', 'app.css'), 'utf8');
    const groups = new Set();
    for (const mod of ['lib.nvim.logview.nodes', 'lib.lua.logview.pagesource']) {
      for (const m of b.modules[mod].matchAll(/"((?:Caselog|Logview)[A-Z][A-Za-z]*)"/g)) groups.add(m[1]);
    }
    assert.ok(groups.has('LogviewOwn') && groups.has('CaselogClass'), [...groups].join(' '));
    assert.deepEqual([...groups].filter((g) => !new RegExp(`\\.hl-${g}\\b`).test(css)), []);
  });

  test('the scripts of casedesk.html are there and become one classic script', () => {
    for (const p of APP_SCRIPTS) assert.doesNotThrow(() => classic(readFileSync(join(root, ...p), 'utf8')), p.join('/'));
  });

  test('module names', () => {
    assert.equal(moduleName('lua/lib/lua/xml/init.lua'), 'lib.lua.xml');
    assert.equal(moduleName('lua/lib/lua/logview/doc.lua'), 'lib.lua.logview.doc');
    assert.equal(moduleName('lua/casedesk/logview/formats/init.lua'), 'casedesk.logview.formats');
    assert.equal(moduleName('README.md'), null);
  });

  test('holds the formats the registers require by name: lib.nvim general ones, casedesk.nvim Tosca ones', () => {
    const registry = b.modules['lib.lua.logview.registry'];
    const general = [...registry.matchAll(/"(lib\.lua\.logview\.formats\.[a-z_]+)"/g)].map((m) => m[1]);
    assert.ok(general.length >= 5, 'the general formats of lib.nvim');
    const casedesk = b.modules['casedesk.logview.formats'];
    const tosca = [...casedesk.matchAll(/"(casedesk\.logview\.formats\.[a-z_]+)"/g)].map((m) => m[1]);
    assert.ok(tosca.length >= 3, 'the Tosca formats of casedesk.nvim');
    for (const name of [...general, ...tosca]) assert.ok(b.modules[name], name);
    // the door builds a document with casedesk.logview.doc, which registers the Tosca formats first
    assert.match(b.modules['casedesk.logview.doc'], /require\("casedesk\.logview\.formats"\)/);
  });

  test('every vim.* name the modules use is in the shim', async () => {
    const used = new Set();
    // the core's own shim defines its names, it does not use them; the filter's prompt (vim.ui.input) is never called
    // here, the page asks for a filter itself
    const allowed = new Set(['lib.nvim.logview.filter vim.ui.input']);
    for (const [mod, source] of Object.entries(b.modules)) {
      if (mod === b.shim) continue;
      for (const n of vimNames(source)) if (!allowed.has(`${mod} ${n}`)) used.add(n);
    }
    const engine = await WebEngine.create({ factory: new LuaFactory(), bundle: b });
    try {
      const missing = [];
      for (const name of used) {
        // vim.api and the other editor tables are there and raise when called: the core may not use them
        if (/^vim\.(api|ui|keymap|cmd|system)\b/.test(name)) {
          missing.push(name + ' (editor only)');
          continue;
        }
        engine.lua.doStringSync(`__probe = ${name} ~= nil`);
        if (!engine.lua.global.get('__probe')) missing.push(name);
      }
      assert.deepEqual(missing, []);
    } finally {
      engine.close();
    }
  });
});
