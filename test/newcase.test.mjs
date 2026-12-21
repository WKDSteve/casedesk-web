// The part "Neuer Fall": casedesk.nvim's `:Case new` run by src/newcase.lua through the door `plugin`, with exactly
// the modules and templates the build packs for it. A module or a template missing in build/bundle.mjs shows here.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, test } from 'node:test';
import { LuaFactory } from 'wasmoon';
import { bundle, checkout, readLock, TEMPLATE_DIR } from '../build/bundle.mjs';
import { WebEngine } from '../src/engine.js';

let b;
let engine;

before(async () => {
  b = await bundle();
  engine = await WebEngine.create({ factory: new LuaFactory(), bundle: b });
});

after(() => engine?.close());

const plan = (params) => {
  const all = { name: 'casedesk_newcase', code: 1, sources: 2, op: 'plan', year: '2026', today: '2026-01-02', now: '2026-01-02T03:04:05Z', files: {}, ...params };
  const r = engine.call('plugin', JSON.stringify({ params: all }), [b.newCase.lua, b.newCase.sources]);
  const doc = JSON.parse(r.text);
  assert.equal(r.code, null, r.text);
  assert.equal(doc.error, undefined, r.text);
  return doc;
};

test('every template casedesk.nvim names in its blueprint is packed', () => {
  const lock = readLock();
  const dir = checkout('CASEDESK_NVIM_DIR', 'casedesk.nvim');
  const show = (path) => execFileSync('git', ['-C', dir, 'show', `${lock.casedesk_commit}:${path}`], { encoding: 'utf8' });
  const blueprints = show('lua/casedesk/config/DEFAULTS.lua').split(/^M\.blueprints = \{/m)[1];
  assert.ok(blueprints, 'DEFAULTS has blueprints');
  const tags = new Set([...blueprints.matchAll(/template = templates\.([A-Z_]+)/g)].map((m) => m[1]));
  const registry = show('lua/casedesk/templates.lua');
  const files = [...tags].flatMap((tag) => [...registry.matchAll(new RegExp(`\\[M\\.${tag}\\] = "([^"]+)"`, 'g'))].map((m) => m[1]));
  assert.ok(files.length > 10, `found ${files.length}`);
  const packed = Object.keys(JSON.parse(b.newCase.sources).templates);
  for (const file of files) assert.ok(packed.includes(file), `${TEMPLATE_DIR}${file} is not packed`);
});

for (const area of ['SAP', 'CS']) {
  test(`a ${area} case is planned with a text for every file and no note about a template`, () => {
    const doc = plan({ number: '1268111', area, title: 'Invented' });
    for (const f of doc.files) assert.ok(f.text.length > 0, f.path);
    // the only source that may be missing is the WorkNote template of the work repo (`files` is empty here)
    const notes = [].concat(doc.notes).filter((n) => !n.includes('Workflow/Templates/WorkNote.md'));
    assert.deepEqual(notes, []);
  });
}
