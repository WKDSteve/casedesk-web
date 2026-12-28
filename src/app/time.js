// The view Arbeitszeit of casedesk.html. build/pack.mjs packs this file apart (part `view-time`, gzip) and main.js
// runs it the first time the view is wanted (`showTime` there): the page loads nothing, it only unpacks what it
// carries. The names of the comment `global` below (but TIME_CSS) come from main.js; `VIEW` is what it gives back.
/* global TIME_CSS, WORKLINES_LUA, h, nt, $, st, errText, say, door, list, num, dropPreview, saveCopy, closeLog, openCase, chooseWorklog, worklogBlobs, formatDay, withTasksWeb, sendToTasks, renderWhere, renderSidebar, renderStatus, clearFieldError, fieldErrors, dialogClean, requestClose, dialog, navCommit, isoDay, dayDate, shiftAnchor, shiftFree, dayOffsets, hoursText, TIME_KINDS, MAX_TIME_DAYS, timeRangeOf, clockMinutes, tasksUrl, chosenDoc, timeMatches, timeExportRows, timeCsv, timeMarkdown, monthSummary, monthMarkdown */

// ── the work time ────────────────────────────────────────────────────────────────────────────────────────────────
//
// The worklog of casedesk.nvim as calendar entries of a day or a range: the core cuts them (door `time_blocks`,
// `casedesk.worklog.blocks`, merged or exact, time away, pauses and notes on request), the page shows them on a line of
// the day and in a table, and hands the ones chosen to tasks-web (`time_import` into the area `Zeit` of the vault
// tasks-web has open; tasks-web asks and writes). The worklog and the entries stay in this page's memory.

const TIME_WORDS = { work: 'Arbeitszeit', break: 'Pause', away: 'weg', absence: 'Abwesenheit', travel: 'Reise', note: 'Notiz' };
const CERTAINTY_WORDS = { measured: 'gemessen', likely: 'wahrscheinlich', manual: 'nachgetragen' };
/** The area of the vault the entries go to (plan ALL/arbeitszeit-aus-casedesk-in-den-tasks-kalender-zeitbloecke). */
const TIME_AREA = 'Zeit';
/** The range on show, and how the day is cut (not kept: notes are off again with every visit of the page). */
let timeRange = null;
const timeOpts = { mode: 'merged', away: false, breaks: false, notes: false };
/** The hand-written time taken over from a file (src/worklines.lua): in this page's memory only. */
let timeHand = null;
/** What the view shows: the range, the door's answer, the indices of the entries chosen. */
let timeShown = null;

/** A case of the work repo the page read, by its area and number; null when it is not among them. */
function knownCase(area, short) {
  for (const a of list(st.cases?.areas)) for (const g of list(a.groups)) for (const c of list(g.cases)) if (c.area === area && String(c.short) === String(short)) return c;
  return null;
}

async function showTime({ kind, anchor, until } = {}) {
  closeLog(true);
  dropPreview();
  st.stream = null;
  const today = isoDay(new Date());
  kind = TIME_KINDS.includes(kind) ? kind : (timeRange?.kind ?? 'day');
  anchor = dayDate(anchor) ? anchor : (timeRange?.anchor ?? today);
  let range = timeRangeOf(kind, anchor, until ?? timeRange?.until);
  if (!range) {
    kind = 'day';
    range = timeRangeOf(kind, anchor);
  }
  timeRange = { kind, anchor, until: kind === 'free' ? range.until : undefined };
  navCommit('time', { kind, anchor, ...(kind === 'free' ? { until: range.until } : {}) });
  renderWhere();
  const view = h('div', { class: 'numbers worktime', id: 'worktime' }, h('h1', {}, 'Arbeitszeit'));
  $('log').replaceChildren(view);
  renderSidebar();
  renderStatus();
  if (!st.worklog) {
    view.append(
      h('p', { class: 'hint' }, 'Die Arbeitszeit kommt aus dem Worklog von casedesk.nvim: einmal seinen Ordner wählen (', nt('worklog.dir'), ', sonst ', nt('stdpath("state")/casedesk/worklog'), ', mit gesetztem ', nt('XDG_STATE_HOME'), ' unter Windows ', nt('%USERPROFILE%\\.local\\state\\nvim-data\\casedesk\\worklog'), '; ohne ', nt('XDG_STATE_HOME'), ' liegt er unter AppData, und Chrome lässt ihn dort nicht wählen: dann ', nt('worklog.dir'), ' umstellen. Den genauen Ordner nennt ', nt(':checkhealth casedesk'), ', ein altes Log zieht ', nt(':Cases worklog migrate'), ' um).'),
      h('button', { type: 'button', class: 'primary', id: 'time-pick', onclick: () => chooseWorklog().then(() => showTime(timeRange)) }, 'Worklog-Ordner wählen …'),
    );
    return;
  }
  view.append(
    h('p', { class: 'hint', id: 'time-source' }, 'Das ist, was casedesk aus dem Worklog an tasks liefert, eine Vorschau. Der Kalender, der gilt, steht in tasks-web: ', h('a', { href: tasksUrl(), target: 'tasks-web' }, 'tasks-web öffnen'), '.'),
    timeControls(kind, range),
    handTime(),
  );
  const filter = h('input', {
    id: 'time-filter',
    type: 'search',
    value: timeShown?.filter ?? '',
    size: '30',
    autocomplete: 'off',
    autocorrect: 'off',
    autocapitalize: 'none',
    spellcheck: 'false',
    translate: 'no',
    oninput: (ev) => {
      if (!timeShown) return;
      timeShown.filter = ev.target.value;
      drawTime();
    },
  });
  view.append(h('search', { class: 'time-filter' }, h('label', { for: 'time-filter' }, 'Einträge filtern (Fall, Titel, Notiz, Art) '), filter));
  const out = h('div', { class: 'time-body', id: 'time-body', 'aria-live': 'polite' }, h('p', { class: 'hint' }, 'Wird gelesen …'));
  view.append(out);
  let r;
  try {
    const blobs = await worklogBlobs({ ask: true });
    if (st.worklog?.permission !== 'granted') {
      out.replaceChildren(
        h('p', { class: 'hint' }, 'Chrome fragt wieder nach dem Zugriff auf den Worklog-Ordner.'),
        h('button', { type: 'button', class: 'primary', id: 'time-allow', onclick: () => showTime(timeRange) }, 'Zugriff erlauben'),
      );
      return;
    }
    r = await door(
      'time_blocks',
      {
        since: range.since,
        until: range.until,
        offset: -new Date().getTimezoneOffset(),
        offsets: dayOffsets(range.since, range.until),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
        ...timeOpts,
        worklogs: blobs.map((_, i) => i + 1),
      },
      blobs,
    );
  } catch (e) {
    out.replaceChildren(h('p', { class: 'hint' }, `Nicht gelesen: ${errText(e)}`));
    return;
  }
  if (!$('worktime')?.contains(out)) return;
  addHandTime(r, range);
  try {
    r.minutes = (await door('time_minutes', { entries: list(r.doc.entries) })).total;
  } catch (e) {
    out.replaceChildren(h('p', { class: 'hint' }, `Nicht gelesen: ${errText(e)}`));
    return;
  }
  if (!$('worktime')?.contains(out)) return;
  // changed and removed entries live in this page only, until the next reading; the worklog stays as it is
  timeShown = { range, result: r, chosen: new Set(list(r.doc.entries).map((_, i) => i)), filter: filter.value, removed: new Set(), edited: new Set() };
  await drawTime();
}

/** The hand-written entries of the range, added to the door's answer (the day lists with them). */
function addHandTime(r, range) {
  if (!timeHand) return;
  const rows = timeHand.entries.map((e, i) => [e, timeHand.cases[i]]).filter(([e]) => e.date >= range.since && e.date <= range.until);
  if (!rows.length) return;
  r.doc.entries = [...list(r.doc.entries), ...rows.map(([e]) => ({ ...e }))];
  r.cases = [...list(r.cases), ...rows.map(([, c]) => c)];
  r.doc.days = [...new Set([...list(r.doc.days), ...rows.map(([e]) => e.date)])].sort();
}

/** The list drawn anew; the work time of each day is the core's sum over the entries shown, asked for first. */
async function drawTime() {
  const t = timeShown;
  if (!t) return;
  const turn = (t.turn = (t.turn ?? 0) + 1);
  try {
    const entries = list(t.result.doc.entries);
    t.days = (await door('time_minutes', { entries: timeVisible().map((i) => entries[i]) })).days;
  } catch (e) {
    say(`Arbeitszeit: ${errText(e)}`);
    t.days = {};
  }
  // a later change overtook this one, or the view is another one by now
  if (t !== timeShown || turn !== t.turn) return;
  $('time-body')?.replaceChildren(...timeBody());
}

/** Take over a file of hand-written time, and the month's summary of it. */
function handTime() {
  const file = h('input', {
    type: 'file',
    id: 'time-hand-file',
    accept: '.md,.txt,text/markdown,text/plain',
    onchange: async (ev) => {
      const picked = ev.target.files?.[0];
      if (!picked) return;
      const areas = {};
      for (const a of list(st.cases?.areas)) for (const g of list(a.groups)) for (const c of list(g.cases)) areas[String(c.short)] = c.area;
      try {
        const code = new TextEncoder().encode(WORKLINES_LUA);
        const r = await door('plugin', { name: 'casedesk_worklines', code: 1, file: 2, year: new Date().getFullYear(), areas }, [code, new Uint8Array(await picked.arrayBuffer())]);
        const days = list(r.days);
        if (!days.length) {
          timeHand = null;
          say(`${picked.name}: keine Zeiten gelesen.`);
          return showTime(timeRange);
        }
        timeHand = { name: picked.name, entries: list(r.entries), cases: list(r.cases), problems: list(r.problems) };
        await showTime({ kind: 'free', anchor: days[0], until: days.at(-1) === days[0] ? shiftAnchor('day', days[0], 1) : days.at(-1) });
        say(`${picked.name}: ${num(timeHand.entries.length)} Einträge übernommen (nur hier)`);
      } catch (e) {
        say(`${picked.name}: nicht gelesen: ${errText(e)}`);
      }
    },
  });
  const box = h('div', { class: 'time-hand' }, h('label', { for: 'time-hand-file' }, 'Zeitaufzeichnung von Hand übernehmen (Monatsdatei) '), file);
  if (timeHand) {
    const sum = monthSummary(timeHand.entries, timeHand.cases);
    box.append(
      h('p', { class: 'hint small', id: 'time-hand-sum' }, `${timeHand.name}: ${num(sum.cases)} Fälle, ${hoursText(sum.minutes)} gesamt, ${hoursText(sum.perCase)} je Fall.`),
      h('button', { type: 'button', id: 'time-hand-export', onclick: () => saveCopy(new File([monthMarkdown(timeHand.entries, timeHand.cases, timeHand.name)], `monatsuebersicht_${timeHand.entries[0].date.slice(0, 7)}.md`, { type: 'text/markdown;charset=utf-8' }), `monatsuebersicht_${timeHand.entries[0].date.slice(0, 7)}.md`) }, 'Monatsübersicht exportieren'),
    );
    if (timeHand.problems.length) {
      box.append(
        h('details', { id: 'time-hand-problems' }, h('summary', {}, `${num(timeHand.problems.length)} Zeilen nicht gelesen`), h('ul', {}, timeHand.problems.map((p) => h('li', {}, `Zeile ${p.line}: ${p.why}`)))),
      );
    }
  }
  return box;
}

/** The indices of the entries shown: not removed here, matching the filter. */
function timeVisible() {
  const { result: r, removed, filter } = timeShown;
  return list(r.doc.entries)
    .map((e, i) => [e, i])
    .filter(([e, i]) => !removed.has(i) && timeMatches(e, r.cases?.[i] ?? null, filter, TIME_WORDS))
    .map(([, i]) => i);
}

/** The entries shown and ticked, in their order. */
const timeChosen = () => timeVisible().filter((i) => timeShown.chosen.has(i));

/** The range, the cut of the day and what comes with it: one row above the entries. */
function timeControls(kind, range) {
  const kinds = [
    ['day', 'Tag'],
    ['week', 'Woche'],
    ['free', 'Frei'],
  ];
  const kindSel = h('select', { id: 'time-kind', onchange: () => showTime({ kind: kindSel.value, anchor: timeRange.anchor, until: range.until }) }, kinds.map(([k, label]) => h('option', { value: k, selected: k === kind ? true : undefined }, label)));
  const move = (dir) => {
    if (kind === 'week') return showTime({ kind, anchor: shiftAnchor(kind, timeRange.anchor, dir) });
    // a day, or a free range, moves by its own length (it keeps its days)
    const r = shiftFree(range.since, range.until, dir);
    showTime({ kind, anchor: r.since, until: kind === 'free' ? r.until : undefined });
  };
  const free =
    kind === 'free'
      ? (() => {
          const from = h('input', { type: 'date', id: 'time-since', value: range.since, 'aria-label': 'Von' });
          const to = h('input', { type: 'date', id: 'time-until', value: range.until, 'aria-label': 'Bis' });
          const apply = () => {
            if (!timeRangeOf('free', from.value, to.value)) return say(`Ein freier Zeitraum geht von einem Tag bis zu einem späteren, höchstens ${num(MAX_TIME_DAYS)} Tage.`);
            showTime({ kind: 'free', anchor: from.value, until: to.value });
          };
          from.addEventListener('change', apply);
          to.addEventListener('change', apply);
          return [from, h('span', { 'aria-hidden': 'true' }, '–'), to];
        })()
      : null;
  const mode = h(
    'fieldset',
    { class: 'nr-metric' },
    h('legend', {}, 'Feinheit'),
    [
      ['merged', 'zusammengefasst'],
      ['exact', 'genau'],
    ].map(([k, label]) =>
      h('label', {}, h('input', { type: 'radio', name: 'time-mode', value: k, checked: k === timeOpts.mode ? true : undefined, onchange: () => {
        timeOpts.mode = k;
        showTime(timeRange);
      } }), ` ${label}`),
    ),
  );
  const flag = (key, label, id) =>
    h('label', {}, h('input', { type: 'checkbox', id, checked: timeOpts[key] ? true : undefined, onchange: (ev) => {
      timeOpts[key] = ev.target.checked;
      showTime(timeRange);
    } }), ` ${label}`);
  const extra = h('fieldset', { class: 'nr-metric' }, h('legend', {}, 'Dazu'), flag('away', 'Weg-Zeiten', 'time-away'), flag('breaks', 'Pausen', 'time-breaks'), flag('notes', 'Notizen', 'time-notes'));
  return h(
    'div',
    { class: 'nr-controls' },
    h('label', { for: 'time-kind' }, 'Zeitraum '),
    kindSel,
    h('button', { type: 'button', id: 'time-prev', onclick: () => move(-1) }, '‹ Zurück'),
    h('span', { class: 'nr-range', id: 'time-range' }, range.since === range.until ? formatDay(range.since) : `${formatDay(range.since)} – ${formatDay(range.until)}`),
    h('button', { type: 'button', id: 'time-next', onclick: () => move(1) }, 'Vor ›'),
    free,
    mode,
    extra,
    timeOpts.notes ? h('p', { class: 'hint small', id: 'time-notes-hint' }, 'Notizen sind von Hand geschrieben und können alles enthalten: sie gehen nur mit, solange der Haken gesetzt ist.') : null,
  );
}

/** The entries of the range: the sums, then per day its line and its table; the way to tasks-web below. */
function timeBody() {
  const { range, result: r, chosen } = timeShown;
  const entries = list(r.doc.entries);
  const out = [];
  const minutes = r.minutes ?? {};
  const sums = Object.keys(TIME_WORDS)
    .filter((k) => minutes[k])
    .map((k) => `${TIME_WORDS[k]} ${hoursText(minutes[k])}`);
  out.push(h('p', { class: 'nr-summary', id: 'time-sum' }, sums.length ? `Summe: ${sums.join(' · ')}` : 'Keine Einträge in diesem Zeitraum.'));
  if (typeof r.worklog_since === 'string' && r.worklog_since > range.since) out.push(h('p', { class: 'hint small' }, `Das Worklog beginnt am ${formatDay(r.worklog_since)}: davor ist nichts bekannt.`));
  else if (r.worklog_since === null) out.push(h('p', { class: 'hint small' }, 'Im Worklog-Ordner liegt kein Worklog (Dateien JJJJ-MM_<rechner>.jsonl).'));
  const visible = timeVisible();
  const shown = new Set(visible);
  const { removed, edited, filter } = timeShown;
  if (edited.size || removed.size) {
    out.push(
      h(
        'p',
        { class: 'hint small', id: 'time-changed' },
        `Hier ${[edited.size ? `${num(edited.size)} geändert` : '', removed.size ? `${num(removed.size)} entfernt` : ''].filter(Boolean).join(', ')}: nur in dieser Seite, das Worklog bleibt, wie es ist; die Summe oben ist die des Worklogs, die eines Tages zählt die Änderungen. `,
        removed.size
          ? h('button', { type: 'button', class: 'link', id: 'time-restore', onclick: () => {
            removed.clear();
            drawTime();
          } }, 'Entfernte zurückholen')
          : null,
      ),
    );
  }
  if (entries.length && !visible.length) out.push(h('p', { class: 'hint', id: 'time-none-shown' }, filter.trim() ? 'Kein Eintrag passt zum Filter.' : 'Alle Einträge sind entfernt.'));
  for (const day of list(r.doc.days)) {
    const rows = entries.map((e, i) => [e, i]).filter(([e, i]) => e.date === day && shown.has(i));
    if (!rows.length) continue;
    const dayWork = timeShown.days?.[day] ?? 0;
    const line = h(
      'div',
      { class: 'time-line', 'aria-hidden': 'true' },
      rows.map(([e]) => {
        const a = e.all_day ? 0 : (clockMinutes(e.start) ?? 0);
        const b = e.all_day ? 1440 : (clockMinutes(e.end) ?? a);
        const span = h('span', { class: `time-block type-${e.type}`, title: `${e.start}–${e.end} ${e.title || TIME_WORDS[e.type] || e.type}` });
        span.style.insetInlineStart = `${(a / 1440) * 100}%`;
        span.style.inlineSize = `${Math.max(0.3, ((b - a) / 1440) * 100)}%`;
        return span;
      }),
      [6, 12, 18].map((hour) => {
        const tick = h('span', { class: 'time-tick' }, `${hour}`);
        tick.style.insetInlineStart = `${(hour / 24) * 100}%`;
        return tick;
      }),
    );
    const caption = h('caption', {}, `${formatDay(day)} · Arbeitszeit ${hoursText(dayWork)}`);
    const table = h(
      'table',
      { class: 'time-table' },
      caption,
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Übernehmen')), h('th', { scope: 'col' }, 'Zeit'), h('th', { scope: 'col' }, 'Art'), h('th', { scope: 'col' }, 'Fall'), h('th', { scope: 'col' }, 'Sicherheit'), h('th', { scope: 'col' }, 'Notiz'), h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Aktionen')))),
      h('tbody', {}, rows.map(([e, i]) => timeRow(e, i, r.cases?.[i] ?? null, chosen))),
    );
    out.push(h('section', { class: 'time-day', 'aria-label': formatDay(day) }, h('h2', {}, `${formatDay(day)}`), line, h('div', { class: 'table-wrap', role: 'region', tabindex: '0', 'aria-label': `Einträge ${formatDay(day)}` }, table)));
  }
  if (visible.length) {
    const send = h('button', { type: 'button', class: 'primary', id: 'time-send', onclick: () => sendTime() }, sendLabel());
    // Alle / Keine: the entries shown; one hidden by the filter keeps its tick
    const all = (on) => () => {
      for (const i of visible) on ? chosen.add(i) : chosen.delete(i);
      drawTime();
    };
    out.push(
      h(
        'div',
        { class: 'buttons time-send' },
        h('button', { type: 'button', id: 'time-all', onclick: all(true) }, 'Alle'),
        h('button', { type: 'button', id: 'time-none', onclick: all(false) }, 'Keine'),
        send,
        h('button', { type: 'button', id: 'time-csv', onclick: () => exportTime('csv') }, 'Als CSV'),
        h('button', { type: 'button', id: 'time-md', onclick: () => exportTime('md') }, 'Als Markdown'),
      ),
      h('p', { class: 'hint small' }, `Übernommen und exportiert wird, was angezeigt und angehakt ist, mit den Änderungen von hier. Übernommen wird in den Bereich ${TIME_AREA} des Vaults, den tasks-web offen hat; tasks-web zeigt die Änderung und fragt. Ein zweiter Import derselben Tage ersetzt die Einträge von hier, von Hand Geändertes bleibt. Exportiert wird als Datei in den Download-Ordner (CSV mit ; für Excel, Markdown als Tabelle).`),
    );
  }
  return out;
}

/** The label of the button to tasks: how many entries it hands over. */
const sendLabel = () => `In den Kalender von tasks übernehmen (${num(timeChosen().length)})`;

/** The title of the range shown, `Arbeitszeit 3.12.2026` or `Arbeitszeit 1.12.2026 – 7.12.2026`. */
function timeTitle(range) {
  return `Arbeitszeit ${range.since === range.until ? formatDay(range.since) : `${formatDay(range.since)} – ${formatDay(range.until)}`}`;
}

/** The entries shown and ticked as a file in the download folder: CSV (`csv`) or a Markdown table (`md`). */
function exportTime(kind) {
  const t = timeShown;
  const picked = t ? timeChosen() : [];
  if (!picked.length) return say('Kein Eintrag angehakt.');
  const rows = timeExportRows(list(t.result.doc.entries), t.result.cases ?? [], picked, TIME_WORDS, CERTAINTY_WORDS);
  const stem = t.range.since === t.range.until ? `arbeitszeit_${t.range.since}` : `arbeitszeit_${t.range.since}_${t.range.until}`;
  const file =
    kind === 'csv'
      ? new File([timeCsv(rows)], `${stem}.csv`, { type: 'text/csv;charset=utf-8' })
      : new File([timeMarkdown(rows, timeTitle(t.range))], `${stem}.md`, { type: 'text/markdown;charset=utf-8' });
  saveCopy(file, file.name);
}

/** Change an entry in this page: its start and end (not one for the whole day) and its note. */
function editTimeEntry(i) {
  const t = timeShown;
  const e = list(t.result.doc.entries)[i];
  if (!e) return;
  // the label holds its field (fieldError puts the message after the label), the text above it
  const field = (id, label, input) => h('label', { class: 'field', for: id }, label, input);
  const start = h('input', { id: 'time-edit-start', type: 'time', step: '60', value: e.start, required: true });
  // a time field knows no 24:00: the end of the day shows as 23:59 and stays 24:00 when it is not changed
  const endShown = e.end === '24:00' ? '23:59' : e.end;
  const endOf = (v) => (v === endShown ? e.end : v);
  const end = h('input', { id: 'time-edit-end', type: 'time', step: '60', value: endShown, required: true });
  const note = h('input', { id: 'time-edit-note', type: 'text', size: '50', value: e.note ?? '', autocomplete: 'off' });
  const timed = !e.all_day;
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Übernehmen');
  const form = h(
    'form',
    {
      method: 'dialog',
      novalidate: true,
      class: 'settings-form time-edit',
      onsubmit: (ev) => {
        ev.preventDefault();
        for (const x of [start, end]) clearFieldError(x);
        const next = { ...e, note: note.value.trim() || undefined };
        if (timed) {
          const a = clockMinutes(start.value);
          const b = clockMinutes(endOf(end.value));
          const problems = [];
          if (a === null) problems.push([start, 'Eine Uhrzeit eintragen, etwa 09:00.']);
          if (b === null) problems.push([end, 'Eine Uhrzeit eintragen, etwa 10:30.']);
          else if (a !== null && b <= a) problems.push([end, 'Das Ende liegt nach dem Beginn.']);
          if (problems.length) return fieldErrors(problems);
          next.start = start.value;
          next.end = endOf(end.value);
        }
        if (next.note === undefined) delete next.note;
        const same = next.start === e.start && next.end === e.end && (next.note ?? '') === (e.note ?? '');
        dialogClean();
        $('dialog').close();
        if (same) return;
        // a time set by hand is no longer measured
        if (next.start !== e.start || next.end !== e.end) next.certainty = 'manual';
        t.result.doc.entries[i] = next;
        t.edited.add(i);
        drawTime();
        say(`Eintrag ${formatDay(e.date)} geändert (nur hier)`);
      },
    },
    h('p', { class: 'hint' }, 'Die Änderung gilt in dieser Seite, für die Übernahme nach tasks und den Export; das Worklog von casedesk.nvim bleibt, wie es ist.'),
    timed ? [field('time-edit-start', 'Von', start), field('time-edit-end', 'Bis', end)] : h('p', { class: 'hint small' }, 'Ein Eintrag für den ganzen Tag: nur die Notiz lässt sich ändern.'),
    field('time-edit-note', 'Notiz', note),
    h('div', { class: 'buttons' }, submit, h('button', { type: 'button', onclick: requestClose }, 'Abbrechen')),
  );
  dialog(`Eintrag ${formatDay(e.date)} ändern`, form, () => start.value !== e.start || endOf(end.value) !== e.end || note.value.trim() !== (e.note ?? ''));
  (timed ? start : note).focus();
}

/** Take an entry out of this page's list (the worklog keeps it). */
function removeTimeEntry(i) {
  timeShown.removed.add(i);
  timeShown.chosen.delete(i);
  drawTime();
  say('Eintrag entfernt (nur hier)');
}

/** One entry: its box, its time, kind, case (a click opens it), certainty and note. */
function timeRow(e, i, caseRef, chosen) {
  const box = h('input', { type: 'checkbox', checked: chosen.has(i) ? true : undefined, 'aria-label': `${e.start}–${e.end} ${e.title || TIME_WORDS[e.type] || e.type} übernehmen`, onchange: (ev) => {
    if (ev.target.checked) chosen.add(i);
    else chosen.delete(i);
    const send = $('time-send');
    if (send) send.textContent = sendLabel();
  } });
  const label = `${formatDay(e.date)} ${e.all_day ? 'ganztägig' : `${e.start}–${e.end}`}`;
  let caseCell = '';
  if (typeof caseRef === 'string') {
    const [area, short] = caseRef.split('/');
    const c = knownCase(area, short);
    caseCell = c
      ? h('button', { type: 'button', class: 'link', translate: 'no', onclick: () => openCase(c) }, e.title || caseRef)
      : h('span', { translate: 'no', title: st.cases ? 'Der Fall ist nicht unter den Fällen des Arbeits-Repos.' : 'Zum Öffnen erst die Fälle des Arbeits-Repos laden (Startseite).' }, e.title || caseRef);
  } else if (e.title) {
    // hand-written time: what the line says, whether or not it names a case the page knows
    caseCell = h('span', { translate: 'no' }, e.title);
  }
  return h(
    'tr',
    { class: `type-${e.type}` },
    h('td', {}, box),
    h('td', { class: 'num' }, e.all_day ? 'ganztägig' : `${e.start}–${e.end}`),
    h('td', {}, TIME_WORDS[e.type] ?? e.type),
    h('td', {}, caseCell),
    h('td', {}, CERTAINTY_WORDS[e.certainty] ?? '', timeShown.edited.has(i) ? h('span', { class: 'time-edited' }, ' · hier geändert') : null),
    h('td', { class: 'time-note' }, e.note ?? ''),
    h(
      'td',
      { class: 'time-actions' },
      h('button', { type: 'button', class: 'link', 'aria-label': `Eintrag ${label} ändern`, onclick: () => editTimeEntry(i) }, 'Ändern'),
      ' ',
      h('button', { type: 'button', class: 'link', 'aria-label': `Eintrag ${label} entfernen`, onclick: () => removeTimeEntry(i) }, 'Entfernen'),
    ),
  );
}

/** The entries chosen to tasks-web: `time_import` into the area `Zeit`, written after the yes there. */
async function sendTime() {
  const t = timeShown;
  const picked = t ? timeChosen() : [];
  if (!picked.length) return say('Kein Eintrag angehakt.');
  const doc = chosenDoc(t.result.doc, new Set(picked));
  const what = timeTitle(t.range);
  await withTasksWeb(async () => {
    const answer = await sendToTasks({ type: 'ops', op: { op: 'time_import', area: TIME_AREA, doc } }, what);
    // a refusal of tasks-web about the entries (a field it does not take, a vault without the area Zeit): its words as
    // they are, they say what is wrong and how to mend it
    if (!answer.ok && ['invalid_argument', 'unknown_area'].includes(answer.error?.code)) {
      say(`${what}: nicht geschrieben. tasks-web: ${answer.error.message || answer.error.code}`);
    }
  });
}

document.head.append(h('style', {}, TIME_CSS));

const VIEW = { show: showTime };
