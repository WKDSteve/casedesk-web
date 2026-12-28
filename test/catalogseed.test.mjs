// The catalog proposals of the page against the command they stand for: `:Case log catalog seed` of casedesk.nvim at the
// commit of engine.lock, run in Neovim over the same invented cases. Only the list of cases, the UI kit and the yes/no
// window are stand-ins. CASEDESK_WEB_COMPARE=1 makes a missing nvim an error.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { LuaFactory } from 'wasmoon';
import { bundle, checkout, gitFiles, readLock, root } from '../build/bundle.mjs';
import { WebEngine } from '../src/engine.js';

/** Two areas; an error of two cases, one of three, one of one, one the catalog knows, one in too many cases. */
const CASES = [];
for (let i = 1; i <= 12; i++) {
  const area = i % 2 ? 'SAP' : 'CS';
  const words = ['CommonException', i <= 2 && 'PairError', (i === 3 || i === 4 || i === 5) && 'TripleError', i === 6 && 'LonelyError', i <= 3 && 'KnownError'].filter(Boolean);
  CASES.push({ area, short: String(100000 + i), text: words.join(' and ') });
}
const CATALOG = ['[known]', 'literal = "KnownError"', 'title = "known already"', 'severity = "error"', ''].join('\n');

const have = (() => {
  try {
    execFileSync('nvim', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const compare = process.env.CASEDESK_WEB_COMPARE === '1';

test('catalog proposals are those of :Case log catalog seed', { skip: !have && !compare && 'nvim is not on PATH' }, async () => {
  const engine = await WebEngine.create({ factory: new LuaFactory(), bundle: await bundle() });
  const dir = mkdtempSync(join(tmpdir(), 'casedesk-seed-'));
  try {
    const cases = CASES.map((c) => {
      const r = JSON.parse(engine.call('fingerprints', JSON.stringify({ params: { op: 'case', files: [{ path: 'Summary.md', text: 1 }] } }), [new TextEncoder().encode(c.text)]).text);
      return { id: `${c.area}/${c.short}`, prints: r.prints };
    });
    const enc = new TextEncoder();
    const web = engine.call('plugin', JSON.stringify({ params: { name: 'casedesk_catalogseed', code: 1, catalog: 2, cases } }), [enc.encode(readFileSync(join(root, 'src', 'catalogseed.lua'), 'utf8')), enc.encode(CATALOG)]);
    assert.equal(web.code, null, web.text);

    const lock = readLock();
    for (const [env, name, commit] of [['CASEDESK_NVIM_DIR', 'casedesk.nvim', lock.casedesk_commit], ['LIB_NVIM_DIR', 'lib.nvim', lock.lib_commit]]) {
      for (const [path, source] of gitFiles(checkout(env, name), commit, ['lua'])) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), source);
      }
    }
    const listed = CASES.map((c) => {
      const at = join(dir, 'cases', c.area, c.short);
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'Summary.md'), c.text);
      return { area: c.area, short: c.short, dir: at.replaceAll('\\', '/') };
    });
    writeFileSync(join(dir, 'cases.json'), JSON.stringify(listed));
    writeFileSync(join(dir, 'catalog.conf'), CATALOG);
    writeFileSync(
      join(dir, 'seed.lua'),
      [
        'local dir = _G.arg[1]',
        'package.path = dir .. "/lua/?.lua;" .. dir .. "/lua/?/init.lua;" .. package.path',
        'local function read(p) local f = assert(io.open(p, "rb")); local t = f:read("*a"); f:close(); return t end',
        'local cases = vim.json.decode(read(dir .. "/cases.json"))',
        'package.loaded["casedesk.registry"] = { list = function() return cases end }',
        'package.loaded["ui.kit"] = {}',
        'local common = require("casedesk.ui.common")',
        'local shown = {}',
        'common.review_confirm = function(_, view) shown = view.lines end',
        'require("casedesk.ui.log_catalog").log_catalog_seed({})',
        'local f = assert(io.open(dir .. "/out.txt", "wb")); f:write(table.concat(shown, "\\n")); f:close()',
      ].join('\n'),
    );
    execFileSync('nvim', ['--clean', '--headless', '-n', '-i', 'NONE', '-l', join(dir, 'seed.lua'), dir.replaceAll('\\', '/')], {
      env: { ...process.env, CASEDESK_LOG_PATTERNS_FILE: join(dir, 'catalog.conf') },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
    });
    const shown = readFileSync(join(dir, 'out.txt'), 'utf8');
    const command = shown.split(/\n(?=\[)/).slice(1).map((block) => ({
      literal: /^literal\s*=\s*"(.*)"$/m.exec(block)[1],
      links: [.../^links\s*=\s*\[(.*)\]$/m.exec(block)[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]),
    }));
    assert.ok(command.length, `the command proposed nothing:\n${shown}`);
    assert.deepEqual(JSON.parse(web.text).items.map(({ literal, links }) => ({ literal, links })), command);
  } finally {
    engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
