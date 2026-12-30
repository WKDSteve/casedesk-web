// The view Nachschlagen reads casedesk.nvim at run time: nothing of its command reference is packed into the page. This
// repository is public, casedesk.nvim is not.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { root } from '../build/bundle.mjs';

const home = process.env.CASEDESK_NVIM_DIR ?? join(process.env.REPOS_DIR ?? join(root, '..'), 'casedesk.nvim');
const reference = join(home, 'docs', 'commands.md');

test('no description of docs/commands.md is in casedesk.html', { skip: !existsSync(reference) && 'no checkout of casedesk.nvim' }, () => {
  const html = readFileSync(join(root, 'casedesk.html'), 'utf8');
  const unpacked = [...html.matchAll(/<script id="[^"]+" type="application\/octet-stream">([^<]*)<\/script>/g)].map(([, b64]) => gunzipSync(Buffer.from(b64, 'base64')).toString('utf8'));
  assert.ok(unpacked.some((t) => t.includes('lookup-status')), 'the parts are unpacked and hold the view');
  const all = [html, ...unpacked].join('\n');
  const texts = [...readFileSync(reference, 'utf8').matchAll(/^\| *`(?:\\\||[^`])+` *\| *(.{60,}?) *\|\s*$/gm)].map((m) => m[1]);
  assert.ok(texts.length > 50, `the reference is read (${texts.length} long descriptions)`);
  assert.deepEqual(texts.filter((t) => all.includes(t)), []);
});
