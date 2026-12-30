// Builds the pages of casedesk-web into the root of this repository, with their SHA256SUMS.
//
//   node build/pack.mjs            build casedesk.html, probe.html and engine-check.html, write SHA256SUMS
//   node build/pack.mjs --check    build in memory and compare with the files in the repository (exit 1 if they differ)
//
// casedesk.html: the reading copy of case logs (src/app/). One file like the engine check, with four parts (the
// worker's script, the WASM, the Lua sources) and the same policy; its script is appkit-web's folder.js and
// folder-input.js, src/client.js, src/app/util.js and src/app/main.js as one classic script.
//
// engine-check.html: one file, made by appkit-web's `assemble`: the script and the style inline, four parts
// gzip-compressed as base64 (the worker's script, the WASM of the Lua VM, the Lua sources with the core's vim shim, the
// test log),
// and the policy CSP_WASM_WORKER as a meta tag (no request of any kind, WASM from embedded bytes, a worker from a blob).
// `verifyShell` refuses a shell that loads anything; what the script does at run time is checked by the browser test
// (e2e/), which opens the file and counts the requests.
//
// probe.html: the page of probe/probe.src.html plus a filler the size of the Lua VM, checked with `verify` (it may name
// the one address of its test of a blocked request).
//
// The build label is the start of a hash of everything that goes into the page, so the same sources give the same file
// and the same sum, before and after a commit.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { assemble, CSP_WASM_WORKER, verify, verifyShell, writePage } from 'appkit-web/pack';
import { bundle, bundleJson, root } from './bundle.mjs';

export const PART_IDS = ['worker', 'wasm', 'bundle', 'fixture'];
export const APP_PART_IDS = ['worker', 'wasm', 'bundle'];
/**
 * The views casedesk.html carries packed apart, unpacked the first time they are wanted: References, Numbers,
 * Arbeitszeit and Berichte (src/app/<id>.js and <id>.css). They keep the page under its budget; each is one more
 * part of casedesk.html.
 */
export const LAZY_VIEWS = ['refs', 'numbers', 'time', 'reports', 'fingerprints', 'similar', 'knowledge', 'newcase', 'casemove', 'video', 'lookup'];
/**
 * What the build puts into a lazy view beside its style, from the bundle: the view Berichte carries the check of the
 * time reports (casedesk.web.report_check), which no other page needs and the bundle leaves out.
 */
export const LAZY_BUILD_NAMES = { reports: ['REPORT_CHECK'], newcase: ['NEWCASE_LUA', 'NEWCASE_SOURCES'], time: ['WORKLINES_LUA'], fingerprints: ['CATALOGSEED_LUA'], casemove: ['CASEMOVE_LUA', 'CASEMOVE_RULES'] };
/** The id of a lazy view's part: apart from the ids of the views themselves (`#numbers`), which would hide it. */
export const lazyPartId = (id) => `view-${id}`;
export const CASE_PART_IDS = [...APP_PART_IDS, ...LAZY_VIEWS.map(lazyPartId)];
/** The policy of casedesk.html: that of an engine page, and it plays recordings the person's own folder holds (`blob:`; no address of any network). */
export const CASE_CSP = `${CSP_WASM_WORKER}; media-src blob:`;
export const PAGES = ['casedesk.html', 'sla.html', 'probe.html', 'engine-check.html'];

/** The scripts of casedesk.html, in order: appkit-web's folder modules, then this repository's. */
export const APP_SCRIPTS = [
  ['node_modules', 'appkit-web', 'src', 'folder.js'],
  ['node_modules', 'appkit-web', 'src', 'folder-input.js'],
  ['src', 'client.js'],
  ['src', 'app', 'util.js'],
  ['src', 'sla', 'util.js'],
  ['src', 'app', 'main.js'],
];

/** The scripts of sla.html, in order: appkit-web's folder module, then this repository's. */
export const SLA_SCRIPTS = [
  ['node_modules', 'appkit-web', 'src', 'folder.js'],
  ['src', 'client.js'],
  ['src', 'sla', 'util.js'],
  ['src', 'sla', 'main.js'],
];

const PROBE_ALLOW = ['https://example.invalid/'];
const FILLER_BYTES = 384 * 1024; // about 512 KiB of base64, the size of the VM

const src = (...p) => readFileSync(join(root, ...p), 'utf8');
const wasmoonDir = join(root, 'node_modules', 'wasmoon', 'dist');

/** A module of src/ as a classic script: imports dropped, `export` removed. Refuses what it cannot turn into one. */
export function classic(js) {
  // a re-export needs a module system; a classic script has none
  if (/^\s*export\s*\*/m.test(js)) throw new Error('classic: an import or export is left (export * from)');
  const out = js
    .replace(/^[ \t]*import\b[\s\S]*?(['"])[^'"\n]+\1[ \t]*;?/gm, '')
    .replace(/^[ \t]*export\s*\{[^}]*\}[^;\n]*;?/gm, '')
    .replace(/^([ \t]*)export\s+(?:default\s+)?/gm, '$1');
  if (/^\s*(?:import|export)\b/m.test(out)) throw new Error('classic: an import or export is left');
  return out;
}

const KEYWORDS_BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'instanceof', 'yield', 'await', 'else', 'do']);

/**
 * The tokens of a script, as far as `slim` needs them: blanks (`ws`), line ends (`nl`), comments (`line`, `block`),
 * strings, templates (one token with all their lines and `${}` parts), regular expressions, words and single marks.
 * A `/` starts a regular expression where an expression may start (after a mark other than `)` `]` `}`, after a keyword
 * like `return`, at the start), else it divides.
 */
export function lex(src) {
  const toks = [];
  let i = 0;
  let prev = null; // the last token that is neither blank nor comment
  const push = (type, start) => {
    const t = { type, text: src.slice(start, i) };
    toks.push(t);
    if (type !== 'ws' && type !== 'nl' && type !== 'line' && type !== 'block') prev = t;
  };
  const fail = (what) => {
    throw new Error(`lex: ${what} at offset ${i}`);
  };
  // the end of a template that starts at `i` (on the backtick)
  const template = () => {
    i++;
    for (;;) {
      if (i >= src.length) fail('an open template');
      const c = src[i];
      if (c === '\\') i += 2;
      else if (c === '`') return void i++;
      else if (c === '$' && src[i + 1] === '{') {
        i += 2;
        code(true);
      } else i++;
    }
  };
  const quoted = (q) => {
    i++;
    for (;;) {
      if (i >= src.length || src[i] === '\n') fail('an open string');
      if (src[i] === '\\') i += 2;
      else if (src[i++] === q) return;
    }
  };
  const regex = () => {
    i++;
    let cls = false;
    for (;;) {
      if (i >= src.length || src[i] === '\n') fail('an open regular expression');
      const c = src[i++];
      if (c === '\\') i++;
      else if (c === '[') cls = true;
      else if (c === ']') cls = false;
      else if (c === '/' && !cls) break;
    }
    while (i < src.length && /[a-z]/i.test(src[i])) i++;
  };
  const regexMayStart = () =>
    !prev ||
    (prev.type === 'mark' && !')]}'.includes(prev.text)) ||
    (prev.type === 'word' && KEYWORDS_BEFORE_REGEX.has(prev.text));
  // code up to the `}` that closes a `${` (inner) or to the end
  function code(inner) {
    let depth = 0;
    const outer = toks.length;
    while (i < src.length) {
      const start = i;
      const c = src[i];
      if (c === '\n') {
        i++;
        push('nl', start);
      } else if (c === ' ' || c === '\t' || c === '\r') {
        while (i < src.length && (src[i] === ' ' || src[i] === '\t' || src[i] === '\r')) i++;
        push('ws', start);
      } else if (c === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') i++;
        push('line', start);
      } else if (c === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        if (end < 0) fail('an open comment');
        i = end + 2;
        push('block', start);
      } else if (c === '"' || c === "'") {
        quoted(c);
        push('string', start);
      } else if (c === '`') {
        template();
        push('template', start);
      } else if (c === '/' && regexMayStart()) {
        regex();
        push('regex', start);
      } else if (/[\w$]/.test(c)) {
        while (i < src.length && /[\w$]/.test(src[i])) i++;
        push('word', start);
      } else {
        i++;
        if (inner && c === '{') depth++;
        if (inner && c === '}' && depth-- === 0) {
          toks.length = outer; // the parts of a template belong to its token
          return;
        }
        push('mark', start);
      }
    }
    if (inner) fail('an open ${');
  }
  code(false);
  return toks;
}

/**
 * A classic script without what only a reader needs: a comment alone on its lines goes with them, blanks at the start
 * and the end of a line and empty lines go. A comment after code, and everything in a string, a template or a regular
 * expression stays. A line end is never removed between two tokens, so automatic semicolons stay where they were.
 */
export function slim(js) {
  const toks = lex(js);
  let out = '';
  let lineStart = true;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.type === 'nl') {
      if (!lineStart || (out && !out.endsWith('\n'))) out += '\n';
      lineStart = true;
      continue;
    }
    if (t.type === 'ws' && (lineStart || !toks[k + 1] || toks[k + 1].type === 'nl')) continue;
    if (lineStart && (t.type === 'line' || t.type === 'block')) {
      let j = k + 1;
      while (toks[j]?.type === 'ws') j++;
      if (!toks[j] || toks[j].type === 'nl') {
        k = j; // the comment's line goes, its line end too
        continue;
      }
    }
    out += t.text;
    lineStart = false;
  }
  return out;
}

/** The tokens that count, each with whether a line end lies before it: what `slim` must keep. */
export function significant(js) {
  const out = [];
  let nl = false;
  for (const t of lex(js)) {
    if (t.type === 'nl' || (t.type === 'block' && t.text.includes('\n'))) nl = true;
    else if (t.type !== 'ws' && t.type !== 'line' && t.type !== 'block') {
      // a line end before the first token separates nothing
      out.push(`${nl && out.length ? '\n' : ''}${t.text}`);
      nl = false;
    }
  }
  return out;
}

/** `slim`, refused when it changed a token or a line end between tokens, or when the result does not compile. */
export function slimChecked(js, name) {
  const out = slim(js);
  const before = significant(js);
  const after = significant(out);
  const at = before.findIndex((t, n) => t !== after[n]);
  if (at >= 0 || before.length !== after.length) {
    throw new Error(`slim: ${name} changed at token ${at < 0 ? before.length : at}: ${JSON.stringify(before[at])} -> ${JSON.stringify(after[at])}`);
  }
  new Script(out, { filename: name });
  return out;
}

/** The worker's script: the VM loader (wasmoon's UMD bundle sets `self.wasmoon`), engine.js, worker.js. */
export function workerSource() {
  return [
    readFileSync(join(wasmoonDir, 'index.js'), 'utf8'),
    'const { LuaFactory } = self.wasmoon;',
    classic(src('src', 'engine.js')),
    classic(src('src', 'worker.js')),
    'startWorker(self);',
  ].join('\n;\n');
}

const sha = (data) => createHash('sha256').update(data).digest('hex');

/** The parts every engine page carries. */
function engineParts(b) {
  return {
    worker: Buffer.from(slimChecked(workerSource(), 'worker'), 'utf8'),
    wasm: readFileSync(join(wasmoonDir, 'glue.wasm')),
    bundle: Buffer.from(bundleJson(b), 'utf8'),
  };
}

const engineLabel = (b) => `casedesk.nvim ${b.engine.casedesk_commit.slice(0, 7)}, lib.nvim ${b.engine.lib_commit.slice(0, 7)}`;

/**
 * The icon links of casedesk.html, for `PAGE.icons`: main.js puts them into the head when the page starts. The kit's
 * shell has no icon, and its `verify` refuses every `href=` in the markup (the page loads nothing), so a tab would show
 * the browser's blank page and a page installed from the browser a letter; tasks-web sets its icon from its script the
 * same way. The files come from the icon generator of the vault (`casedesk-web` in its WIRED list); a page from file://
 * can load nothing beside it, so both are data: URLs. Chrome draws the tab from the SVG and the shortcut of an
 * installed page from the PNG.
 */
export function iconLinks(svg, png) {
  return [
    { type: 'image/svg+xml', href: `data:image/svg+xml,${encodeURIComponent(svg.trim())}` },
    { type: 'image/png', sizes: '192x192', href: `data:image/png;base64,${png.toString('base64')}` },
  ];
}

/**
 * The part `view-<id>` of casedesk.html: a lazy view as one classic script, its style in front as `<ID>_CSS`. The build
 * wraps it into `window.casedeskView = (ctx) => ...`: the names of its comment `global` come from main.js in `ctx`, its
 * `const VIEW` is what it gives back. main.js unpacks it and puts it into the page as an inline script (the policy
 * allows those, nothing is loaded).
 */
export function lazySource(id, built = {}) {
  const css = src('src', 'app', `${id}.css`);
  const js = classic(src('src', 'app', `${id}.js`));
  const names = lazyNames(id, js);
  if (!/^const VIEW = /m.test(js)) throw new Error(`${id}.js: the "const VIEW = { ... }" it gives back is missing`);
  const consts = (LAZY_BUILD_NAMES[id] ?? []).map((n) => {
    if (typeof built[n] !== 'string') throw new Error(`${id}.js: the build has no ${n} for it`);
    return `const ${n} = ${JSON.stringify(built[n])};\n`;
  });
  return slimChecked(
    `window.casedeskView = (ctx) => {\nconst { ${names.join(', ')} } = ctx;\nconst ${cssName(id)} = ${JSON.stringify(css)};\n${consts.join('')}${js}\nreturn VIEW;\n};`,
    `${id}.js`,
  );
}

const cssName = (id) => `${id.toUpperCase()}_CSS`;

/** The names a lazy view takes from main.js: its comment `global`, but `<ID>_CSS` and LAZY_BUILD_NAMES. */
export function lazyNames(id, js) {
  const m = js.match(/^\/\* global ([^*]+)\*\//m);
  if (!m) throw new Error(`${id}.js: the comment "global" naming what main.js hands in is missing`);
  return m[1].split(',').map((n) => n.trim()).filter((n) => n && n !== cssName(id) && !(LAZY_BUILD_NAMES[id] ?? []).includes(n));
}

/** The reading copy page. */
export function app(b) {
  const parts = { ...engineParts(b), ...Object.fromEntries(LAZY_VIEWS.map((id) => [lazyPartId(id), Buffer.from(lazySource(id, { REPORT_CHECK: b.reportCheck, NEWCASE_LUA: b.newCase.lua, NEWCASE_SOURCES: b.newCase.sources, CASEMOVE_LUA: b.caseMove.lua, CASEMOVE_RULES: b.caseMove.rules, WORKLINES_LUA: b.manualTime, CATALOGSEED_LUA: b.catalogSeed }), 'utf8')])) };
  const css = src('src', 'app', 'app.css');
  const script = slimChecked(APP_SCRIPTS.map((p) => classic(readFileSync(join(root, ...p), 'utf8'))).join('\n;\n'), 'casedesk.html');
  const icons = iconLinks(src('src', 'app', 'favicon.svg'), readFileSync(join(root, 'src', 'app', 'icon-192.png')));
  const build = sha([css, script, JSON.stringify(icons), ...CASE_PART_IDS.map((id) => sha(parts[id]))].join('\n')).slice(0, 12);
  const engine = engineLabel(b);
  const js = `const PAGE = ${JSON.stringify({ build, engine, icons })};\n${script}`;
  // The text of this page is German: Intl, the translator and the screen reader go by the language of the page.
  const html = assemble({
    css,
    js,
    partIds: CASE_PART_IDS,
    parts,
    csp: CASE_CSP,
    title: 'casedesk',
    lang: 'de',
    comment:
      `casedesk-web, the reading copy of case logs, build ${build}, ${engine}. Third-party code inside: Lua 5.4 and ` +
      'wasmoon 1.16.0 (MIT); see THIRD-PARTY-NOTICES.md',
  });
  const problems = verifyShell(html, { partIds: CASE_PART_IDS });
  if (problems.length) throw new Error('casedesk: ' + problems.join('; '));
  return html;
}

/** The SLA dashboard page: the same engine parts and policy as the reading copy, its own script and style. */
export function slaPage(b) {
  const parts = engineParts(b);
  const css = src('src', 'sla', 'sla.css');
  const script = slimChecked(SLA_SCRIPTS.map((p) => classic(readFileSync(join(root, ...p), 'utf8'))).join('\n;\n'), 'sla.html');
  const icons = iconLinks(src('src', 'app', 'favicon.svg'), readFileSync(join(root, 'src', 'app', 'icon-192.png')));
  const build = sha([css, script, JSON.stringify(icons), ...APP_PART_IDS.map((id) => sha(parts[id]))].join('\n')).slice(0, 12);
  const engine = engineLabel(b);
  const js = `const PAGE = ${JSON.stringify({ build, engine, icons })};\n${script}`;
  const html = assemble({
    css,
    js,
    partIds: APP_PART_IDS,
    parts,
    csp: CSP_WASM_WORKER,
    title: 'casedesk SLA',
    lang: 'de',
    comment:
      `casedesk-web, the SLA dashboard, build ${build}, ${engine}. Third-party code inside: Lua 5.4 and wasmoon 1.16.0 ` +
      '(MIT); see THIRD-PARTY-NOTICES.md',
  });
  const problems = verifyShell(html, { partIds: APP_PART_IDS });
  if (problems.length) throw new Error('sla: ' + problems.join('; '));
  return html;
}

/** The engine check page. */
export function engineCheck(b) {
  const parts = { ...engineParts(b), fixture: Buffer.from(b.fixture, 'utf8') };
  const css = src('src', 'engine-check.css');
  const script = classic(src('src', 'client.js')) + '\n;\n' + src('src', 'engine-check.js');
  const build = sha([css, script, ...PART_IDS.map((id) => sha(parts[id]))].join('\n')).slice(0, 12);
  const engine = engineLabel(b);
  const sizes = Object.fromEntries(PART_IDS.map((id) => [id, parts[id].length]));
  const js = `const PAGE = ${JSON.stringify({ build, engine, sizes })};\n${script}`;
  const html = assemble({
    css,
    js,
    partIds: PART_IDS,
    parts,
    csp: CSP_WASM_WORKER,
    title: 'casedesk-web engine check',
    comment:
      `casedesk-web engine check, build ${build}, ${engine}. Third-party code inside: Lua 5.4 and wasmoon 1.16.0 ` +
      '(MIT); see THIRD-PARTY-NOTICES.md',
  });
  const problems = verifyShell(html, { partIds: PART_IDS });
  if (problems.length) throw new Error('engine-check: ' + problems.join('; '));
  return html;
}

// xorshift32 from a fixed seed: incompressible enough to look like a VM, the same on every run.
function filler(n) {
  const bytes = new Uint8Array(n);
  let x = 0x2545f491;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    bytes[i] = x & 0xff;
  }
  return Buffer.from(bytes).toString('base64').replace(/.{1,120}/g, '$&\n');
}

/** The probe page. */
export function probe() {
  const page = src('probe', 'probe.src.html');
  const build = sha(page).slice(0, 12);
  const html = page.replaceAll('__BUILD__', build).replace('__FILLER_B64__', () => filler(FILLER_BYTES));
  const problems = verify(html, { allowUrls: PROBE_ALLOW });
  const wasm = html.match(/const WASM = new Uint8Array\(\[([^\]]*)\]\)/);
  if (!wasm) problems.push('the WASM bytes are missing');
  else {
    const bytes = new Uint8Array(wasm[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number));
    if (!WebAssembly.validate(bytes)) problems.push('the WASM bytes are no valid module');
  }
  if (problems.length) throw new Error('probe: ' + problems.join('; '));
  return html;
}

/** Every page: name -> html. */
export async function pages() {
  const b = await bundle();
  return { 'casedesk.html': app(b), 'sla.html': slaPage(b), 'probe.html': probe(), 'engine-check.html': engineCheck(b) };
}

/** The text of SHA256SUMS for these pages, in the order of PAGES. */
export function sums(built) {
  return PAGES.map((name) => `${sha(built[name])}  ${name}\n`).join('');
}

async function main() {
  const built = await pages();
  if (process.argv.includes('--check')) {
    const stale = PAGES.filter((name) => {
      try {
        return readFileSync(join(root, name), 'utf8') !== built[name];
      } catch {
        return true;
      }
    });
    let sumsStale = false;
    try {
      sumsStale = readFileSync(join(root, 'SHA256SUMS'), 'utf8') !== sums(built);
    } catch {
      sumsStale = true;
    }
    if (stale.length || sumsStale) {
      console.error(`pack --check: out of date: ${[...stale, ...(sumsStale ? ['SHA256SUMS'] : [])].join(', ')} (run "pnpm build")`);
      process.exit(1);
    }
    console.log('pack --check: the pages and SHA256SUMS match the sources');
    return;
  }
  // writePage writes the page and a SHA256SUMS of that one page; the file of all pages is written after them.
  for (const name of PAGES) {
    const digest = writePage(root, name, built[name]);
    console.log(`${digest}  ${name} (${built[name].length} bytes)`);
  }
  writeFileSync(join(root, 'SHA256SUMS'), sums(built));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
