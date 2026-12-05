// The CI workflow holds what the tests rely on: the comparison with Neovim runs there (a fixed Neovim, checked, and
// CASEDESK_WEB_COMPARE=1 on the test step), read from the workflow's text in the order of its steps.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { root } from '../build/bundle.mjs';

const workflow = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8').replaceAll('\r\n', '\n');

/** The steps of the workflow: name -> the text of the step (up to the next `- name:`). */
function steps() {
  const out = new Map();
  const parts = workflow.split(/\n {6}- name: /).slice(1);
  for (const part of parts) {
    const nl = part.indexOf('\n');
    out.set(part.slice(0, nl).trim(), part.slice(nl + 1));
  }
  return out;
}

test('build/nvim.lock: a release of neovim/neovim, its SHA256, its version in the url', () => {
  const lock = Object.fromEntries(
    readFileSync(join(root, 'build', 'nvim.lock'), 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim() && !l.trim().startsWith('#'))
      .map((l) => l.split('=').map((s) => s.trim())),
  );
  assert.match(lock.version, /^v\d+\.\d+\.\d+$/);
  assert.equal(lock.url, `https://github.com/neovim/neovim/releases/download/${lock.version}/nvim-win64.zip`);
  assert.match(lock.sha256, /^[0-9a-f]{64}$/);
});

test('ci.yml: the Neovim of the lock, its version checked, before the test step with CASEDESK_WEB_COMPARE=1', () => {
  const s = steps();
  const names = [...s.keys()];
  const nvim = names.indexOf('Neovim of build/nvim.lock');
  const version = names.indexOf('Neovim version');
  const tests = names.indexOf('Test');
  assert.ok(nvim >= 0 && nvim < version && version < tests, names.join(', '));
  assert.match(s.get('Neovim of build/nvim.lock'), /uses: WKDSteve\/appkit\/ci-kit\/nvim@[0-9a-f]{40} #/);
  assert.match(s.get('Neovim of build/nvim.lock'), /lock: build\/nvim\.lock/);
  assert.match(s.get('Neovim version'), /test "\$got" = "\$want"/);
  assert.match(s.get('Test'), /CASEDESK_WEB_COMPARE: '1'/);
  assert.doesNotMatch(s.get('Test'), /continue-on-error/);
});

test('ci.yml: the test sheets run strict with testing.nvim at the commit of build/testing.lock, after the browser tests', () => {
  const lock = readFileSync(join(root, 'build', 'testing.lock'), 'utf8');
  assert.match(lock, /^commit = [0-9a-f]{40}$/m);
  const names = [...steps().keys()];
  assert.ok(names.indexOf('Browser tests') < names.indexOf('Test sheets'), names.join(', '));
  assert.ok(names.indexOf('Neovim of build/nvim.lock') < names.indexOf('Test sheets'));
  const step = steps().get('Test sheets');
  assert.match(step, /build\/testing\.lock/);
  assert.match(step, /sheets run --all --strict/);
  assert.doesNotMatch(step, /continue-on-error/);
  assert.match(steps().get('Keep the Playwright traces and the sheets of a failure'), /TESTS\/sheets\/out\//);
});

test('ci.yml: the control character check runs and can fail the job', () => {
  const step = steps().get('Control characters');
  assert.ok(step, 'a step "Control characters"');
  assert.match(step, /run: node build\/check-control-chars\.mjs/);
  assert.doesNotMatch(step, /continue-on-error/);
});
