import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { judge } from '../build/legacy-gate.mjs';

const baseline = { scanner: '1.0.0', totalFindings: 0, kept: [] };
const report = (totalFindings) => JSON.stringify({ targetDir: 'src', totalFindings, guides: [], activeRuleCount: 35 });
const kept = { guide: 'g', file: 'src/a.js', reason: 'keepWhen' };

test('no more findings than the baseline passes', () => {
  assert.deepEqual(judge(report(0), baseline, '1.0.0'), []);
  assert.deepEqual(judge(report(1), { scanner: '1.0.0', totalFindings: 1, kept: [kept] }, '1.0.0'), []);
});

test('a new finding, another scanner or an unreadable report fails', () => {
  for (const [text, base, scanner] of [
    [report(1), baseline, '1.0.0'],
    [report(0), baseline, '1.0.1'],
    ['', baseline, '1.0.0'],
    ['{}', baseline, '1.0.0'],
    [JSON.stringify({ totalFindings: 0, activeRuleCount: 0 }), baseline, '1.0.0'],
    [report(1), { scanner: '1.0.0', totalFindings: 1, kept: [] }, '1.0.0'],
    [report(1), { scanner: '1.0.0', totalFindings: 1, kept: [{ guide: 'g' }] }, '1.0.0'],
  ]) {
    assert.notDeepEqual(judge(text, base, scanner), [], text);
  }
});

test('the baseline is for the pinned scanner', () => {
  const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  assert.equal(read('../lint/legacy-scan.baseline.json').scanner, read('../package.json').devDependencies['modern-web-guidance']);
});
