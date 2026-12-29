// The view `video` of casedesk.html, packed apart (LAZY_VIEWS): a recording of the case. Its preview plays it, with its
// chapters and with the places the documents of the case name in it; a place in a document opens a player that floats
// over the page, so that the text stays readable; a card in the file list shows the same at a glance.
//
// The form is the one of appkit's player (`ui-kit/src/video-time.ts`) and of tasks.nvim: a place is a link with
// `#t=<seconds>` (util.js, `recordingPlace`), the chapters lie in `<name>.chapters.vtt` beside the recording. Nothing is
// written here, and nothing leaves the machine: the page plays the file from the disk (`blob:`), it is never read into
// the memory as a whole.

/* global VIDEO_CSS, h, $, st, list, errText, relativePath, fileKind, recordingPlace, stampText, chaptersPath */

/** The largest document that is searched for places, and how many of a case at most. */
const MAX_DOC = 512 * 1024;
const MAX_DOCS = 300;
/** How long the pointer rests on a name until its card shows, and how long it may be away until the card goes (ms). */
const CARD_IN = 350;
const CARD_OUT = 200;
/** How many chapters and places the card names; the preview has them all. */
const CARD_ROWS = 6;

/** A WebVTT time (`mm:ss.ttt` or `hh:mm:ss.ttt`) in seconds, or null. */
function vttSeconds(text) {
  const m = /^(?:(\d{2,}):)?(\d{2}):(\d{2})\.(\d{3})$/.exec(text);
  if (!m || Number(m[2]) > 59 || Number(m[3]) > 59) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

/**
 * The chapters of a `.chapters.vtt`: each cue is one, its first line of text the title. A cue whose times cannot be
 * read, that has no text, or that begins before the one before it ends is left out and counted; the rest stands.
 * @param {string} vtt
 * @returns {{ chapters: { start: number, end: number, title: string }[], left: number, why?: string }}
 */
export function readChapters(vtt) {
  if (!/^\uFEFF?WEBVTT(?:[ \t\r\n]|$)/.test(vtt)) return { chapters: [], left: 0, why: 'Die Kapiteldatei beginnt nicht mit WEBVTT.' };
  const found = [];
  let left = 0;
  const blocks = vtt.split(/\r\n|\r|\n/).slice(1).join('\n').split(/\n{2,}/);
  for (const text of blocks) {
    const block = text.split('\n').filter((line) => line !== '');
    if (!block.length || /^(?:NOTE|STYLE|REGION)(?:[ \t]|$)/.test(block[0])) continue;
    const at = block.findIndex((line) => line.includes('-->'));
    if (at < 0) continue;
    const [from, rest] = block[at].split('-->');
    const start = vttSeconds(from.trim());
    const end = vttSeconds(rest.trim().split(/[ \t]/)[0]);
    const title = (block[at + 1] ?? '').trim();
    if (start === null || end === null || end < start || !title) left += 1;
    else found.push({ start, end, title });
  }
  const chapters = [];
  for (const chapter of found.sort((a, b) => a.start - b.start)) {
    const before = chapters.at(-1);
    if (before && (chapter.start === before.start || chapter.start < before.end)) left += 1;
    else chapters.push(chapter);
  }
  return { chapters, left };
}

/** The index of the chapter that runs at `seconds`, or -1. */
export function chapterAt(chapters, seconds) {
  const i = chapters.findLastIndex((c) => seconds >= c.start);
  return i >= 0 && seconds < chapters[i].end ? i : -1;
}

/**
 * The places a Markdown text names in recordings: every link with a `#t=` to one, as `{ path, start, text }`, `path`
 * seen from the root of the case (`relative(target)` answers it, or null for a target elsewhere). A link inside a
 * fenced block or inline code is an example, no place.
 * @param {string} text
 * @param {(target: string) => string | null} relative
 * @param {(ref: string) => { file: string, start: number, timed: boolean } | null} place
 */
export function placesIn(text, relative, place) {
  const out = [];
  let fence = null;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    for (const m of line.replace(/(`+)(?!`).*?[^`]\1(?!`)/g, '').matchAll(/\[([^[\]]*)\]\((?:<([^<>]*)>|((?:[^\s()]|\([^\s()]*\))+))[^()]*\)/g)) {
      const at = place(m[2] ?? m[3]);
      const path = at?.timed ? relative(at.file) : null;
      if (path) out.push({ path, start: at.start, text: m[1].trim() });
    }
  }
  return out;
}

// The places of a case are read once per reading of the case (a write reads the case again and makes a new one).
const placesOf = new WeakMap();

/** Every place the Markdown files of the open case name, with the file that names it. */
function casePlaces() {
  const f = st.folder;
  if (!f) return Promise.resolve([]);
  if (!placesOf.has(f)) {
    const docs = list(f.all).filter((e) => e.kind === 'file' && /\.(md|markdown)$/i.test(e.name));
    placesOf.set(
      f,
      Promise.all(
        docs.slice(0, MAX_DOCS).map(async (e) => {
          try {
            const file = await e.handle.getFile();
            if (file.size > MAX_DOC) return [];
            return placesIn(await file.text(), (t) => relativePath(e.path, t), recordingPlace).map((p) => ({ ...p, doc: e.path }));
          } catch {
            // a document that cannot be read names nothing here; opening it says why
            return [];
          }
        }),
      ).then((all) => all.flat()),
    );
  }
  return placesOf.get(f);
}

/** What the page knows of a recording: its chapters (from the file beside it) and the places the case names in it. */
async function facts(e, entries, casePath) {
  const beside = chaptersPath(e.path);
  const hit = entries.find((x) => x.kind === 'file' && x.path === beside);
  const read = async () => {
    if (!hit) return { chapters: [], left: 0 };
    try {
      return readChapters(await (await hit.handle.getFile()).text());
    } catch (err) {
      return { chapters: [], left: 0, why: `${hit.name}: nicht lesbar (${errText(err)})` };
    }
  };
  const [chapters, places] = await Promise.all([read(), casePath === null ? [] : casePlaces()]);
  return { ...chapters, places: places.filter((p) => p.path === casePath).sort((a, b) => a.start - b.start) };
}

const placeText = (p) => (p.text && p.text !== stampText(p.start) ? p.text : 'Zeitmarke');

/**
 * A recording with its chapters and places, each a button that plays from there. `start` (seconds) is where it stands
 * first, `play` whether it starts at once.
 */
function player(file, name, known, { start = 0, play = false } = {}) {
  const url = URL.createObjectURL(new Blob([file], { type: fileKind(name).mime }));
  const failed = h('p', { class: 'hint', role: 'status' });
  const video = h('video', { controls: true, preload: 'metadata', 'aria-label': name, playsinline: true });
  const go = (seconds) => {
    video.currentTime = seconds;
    video.play().catch(() => {
      // the browser may refuse to start by itself: the recording stands at the place, the person starts it
    });
  };
  video.addEventListener(
    'loadedmetadata',
    () => {
      if (play) go(start);
      else if (start) video.currentTime = start;
    },
    { once: true },
  );
  video.addEventListener('error', () => {
    failed.textContent = 'Diese Aufnahme spielt der Browser nicht ab (Format oder Codec): Kopie speichern und mit der System-App öffnen.';
  });
  // the page takes some keys of the player (the arrows, Home, End) for the log; Escape stays with whoever closes
  video.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') ev.stopPropagation();
  });
  video.src = url;
  const row = (seconds, text, more) =>
    h('li', {}, h('button', { type: 'button', class: 'jump', onclick: () => go(seconds) }, h('span', { class: 'at' }, stampText(seconds)), ' ', h('span', { translate: 'no' }, text), more ? h('span', { class: 'dim', translate: 'no' }, ` · ${more}`) : null));
  const chapters = known.chapters.map((c) => row(c.start, c.title));
  if (chapters.length) {
    let now = -1;
    video.addEventListener('timeupdate', () => {
      const i = chapterAt(known.chapters, video.currentTime);
      if (i === now) return;
      chapters[now]?.firstChild.removeAttribute('aria-current');
      chapters[i]?.firstChild.setAttribute('aria-current', 'true');
      now = i;
    });
  }
  const node = h(
    'div',
    { class: 'recording' },
    video,
    failed,
    known.why ? h('p', { class: 'hint' }, known.why) : null,
    chapters.length ? [h('h3', {}, 'Kapitel'), h('ol', { class: 'recording-chapters' }, chapters)] : null,
    known.left ? h('p', { class: 'hint' }, `${known.left} Einträge der Kapiteldatei sind nicht lesbar oder überlappen sich.`) : null,
    known.places.length ? [h('h3', {}, 'Zeitmarken im Fall'), h('ul', { class: 'recording-places' }, known.places.map((p) => row(p.start, placeText(p), p.doc)))] : null,
  );
  return {
    node,
    video,
    go,
    free() {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    },
  };
}

function style() {
  if (!$('video-style')) document.head.append(h('style', { id: 'video-style' }, VIDEO_CSS));
}

// ── the player over the page ──

let float = null;
let floatSeq = 0;

/** Close the floating player; the focus goes back to the link that opened it when it was in the player. */
function closePlayer() {
  if (!float) return;
  const { box, play, from } = float;
  const inside = box.contains(document.activeElement);
  float = null;
  play.free();
  box.remove();
  if (inside && from?.isConnected) from.focus();
}

/** Play the recording `e` of the open case from `start` in a player over the page; `from` is the link clicked. */
async function openPlayer(e, start, from) {
  style();
  const seq = ++floatSeq;
  if (float?.path === e.path && float.folder === st.folder?.handle) {
    float.from = from;
    float.play.go(start);
    return float.play.video.focus();
  }
  const folder = st.folder?.handle;
  const [file, known] = await Promise.all([e.handle.getFile(), facts(e, list(st.folder?.all), e.path)]);
  // another case or another place was opened meanwhile
  if (seq !== floatSeq || folder !== st.folder?.handle) return;
  closePlayer();
  const play = player(file, e.name, known, { start, play: true });
  const box = h(
    'section',
    {
      class: 'video-float',
      id: 'video-float',
      popover: 'manual',
      'aria-label': `Aufnahme ${e.name}`,
      onkeydown: (ev) => {
        // the keys of the page (the log, its chords) are not meant for the player
        ev.stopPropagation();
        if (ev.key === 'Escape') closePlayer();
      },
    },
    h('div', { class: 'dialog-head' }, h('h2', { translate: 'no' }, e.name), h('button', { type: 'button', class: 'close', 'aria-label': 'Player schließen', onclick: closePlayer }, '×')),
    play.node,
  );
  document.body.append(box);
  box.showPopover();
  float = { box, play, from, path: e.path, folder };
  play.video.focus();
}

/** Close the player when its case is no longer the one open. */
function caseChanged() {
  if (float && float.folder !== st.folder?.handle) closePlayer();
}

// ── the card in the file list ──

let card = null;
let cardSeq = 0;

function closeCard() {
  cardSeq += 1;
  if (!card) return;
  const { box, button, url } = card;
  card = null;
  button.removeAttribute('aria-describedby');
  box.remove();
  URL.revokeObjectURL(url);
}

/** Below the name, or above it where there is no room; never out of the window. */
function placeCard(box, button) {
  const at = button.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: tall } = box;
  const below = at.bottom + 4;
  box.style.left = `${Math.max(8, Math.min(at.left, innerWidth - w - 8))}px`;
  box.style.top = `${below + tall <= innerHeight - 8 ? below : Math.max(8, at.top - tall - 4)}px`;
}

async function showCard(e, button, entries, casePath) {
  closeCard();
  const seq = cardSeq;
  let file;
  let known;
  try {
    [file, known] = await Promise.all([e.handle.getFile(), facts(e, entries, casePath)]);
  } catch {
    // a recording that cannot be read has no card; a click says why
    return;
  }
  if (seq !== cardSeq || !button.isConnected) return;
  style();
  const url = URL.createObjectURL(new Blob([file], { type: fileKind(e.name).mime }));
  const still = h('video', { preload: 'metadata', muted: true, playsinline: true, tabindex: '-1', 'aria-hidden': 'true' });
  const length = h('span', {});
  const rows = (title, all) =>
    all.length
      ? [h('p', { class: 'card-title' }, title), h('ul', {}, all.slice(0, CARD_ROWS)), all.length > CARD_ROWS ? h('p', { class: 'hint' }, `und ${all.length - CARD_ROWS} weitere`) : null]
      : null;
  const line = (seconds, text) => h('li', {}, h('span', { class: 'at' }, stampText(seconds)), ' ', h('span', { translate: 'no' }, text));
  const box = h(
    'div',
    { class: 'video-card', id: 'video-card', popover: 'manual', role: 'tooltip' },
    still,
    h('p', {}, h('strong', { translate: 'no' }, e.name), length),
    rows('Kapitel', known.chapters.map((c) => line(c.start, c.title))),
    rows('Zeitmarken im Fall', known.places.map((p) => line(p.start, `${placeText(p)} · ${p.doc}`))),
    h('p', { class: 'hint' }, 'Klick oder Enter: abspielen und springen'),
  );
  still.addEventListener('loadedmetadata', () => {
    // a recording of a browser may not say how long it is
    if (Number.isFinite(still.duration)) length.textContent = ` · ${stampText(still.duration)}`;
    // the first picture is often black
    still.currentTime = Math.min(1, (Number.isFinite(still.duration) ? still.duration : 0) / 2);
    if (!still.videoWidth) still.remove();
    if (box.isConnected) placeCard(box, button);
  });
  still.addEventListener('error', () => still.remove());
  still.src = url;
  document.body.append(box);
  box.showPopover();
  placeCard(box, button);
  button.setAttribute('aria-describedby', box.id);
  card = { box, button, url };
}

/**
 * Give the name of a recording in the file list its card: after a short rest of the pointer, at once on keyboard focus.
 * It stays while the pointer is on the name or the card, and goes with Escape, a click or when the focus leaves.
 */
function watch(e, button, entries, casePath) {
  let timer = null;
  const later = (fn, ms) => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
  const leave = () => later(() => card?.button === button && closeCard(), CARD_OUT);
  const show = async () => {
    await showCard(e, button, entries, casePath);
    if (card?.button !== button) return;
    card.box.addEventListener('pointerenter', () => clearTimeout(timer));
    card.box.addEventListener('pointerleave', leave);
  };
  button.addEventListener('pointerenter', (ev) => {
    if (ev.pointerType === 'touch') return;
    if (card?.button === button) clearTimeout(timer);
    else later(show, CARD_IN);
  });
  button.addEventListener('pointerleave', () => {
    if (card?.button === button) leave();
    else {
      clearTimeout(timer);
      cardSeq += 1;
    }
  });
  button.addEventListener('focus', () => {
    if (button.matches(':focus-visible') && card?.button !== button) show();
  });
  const gone = () => {
    clearTimeout(timer);
    closeCard();
  };
  button.addEventListener('blur', gone);
  button.addEventListener('click', gone);
  // wherever the focus is: a card the pointer opened goes with Escape too
  document.addEventListener(
    'keydown',
    (ev) => {
      if (ev.key === 'Escape' && card?.button === button) gone();
    },
    { signal: watching.signal },
  );
  // the pointer or the focus was there before this part was unpacked
  if (button.matches(':hover')) later(show, CARD_IN);
  else if (button.matches(':focus-visible')) show();
}

let watching = new AbortController();

/** Watch the names of a file list drawn anew; what watched the list before lets go. */
function watchList(rows, entries, pathOf) {
  watching.abort();
  watching = new AbortController();
  closeCard();
  for (const [e, button] of rows) watch(e, button, entries, pathOf(e));
}

/** The preview of a recording: the player with everything known of it. The caller frees it. */
async function preview(e, file, entries, casePath) {
  style();
  return player(file, e.name, await facts(e, entries, casePath));
}

const VIEW = { preview, open: openPlayer, close: closePlayer, caseChanged, watchList, closeCard };
