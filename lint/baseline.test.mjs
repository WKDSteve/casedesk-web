// The CSS of the pages against their browser target: Biome's useBaseline (`biome.jsonc`) checks every feature; these
// tests hold what the rule cannot see itself. Its target is the repository's (`.mwgrc`), the exceptions it is given
// have their fallback next to them, and the rule does find a feature outside the target in a file (a lint that checks
// nothing would pass as well). Plain Node, outside src/: it starts Biome.
//
//   pnpm lint:css        (biome lint, then this file)

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = readFileSync(join(root, 'biome.jsonc'), 'utf8');

/** The CSS files of src/ that biome.jsonc names. */
function styled() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.css')) out.push({ file: path, text: readFileSync(path, 'utf8') });
    }
  };
  walk(join(root, 'src'));
  return out;
}

test('biome.jsonc checks against the target of .mwgrc', () => {
  const target = JSON.parse(readFileSync(join(root, '.mwgrc'), 'utf8')).baseline;
  assert.equal(target, 'widely');
  assert.deepEqual(
    [...config.matchAll(/"available":\s*"([^"]+)"/g)].map((m) => m[1]),
    [target],
  );
});

test('user-select is allowed only where -webkit-user-select stands right before it, with the same value', () => {
  assert.match(config, /"allowProperties":\s*\["user-select"\]/);
  const missing = [];
  let seen = 0;
  for (const { file, text } of styled()) {
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      const m = line.match(/^\s*user-select:\s*([^;]+);/);
      if (!m) return;
      seen++;
      if (lines[i - 1]?.trim() !== `-webkit-user-select: ${m[1]};`) missing.push(`${file}:${i + 1}`);
    });
  }
  assert.ok(seen > 0, 'no user-select found: the walk reads nothing');
  assert.deepEqual(missing, []);
});

test('ui-monospace is only the first name of a font list that goes on', () => {
  assert.match(config, /"font-family":\s*\["ui-monospace"\]/);
  let seen = 0;
  for (const { file, text } of styled()) {
    for (const m of text.matchAll(/font-family:\s*([^;}]+)/g)) {
      if (!/ui-monospace/.test(m[1])) continue;
      seen++;
      assert.match(m[1], /^ui-monospace\s*,\s*\S/, `${file}: ${m[0]}`);
    }
  }
  assert.ok(seen > 0, 'no ui-monospace found: the walk reads nothing');
});

test('useBaseline finds what is outside the target in a CSS file, not inside @supports or an exception', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'casedesk-web-baseline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'biome.jsonc'), config);
  writeFileSync(
    join(dir, 'src', 'probe.css'),
    'a { backdrop-filter: blur(4px); }\n@supports (resize: both) { a { resize: both; } }\nb { -webkit-user-select: none; user-select: none; font-family: ui-monospace, monospace; }\n',
  );
  const biome = createRequire(join(root, 'package.json')).resolve('@biomejs/biome/bin/biome');
  const run = spawnSync(process.execPath, [biome, 'lint', `--config-path=${join(dir, 'biome.jsonc')}`, '--reporter=json', dir], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 1, `errors found make the step red: ${run.stderr}`);
  const found = JSON.parse(run.stdout)
    .diagnostics.map((d) => `${d.location.path.replace(/^.*[\\/]/, '')} ${d.category} ${d.message}`)
    .sort();
  assert.deepEqual(found, ["probe.css lint/suspicious/useBaseline CSS property backdrop-filter isn't part of the chosen Baseline."]);
});
