// The control character check (build/check-control-chars.mjs): what it refuses, what it lets pass, and that the
// tracked files of this repository are clean. The characters are built from numbers, so this file holds none of them.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { check, nameProblems, problems } from '../build/check-control-chars.mjs';
import { root } from '../build/bundle.mjs';

const c = (n) => String.fromCodePoint(n);
const bytes = (s) => new TextEncoder().encode(s);

test('refused: C0, DEL, C1, soft hyphen, separators, zero width, bidi, an inner BOM; each with its line', () => {
  for (const code of [0x01, 0x08, 0x09, 0x0b, 0x1b, 0x7f, 0x85, 0xad, 0x200b, 0x2028, 0x202e, 0x2066, 0xfeff]) {
    assert.deepEqual(problems('a.js', bytes(`ok\nx${c(code)}y\n`)), [[2, code]], `U+${code.toString(16)}`);
  }
});

test('passed: LF, CRLF, a lone CR, a leading BOM, umlauts, a tab in a Makefile or .tsv, a binary file', () => {
  assert.deepEqual(problems('a.md', bytes(`${c(0xfeff)}Grüße\r\nä\rb\n`)), []);
  assert.deepEqual(problems('Makefile', bytes(`all:\n${c(9)}echo\n`)), []);
  assert.deepEqual(problems('x.tsv', bytes(`a${c(9)}b\n`)), []);
  assert.deepEqual(problems('a.png', new Uint8Array([0x89, 0x50, 0, 0x1b])), [], 'a NUL byte: binary');
  assert.deepEqual(problems('a.bin', new Uint8Array([0xff, 0xfe, 0x1b])), [], 'not UTF-8: binary');
});

test('a file name with a control character is named', () => {
  assert.deepEqual(nameProblems(`docs/a${c(8)}b.md`), [8]);
  assert.deepEqual(nameProblems('docs/Grüße.md'), []);
});

test('a repository: the bad file is listed, an allowed one skipped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'casedesk-web-cc-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    writeFileSync(join(dir, 'good.js'), 'const a = 1;\n');
    writeFileSync(join(dir, 'bad.js'), `const a = 1;\n// ${c(0x202e)}\n`);
    execFileSync('git', ['-C', dir, 'add', 'good.js', 'bad.js']);
    assert.deepEqual(check(dir, {}), ['bad.js:2: U+202E']);
    assert.deepEqual(check(dir, { 'bad.js': 'on purpose' }), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the tracked files of this repository hold no control character', () => {
  assert.deepEqual(check(root), []);
});
