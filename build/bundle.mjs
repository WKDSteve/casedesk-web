// Bundles the Lua sources the pages run: the pure core of casedesk.nvim (its own bundler, scripts/web/bundle.mjs, at
// the pinned commit), three pure modules of its view (time column, filter stack, tree nodes), the door of this
// repository (src/casedesk_web.lua). `vim` is the core's own shim (casedesk.web.vim_shim), part of the bundle.
//
//   node build/bundle.mjs [--report]
//
// The sources come from the git objects of the commits of engine.lock, never from a working tree, so a local change in
// a checkout cannot slip into the page. The bundler of casedesk.nvim is read from the pinned commit as well
// (`git show <pin>:scripts/web/bundle.mjs`), written to a file of the system's temp folder and imported: what goes into
// the page is decided by the manifest of that commit, not by a copy here. The checkouts: CASEDESK_NVIM_DIR and
// LIB_NVIM_DIR, else REPOS_DIR/casedesk.nvim and REPOS_DIR/lib.nvim.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const root = resolve(here, '..');

/**
 * Modules of lib.nvim's reading copy that are pure (no `vim.api`, no file, no clock) and that the page needs besides the
 * core: the time column and gaps (`clock`), the filter stack (`filter`, its prompt is never called here) and the tree
 * nodes the reading copy unfolds to (`nodes`: JSON tree, condensed page source, stack trace tree). test/pack.test.mjs
 * checks that everything they require is in the bundle.
 */
export const VIEW_MODULES = [
  'lua/lib/nvim/logview/@types/init.lua', // empty but for its annotations; the three require it
  'lua/lib/nvim/logview/clock.lua',
  'lua/lib/nvim/logview/filter.lua',
  'lua/lib/nvim/logview/nodes.lua',
];


/**
 * What `:Case new` is made of in casedesk.nvim, run by src/newcase.lua in the part of the view `newcase` only (no other
 * page carries it); a module they require that is not listed must be in the core bundle (test/newcase.test.mjs).
 */
export const NEWCASE_MODULES = [
  'config/DEFAULTS', 'new_case', 'blueprint', 'plan', 'templates', 'checklist', 'hints', 'wordings', 'render',
  'caselinks', 'links', 'worknote',
  // the upkeep of the open case (State.md, SWAT stand, tags, route, SLA log)
  'state_file', 'swats', 'tags', 'meta', 'fs_entry', 'sla/actions',
  // `:Case solution`: the solution of the open case, written from the template
  'solution', 'synonyms',
].map((m) => `lua/casedesk/${m}.lua`);
export const NEWCASE_LIB_MODULES = ['lua/lib/lua/strings/patterns.lua'];
export const TEMPLATE_DIR = 'lua/casedesk/templates/';
/** The templates of the default blueprint (test/newcase.test.mjs checks that none is missing), and the one of `:Case solution`. */
export const NEWCASE_TEMPLATES = ['Diagrams', 'JQL', 'KB', 'Links', 'Notes', 'Reply', 'Research', 'SAP', 'SWAT', 'Solution', 'Summary', 'Task', 'Terminologie', 'WorkNote'];

/**
 * The rules of a case that moves to another state by a copy of its folder (`casedesk.web.lifecycle`): pure, but left
 * out of the bundle by the core's manifest, because only casedesk.html moves a case. The part of the view `casemove`
 * carries it and hands it to src/casemove.lua behind the door `plugin`.
 */
export const CASEMOVE_RULES = 'lua/casedesk/web/lifecycle.lua';

/** The fixture of the engine check: an invented BrowserStack device log of casedesk.nvim's tests. */
export const FIXTURE = 'TESTS/fixtures/logview/browserstack-device.log';

/** The invented logs of casedesk.nvim's tests (the browser tests and the comparison of both VMs read them). */
export const FIXTURE_DIR = 'TESTS/fixtures/logview/';

/** Modules of this repository: module name -> file. */
const OWN = {
  casedesk_web: join(root, 'src', 'casedesk_web.lua'),
};

/** @returns {{ casedesk_commit: string, lib_commit: string }} */
export function readLock(file = join(root, 'engine.lock')) {
  const lock = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([a-z_]+)\s*=\s*(\S+)\s*$/);
    if (m) lock[m[1]] = m[2];
  }
  for (const key of ['casedesk_commit', 'lib_commit']) {
    if (!/^[0-9a-f]{40}$/.test(lock[key] ?? '')) throw new Error(`engine.lock: ${key} must be a full commit hash`);
  }
  return { casedesk_commit: lock.casedesk_commit, lib_commit: lock.lib_commit };
}

export function checkout(envName, name) {
  if (process.env[envName]) return process.env[envName];
  if (process.env.REPOS_DIR) return join(process.env.REPOS_DIR, name);
  throw new Error(`${envName} or REPOS_DIR must name the ${name} checkout`);
}

/** The files of one commit under `prefixes`: path -> content (Buffer), read in one `git cat-file --batch`. */
export function gitFiles(dir, commit, prefixes) {
  // -z: without it git quotes a path outside ASCII, and cat-file would not find it
  const paths = execFileSync('git', ['-C', dir, 'ls-tree', '-r', '-z', '--name-only', commit, '--', ...prefixes], {
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
  if (paths.length === 0) throw new Error(`${dir} at ${commit} has no file under ${prefixes.join(', ')}`);
  const out = execFileSync('git', ['-C', dir, 'cat-file', '--batch'], {
    input: paths.map((p) => `${commit}:${p}\n`).join(''),
    maxBuffer: 64 * 1024 * 1024,
  });
  const files = new Map();
  let at = 0;
  for (const path of paths) {
    const eol = out.indexOf(0x0a, at);
    const header = out.subarray(at, eol).toString('utf8');
    if (!/^[0-9a-f]+ blob \d+$/.test(header)) throw new Error(`git cat-file: ${header} (${path})`);
    const size = Number(header.split(' ')[2]);
    files.set(path, out.subarray(eol + 1, eol + 1 + size));
    at = eol + 1 + size + 1;
  }
  return files;
}

/** `lua/a/b/init.lua` -> `a.b`, `lua/a/b.lua` -> `a.b`; null for anything else. */
export function moduleName(path) {
  const m = path.match(/^lua\/(.+)\.lua$/);
  if (!m) return null;
  return m[1].replace(/\/init$/, '').replaceAll('/', '.');
}

/**
 * casedesk.nvim's bundler as it is at `commit`: written once per content to the temp folder (it imports only node:*,
 * so it runs from anywhere) and imported from there.
 */
export async function coreBundler(casedeskDir, commit) {
  const source = execFileSync('git', ['-C', casedeskDir, 'show', `${commit}:scripts/web/bundle.mjs`]);
  const file = join(tmpdir(), `casedesk-web-core-bundle-${createHash('sha256').update(source).digest('hex').slice(0, 16)}.mjs`);
  if (!existsSync(file) || !readFileSync(file).equals(source)) writeFileSync(file, source);
  return import(pathToFileURL(file).href);
}

/**
 * The bundle: `{ engine: { casedesk_commit, lib_commit }, entry, shim, modules: { name: source }, report }`, the
 * fixture's text and the view modules' requires (for the test that they are all in; one under `pcall` may be missing).
 * @param {{ casedesk_commit: string, lib_commit: string }} [lock]
 */
export async function bundle(lock = readLock()) {
  const casedeskDir = checkout('CASEDESK_NVIM_DIR', 'casedesk.nvim');
  const libDir = checkout('LIB_NVIM_DIR', 'lib.nvim');
  const core = await coreBundler(casedeskDir, lock.casedesk_commit);
  const b = core.bundle({ casedeskDir, casedeskCommit: lock.casedesk_commit, libDir, libCommit: lock.lib_commit });
  const modules = { ...b.modules };
  // the Lua sources go into the pages without their comments, those of this repository too
  const strip = (bytes) => {
    const text = bytes.toString('utf8');
    return core.stripComments(text, core.lex(text).comments);
  };
  const own = (file) => strip(readFileSync(join(root, 'src', file)));
  const viewRequires = {};
  for (const [path, bytes] of gitFiles(libDir, lock.lib_commit, VIEW_MODULES)) {
    const name = moduleName(path);
    const text = bytes.toString('utf8');
    if (modules[name]) throw new Error(`bundle: ${name} is in the core already`);
    const { tokens, comments } = core.lex(text);
    modules[name] = core.stripComments(text, comments);
    viewRequires[name] = core.requiresOf(tokens).filter((r) => !r.soft).map((r) => r.name);
  }
  for (const [name, file] of Object.entries(OWN)) {
    if (modules[name]) throw new Error(`bundle: ${name} comes from a pinned repository and from this one`);
    modules[name] = strip(readFileSync(file));
  }
  const newSources = {};
  for (const [dir, commit, paths] of [[casedeskDir, lock.casedesk_commit, NEWCASE_MODULES], [libDir, lock.lib_commit, NEWCASE_LIB_MODULES]]) {
    for (const [path, bytes] of gitFiles(dir, commit, paths)) newSources[moduleName(path)] = strip(bytes);
  }
  const templates = {};
  for (const [path, bytes] of gitFiles(casedeskDir, lock.casedesk_commit, NEWCASE_TEMPLATES.map((n) => `${TEMPLATE_DIR}${n}.md`))) {
    templates[path.slice(TEMPLATE_DIR.length)] = bytes.toString('utf8');
  }
  const newCase = { lua: own('newcase.lua'), sources: JSON.stringify({ modules: newSources, templates }) };
  const fixture = gitFiles(casedeskDir, lock.casedesk_commit, [FIXTURE]).get(FIXTURE).toString('utf8');
  const check = gitFiles(casedeskDir, lock.casedesk_commit, [REPORT_CHECK]).get(REPORT_CHECK).toString('utf8');
  const reportCheck = core.stripComments(check, core.lex(check).comments);
  const caseMove = { lua: own('casemove.lua'), rules: strip(gitFiles(casedeskDir, lock.casedesk_commit, [CASEMOVE_RULES]).get(CASEMOVE_RULES)) };
  const manualTime = own('worklines.lua');
  const catalogSeed = own('catalogseed.lua');
  return { engine: { ...lock }, entry: b.entry, shim: b.shim, modules, report: b.report, viewRequires, fixture, reportCheck, newCase, caseMove, manualTime, catalogSeed };
}

/**
 * The check of the time reports (`casedesk.web.report_check`): left out of the bundle, it would grow every page. Only
 * casedesk.html carries it, in the part of the view Berichte (`reportCheck` of the bundle, without comments), and
 * hands it to the door `report` the first time.
 */
export const REPORT_CHECK = 'lua/casedesk/web/report_check.lua';

/** The invented time reports of casedesk.nvim's tests at the pinned commit: file name -> text. */
export const REPORT_FIXTURE_DIR = 'TESTS/fixtures/zeit-report/';
export function reportFixtures(lock = readLock()) {
  const casedeskDir = checkout('CASEDESK_NVIM_DIR', 'casedesk.nvim');
  const out = {};
  for (const [path, bytes] of gitFiles(casedeskDir, lock.casedesk_commit, [REPORT_FIXTURE_DIR])) {
    out[path.slice(REPORT_FIXTURE_DIR.length)] = bytes.toString('utf8');
  }
  return out;
}

/** The invented logs of casedesk.nvim's tests at the pinned commit: file name -> text. */
export function fixtures(lock = readLock()) {
  const casedeskDir = checkout('CASEDESK_NVIM_DIR', 'casedesk.nvim');
  const out = {};
  for (const [path, bytes] of gitFiles(casedeskDir, lock.casedesk_commit, [FIXTURE_DIR])) {
    out[path.slice(FIXTURE_DIR.length)] = bytes.toString('utf8');
  }
  return out;
}

/** The requests of op `sla` casedesk.nvim's tests check (invented cases), at the pinned commit. */
export const SLA_FIXTURE = 'TESTS/fixtures/web-sla/requests.json';

/** The SLA requests of casedesk.nvim at the pin: `[{ name, mustBeOk?, request }]`. */
export function slaRequests(lock = readLock()) {
  const casedeskDir = checkout('CASEDESK_NVIM_DIR', 'casedesk.nvim');
  const [[, bytes]] = [...gitFiles(casedeskDir, lock.casedesk_commit, [SLA_FIXTURE])];
  return JSON.parse(bytes.toString('utf8'));
}

/** The part of a bundle the page carries: the pins, the entry and shim of the core, the sources. */
export function bundleJson(b) {
  return JSON.stringify({ engine: b.engine, entry: b.entry, shim: b.shim, modules: b.modules });
}

/** The `vim.*` names a source uses outside its comments (`vim.json.decode`, `vim.NIL`, ...). */
export function vimNames(source) {
  const names = new Set();
  for (const line of source.replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, '').split('\n')) {
    const code = line.replace(/--.*$/, '');
    for (const m of code.matchAll(/\bvim((?:\.[A-Za-z_][A-Za-z0-9_]*)+)/g)) names.add('vim' + m[1]);
  }
  return names;
}

async function main() {
  const b = await bundle();
  if (process.argv.includes('--report')) {
    for (const [name, source] of Object.entries(b.modules).sort()) {
      const used = [...vimNames(source)].sort();
      console.log(`${name.padEnd(44)} ${String(source.length).padStart(6)}  ${used.join(' ')}`);
    }
  }
  console.log(`bundle: ${Object.keys(b.modules).length} modules, ${bundleJson(b).length} bytes; fixture ${b.fixture.length} bytes`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
