// What the reading copy page needs that has nothing to do with the screen: which files of a case are logs, a label's
// byte spans as pieces of text, the keys as Neovim reads them. Plain functions, so that Node tests them
// (test/app.test.mjs) and build/pack.mjs puts them into the page as they are (`export` dropped). Which extensions
// are logs, and how a file's bytes become text, the Lua core answers (door `logfiles`, and `open` reads the bytes).

/** The folder of a case the logs are in (`config.assets_dirname`). */
export const ASSETS = 'assets';

/** The folder of a case's drawings, below `Research/` (casedesk.nvim: `Research/Diagrams/Diagrams.md`). */
export const DIAGRAMS_DIR = 'Diagrams';

/** The folder of a case's whiteboards, below `Research/` (the format is tasks-desktop's, `casedesk.web.ink`). */
export const WHITEBOARD_DIR = 'Whiteboard';

/** `a/b/c.txt` -> `a/b`, `c.txt` -> ``. */
export const parentOf = (path) => String(path).split('/').slice(0, -1).join('/');

/** `a/b/c.txt` -> `c.txt`. */
export const baseOf = (path) => String(path).split('/').at(-1) ?? '';

/** Parts joined with `/`, empty ones left out. */
export const joinPath = (...parts) => parts.filter((p) => p !== '' && p !== undefined && p !== null).join('/');

/**
 * The absolute path of `rel` (a path with `/` below the work repo) on this computer, given where the work repo lies
 * there (`base`, as the user wrote it). A Windows place (a drive letter or a `\`) gives the Windows form with `\`, else
 * `/`; `null` without a place or for a part that leaves the repo.
 */
export function absolutePath(base, rel) {
  const root = String(base ?? '').trim();
  if (root === '') return null;
  const parts = String(rel ?? '').split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) return null;
  const windows = /^[A-Za-z]:/.test(root) || root.includes('\\');
  const sep = windows ? '\\' : '/';
  const trimmed = root.replace(/[\\/]+$/, '');
  // the root itself (`/`, `C:\`) keeps its separator
  const head = trimmed === '' ? sep : windows ? trimmed.replaceAll('/', '\\') : trimmed;
  if (!parts.length) return head;
  return head.endsWith(sep) ? head + parts.join(sep) : head + sep + parts.join(sep);
}

/**
 * Zoom of a picture: the next scale for `+`/`-` (steps of a fifth, between 5 % and 800 %), and the scale that fits a
 * picture of `w` x `h` into a box of `bw` x `bh` without making it larger than it is.
 */
export function zoomStep(scale, dir) {
  const next = dir > 0 ? scale * 1.25 : scale / 1.25;
  return Math.min(8, Math.max(0.05, Math.round(next * 1000) / 1000));
}

export function fitScale(w, h, bw, bh) {
  if (!(w > 0 && h > 0 && bw > 0 && bh > 0)) return 1;
  return Math.min(1, bw / w, bh / h);
}

/** The shapes of the whiteboard: drawn as strokes, the only thing the board format (`tasks-ink/1`) holds. */
export const SHAPES = ['line', 'rect', 'arrow'];

/**
 * The strokes (each a flat list of x, y, pressure) of a shape dragged from (x0, y0) to (x1, y1): a line, a rectangle
 * or an arrow (its shaft and its head). The points lie 8 units apart, so that the outline keeps the corners.
 */
export function shapeStrokes(kind, x0, y0, x1, y1) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  let lines;
  if (kind === 'rect') lines = [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];
  else if (kind === 'arrow') {
    const a = Math.atan2(y1 - y0, x1 - x0);
    const l = Math.min(40, len / 3);
    const head = (turn) => [x1 - l * Math.cos(a + turn), y1 - l * Math.sin(a + turn)];
    lines = [[[x0, y0], [x1, y1]], [head(0.5), [x1, y1], head(-0.5)]];
  } else if (kind === 'line') lines = [[[x0, y0], [x1, y1]]];
  else return [];
  if (len < 1) return [];
  return lines.map((corners) => {
    const out = [corners[0][0], corners[0][1], 0.5];
    for (let i = 1; i < corners.length; i++) {
      const [px, py] = corners[i - 1];
      const [x, y] = corners[i];
      const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / 8));
      for (let k = 1; k <= n; k++) out.push(px + ((x - px) * k) / n, py + ((y - py) * k) / n, 0.5);
    }
    return out;
  });
}

/** Largest file the page reads (`casedesk.web.api.MAX_TEXT`). */
export const MAX_LOG_BYTES = 64 * 1024 * 1024;

/**
 * The files under a folder handle (`values()` of the File System Access API), path relative to it, sorted by path.
 * Which of them are logs says the core (door `log_names`): a log, also rotated, a `.gz`, a zip. Folders deeper than
 * `maxDepth` are not walked.
 * @param {{ values(): AsyncIterable<any> }} dir
 * @returns {Promise<{ path: string, handle: any }[]>}
 */
export async function listFiles(dir, maxDepth = 8) {
  const out = [];
  const walk = async (d, prefix, depth) => {
    for await (const h of d.values()) {
      const path = prefix ? `${prefix}/${h.name}` : h.name;
      if (h.kind === 'directory') {
        if (depth < maxDepth) await walk(h, path, depth + 1);
      } else {
        out.push({ path, handle: h });
      }
    }
  };
  await walk(dir, '', 0);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Biggest picture the asset view decodes. */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

/** How much of a text file the asset view shows (the first bytes; a log has its own reading copy). */
export const MAX_PREVIEW_TEXT = 512 * 1024;

const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
};
// what a browser may play; whether it knows the codec inside, only playing it says (the endings of appkit's video-time.ts)
const RECORDING_TYPES = {
  webm: 'video/webm',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
};
const TEXT_TYPES = new Set(['txt', 'md', 'vtt', 'log', 'out', 'json', 'jsonl', 'ndjson', 'xml', 'csv', 'tsv', 'conf', 'ini', 'yaml', 'yml', 'lua', 'ps1', 'bat', 'sql', 'html', 'htm']);
const OFFICE_TYPES = new Set(['doc', 'docx', 'dot', 'dotx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'msg', 'eml']);
const ARCHIVE_TYPES = new Set(['zip', 'gz', '7z', 'tar', 'tgz', 'rar', 'cab']);

/**
 * What the asset view does with a file, by its name: `image` (shown as a picture, an SVG too, always through an
 * `<img>` so that it can run no script), `recording` (video or sound, played), `text` (its first bytes), `pdf`,
 * `office`, `archive` (only a copy to open with the system app) or `other`. `mime` is the type a picture is shown or a
 * recording played with.
 * @param {string} name
 * @returns {{ kind: 'image' | 'recording' | 'text' | 'pdf' | 'office' | 'archive' | 'other', mime: string | null, ext: string }}
 */
export function fileKind(name) {
  const ext = (String(name).match(/\.(\w+)$/)?.[1] ?? '').toLowerCase();
  if (Object.hasOwn(IMAGE_TYPES, ext)) return { kind: 'image', mime: IMAGE_TYPES[ext], ext };
  if (Object.hasOwn(RECORDING_TYPES, ext)) return { kind: 'recording', mime: RECORDING_TYPES[ext], ext };
  if (TEXT_TYPES.has(ext)) return { kind: 'text', mime: null, ext };
  if (ext === 'pdf') return { kind: 'pdf', mime: 'application/pdf', ext };
  if (OFFICE_TYPES.has(ext)) return { kind: 'office', mime: null, ext };
  if (ARCHIVE_TYPES.has(ext)) return { kind: 'archive', mime: null, ext };
  return { kind: 'other', mime: null, ext };
}

/** A place in a recording as text: `mm:ss`, from one hour on `h:mm:ss`. */
export function stampText(seconds) {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const two = (n) => String(n).padStart(2, '0');
  const hours = Math.floor(s / 3600);
  return `${hours ? `${hours}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

/** The seconds of a media fragment's time (`312`, `12.5`, `5:12`, `npt:1:02:03`), or null. */
function fragmentSeconds(text) {
  const t = text.replace(/^npt:/, '');
  if (/^\d+(?:\.\d*)?$/.test(t)) return Number(t);
  const m = /^(?:(\d+):)?(\d+):([0-5]\d(?:\.\d+)?)$/.exec(t);
  if (!m || (m[1] !== undefined && Number(m[2]) > 59)) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * The place a link names in a recording: `meeting.webm#t=312` (a media fragment; of a range its start), without a time
 * the beginning (`timed` false). Null for another kind of file or a time that cannot be read.
 * @param {string} href
 * @returns {{ file: string, start: number, timed: boolean } | null}
 */
export function recordingPlace(href) {
  const [file, ...rest] = String(href).split('#');
  if (fileKind(file.split('?')[0]).kind !== 'recording') return null;
  const part = rest.join('#').split('&').find((p) => p.startsWith('t='));
  if (part === undefined) return { file, start: 0, timed: false };
  let time;
  try {
    time = decodeURIComponent(part.slice(2));
  } catch {
    return null;
  }
  const from = time.split(',')[0];
  const start = from === '' && time !== '' ? 0 : fragmentSeconds(from);
  return start === null ? null : { file, start, timed: true };
}

/** The file with the chapters of a recording, beside it: `meeting.webm` -> `meeting.chapters.vtt`; null for any other file. */
export function chaptersPath(path) {
  return fileKind(path).kind === 'recording' ? path.replace(/\.\w+$/, '.chapters.vtt') : null;
}

// numbers by value; no `sensitivity: 'base'`: `resume` and `résumé` are two folders and must not compare equal
const pathCollator = new Intl.Collator('de', { numeric: true });

/**
 * Every folder and file under a folder handle, as flat entries sorted by path (numbers by value, so `2_x` comes
 * before `10_x`); a folder comes before what is in it. Only handles: nothing is read. Folders deeper than `maxDepth`
 * are not walked. `prefix` goes in front of every path; `keep` (the paths of one folder -> those to list) drops
 * entries before anything below them is opened: a folder it drops is never walked.
 * @param {{ values(): AsyncIterable<any> }} dir
 * @param {number} [maxDepth]
 * @param {{ prefix?: string, keep?: (paths: string[]) => Promise<Iterable<string>> }} [opts]
 * @returns {Promise<{ path: string, name: string, kind: 'file' | 'directory', depth: number, handle: any }[]>}
 */
export async function listTree(dir, maxDepth = 8, { prefix = '', keep = null } = {}) {
  const out = [];
  const walk = async (d, at, depth) => {
    const kids = [];
    for await (const h of d.values()) kids.push({ path: at ? `${at}/${h.name}` : h.name, h });
    const kept = keep && kids.length ? new Set(await keep(kids.map((k) => k.path))) : null;
    for (const { path, h } of kids) {
      if (kept && !kept.has(path)) continue;
      out.push({ path, name: h.name, kind: h.kind === 'directory' ? 'directory' : 'file', depth, handle: h });
      if (h.kind === 'directory' && depth < maxDepth) await walk(h, path, depth + 1);
    }
  };
  await walk(dir, prefix, 0);
  // segment by segment: `a/b` follows `a`, and `a b` does not slip in between
  return out.sort((x, y) => {
    const a = x.path.split('/');
    const b = y.path.split('/');
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = pathCollator.compare(a[i], b[i]);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  });
}

/** The child folder `name` of a folder handle, or null. */
export async function childFolder(dir, name) {
  for await (const h of dir.values()) if (h.kind === 'directory' && h.name === name) return h;
  return null;
}

/** The child file `name` of a folder handle, or null. */
export async function childFile(dir, name) {
  for await (const h of dir.values()) if (h.kind === 'file' && h.name === name) return h;
  return null;
}

/** The folder of an area of the door's `case_layout` below `root`, or null: what makes a folder the root of a work repo. */
async function areaFolder(root, area) {
  let dir = root;
  for (const part of area.dir) dir = dir && (await childFolder(dir, part));
  return dir;
}

/**
 * The work repos at or below a folder that was picked as a case: `root` itself, else the folders down to `levels`
 * below it, that hold the folder of an area (`areaFolder`, as `findCaseFolders` looks for the cases). A folder with
 * the sidecar `meta` is a case, whatever lies in it: the answer is empty. Hidden folders and those that cannot be read
 * are passed over.
 * @param {{ values(): AsyncIterable<any> }} root
 * @param {{ dir: string[] }[]} areas
 * @param {string} meta
 * @returns {Promise<any[]>} their handles
 */
export async function findWorkRepos(root, areas, meta, levels = 2) {
  const isRepo = async (dir) => {
    for (const a of areas) if (await areaFolder(dir, a)) return true;
    return false;
  };
  if (await childFile(root, meta)) return [];
  if (await isRepo(root)) return [root];
  const found = [];
  let level = [root];
  for (let i = 0; i < levels && !found.length; i++) {
    const below = [];
    for (const dir of level) {
      try {
        for await (const h of dir.values()) if (h.kind === 'directory' && !h.name.startsWith('.')) below.push(h);
      } catch {
        // a folder that cannot be read names nothing
      }
    }
    for (const dir of below) if (await isRepo(dir).catch(() => false)) found.push(dir);
    level = below;
  }
  return found;
}

/**
 * The folders below the root of the work repo where cases may be: for each area of the door's `case_layout` its state
 * folders, and every folder in them with its handle. Which of them is a case the door decides (`cases`); nothing is
 * read here. An area whose folder is not there is named in `missing` (`Cases/CS`); a state without a folder is no
 * problem (no case is in that state).
 * @param {{ values(): AsyncIterable<any> }} root
 * @param {{ name: string, dir: string[], states: string[] }[]} areas
 * @returns {Promise<{ found: { area: string, state: string, name: string, handle: any }[], missing: string[] }>}
 */
export async function findCaseFolders(root, areas) {
  const found = [];
  const missing = [];
  for (const a of areas) {
    const dir = await areaFolder(root, a);
    if (!dir) {
      missing.push(a.dir.join('/'));
      continue;
    }
    for (const state of a.states) {
      const sd = await childFolder(dir, state);
      if (!sd) continue;
      for await (const h of sd.values()) if (h.kind === 'directory') found.push({ area: a.name, state, name: h.name, handle: h });
    }
  }
  return { found, missing };
}

/**
 * Every file under a folder handle with the time it was last changed: `[path, ms]`, path relative to the folder. Which
 * of them say when a case was worked on the door decides. A file that cannot be read (gone meanwhile) is left out;
 * folders deeper than `maxDepth` are not walked.
 * @param {{ values(): AsyncIterable<any> }} dir
 * @returns {Promise<[string, number][]>}
 */
export async function fileTimes(dir, maxDepth = 8) {
  const out = [];
  const walk = async (d, prefix, depth) => {
    for await (const h of d.values()) {
      const path = prefix ? `${prefix}/${h.name}` : h.name;
      if (h.kind === 'directory') {
        if (depth < maxDepth) await walk(h, path, depth + 1);
      } else {
        try {
          out.push([path, (await h.getFile()).lastModified]);
        } catch {
          // a file that went away says nothing about the case
        }
      }
    }
  };
  await walk(dir, '', 0);
  return out;
}

/**
 * `fn` over `items`, at most `limit` at a time, the results in the order of `items`; `onDone(count)` after each one.
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @param {(done: number) => void} [onDone]
 * @returns {Promise<R[]>}
 */
export async function inPool(items, limit, fn, onDone) {
  const out = new Array(items.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
      onDone?.(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/** The name of a spreadsheet column: 1 -> `A`, 27 -> `AA`. */
export function columnName(n) {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

/**
 * A path a document names (`img/a.png`, `../b.svg`), seen from the folder of the document `from` (both `/`-separated,
 * relative to the same root); null for an address (`https:`, `data:`) or one that leaves the root.
 * @param {string} from
 * @param {string} target
 * @returns {string | null}
 */
export function relativePath(from, target) {
  const t = String(target).trim();
  if (!t || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('//')) return null;
  const parts = t.startsWith('/') ? [] : String(from).split('/').slice(0, -1);
  for (const p of t.split(/[?#]/)[0].split('/')) {
    if (p === '' || p === '.') continue;
    if (p === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      let name = p;
      try {
        name = decodeURIComponent(p);
      } catch {
        // a `%` that starts no escape stays as written
      }
      parts.push(name);
    }
  }
  return parts.join('/');
}

const dateFormats = new Map();

/** A point in time (ms) as people of `locale` write date and time: `30.11.2026, 17:45` in German. */
export function formatWhen(ms, locale = 'de') {
  let f = dateFormats.get(locale);
  if (!f) dateFormats.set(locale, (f = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })));
  return f.format(ms);
}

/**
 * A label and its spans (byte ranges of its UTF-8 form, 0-based, end exclusive, with a group name, as casedesk.nvim's
 * view writes them) as pieces of text with the group of each: `[{ text, group }]`, `group` null where no span is. A
 * later span wins where two overlap; a span outside the label is cut to it.
 * @param {string} label
 * @param {[number, number, string][]} spans
 * @returns {{ text: string, group: string | null }[]}
 */
export function pieces(label, spans) {
  if (!spans || spans.length === 0) return [{ text: label, group: null }];
  const bytes = new TextEncoder().encode(label);
  const group = new Array(bytes.length).fill(null);
  for (const [from, to, name] of spans) {
    for (let i = Math.max(0, from); i < Math.min(bytes.length, to); i++) group[i] = name;
  }
  const dec = new TextDecoder();
  const out = [];
  let start = 0;
  for (let i = 1; i <= bytes.length; i++) {
    // never cut inside a character: a continuation byte joins the piece before it
    if (i < bytes.length && (group[i] === group[start] || (bytes[i] & 0xc0) === 0x80)) continue;
    out.push({ text: dec.decode(bytes.subarray(start, i)), group: group[start] });
    start = i;
  }
  return out;
}

/** The language of the page: what its markup says, German (the language of the text) when it says nothing. */
export function pageLocale(doc = globalThis.document) {
  return doc?.documentElement?.lang || 'de';
}

const numberFormats = new Map();

/** A number as people of `locale` write it: `12345` -> `12.345` in German. */
export function formatNumber(n, locale = 'de', options) {
  const key = locale + JSON.stringify(options ?? {});
  let f = numberFormats.get(key);
  if (!f) numberFormats.set(key, (f = new Intl.NumberFormat(locale, options)));
  return f.format(n);
}

/** `1234567` -> `1,2 MB` (German), `1.2 MB` (English). */
export function formatSize(n, locale = 'de') {
  const one = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  if (n < 1024) return `${formatNumber(n, locale)} B`;
  if (n < 1024 * 1024) return `${formatNumber(n / 1024, locale, one)} kB`;
  return `${formatNumber(n / 1024 / 1024, locale, one)} MB`;
}

/**
 * The keys of the reading copy, as in casedesk.nvim (`log_view.keys`): action -> key sequences. `j`/`k`/`gg`/`G` move
 * as in Neovim; `<CR>` is Enter.
 */
export const KEYS = {
  toggle: ['<CR>', 'za'],
  open: ['zo'],
  close: ['zc'],
  close_all: ['zM'],
  open_all: ['zR'],
  original: ['gO'],
  mark: ['m'],
  diff: ['gd'],
  next_error: [']e'],
  prev_error: ['[e'],
  next_warn: [']w'],
  prev_warn: ['[w'],
  next_request: [']r'],
  prev_request: ['[r'],
  next_known: [']k'],
  prev_known: ['[k'],
  next_gap: [']g'],
  prev_gap: ['[g'],
  filter: ['gf'],
  filter_pop: ['gF'],
  range: ['gz'],
  filter_clear: ['g0'],
  tz: ['tz'],
  repeats: ['gr'],
  mode: ['gs'],
  help: ['g?'],
  down: ['j', '<Down>'],
  up: ['k', '<Up>'],
  first: ['gg', '<Home>'],
  last: ['G', '<End>'],
  page_down: ['<C-d>', '<PageDown>'],
  page_up: ['<C-u>', '<PageUp>'],
};

/** A `KeyboardEvent` as one key of a sequence (`j`, `G`, `<CR>`, `<C-d>`); null for a key that is none (Shift alone). */
export function keyName(ev) {
  const k = ev.key;
  if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') return null;
  const special = { Enter: '<CR>', ArrowDown: '<Down>', ArrowUp: '<Up>', Home: '<Home>', End: '<End>', PageDown: '<PageDown>', PageUp: '<PageUp>', Escape: '<Esc>' };
  let name = special[k] ?? (k.length === 1 ? k : null);
  if (name === null) return null;
  if (ev.ctrlKey && k.length === 1) name = `<C-${k.toLowerCase()}>`;
  else if (ev.altKey || ev.metaKey) return null;
  return name;
}

/**
 * Reads key sequences: `feed(key)` answers the action of a complete sequence, `pending` while a prefix of one is typed,
 * `none` for a key that starts no sequence (the prefix typed before is dropped, as Neovim does).
 */
export class KeyReader {
  constructor(keys = KEYS) {
    this.map = new Map();
    for (const [action, seqs] of Object.entries(keys)) for (const s of seqs) this.map.set(s, action);
    this.prefixes = new Set();
    for (const s of this.map.keys()) {
      const parts = splitKeys(s);
      for (let i = 1; i < parts.length; i++) this.prefixes.add(parts.slice(0, i).join(''));
    }
    this.typed = '';
  }

  /** @returns {{ kind: 'action', action: string } | { kind: 'pending' } | { kind: 'none' }} */
  feed(key) {
    const seq = this.typed + key;
    if (this.map.has(seq) && !this.prefixes.has(seq)) {
      this.typed = '';
      return { kind: 'action', action: this.map.get(seq) };
    }
    if (this.prefixes.has(seq)) {
      this.typed = seq;
      return { kind: 'pending' };
    }
    this.typed = '';
    // the key alone may start or be a sequence of its own
    if (seq !== key) return this.feed(key);
    return { kind: 'none' };
  }

  reset() {
    this.typed = '';
  }
}

/** `g<CR>` -> ['g', '<CR>']. */
function splitKeys(s) {
  return s.match(/<[^>]+>|./g) ?? [];
}

/** The groups of the side bar, in their order: key of `view.groups`, title. */
export const GROUPS = [
  ['errors', 'Fehler'],
  ['warnings', 'Warnungen'],
  ['exceptions', 'Exceptions'],
  ['gaps', 'Lücken'],
  ['repeats', 'Wiederholungen'],
  ['known', 'Bekannt'],
];

/** A catalog link as the side bar shows it: a URL opens in a new tab, `case:<nr>` is a case, the rest is text. */
export function linkKind(link) {
  const s = String(link);
  if (/^https?:\/\/[^\s]+$/i.test(s)) return { kind: 'url', text: s, href: s };
  const c = s.match(/^case:(.+)$/i);
  if (c) return { kind: 'case', text: c[1] };
  return { kind: 'ref', text: s };
}

/**
 * The task and the ticket a catalog item names (`task`, `ticket` of log-patterns.md), as the side bar shows them:
 * the task as its id (the browser has no task vault, so no status), the ticket as a link (`linkKind`).
 */
export function knownRefs(item) {
  const out = [];
  if (typeof item?.task === 'string' && item.task) out.push({ label: 'Task', kind: 'ref', text: item.task });
  if (typeof item?.ticket === 'string' && item.ticket) out.push({ label: 'Ticket', ...linkKind(item.ticket) });
  return out;
}

// ── the browser's history ────────────────────────────────────────────────────────────────────────────────────────
//
// Each view of the page is one entry of the browser's history. What the entry needs to show the view again lives in
// `history.state` of this tab (the folder's id in the list of folders used, the case, the logs, the file); the address
// names the view only. The browser keeps the address and the title of every entry in its history on disk (and Chrome
// sync sends it on), so neither holds a case number, a path or a name of a file.

/** The views that are an entry of the history. */
export const NAV_VIEWS = ['start', 'area', 'search', 'refs', 'knowledge', 'lookup', 'numbers', 'time', 'reports', 'case', 'logs', 'assets', 'stream', 'boards', 'caserefs'];

/** The sections of the assets view. */
export const NAV_SECTIONS = ['assets', 'diagrams', 'all', 'trash'];

/** The version of `history.state` this page writes: an entry of another shape is the start page. */
export const NAV_VERSION = 1;

/** What the title says of a view (`casedesk · Assets`): the words of the page, never the case. */
export const NAV_TITLES = {
  start: 'Start',
  area: 'Fälle',
  search: 'Suchen',
  refs: 'Referenzen',
  knowledge: 'Wissen',
  lookup: 'Nachschlagen',
  numbers: 'Zahlen',
  time: 'Arbeitszeit',
  reports: 'Berichte',
  case: 'Fall',
  logs: 'Logs',
  assets: 'Assets',
  diagrams: 'Diagramme',
  all: 'Ganzer Fall',
  trash: 'Papierkorb',
  stream: 'Activity Stream',
  boards: 'Whiteboards',
  caserefs: 'Referenzen des Falls',
};

const navText = (v, max = 4096) => (typeof v === 'string' && v !== '' && v.length <= max ? v : null);

/**
 * The state of an entry as the page reads it back, or null: `history.state` is this page's own, but what comes back
 * from the browser is checked like any input (another version, a hand-made entry).
 */
export function readNavState(raw) {
  if (typeof raw !== 'object' || raw === null || raw.cd !== NAV_VERSION || !NAV_VIEWS.includes(raw.view)) return null;
  const s = { cd: NAV_VERSION, view: raw.view };
  // the search, the references and the knowledge name nothing of what was looked for: that stays in the page's memory
  if (raw.view === 'start' || raw.view === 'search' || raw.view === 'refs' || raw.view === 'lookup') return s;
  if (raw.view === 'knowledge') {
    // the file on show, by its path below the work repo
    const file = navText(raw.file);
    return file ? { ...s, file } : s;
  }
  if (raw.view === 'area') {
    const area = navText(raw.area, 64);
    return area ? { ...s, area } : null;
  }
  if (raw.view === 'numbers') {
    // a range of days: no case in it
    const kind = RANGE_KINDS.includes(raw.kind) ? raw.kind : 'month';
    const anchor = /^\d{4}-\d{2}-\d{2}$/.test(raw.anchor ?? '') ? raw.anchor : null;
    const until = /^\d{4}-\d{2}-\d{2}$/.test(raw.until ?? '') ? raw.until : null;
    return { ...s, kind, ...(anchor ? { anchor } : {}), ...(kind === 'free' && until ? { until } : {}) };
  }
  if (raw.view === 'reports') {
    // a year of the time reports, and maybe one of its months: no case in it
    const year = /^\d{4}$/.test(raw.year ?? '') ? raw.year : null;
    const month = year && /^\d{4}-\d{2}$/.test(raw.month ?? '') && raw.month.startsWith(year) ? raw.month : null;
    return { ...s, ...(year ? { year } : {}), ...(month ? { month } : {}) };
  }
  if (raw.view === 'time') {
    // a range of days of the work time: no case in it
    const kind = TIME_KINDS.includes(raw.kind) ? raw.kind : 'day';
    const anchor = /^\d{4}-\d{2}-\d{2}$/.test(raw.anchor ?? '') ? raw.anchor : null;
    const until = /^\d{4}-\d{2}-\d{2}$/.test(raw.until ?? '') ? raw.until : null;
    return { ...s, kind, ...(anchor ? { anchor } : {}), ...(kind === 'free' && until ? { until } : {}) };
  }
  s.folder = navText(raw.folder, 128);
  s.token = navText(raw.token, 128);
  if (!s.folder && !s.token) return null;
  const ident = raw.ident;
  s.ident =
    typeof ident === 'object' && ident !== null && navText(ident.area, 64) && navText(String(ident.short ?? ''), 64)
      ? { area: ident.area, short: String(ident.short), repoPath: navText(ident.repoPath) }
      : null;
  if (raw.view === 'logs') {
    const logs = Array.isArray(raw.logs) ? raw.logs.map((p) => navText(p)).filter(Boolean) : [];
    if (!logs.length || logs.length > 64) return null;
    s.logs = logs;
  } else if (raw.view === 'assets') {
    s.section = NAV_SECTIONS.includes(raw.section) ? raw.section : 'assets';
    const file = navText(raw.file);
    if (file) s.file = file;
  } else if (raw.view === 'stream') {
    s.stream = Number.isInteger(raw.stream) && raw.stream >= 0 && raw.stream < 1000 ? raw.stream : 0;
  }
  return s;
}

/** The address of an entry: the view and, in the assets, the section; nothing of the case. */
export function viewHash(state) {
  const view = NAV_VIEWS.includes(state?.view) ? state.view : 'start';
  const section = view === 'assets' && NAV_SECTIONS.includes(state.section) && state.section !== 'assets' ? `&section=${state.section}` : '';
  return `#view=${view}${section}`;
}

/** The title of an entry (tab, history list): the view in the words of the page. */
export function viewTitle(state) {
  const view = NAV_VIEWS.includes(state?.view) ? state.view : 'start';
  const key = view === 'assets' && NAV_SECTIONS.includes(state.section) ? state.section : view;
  return view === 'start' ? 'casedesk' : `casedesk · ${NAV_TITLES[key]}`;
}

/** Whether two states show the same view: then a view drawn again replaces its entry instead of adding one. */
export function sameNavView(a, b) {
  if (!a || !b) return false;
  return JSON.stringify(readNavState(a)) === JSON.stringify(readNavState(b));
}

// ── the numbers of the monthly goal ──────────────────────────────────────────────────────────────────────────────
//
// The page counts nothing itself (`casedesk.web.goal` in the core does): these only name a range of days, the UTC
// offset of each day from the browser's clock, and a length of time.

/** The kinds of range the view of the numbers offers. */
export const RANGE_KINDS = ['week', 'month', 'quarter', 'year', 'free'];

/** The longest free range in days (the core counts up to 1,100). */
export const MAX_RANGE_DAYS = 1100;

const pad2 = (n) => String(n).padStart(2, '0');

/** `YYYY-MM-DD` of a local date. */
export function isoDay(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** The local date of `YYYY-MM-DD` (noon, so that no change of summer time moves it), or null. */
export function dayDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text ?? ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return isoDay(d) === text ? d : null;
}

/**
 * The days of a range of `kind` around the day `anchor`: the week from Monday, the month, the quarter, the year; a free
 * range is `anchor` to `until`. `{ since, until }`, or null for a range that is none.
 */
export function rangeOf(kind, anchor, until) {
  const a = dayDate(anchor);
  if (!a) return null;
  const y = a.getFullYear();
  const m = a.getMonth();
  if (kind === 'week') {
    const back = (a.getDay() + 6) % 7;
    const from = new Date(y, m, a.getDate() - back, 12);
    return { since: isoDay(from), until: isoDay(new Date(y, m, a.getDate() - back + 6, 12)) };
  }
  if (kind === 'month') return { since: isoDay(new Date(y, m, 1, 12)), until: isoDay(new Date(y, m + 1, 0, 12)) };
  if (kind === 'quarter') {
    const q = m - (m % 3);
    return { since: isoDay(new Date(y, q, 1, 12)), until: isoDay(new Date(y, q + 3, 0, 12)) };
  }
  if (kind === 'year') return { since: `${y}-01-01`, until: `${y}-12-31` };
  if (kind === 'free') {
    const b = dayDate(until);
    if (!b || b < a) return null;
    if (Math.round((b - a) / 86400000) + 1 > MAX_RANGE_DAYS) return null;
    return { since: anchor, until };
  }
  return null;
}

/** The anchor one range of `kind` before (`dir` -1) or after (+1) `anchor`; a free range moves by its own length. */
export function shiftAnchor(kind, anchor, dir, until) {
  const a = dayDate(anchor);
  if (!a) return anchor;
  const y = a.getFullYear();
  const m = a.getMonth();
  if (kind === 'week') return isoDay(new Date(y, m, a.getDate() + 7 * dir, 12));
  if (kind === 'month') return isoDay(new Date(y, m + dir, 1, 12));
  if (kind === 'quarter') return isoDay(new Date(y, m - (m % 3) + 3 * dir, 1, 12));
  if (kind === 'year') return `${y + dir}-01-01`;
  const b = dayDate(until);
  if (!b) return anchor;
  const len = Math.round((b - a) / 86400000) + 1;
  return isoDay(new Date(y, m, a.getDate() + len * dir, 12));
}

/** A free range moved by its own length (`dir` -1 or 1): both ends move, so it keeps its days. */
export function shiftFree(since, until, dir) {
  const a = dayDate(since);
  const b = dayDate(until);
  if (!a || !b) return { since, until };
  const len = Math.round((b - a) / 86400000) + 1;
  const at = (d) => isoDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + len * dir, 12));
  return { since: at(a), until: at(b) };
}

/** The UTC offset of each day of a range in minutes, from this browser's clock at noon (`+60` for CET). */
export function dayOffsets(since, until) {
  const out = {};
  const a = dayDate(since);
  const b = dayDate(until);
  if (!a || !b) return out;
  for (let d = a; d <= b; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12)) out[isoDay(d)] = -d.getTimezoneOffset();
  return out;
}

/** `7:05` of a number of minutes. */
export function hoursText(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(m / 60)}:${pad2(m % 60)}`;
}

// ── the timeline of a log ────────────────────────────────────────────────────────────────────────────────────────
//
// The model is the core's (door `timeline`, `lib.lua.logview.timeline.build`); these only lay it out in per cent of
// the width and write its times, as the reading copy writes them in Neovim.

/** The kinds of events, as Neovim's timeline names them. */
export const TIMELINE_WORDS = { error: 'Fehler', known: 'Bekannt', gap: 'Lücke', session_start: 'Session-Start', session_end: 'Session-Ende', slow: 'Langsam' };

/**
 * A time of the model as text: `14:05` on the clock of the log (original, UTC), `Tag 2 14:05` for a log without dates,
 * `+1:05` since the first entry; `withDay` puts the day in front (`30.10. 23:00`).
 */
export function timelineClock(ms, mode, { undated = false, withDay = false } = {}) {
  if (mode === 'relative') {
    const m = Math.floor(Math.max(0, ms) / 60000);
    return `+${Math.floor(m / 60)}:${pad2(m % 60)}`;
  }
  const iso = new Date(ms).toISOString();
  const hm = iso.slice(11, 16);
  if (!withDay) return hm;
  if (undated) return `Tag ${Math.floor(ms / 86400000) + 1} ${hm}`;
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}. ${hm}`;
}

/**
 * The timeline laid out: per lane (one, or one per log of a merge) its bars, a row of errors and warnings, the events
 * as marks, and the labels of the axis (a day where it changes). Positions and sizes in per cent.
 */
export function timelineLayout(t, { labels = 6 } = {}) {
  const buckets = Array.isArray(t?.buckets) ? t.buckets : [];
  const n = buckets.length;
  if (!n) return { lanes: [], levels: [], marks: [], ticks: [] };
  const w = 100 / n;
  const tags = Array.isArray(t.tags) && t.tags.length ? t.tags : [null];
  const lanes = tags.map((tag) => {
    const counts = buckets.map((b) => (tag === null ? b.n : (b.by_tag?.[tag] ?? 0)));
    const most = Math.max(1, ...counts);
    return {
      tag,
      bars: counts.map((c, i) => (c ? { i, x: i * w, w, h: Math.max(4, (c / most) * 100), n: c, from: buckets[i].from } : null)).filter(Boolean),
    };
  });
  const worst = Math.max(1, ...buckets.map((b) => b.errors + b.warns));
  const levels = buckets
    .map((b, i) => (b.errors || b.warns ? { i, x: i * w, w, h: Math.max(15, ((b.errors + b.warns) / worst) * 100), errors: b.errors, warns: b.warns, kind: b.errors ? 'error' : 'warn' } : null))
    .filter(Boolean);
  const span = Math.max(1, t.to - t.from);
  const marks = (Array.isArray(t.events) ? t.events : []).map((ev) => ({ ...ev, x: Math.min(100, Math.max(0, ((ev.t - t.from) / span) * 100)) }));
  const every = Math.max(1, Math.ceil(n / labels));
  const ticks = [];
  let day = null;
  for (let i = 0; i < n; i += every) {
    const from = buckets[i].from;
    const d = Math.floor(from / 86400000);
    const withDay = t.mode !== 'relative' && (day === null || d !== day);
    day = d;
    ticks.push({ x: i * w, text: timelineClock(from, t.mode, { undated: t.undated === true, withDay }) });
  }
  return { lanes, levels, marks, ticks };
}

// ── the work time ────────────────────────────────────────────────────────────────────────────────────────────────
//
// The worklog of casedesk.nvim as calendar entries is cut by the core (door `time_blocks`); these only name the range
// of the view, read a time of day, and keep the entries chosen.

/** The kinds of range the work time view offers. */
export const TIME_KINDS = ['day', 'week', 'free'];

/** The longest range of the work time view in days (the door cuts no more at once). */
export const MAX_TIME_DAYS = 62;

/** The days of a range of the work time view: one day, its week, or a free range of at most `MAX_TIME_DAYS`; or null. */
export function timeRangeOf(kind, anchor, until) {
  if (kind === 'day') return dayDate(anchor) ? { since: anchor, until: anchor } : null;
  if (kind !== 'week' && kind !== 'free') return null;
  const r = rangeOf(kind, anchor, until);
  if (!r) return null;
  return Math.round((dayDate(r.until) - dayDate(r.since)) / 86400000) + 1 > MAX_TIME_DAYS ? null : r;
}

/**
 * A request of tasks-web for the work time (`read`, `what: 'time-entries'`), checked field by field: the range (days,
 * at most `MAX_TIME_DAYS`), `mode` (`merged` or `exact`), `away`, `breaks`, `notes` (booleans, absent = false).
 * `{ ok: true, since, until, mode, away, breaks, notes }`, or `{ ok: false, message }` naming the field.
 */
export function timeRequest(d) {
  if (!d || typeof d !== 'object') return { ok: false, message: 'no request' };
  if (d.what !== 'time-entries') return { ok: false, message: 'what must be time-entries' };
  if (!dayDate(d.since)) return { ok: false, message: 'since must be a day (YYYY-MM-DD)' };
  if (!dayDate(d.until)) return { ok: false, message: 'until must be a day (YYYY-MM-DD)' };
  const range = timeRangeOf('free', d.since, d.until);
  if (!range) return { ok: false, message: `since..until must be a range of at most ${MAX_TIME_DAYS} days` };
  const mode = d.mode ?? 'merged';
  if (mode !== 'merged' && mode !== 'exact') return { ok: false, message: 'mode must be merged or exact' };
  const out = { ok: true, since: range.since, until: range.until, mode };
  for (const k of ['away', 'breaks', 'notes']) {
    if (d[k] !== undefined && typeof d[k] !== 'boolean') return { ok: false, message: `${k} must be true or false` };
    out[k] = d[k] === true;
  }
  return out;
}

/** Minutes since midnight of `HH:MM` (`24:00` is 1440), or null. */
export function clockMinutes(text) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(text ?? ''));
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[2]) < 60 && v <= 1440 ? v : null;
}

/** The minutes `[a, b]` pairs of one day cover, each minute once; a pair with a missing end or `b <= a` counts nothing. */
function unionMinutes(pairs) {
  const spans = pairs.filter(([a, b]) => a !== null && b !== null && b > a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = -1;
  for (const [a, b] of spans) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}

/**
 * The `time-blocks/1` document of the entries chosen (`chosen`: their indices). Every day of the range stays named:
 * an import of it takes away on those days what an earlier import of the same source put there and is not chosen now.
 */
export function chosenDoc(doc, chosen) {
  return { ...doc, days: [...doc.days], entries: doc.entries.filter((_, i) => chosen.has(i)) };
}

/**
 * Whether an entry of the work time matches the filter `query`: every word of it (case ignored) is in its title, its
 * case (`caseRef`, `SAP/2000001`), its note or the word of its kind (`words`: `{ work: 'Arbeitszeit', … }`).
 */
export function timeMatches(e, caseRef, query, words = {}) {
  const q = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!q.length) return true;
  const hay = [e.title, caseRef, e.note, words[e.type], e.type].filter((x) => typeof x === 'string').join(' ').toLowerCase();
  return q.every((w) => hay.includes(w));
}

/**
 * The month of hand-written entries: how many cases, how many minutes in all, how many per case. A case is the number in
 * the entry's title (the door also names its area where the page knows it); time with no number counts in the total only.
 */
export function monthSummary(entries, cases = []) {
  let minutes = 0;
  let onCases = 0;
  const perCaseMap = new Map();
  entries.forEach((e, i) => {
    const m = (clockMinutes(e.end) ?? 0) - (clockMinutes(e.start) ?? 0);
    minutes += m;
    const id = typeof cases[i] === 'string' ? cases[i].split('/')[1] : /(?<!\d)\d{5,}(?!\d)/.exec(e.title ?? '')?.[0];
    if (!id) return;
    onCases += m;
    perCaseMap.set(id, (perCaseMap.get(id) ?? 0) + m);
  });
  const n = perCaseMap.size;
  return { cases: n, minutes, perCase: n ? Math.round(onCases / n) : 0, byCase: [...perCaseMap].sort(([a], [b]) => a.localeCompare(b)) };
}

/** The month summary as Markdown: the three figures, then the minutes of each case. */
export function monthMarkdown(entries, cases, name) {
  const s = monthSummary(entries, cases);
  return [
    `# Monatsübersicht (${name})`,
    '',
    `- Fälle: ${s.cases}`,
    `- Stunden gesamt: ${hoursText(s.minutes)}`,
    `- Schnitt je Fall: ${hoursText(s.perCase)}`,
    '',
    '| Fall | Zeit |',
    '| --- | --- |',
    ...s.byCase.map(([id, m]) => `| ${id} | ${hoursText(m)} |`),
    '',
  ].join('\n');
}

/**
 * The rows of an export of the work time: the entries at `indices` (in that order) as plain fields, the minutes of an
 * entry with a start and an end, none of one for the whole day. `cases[i]` is the case of entry `i` (or null).
 */
export function timeExportRows(entries, cases, indices, words = {}, certainty = {}) {
  return indices.map((i) => {
    const e = entries[i];
    const a = clockMinutes(e.start);
    const b = clockMinutes(e.end);
    const timed = !e.all_day && a !== null && b !== null;
    return {
      date: e.date ?? '',
      start: timed ? e.start : '',
      end: timed ? e.end : '',
      minutes: timed ? Math.max(0, b - a) : null,
      kind: words[e.type] ?? e.type ?? '',
      case: typeof cases?.[i] === 'string' ? cases[i] : '',
      title: e.title ?? '',
      certainty: certainty[e.certainty] ?? '',
      note: e.note ?? '',
    };
  });
}

const TIME_COLUMNS = [
  ['date', 'Datum'],
  ['start', 'Von'],
  ['end', 'Bis'],
  ['minutes', 'Minuten'],
  ['kind', 'Art'],
  ['case', 'Fall'],
  ['title', 'Titel'],
  ['certainty', 'Sicherheit'],
  ['note', 'Notiz'],
];

/**
 * The rows as CSV for a spreadsheet: `;` between the fields (Excel in German reads it so), CRLF, a BOM in front (Excel
 * takes the file as UTF-8 then). A field that would start a formula (`=`, `+`, `-`, `@`, a tab) gets a `'` in front.
 */
export function timeCsv(rows) {
  const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[;"\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const lines = [TIME_COLUMNS.map(([, title]) => title).join(';')];
  for (const r of rows) lines.push(TIME_COLUMNS.map(([k]) => cell(r[k])).join(';'));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

/**
 * The rows as a Markdown table under the heading `title`, below it the sum per kind (`Arbeitszeit 2:15 · Pause 0:30`):
 * a minute two rows of one kind and day share counts once, a row for the whole day not at all.
 */
export function timeMarkdown(rows, title) {
  const cell = (v) => (v === null || v === undefined ? '' : String(v)).replace(/[\r\n]+/g, ' ').replaceAll('\\', '\\\\').replaceAll('|', '\\|');
  const out = [`# ${cell(title)}`, '', `| ${TIME_COLUMNS.map(([, t]) => t).join(' | ')} |`, `|${TIME_COLUMNS.map(([k]) => (k === 'minutes' ? ' ---: ' : ' --- ')).join('|')}|`];
  for (const r of rows) out.push(`| ${TIME_COLUMNS.map(([k]) => cell(r[k])).join(' | ')} |`);
  const perKind = new Map();
  for (const r of rows) {
    if (r.minutes === null || r.minutes === undefined) continue;
    const days = perKind.get(r.kind) ?? new Map();
    perKind.set(r.kind, days);
    days.set(r.date, [...(days.get(r.date) ?? []), [clockMinutes(r.start), clockMinutes(r.end)]]);
  }
  const sums = [...perKind].map(([kind, days]) => `${kind} ${hoursText([...days.values()].reduce((s, pairs) => s + unionMinutes(pairs), 0))}`);
  out.push('', `Summe: ${sums.length ? sums.join(' · ') : hoursText(0)} (${rows.length} Einträge)`, '');
  return out.join('\n');
}

/**
 * The rows of a zip's listing: its members (paths as the core lists them, sorted) with the folders they lie in, each
 * folder once before its first member, `depth` the steps below the root. `{ kind: 'directory', name, path, depth }`
 * or `{ kind: 'file', name, path, depth, entry }`.
 */
export function zipRows(entries) {
  const rows = [];
  const seen = new Set();
  for (const entry of entries) {
    const parts = String(entry.path).split('/').filter(Boolean);
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join('/');
      if (seen.has(path)) continue;
      seen.add(path);
      rows.push({ kind: 'directory', name: parts[i], path, depth: i });
    }
    rows.push({ kind: 'file', name: parts.at(-1) ?? '', path: parts.join('/'), depth: parts.length - 1, entry });
  }
  return rows;
}
