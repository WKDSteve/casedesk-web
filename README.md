![casedesk-web](assets/icons/casedesk-web/png/casedesk-web-128.png)

# casedesk-web

casedesk in the browser: single HTML files that Chrome opens from disk (`file://`). No install, no server, no process
of its own: a page makes no network request (its Content-Security-Policy forbids it), and its data come from a local
folder you pick in the browser. The logic is the Lua core of casedesk.nvim, run by a Lua VM compiled to WebAssembly
(wasmoon, Lua 5.4) inside the page; there is no second parser in JavaScript.

This repository holds the sources and the built pages with their sums. The pages are built here (`pnpm build`), never
edited by hand.

Four pages:

- `casedesk.html`: the **reading copy of case logs**, with a menu bar and a side bar of errors, warnings, exceptions,
  gaps, repeats and known error messages.
- `sla.html`: the **SLA dashboard**, the open cases of an area and their SLA clocks, as `:Cases sla dashboard`, and
  the report of the first responses met, as `:Cases sla report`.
- `probe.html`: whether pages like these work on a machine at all.
- `engine-check.html`: whether the Lua core starts in the browser.

## The reading copy (`casedesk.html`)

The same reading copy as `:Case log view` in Neovim: one row per entry (original line, time, kind, summary), a request
and its answer in one row, JSON and page sources unfolded on demand, stack traces as a tree, repeats folded. It reads
the case folder you pick and nothing else, and writes nothing.

1. Check the file against `SHA256SUMS` (as for the probe below) and open it in Chrome:
   `file:///C:/repos/casedesk-web/casedesk.html` (adjust the path). *Settings → Startzeile für Chrome* gives the line
   for a shortcut that opens it as its own window (the page makes no shortcut itself). The page sets its icon for the tab
   and for a page installed from Chrome's menu; one installed before the page had an icon keeps Chrome's letter until
   it is removed and installed again.
2. *Fallordner wählen …* and pick a case folder. The page lists the logs under `assets/` as `:Case log view` does
   (casedesk.nvim's core decides: `log`, `txt`, `out`, `ndjson`, `jsonl`, `json`, `xml`, `csv`; also rotated,
   `x.log.1` or `x.log.2026-10-07`; packed, `x.log.gz`; and the logs inside a zip, listed as `run.zip::logs/a.log`; no
   `*.redacted.*` copies); a folder without `assets/` lists its own logs. A packed log shows the size it unpacks to
   and is unpacked in memory when it is opened (with the browser's `DecompressionStream`); one that unpacks to another
   size than it declares is refused. A `.gz` of several streams joined (rare) is refused for that reason too. The folders used before come first next time (*Datei → Zuletzt benutzt*, and on the
   start page); Chrome asks once per visit for the permission to read them. The work repo, or a folder up to two levels
   above it, is no case: the page says so and offers to take it as the work repo (see below) instead of opening and
   remembering it; an entry like that in the list can be removed the same way. A folder with a `.case.json` is always a
   case, and *Trotzdem als Fall öffnen* opens any other.
3. Click a log. Tick several and press *Angekreuzte zusammenlegen* to read them as one, merged by time (UTC, a column
   names the log of each row).

**Comparing two logs or two entries** works as `:Case log diff` in Neovim: tick two logs and press *Zwei angekreuzte
vergleichen …* for one line per entry (kind and text, without the time: the flow of two runs, say the customer's log
against your repro), or mark two entries in the reading copy with `m` (a third mark pushes the oldest out; `m` on a
marked one takes its mark away) and press `gd` (*Ansicht → Markierte Einträge vergleichen*) for each entry in full:
its head, JSON as `path: value`, a page source one row per element. IDs, dates, times and standalone numbers are
masked first (`<id>`, `<date>`, `<time>`, `<n>`), the bounds of a page source too with *auch Positionen maskieren*
(`--bounds`). The dialog names what differs in numbers (only left, only right, changed, the same) and lists each place
with its lines side by side, `−` on the left, `+` on the right; a line of a log opens its reading copy at that entry,
and *Zum linken/rechten Eintrag* goes back to a marked one. The masking and the line diff come from casedesk.nvim's
core (`casedesk.web.logdiff`), the same diff Neovim writes without diff.nvim, so both count the same differences;
past 1000 differences the middle stands as one block. The logs are read for the comparison only and kept nowhere.

Above the reading copy the **timeline** shows what happened when (the same model as `gl` in Neovim,
`lib.lua.logview.timeline`): the entries of each column as bars (a lane per log of a merge), errors and warnings in
their colours below, the events (errors, known messages, gaps, sessions, slow requests) as marks, the axis on the clock
the view shows, with the day where midnight lies. A mark names its event on hover and jumps to its entry on a click
(a folded or filtered one: the row before it). *Ansicht → Zeitstrahl* hides it.

A **time range** shows only the entries between two times, as `gz` in Neovim (`lib.lua.logview.range`): a click on a
column of the timeline takes that column (the timeline then shows the columns of the range, so a further click zooms
in), or *Filter → Zeitraum …* (`gz`) takes a text on the clock of the view: `00:00-01:00` on the first day of the log,
`24:00-25:00` the day after, `2026-10-30 23:00..` from then on, `+2h` from the entry under the cursor. Entries without a
time stay where the timed ones before and after them are inside. A note above the rows names the range, with
*Zeitraum aufheben*; opening another log starts without one.

Back and Forward of the browser (the keys, the mouse buttons, Alt+arrow) go through the views as on any web page: the
start page, an area's cases, a case, its logs, the assets with the file chosen, the drawings, the Activity Stream and
the whiteboards. A dialog, a menu, a filter or the cursor make no step of their own; Back with a dialog open closes it.
A reload stays in its view. When Chrome asks again for the case folder (after a restart), the start page offers
*Zugriff erlauben und weiter*, and the view follows. The address and the title of the tab name the view only
(`#view=assets`, *casedesk · Assets*), never the case, a path or a file: Chrome keeps both in its history on disk.

### The cases of the work repo

On the start page, *Arbeits-Repo wählen …* picks the root of the work repo (`WKDBook-Tricentis`) once. The page then
lists:

- **Zuletzt berührt**: the ten cases touched last, as `:Cases recent` does in Neovim (the newest file in the case
  folder counts, `.json` files do not), with number, title and company from `.case.json`, state and time.
- **SAP Cases** and **CS Cases**: every case of the area, open or closed (`Closed`, `Solved`, `T2`, ...), grouped by
  state in casedesk.nvim's order (also in the *Datei* menu).

A click on a number opens the case like a picked case folder (its logs under `assets/`). Which folders are areas,
states and cases, what a sidecar shows and the order of *Zuletzt berührt* come from casedesk.nvim's core
(`casedesk.web.cases`); the page only reads folders, sidecars and file times. After a reload the cases come at once;
after a restart of Chrome, *Fälle laden* asks for the permission again. Without `showDirectoryPicker` this part is not
shown. *Einstellungen → Arbeits-Repo vergessen* drops the handle.

### The overview of a case

On top of an opened case, *Überblick* shows what Neovim shows with `:Case info`, `:Case versions` and
`:Case timeline`, read only:

- **the card**: number (with the ServiceNow id when the sidecar has a year), state, title, company, priority, Tosca
  version, contact, notes, the number of links; outcome, routed-to and cause only when set;
- **SLA**: whose turn it is and the three clocks (first response, update, fix) in one line, as a row of `sla.html`
  reckons them from `.case.json` and the newest Activity Stream;
- **Versionen**: from the newest `ToscaSupportInfo*.txt` of the case: test suite, TBox build, API core, the watched
  DLLs, and the DLLs in the TBox folder that come from no known vendor;
- **State.md** and **Task.md** in brief: the first lines under *Problem in einem Satz*, *Stand der Bearbeitung*,
  *Offene Gegenproben* and under *Ziel*, *Ausdrücklich nicht gewollt*, plus what was requested and not yet delivered;
  a click on a heading opens the file there;
- **Arbeitssitzungen**: the sittings found in the file times (a gap of two hours ends one), the newest twelve; several
  files on the very same second are a bulk stamp (`git pull`), not work;
- **SNOW öffnen** and **Resolve öffnen**: the case's links from `.case.json`, each in a new tab.

All of it comes from casedesk.nvim's core (`casedesk.web.overview`), the same rules Neovim uses; the links of
`Links.md` are not read here.

### Searching across the cases

*Suchen …* (on the start page beside the areas, and in the *Datei* menu) searches the cases read, as `:Cases find`,
`:Cases stale` and `:Cases grep` do in Neovim:

- **Felder der Fälle**: company, contact, Tosca version, priority, outcome, routed to, tag, title, notes of
  `.case.json`, and the state folder. Every field filled in must match; each field offers the values the cases hold
  (all cases of one company in two clicks).
- **nur offene, die zu lange liegen**: the open cases untouched for at least the days of their priority (P1 1, P2 2,
  P3 5, P4 10, without a priority 7), oldest first, with the days they have been quiet.
- **Volltext**: the lines of the Markdown and text files of the cases the fields leave, each hit with case, file, line
  and the line itself; a click opens the case, shows the file and marks the match there (a Lua pattern opens the file
  at its start). With *auch unter assets/* the files there are read too, logs included (files over 4 MB are left out
  and counted). The cases are read one after the other with a count; *Abbrechen* stops after the case being read.
- **Dateien der Fälle**: the files of the cases by name and kind (pictures, PDF, text and logs, Office, archives), as
  `:Cases attachments find`; with a full text only those files are searched.
- **Vergleich**: a substring without case (the default), the whole value without case, or a Lua pattern (with case,
  on the line as it is).

The rule, the thresholds and which files are read come from casedesk.nvim's core (`casedesk.web.search`), the same
`casedesk.query` uses in Neovim. What was searched for stays in the page's memory: the address and the history of the
browser name the view only.

### The references of the cases

*Referenzen …* (on the start page beside *Suchen …*, and in the *Datei* menu) reads the Markdown and text files of
every case read (not `assets/`, whose logs carry mostly `localhost` and addresses) and lists their links as
`:Cases refs` does in Neovim: one row per target with its title (the link text, else the path of the page), its kind
(Doku, KB, Jira, SAP, Ticket, Microsoft, Sonstige), in how many cases and how often it is written, and for a docs page
the versions seen (pages that differ only in the version or the anchor are one row). The rows with the most cases come
first. *Art*, *Fundort* (`Links.md`, Summary, Replies, Research, Activity, Notiz), *Fall* and a free text over title
and URL filter together; the count says how many of all targets are left. A row unfolds to its places: case, file,
line and, from `Links.md`, what the link is for; a click on a place opens the file in its case. A click on the title
of a row opens the page in a new tab (a navigation of the browser; the page itself makes no request). A right click on a
row (or Shift+F10 / the menu key on it) opens a menu: *In neuem Tab öffnen*, *Adresse kopieren*, *Als Markdown-Link
kopieren*, *Im Fall zeigen* (the first place of the link) and *Andere Fälle mit dieser Referenz* (unfolds the places).
The links are web addresses, so there is no "open with the default app" for them: a `file://` page cannot start a
native app, and the web page opens in the browser. What the filters stand on stays
in the page's memory (Back finds them as they were left); the links, kinds and groups are the core's
(`casedesk.web.refs`). The view is packed apart in the page and unpacked the first time it opens.

*Fall → Referenzen …* (and the tab *Referenzen* beside *Assets*, *Diagramme* and *Ganzer Fall*) shows the links of the open
case alone, read when the view opens. The entries of `Links.md` come first under the headings they are listed under
(*Tickets*, *Docs & references*, *SWARM*) with their purpose; below them the other links of Summary, Replies, Research and
the Activity Stream, grouped by kind. A link that is in `Links.md` appears only there, with all its places. The filters by
kind, place and text, the click on a title, the right-click menu and the places (file and line; a click opens the file in
the case, the link marked) are those of the view over all cases. A case without `Links.md` says so and names
`:Case links add`; this view never writes `Links.md` (*Link hinzufügen …* does). A docs link in the Activity Streams or the replies that points to
another Tosca version than the customer's (the `tosca_version` of `.case.json`; the check of `:Case links` in Neovim, run
by the core) is named in a notice above the list, with the link and the file: "N Doku-Links auf andere Tosca-Version
(Kunde: X, Quelle: …)". Without a `tosca_version` the core falls back to the newest Activity Stream; with none known
there is no notice.

### The same error messages in other cases

With a log open, *Katalog → Eintrag in anderen Fällen …* (the entry under the cursor) and *Log in anderen Fällen …*
(the whole log) take its error fingerprints (exception and error names, `0x` codes, error constants) and list the
other cases of the work repo that carry them, as `:Case fingerprint` does in Neovim: per fingerprint the cases, and
per case the file and how often it occurs there; a click opens that file of the case with the fingerprint marked. As
in Neovim the cases are known by their `Summary.md`, `Notes.md` and the Markdown directly under `Research/`, not by
their logs. A fingerprint in more than a fifth of the cases (at least five) is too common to say anything and is named
apart. The cases are read once per work repo; *Fälle neu lesen* reads them again. The rule and the cut-off come from
casedesk.nvim's core (`casedesk.web.fingerprints`).

### Similar cases and their solutions

On a case of the work repo, *Ähnliche Fälle und Lösungen …* (in the footer of its overview) lists, as `:Case similar`
does in Neovim, the five other cases whose title, `Summary.md` and `Notes.md` share the most distinctive words with
this one (TF-IDF, so a word nearly every case uses counts for almost nothing), each with its similarity and the terms
it shares, and its solution file when it has one. Below, *Lösungen* searches the solutions of all cases as
`:Cases solutions` does, starting with the title of the case: words of `## Schlagworte` and of the title count more, an
unconfirmed solution (`UNCONFIRMED-…`) less, and it is marked. A click on a case opens it, a click on a solution opens
that file in its case. The matching is by words, not by meaning; names for the same thing (`DEX agent`, `Team agent`)
are folded as Neovim's `synonyms` default does. The cases are read once per work repo (*Fälle neu lesen* reads them
again) and kept in the page's memory only. The tokens, the weighting, which file is a case's solution and the order
come from casedesk.nvim's core (`casedesk.web.similar`). The shared collection under `Cases/Solutions` is not searched,
as `:Cases solutions` does not search it either.

### The knowledge of the work repo

*Wissen …* (on the start page and in the *Datei* menu, once the work repo is chosen) shows what lies beside the cases:
`Workflow/` (templates, wordings, checklists), `Terminologie/`, `MyDomains/` and `Notes/`, a tab each, as a tree.

- A click shows the file as the assets do: Markdown drawn (or its source), text, pictures, a PDF in a tab of its own,
  anything else as a copy.
- **Im Fenster öffnen** shows Markdown, a text or a picture in a window over the view, as for a file of a case; its links
  lead on from there, and a copy fills the placeholder as below. A document reached over such a link shows its pictures
  too (never one of a hidden folder) and copies the same way. **In eigenem Tab öffnen** opens the view with this file
  in a new tab (the address names the view only); a reload keeps the file on show.
- **Text kopieren** puts a Markdown or text file on the clipboard in the format chosen beside it (see *Copy formats*),
  cleaned as `:Case clipboard` cleans a wording (no byte order mark, LF, no trailing blanks). With a case open, `<<customer>>` becomes the contact of its
  `.case.json`; without one, or without a contact, the placeholder stays and the page says so.
- A click on a folder folds it, as long as the page is open; an area of more than 100 entries starts folded. The button
  above the search (`«`/`»`) folds the search and the list to a strip; that is kept with the settings of the view.
- **Datei- oder Ordnername** and **Volltext** search the tab on show, with the same *Vergleich* as the search across the
  cases. The name filters while it is typed and finds folders too, each with what is in it; the full text starts when
  the typing rests, and with a name it reads the files the name leaves, those in a folder found included. A hit shows
  the file and marks the match. A new input stops the search before it. The files read stay in the page's memory (up to
  32 MB), so the next letter reads none of them again; Enter and *Suchen* search at once and look at the disk for changes.
- `Notes/Credentials` (a folder or a file of that name, any case) is never opened, listed or read: the core decides
  for each folder what the page may list before anything below it is opened.

The view only reads. Which folders it shows, what it leaves out and how a copy is filled come from casedesk.nvim's core
(`casedesk.web.knowledge`); `:Case clipboard` fills a wording by the same rule. What was looked for stays in the
page's memory.

### Looking things up

*Nachschlagen …* (menu *Datei*) is a page to look up the user commands of casedesk.nvim (`:Case`, `:Cases`, `:Tricentis`
with their arguments) and the cheat sheets, use cases and workflows around them. Nothing of it is packed into the page:
every text is read at run time from folders you pick, and stays in the page's memory (only the folder handles are kept,
in IndexedDB).

| Folder | What is read |
| --- | --- |
| a checkout of casedesk.nvim | `docs/commands.md`, `CHEATSHEET.md`, `docs/logview-cheatsheet.md`, `docs/WORKFLOW.md`, `docs/workflows/` |
| the tasks vault | `casedesk.nvim/Backlog/CHEATSHEETS/` |
| the nvim configuration | `docs/NOTES/{Casedesk,LogViewer,TESTING-WORKFLOW}/` |

The page says which folder or file is missing. The search takes all words typed, over commands and sections alike; a
command is copied with one click; a section is drawn when opened, or shown as its source with *Gerendert* off.

### The numbers of the monthly goal

With the cases read, the start page shows **Dieser Monat**: how many cases count this month against the band of the
goal (25 to 30 by default), whether that is under, in or over the band at the pace of the working days so far (public
holidays of Austria), and how many working days are left. *Zahlen ansehen* (also *Datei → Zahlen …*) opens the view:

- a range: a week, a month, a quarter, a year or a free one (up to 1,100 days), and *Zurück* and *Vor* by one range;
- what counts: *angenommen* (taken on: `created` of the sidecar, else the worklog's `new`), *geschlossen* (the last
  move of a month into a state other than the open one) or *bearbeitet* (work in the worklog), as `:Cases goal` counts;
- the band of the goal, from and to (kept as a setting of the view);
- the cases of each day and the time worked each day, as two charts, a click on a day lists its cases (each opens the
  case); the months against the band as a table; and *Tage als Tabelle*.

*geschlossen*, *bearbeitet* and the time worked need the worklog of casedesk.nvim: *Einstellungen → Worklog-Ordner
wählen …* picks its folder once (`worklog/` under Neovim's data folder, or `worklog.dir`). The page reads its
`JJJJ-MM_<rechner>.jsonl` files each time it counts and keeps them in memory only. A day before the worklog's first
line is unknown (–), never zero. The counting is casedesk.nvim's (`casedesk.web.goal`), the same as in Neovim. The
controls and charts of the view are packed apart in the page and unpacked the first time it opens, like the view of the
work time below.

### The time reports

*Datei → Berichte …* shows the time reports casedesk.nvim writes (`:Cases report month`, `:Cases report year`, format
and rules in casedesk.nvim's `docs/zeit-report.md`). Their folder is picked once and kept like the worklog folder: the
report folder (`Zeit/REPORTS` of the vault, a folder per year in it) or one year folder. A year shows its months as
`jahr.json` has them: the time of the worklog, of the calendar and booked in ServiceNow side by side with the
difference (calendar minus booked), the cases taken on, worked and closed and the time per case; a month still running
says *läuft bis* its last day. A month opens to its days, each with its cases (`<Bereich>/<Nummer>` only), the same
three times and the difference, the sums by type and category and how complete each source is. The words of these sums
(`work`, `customer_call`, `work_time`) stand with the names the report carries for them (`time_types`,
`time_categories`, written by casedesk.nvim from the tasks engine): the name, the word beside it, for a type its
category. The page has no list of names of its own: a word the report has no name for is *unbekannt* (with the word),
and a report without the two fields, one from before them, shows its words as they are. A difference the core
marks as over the report's threshold (`over`, the threshold in `thresholds.diff_min`) is shown with an `!` (and the word
for a screen reader) on the day, the case, the month and the sum, with a note above the table naming the threshold; the
page only reads these fields, a report without them has no note and no mark. Unknown is a dash, never
zero, and none of the three times counts as the right one: booked time is an approximation (it counts on the day of the
booking). The page computes nothing: each file is checked by the core (door `report`, `casedesk.web.report_check`) and
one that is not a whole report of a known version is refused with the reasons, never shown in part. The view and the
check are packed apart in the page and unpacked the first time it opens; the reports stay in memory, only the folder's
handle is kept.

### The work time

*Datei → Arbeitszeit …* shows the worklog of casedesk.nvim as calendar entries (the same worklog folder as the numbers):

The view says what it is: a preview of what casedesk delivers to tasks; the calendar that counts is the one in tasks-web,
which the view links to. Its sums come from the core (`time_minutes`), each minute once.

- a range: a day (today first), its week, or a free one of up to 62 days, and *Zurück* and *Vor*;
- *zusammengefasst* (one block per sitting of a case: gaps up to 30 minutes filled, the ends on the quarter hour,
  sittings under 5 minutes left out) or *genau* (every measured stretch to the minute); time entered by hand is a block
  of its own (*nachgetragen*);
- *Weg-Zeiten* (away from Neovim), *Pausen* and *Notizen* only when ticked (off on every visit: notes are written by
  hand and may hold anything);
- per day a line of the 24 hours and a table: time, kind, case, how sure (*gemessen*, *wahrscheinlich*,
  *nachgetragen*), note; a case opens from its entry once the cases of the work repo are read; the sum per kind above;
- a filter above the list: every word of it in the case, the title, the note or the kind;
- *Ändern* on an entry sets its start, end and note, *Entfernen* takes it out of the list (*Entfernte zurückholen*
  brings them back). Both hold in this page only, until the next reading: the worklog of casedesk.nvim is never
  written (it is append-only, a file per machine). A time changed is *nachgetragen* from then on;
- *Als CSV* and *Als Markdown* save the entries shown and ticked, with the changes, to the download folder:
  `arbeitszeit_<since>[_<until>].csv` (columns Datum, Von, Bis, Minuten, Art, Fall, Titel, Sicherheit, Notiz; `;`
  between them and a BOM, as Excel in German reads it; a field that would start a formula gets a `'` in front) or `.md`
  (the same columns as a table, the sum below).

*Zeitaufzeichnung von Hand übernehmen* reads one Markdown file of a month (calls, meetings, mails noted by hand) and
adds its lines to the view as *nachgetragen* entries, in this page's memory only. The lines it knows: a day header
`Mo, 13.07.:` (the year from the file's first heading), a time of its own (the start of the day), `HH:MM - HH:MM Text`,
and `- Text: 1h 30m`, which is placed after the entry before it (at the start of the day, else 09:00: the times of such a
line are the page's, not the file's). Every other line is named with its number. A number of five digits or more is
taken as the case. The text of a line is the title of its entry, so it goes to tasks-web with the entry: untick what
should not. *Monatsübersicht exportieren* saves the number of cases, the hours in all and the hours per case.

*In den Kalender von tasks übernehmen* hands the entries shown and ticked, with the changes, to tasks-web (as the tasks of a case, below): one
`time_import` of a `time-blocks/1` document into the area `Zeit` of the vault tasks-web has open. tasks-web shows the
change and asks; a second import of the same days replaces the entries from here and keeps what was changed by hand
there. Every day of the range is named in the document, so an entry not ticked now goes from the calendar if an earlier
import had put it there. A block carries the case only as its tag (`sap-<nr>`) and a title of the core (`SAP <nr>`),
never the case's title or company. The cutting is casedesk.nvim's (`casedesk.worklog.blocks`, door `time_blocks`), the
same as `:Cases worklog blocks` in Neovim; the worklog stays in the page's memory.

The other way round, the tasks calendar asks this page (casedesk-web as a *supplier of time entries*), over the same
channel and schema (`tasks-web.handoff`, `tasks-handoff/1`):

1. tasks-web asks everyone: `{ from: 'tasks-web', to: '*', type: 'hello', want: 'time-entries', id }`.
2. This page answers only while a worklog folder is chosen and readable: `{ type: 'here', supplies: 'time-entries',
   name: 'casedesk', since: null, options: { modes: ['merged', 'exact'], away: true, breaks: true, notes: true } }`.
3. tasks-web asks for a range: `{ to: 'casedesk-web', type: 'read', what: 'time-entries', since, until, mode, away,
   breaks, notes, id }`. Every field is checked (days, at most 62, `merged` or `exact`, booleans); a wrong one is
   answered at once with `{ ok: false, error: { code: 'invalid_argument', message } }` naming the field.
4. The page shows the person what is asked (the range, the cut, what comes with it, the notes by name) and answers
   only after *Erlauben*: `{ type: 'answer', ok: true, data: { doc } }`, `doc` a `time-blocks/1` document cut by the
   core as above. *Ablehnen* or closing the dialog answers `{ ok: false, error: { code: 'refused' } }`; a request while
   another waits is `busy`. Every request asks anew: every local page shares the origin `file://`, and without that yes
   another page could read the work time.

| Menu | What |
| --- | --- |
| Datei | pick a case folder, the start page, the numbers, the work time, the SAP and CS cases, the folders used before, pick a log, reload, close, export the reading copy to `Research/` |
| Fall | *Assets …* (every folder and file under `assets/`; Word, Excel, PowerPoint and Markdown shown in the page; add, create, mark and remove files), *Diagramme …* (the drawings of `Research/Diagrams/`), *Referenzen …* (the links of the case), *Whiteboard …* (the boards of `Research/Whiteboard/`), *Activity Stream …* (one tile per entry, the plain text of the mapping on a switch), *Logs …*; *Tasks*: a new task of the case, a file named in a task, a checklist entry, the tasks of the case |
| Ansicht | time as written / UTC / relative to the first entry; repeats folded; page source labelled / all / clickable; unfold or fold all; side bar; the timeline; the original lines of a row; the keys |
| Filter | add a filter (text, level, source, correlation id, direction: a substring, `/…/` a Lua pattern, `!` in front excludes), *only errors*, *errors and warnings*, drop the last, drop all; *Zeitraum …* (`gz`) and *Zeitraum aufheben* |
| Katalog | pick the catalog of known messages (`WKDBook-Tricentis/Workflow/log-patterns.conf`, format: casedesk.nvim `docs/log-patterns.md`), stop using it, next/previous known message, its problems; *Als bekannt markieren …* writes the message under the cursor as a new entry (title, literal text or Lua pattern, explanation, severity, links), *Eintrag ändern …* changes the entry of the known message under the cursor; *Vorschläge aus den Fällen* lists the error texts two or more cases carry that the catalog does not name yet (`:Case log catalog seed`), each into *Als bekannt markieren* with its cases as links |
| Einstellungen | from when a distance between rows shows (`250 ms`) and a gap gets its own row (`5 min`), forget the folders used, pick or forget the work repo, where the work repo lies on this computer (for absolute paths), the start line |

### Copy formats

Wherever the page copies a text -- a Markdown or text file of the case (*Text kopieren* in the file view and in its
window), a file of the work repo in its window, a template of the knowledge -- a choice beside the button says how it
goes to the clipboard. The choice is kept in the settings of the view and is the same for every copy:

- **Rich Text** (the default): HTML, with the Markdown as plain text beside it, the way a browser copies out of a
  rendered page. A paste into a ticket, a mail or a chat keeps links, lists and tables.
- **Links ausgeschrieben**: the Markdown, with every link written out: `[text](url)` becomes `text (url)`, or `url`
  alone when the text is empty or the address itself; a picture the same; `<https://…>` loses its brackets. Fenced code
  blocks stay as they are. For fields that take plain text only.
- **Normal**: the text as it is.

The rules are those of `:Markdown copy html|plain|raw` in markdown.nvim; the HTML comes from the same reader
(`lib.lua.markdown_html` of lib.nvim, through casedesk.nvim's core), the door's `clip` writes the links out. A browser
without `ClipboardItem` copies the Markdown as text and says so. A path, the start line for Chrome and the result of
`engine-check.html` are single values or a report, not Markdown: they go to the clipboard as they are.

### Assets and diagrams

*Fall → Assets …* lists every folder and file under `assets/` (one folder per delivery, e.g. `00_2026-11-25/`), *Fall → Diagramme …* the
drawings under `Research/Diagrams/` (the first picture is shown at once). The tab *Ganzer Fall* lists every folder and
file of the case (replies, notes, research, `assets/`; the trash has its own tab), each shown the same way. A click shows the file where the page can: a picture
(SVG too, always through an `<img>`, so a drawing runs no script of the page) and the first 512 kB of a text. A log, and any
other text that is no Markdown, has *Im Log-Viewer öffnen*: the reading copy of *Datei → Logs*, without the way through the
menu. A PDF opens in a new tab in Chrome's viewer (a `blob:` document; checked in Chrome from disk, 2026-12-05), and
*Kopie speichern* stays. *Im Fenster öffnen* shows a Markdown file, a text or a picture in a window over the view (a link
in it leads on; one to a file of the case closes the window and shows that file). *In eigenem Tab öffnen* opens the file
view with the file in a new tab of the page: its address carries only a random id, and the new tab gets the view from
this one over a channel of the browser (`casedesk-web.tab`), once, within two minutes; a reload of the new tab keeps it. Word, Excel
and PowerPoint files and Markdown are shown as described below, a zip as described under *Zips*. Old binary Office files
(`.doc`, `.xls`, `.ppt`), mails and other archives (`.7z`, `.rar`, `.gz`, ...) are not: *Kopie speichern* hands a copy to the browser's download folder, from where the system app opens it (a page
from `file://` cannot start a program). A file is read only when it is clicked; nothing of it goes into the browser's
storage.

#### Recordings: time marks and chapters

A video or sound file (`.webm`, `.mp4`, `.m4v`, `.mov`, `.ogv`, `.mkv`, `.mp3`, `.m4a`, `.ogg`, `.oga`, `.opus`, `.wav`,
`.flac`) plays in the preview, as far as Chrome knows the codec inside; else *Kopie speichern* stays.

- A **time mark** is a Markdown link with the second: `[05:12](assets/videos/meeting.webm#t=312)` (`#t=5:12` works too).
  A click in a document of the case plays the place in a player over the page, so that the text stays readable. Another
  mark leads the same player on; Escape in the player, or its ×, closes it and gives the focus back to the mark.
- **Chapters** lie beside the recording, as WebVTT in `<name>.chapters.vtt` (`meeting.webm` → `meeting.chapters.vtt`):
  one cue per chapter, its first line of text the title. Cues that overlap or cannot be read are left out and counted.
  The page shows chapters, it does not write them.
- In the file list a **card** shows a still, the length, the chapters and the time marks of the case that name the
  recording: when the pointer rests on the name, or on keyboard focus. It is a glance: a click or Enter shows the same in
  the preview, all of it, each entry a button that plays its place (so also with a finger, which opens no card).
- *Entfernen …* and *Zurückholen* take the chapters along, unless another recording of the same name (`x.webm`, `x.mp4`)
  stays with them.

The time marks are read from the Markdown files of the case (up to 300, each up to 512 kB) when a card or a preview of a
recording first needs them. The recording is played from the disk, never read into memory as a whole; for that the policy
of `casedesk.html` allows media from `blob:`, and still no address of any network.

#### Zips

A click on a `.zip` lists what it holds: the folders and files with size and date, without unpacking it. A file in it
opens in the preview it would have as a file of its own (text, the log viewer, Markdown, Word, Excel, PowerPoint, a
picture, a PDF); the trail above it leads back to the zip. A zip in the zip opens the same way, three levels deep.
*In den Fall entpacken …* writes one file beside the zip, or every file of the zip into a new folder beside it named
after the zip (`bundle/`, or `bundle-2/` when that is taken), the folders of the zip kept; only new files, never over a
file of the case, with a progress and *Abbrechen*.

What the page does not open says why, and *Kopie speichern* stays: an encrypted file, a method other than stored or
deflated, a file over 128 MiB, one that declares more than 1000 times its packed size, and one that unpacks to more
than it declares (both the mark of a zip bomb; it is stopped while it is unpacked). A name that would lead out of the
folder (`..`, an absolute path, a drive) is neither listed nor unpacked; the page says how many it left out. The core
reads the zip's directory and decides all this (`casedesk.web.zip`); the page reads only the parts of the file it needs
and unpacks a file with the browser's own `DecompressionStream`.

A picture zooms: the buttons above it (also fit and 100 %), `+` `-` and `0` (fit), Ctrl and the mouse wheel, two fingers; drag or
the arrow keys move it.

### A new case

*Datei → Neuer Fall …* asks what `:Case new -form` asks in Neovim: the number, the area and, all optional, title,
company, name, SNOW link and SAP Resolve link (no Activity Stream). A number that starts with `cs` chooses the area CS,
one that starts with `sap` chooses SAP; any other number leaves it open and you choose. *Prüfen …* shows the folder and
every file with its text, *Anlegen* writes them (Chrome asks once for the right to write the work repo). The folders, files,
their text and `.case.json` come from casedesk.nvim (`casedesk.new_case`, with its blueprint, templates and first-reply
checklist), the WorkNote template and the wordings from the work repo. A number that is a case in any state of the area
is refused, and no file is ever written over one that is there. It needs the work repo (start page).

### Closing a case, opening it again, the trash

Off by default (*Einstellungen → Fälle verschieben (Erprobung)*): try it on an invented case in a folder you can throw
away before you switch it on for real ones. Without the switch the page changes nothing here, it only shows.

*Datei → Fall verschieben …* moves the open case to another state of its area (`Open`, `Closed`, …) or into the trash
of the area (`_Papierkorb/<state>/<number>`, next to the state folders). A browser cannot rename a folder, so the page
copies it: the copy carries a mark (`.casedesk-incoming.json`) from its first file on, is compared with the original
byte by byte, and only then the original is marked (`.casedesk-outgoing.json`) and removed, file by file. A file of the
original that changed after it was copied, or that came later, is not removed: it stays, with the mark, and the page
names it. Whatever happens on the way (a full disk, a closed tab, a crash), the case lies whole at one of the two
places, and casedesk.nvim and this page leave the marked folder out of their lists of cases. Do not write into the case
while it moves. Nothing is deleted for good: what goes into the trash is taken back from there. The copy does not keep
the times the files were changed (a browser cannot set them): every file of a moved case carries the time of the
move, so the case rises to the top of the cases touched last. Chrome makes no file of some kinds this way (a
shortcut, `.lnk` or `.url`, among them): a case that holds one is not moved, the page names the file and the case
stays where it was. One move runs at a time, also across tabs of the page. When a file of the old folder cannot be
removed after the move was decided (another program holds it open), the page says that the case has moved; *Bereinigen*
removes the rest later.

After a move the page asks what `:Case close` asks: a case filed away without a solution (casedesk's
`solution_reminder_states`) may get its solution now or the reason it has none (*Ausgang festhalten …*), and one handed
on (`routing_prompt_states`) the department it went to. *Später entscheiden* leaves the case as it is; each of the
three stays in the menu *Fall*.

*Datei → Papierkorb und Umzüge …* lists the cases in the trash (*Zurückholen* puts one back into the state it came
from) and the moves that stopped (*Bereinigen* removes the rest of an undecided copy or of an original whose move was
decided). The start page says so when a move stopped.

### A link into the case

*Fall → Link hinzufügen …* does `:Case links add`: link, what it is for (required), an optional link text and the group
(by default the one of its kind: tickets, docs, SWARM). *Prüfen …* shows the `Links.md` as it would be, *Schreiben*
writes it. A link that is already listed is refused, a case without `Links.md` gets casedesk.nvim's scaffold, and a file
that changed since it was read is not overwritten.

### Keeping the case up

The menu *Fall* also writes what `:Case state`, `:Case swat state`, `:Case tag`, `:Case route` and `:Case sla log` write,
with the same functions of casedesk.nvim. Each asks what it needs, *Prüfen …* (or, for State.md, the menu itself) shows
the whole file as it would be, and only *Schreiben* writes it. A file that changed since it was read is not overwritten.

- *State.md aktualisieren …*: the two blocks of casedesk (*Noch nicht geliefert*, *Angehängt*) from the files under
  `assets/`; your own tables stay. A case without `State.md` gets the scaffold.
- *SWAT-Stand setzen …*: a ticket of `SWAT/Technicals.md` or a new number, and its stand, dated today.
- *Tags setzen …*: root causes from casedesk's vocabulary (`-` clears); another word is refused.
- *Route setzen …*: the department the case went to.
- *Ausgang festhalten …*: why a case has no solution, one of casedesk's outcomes, into `outcome` of `.case.json`; or
  *Lösung jetzt schreiben …*. A case that has a solution is not asked.
- *Produkt setzen …*: the product of the case, free text, as the form of the info card sets it; an empty input takes the
  field away. The card shows it and the search over cases knows it.
- *SLA-Aktion eintragen …*: what was done in ServiceNow, when (empty: now; `-20m`, `14:30`, `2026-11-24 14:30`), for
  *Pending* until when. It goes into `sla_log` of `.case.json`; the clocks are shown by `sla.html`.
- *Lösung festhalten …*: the solution of the case as `:Case solution` creates it, `Solution/Solution.md` from
  casedesk's template: the status (*Gelöst*, *Workaround*, *Offen*) and a field for each section (*Problem*,
  *Ursache*, *Lösung*, *Verifikation*, *Schlagworte*, *Referenzen*); a field left empty leaves its heading empty.
  The file is read back as the search over solutions reads it: a line in a field that would be taken for a heading
  (it starts with `#` and a space) would end the section there and is said at the field. A case that has a
  solution already, in `Solution/`, `Solutions/` or as `Solution.md` beside the other files, also an unconfirmed
  one (`UNCONFIRMED-…`), gets no second one: the page names the file, opens it and changes nothing. Taking a
  solution over into the shared collection (`:Case promote`) stays with Neovim.

### Writing into the case

The page writes into the case folder (or, for a new case, into the work repo) only when you ask it to; apart from the files of the menu *Fall* above and a Markdown file you edit, only new files. Chrome asks once per folder for the
right to write (a click on *Schreiben erlauben* when the page needs it); without it the page reads as before.

- **Add files**: *Dateien hinzufügen* in the asset view, or drag files onto it; they land in the folder chosen beside the
  button (a delivery folder under `assets/`). A name that is taken gets `-2`, `-3`, … — nothing is overwritten.
- **Create a file**: *Datei erstellen* asks for a name, a kind (Markdown, text, JSON) and the folder, and gives a large
  field to write it in. A JSON text is checked as you type; closing with unsaved text asks first.
- **Edit a Markdown file**: *Bearbeiten …* at a Markdown file of the case (not one in the trash or in a zip) opens the
  whole file in a field; the switch *Vorschau* shows what was typed as the page draws it (its links lead nowhere
  there). *Speichern* writes the file whole, and only over the file as it was when the editor opened: one that changed
  on the disk meanwhile (Neovim has it open too) is not written over; the page says so, what was typed stays in the
  field, and *Stand der Platte laden* takes the file as it is now. The byte order mark and the line ends (CRLF) of
  the file go back as they came. A file that is not UTF-8, or has line ends of more than one kind, is left to Neovim.
  Closing with text typed asks first.
- **Mark a picture**: *Markieren* on a picture opens it with pen, highlighter (*Textmarker*), rectangle, arrow, text, a
  black bar to hide something and an eraser that takes whole marks (the eraser end of a pen too), with undo and redo
  (Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z, 100 steps). *Als Kopie speichern* writes `name.markiert.png` beside it; the picture
  itself stays as it was. (A black bar hides on the copy only; the original keeps what it hid.) Tool names, eraser,
  keys and the highlighter follow the board of tasks-desktop; on purpose different are the fixed colours (red first,
  the same on every theme, since they go into the picture), the free strength (pictures differ in size) and saving
  only on a click, as a copy.
- **Remove a file**: *Entfernen* asks, then moves the file to `_Papierkorb/` in the case with its path kept. The tab
  *Papierkorb* lists it, *Zurückholen* puts it back where it was (under a free name if that one is taken again). Only you
  delete for good, in the file manager.
- **Whiteboard**: *Fall → Whiteboard …* lists the boards of `Research/Whiteboard/` and makes a new one: pen, highlighter,
  line, rectangle and arrow (kept as strokes: the format holds nothing else, so no text), eraser, colours, pages, a
  background (none, lines, grid), undo and redo (Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z, as in tasks-desktop); *Verschieben*, the mouse wheel and Ctrl with it move and zoom the board (once a
  pen was used, a finger only moves it, as in tasks-desktop). *Speichern* writes `name.ink.json` (the format of
  tasks-desktop, `tasks-ink/1`, so a board opens in both) and `name.svg` beside it; a board saves back into its own file.
- **Export the reading copy**: *Datei → Export nach Research/* writes the log as it shows now (the filters, the time
  column, the folded repeats, the rows unfolded with what they show, the timeline when it is on) as the next
  `Research/NN_LogView.md` of the case, the same file `:Case log export` writes in Neovim (its text, name and heading
  come from the core, `lib.lua.logview.export`). Right before writing, the page reads `Research/` again: if anything
  there changed meanwhile, it writes nothing, says so and reads the case again. A write that fails leaves no file.
- **A catalog entry**: *Katalog → Als bekannt markieren …* appends a new block to the catalog file chosen (the block,
  its id and the check that the whole file still reads come from the core, `casedesk.logview.core.catalog`). The file is
  written at once and only while it is the file the log was opened with; otherwise nothing is written and log and
  catalog are read again. A catalog that is not UTF-8 is left to Neovim.
- **A changed catalog entry**: *Katalog → Eintrag ändern …* (the first known message under the cursor) or *Ändern …*
  at a message in the sidebar *Bekannt* opens the same dialog filled with the entry. Saving replaces only that entry's
  block (from its `[id]` to its last key) with the block the core renders; id, date, task and ticket stay, the rest of
  the file stays byte for byte (line endings included). An entry with a comment between its keys or after a value, or a
  broken line, is changed in the file: the page would lose them and writes nothing. The core reads the whole file again before anything is written,
  and the page writes only while the file is the one the log was opened with.

The names (safe on every system, free, the path in the trash), the board format and its drawing come from casedesk.nvim's
core (`casedesk.web.files`, `casedesk.web.ink`); the page only writes what it answers.

### Word, Excel, PowerPoint and Markdown

A click on a `docx`, `xlsx` or `pptx` (and their macro and template kinds) shows a reading copy, not the layout of the file:

- **Word**: headings (by the paragraph style, also German style names), paragraphs with bold, italic, underline and
  strike-through, bullet and numbered lists by level, tables with merged cells, links, pictures.
- **Excel**: a tab per sheet, the sheet as a table with column letters and row numbers, the values as the cell's number
  format shows them (dates, times, percent, decimals), merged cells. A large sheet shows its first 2000 rows and says so;
  the whole of it is a copy away.
- **PowerPoint**: one block per slide with its number and title, the text of its shapes with bullets by level, tables,
  pictures, and the slide's notes.
- **Markdown** (`.md`, also `Research/Diagrams/Diagrams.md`): drawn, with pictures the note names from the same case; the
  switch *Gerendert* shows the source, in the preview, under *Wissen …* and in the windows over the view alike: one
  choice for all of them, kept with the settings of the view (`localStorage`, the choice only). A relative link opens its target in the page: a file of the case in the tab *Ganzer
  Fall*, any other Markdown or text file of the work repo (`../../../../../Terminologie/Terminologie.md`) in a window over
  the view, where its links lead on. An anchor (`#heap-corruption-exception-0xc0000374`) jumps to the heading, named as
  in Neovim. A target out of the work repo, a file that is not there and `Notes/Credentials` are named in the status
  line and never opened; for a folder picked by hand only targets in the case open.

The files are read by casedesk.nvim's core (`casedesk.office`, `casedesk.markdown`) and drawn from text nodes only: no
markup of a document reaches the page, and a link is kept as an address only when it goes to `http(s)` or `mailto` (a
`javascript:` link of a document is plain text); a relative link of a Markdown file is a path the page resolves itself. A picture is cut out of the file where the core says it lies and unpacked by the browser.
A password-protected file or one in the old binary format says so; *Kopie speichern* stays.

### The absolute path of a file

A right click (or `Shift+F10`) on a log in the list of logs or on a file of the asset view offers *Absoluten Pfad
kopieren*: the file's path on this computer goes to the clipboard. The browser does not tell where a folder lies, so the
page asks once for the place of the work repo (*Einstellungen → Ort des Arbeits-Repos auf diesem Rechner …*, kept with
the settings of the view). A Windows place (`E:\repos\WKDBook-Tricentis`, also written with `/`) gives the path with
`\`, any other with `/`. Only a case opened from the start page has a known place in the work repo; for a folder picked
by hand the item stays disabled.

### Tasks of the case

A right click (or `Shift+F10`, the menu key) on the case, a file of the asset view, a log of the list or a tile of the
Activity Stream opens a menu with the section *Tasks*; the menu *Fall* has the same section:

- *Neue Task zu diesem Fall …*: the form of `:Case task new` (title, kind, who it waits on, acceptance, follow-up). The
  task is the one casedesk.nvim makes: the case only as its tag (`sap-<nr>`), never its title, company or contact; the
  case's own title is refused; references (`TOSCA-…`, KB, SAP notes) come from `Notes.md`, `Summary.md`, `State.md`;
  waiting on the customer sets a reminder.
- *Datei an eine Task hängen …*: a line naming the file (its path below the work repo, a reference, never a copy) goes
  into the notes of an open task of the case.
- *An Checkliste senden …*: a new entry of a checklist of tasks.nvim (title and text from the text selected in a tile, the
  file's name or typed; the case's tag; the file named
  below it), or the file named in an open entry. The entry picked shows its text below the choice, drawn or as its
  source on the switch *Gerendert* the Markdown views share; the text stays in the page's memory.
- *Tasks des Falls zeigen*: the open tasks with the case's tag, each a link into tasks-web; *Text* under a task reads
  its text from tasks-web when opened (only a task of a case is handed out), drawn or as its source on *Gerendert*, held
  in the page's memory only.

Before anything goes out, the text is checked against the case's sidecar (company, contact), the names of its stream's
mapping and mail addresses; a hit is shown, and only a second click sends it all the same. A folder picked by hand names no
area: the page asks once (SAP or CS).

The page writes no task itself. It hands the request (`tasks-ops/1`, built by casedesk.nvim's core:
`casedesk.task_rules`, `casedesk.web.tasklink`) to [tasks-web](https://github.com/WKDSteve/tasks-web) (`tasks.html`,
also a page from disk) over a channel of the browser (`BroadcastChannel`, no network). tasks-web shows the change and
writes it with its engine only after a yes there, into the vault it has open (for cases: `tricentis-vault`); reading the
case's tasks asks there once too. Is tasks-web not open, the page opens it (`../tasks-web/tasks.html` beside this
folder, or the path typed there, kept as a setting) and goes on once a vault is open in it. tasks-web takes these requests
from its release with `ui/src/web/handoff.ts` on.

### The Activity Stream

*Fall → Activity Stream …* (or *Activity Stream ansehen* on the case's page) shows `Research/NN_ActivityStream.md` as
tiles, one per entry: actor, kind (`Comment`, `Work notes`, a memo) and time on top, the text below; the newest first
as in the ticket, *Älteste zuerst* turns it round; a case with several streams has a choice. A stream without the
dividing lines between its entries stands as one tile, unless it is a Tricentis CS stream, whose entries the core finds by
their heads. The summary a CS case carries above its entries (*Case summarized by AI*, since 2026-12) is no tile but a
block of its own above them, marked *AI*: its sections (`Issue`, `Key Actions Taken`, `Service Level Agreement`) with
their lines, several lines as a list, and the ticket's caveat below; its *Show more* and *Share* are left out.

A stream filed anonymized by `:Case anonymize` has its mapping next to it (`NN_ActivityStream.mapping.md`). Then a
switch *Klartext (Mapping)* puts the plain text in for the placeholders (`[Person 1]` → the name, `[Host]` → the host,
marked, the placeholder in the tooltip) and takes it out again. Where several values stand behind one placeholder (every
address is `[E-Mail]`), all of them are shown. The title above the stream counts too: casedesk.nvim files it
anonymized with the text. The switch is off each time the view opens; older cases have no mapping and
show no switch. How a stream splits into entries and how the mapping is read come from casedesk.nvim's core
(`casedesk.web.stream`). Both files are read when the view opens and stay in the page's memory only.

The side bar on the right groups the rows of the view (after filters): **Fehler**, **Warnungen**, **Exceptions**,
**Lücken**, **Wiederholungen** and, with a catalog, **Bekannt**, each known message with its explanation, its links
(a URL opens in a new tab, `case:` names a case), its task and ticket when the catalog names them (the task by
its id: the browser has no task vault) and the rows it matches. A click jumps to the row. Drag the edge to
widen it; the page keeps the width. While a file of the case or of the knowledge is on show (and no log), the bar lists
the file's links: those of a drawn document (a link to a file beside it does what it does in the document, an address
opens in a new tab) or the `http(s)` addresses of a text, each target once. The button at its top (`»`/`«`) folds the
bar to a strip and opens it again, as *Ansicht → Seitenleiste* does; the page keeps it folded across files and visits.

Keys as in Neovim (`g?` lists them):

| Keys | What |
| --- | --- |
| `j` `k` `gg` `G` `Ctrl-d` `Ctrl-u` | move |
| `Enter` `za` / `zo` / `zc` | unfold or fold the row / unfold / fold (on a body row: its entry) |
| `zR` / `zM` | unfold every entry one level / fold everything |
| `]e` `[e` · `]w` `[w` · `]r` `[r` · `]k` `[k` · `]g` `[g` | next / previous error · warning · request · known message · gap |
| `gs` | page source: labelled → all → clickable |
| `tz` | time: as written → UTC → relative |
| `gr` | repeats folded ↔ every entry |
| `gf` `gF` `g0` | add a filter, drop the last, drop all |
| `gO` | the original lines of the row |

What is kept in the browser: in IndexedDB `casedesk-web` the handles of the folders used (with their names), of the
work repo and of the catalog file; in `localStorage` the settings of the view (time mode, repeats, page source mode, distances, side bar, the place of the work repo on this computer) and the path
of tasks-web.
Never a log, a line of it, a case file, a case's title or company, a stream, its mapping or the catalog's text: the
lists of cases and the stream live in the page's memory only.

## The SLA dashboard (`sla.html`)

The same table as `:Cases sla dashboard` in Neovim: per open case its priority, number, company, whose turn it is
(*Wir*, *Kunde*, *Entwicklung*, *vereinbart bis …*), the three clocks *Erstreaktion*, *Rückmeldung* and *Korrektur*,
and when the customer wrote last (*Kunde*) and the last reply went out (*Gesendet*); each clock with `✓` met, `●` on track, `▲` under the warning threshold, `✖` overdue or `⏸` stopped, the time left and a bar of
what is left of its budget (`PF`: the update at the pace of a product defect).

An SAP case counts first response and update in business hours and has no fix target (*Korrektur* shows `-` unless an
own value is typed). A *Low* case has no clock at all: its column *Ball* says *ohne Uhr* (a case without a priority says
*keine Priorität*). A case set to Sev 0 (`:Case escalate sev0`) shows *Sev 0* after its priority and counts with the
tighter times from the moment it was set; its numbers are the line *S0* of the SLA values.

1. Check the file against `SHA256SUMS` and open it in Chrome: `file:///C:/repos/casedesk-web/sla.html`.
2. *Fall-Ordner wählen …* and pick the folder of the cases of one area (`…/Cases/SAP_Support/Cases`). The page reads
   below its folder of open cases (`Open`, a setting) each case's `.case.json` and newest
   `Research/NN_ActivityStream.md`, and nothing else; Chrome asks once per visit for the permission.
3. The clocks move on every minute, also in a tab in the background, and when the tab comes back; *Neu lesen* (`r`)
   reads the files again.
4. The number of a case opens it in the reading copy, as Enter in Neovim: the page hands the case folder to
   `casedesk.html` over a channel of the browser (`casedesk-web.open`); when none is open, it offers *casedesk.html
   öffnen* (beside `sla.html`) and the case follows. Chrome may ask there once for the folder.

*Einstellungen* (`s`) folds open above the table: the priorities shown (`1` to `4` switch them), the waiting cases
hidden (`w`), the order (`o`: most urgent first, by priority, by company) and the name of the folder of open cases;
below them the *SLA-Profil* the cases count by (`p`: Gold, the normal support and the default, Platinum, or SAP, the
case SLA of the Escalation Playbook; as `:Cases sla profile` of casedesk.nvim, docs/SLA.md "Profile" there), the window of first
response and update (`f`: each priority its own, business hours, 24x7; as `:Cases sla window`), and the SLA numbers of
each priority of that profile, typed and shown as in Neovim (`4h 3d/2w 6w`: first response, update without/with a
product defect, fix; `1bd` is a business day, `-` no such clock), with *geändert* and *Zurücksetzen*, the warning
threshold in per cent, and *sla-dashboard.json laden …* to take the file of Neovim (the numbers of every profile, the
profile chosen there for all areas, the threshold and the view). All of it is
kept in `localStorage` as numbers and words of the view, never a case. A case that cannot be read is a row with why.

**Notifications.** The title of the tab counts the cases with a clock overdue and (the others) under the warning
threshold, `(2✖ 1▲) casedesk SLA`, so a tab in the background shows it too. *Meldungen des Browsers* in the settings (off
by default) asks for the browser's permission; with it, a clock that goes to `▲` or `✖` is notified once, with the
case's number, the clock and the time left or over, never the title or the company (a notification lands in the
notification centre of the system). The first reading of a folder gives one summary with the numbers, not a
notification per clock; changing the filters or the SLA numbers notifies nothing. The filters decide what notifies: every
priority the table shows (Neovim's hints are for P1 and P2 only), none it hides. A click on a notification brings the
tab to the front and marks the case's row. Notifications come only while the tab is open (a page from `file://` has no
service worker): keep it open in the background. Refused or not available, the page says so and the title still counts.

**Report.** The tab *Report* (`v` switches the tabs, the arrow keys move between them) is `:Cases sla report`: how
often the first response came in time, per priority and anchor (*ab Ticket-Eingang*, *ab Zuweisung*), per month the
clock started in, and the misses with how late they were, the latest first (a click on the number opens the case as
above). A report looks back, so the page reads every state's folder below the chosen one (`Open`, `Closed`, `Solved`,
…; not one that starts with `.` or `_`), the first time the tab shows and again with *Neu lesen* (`r`); Neovim's
report takes every area with an SLA at once, the page the area of the folder chosen. Of more than 2000 cases the page
counts the newest 2000 (the highest numbers, whatever their state) and says how many it left out. *Jahr* narrows it to the cases
whose `.case.json` names that `year` (`--year`), the years to choose being the ones the cases name. The quote is of the
clocks with a reply after their anchor (`last_reply_sent`); one without is counted apart (*Ohne Antwort*), not as a
miss, and written as Neovim writes it (`66.7%`, `–` with none). The SLA numbers of the settings count here too.

**SLA-Zeiten.** The tab *SLA-Zeiten* shows the SLA file of casedesk.nvim (`sla_file`, the `SLA_Times.md` of the work
repo, chosen once with *SLA-Datei wählen …*; the page keeps its handle like the folder's): every table under a `##`
heading, a field per cell. A cell changed is checked by the core as Neovim reads it (door `sla_file`,
`casedesk.sla.file.set_cell`: a time `30 min`, `1 h`, `3 BT`, `3 d`, `6 w`; a window `24x7` or `Bürozeit`; a level a
number) and its words stand at the field when it is not taken; a good one is written back at once, only that line
anew, the rest of the file byte for byte (line ends too). Before writing, the page reads the file again: when it
changed meanwhile (an editor, a pull), it shows the file as it is now and writes nothing. The rows Neovim cannot read
are listed above the tables. Neovim reads the file at its next start; the clocks of this page keep counting with
their own numbers (*Einstellungen*).

The reckoning is casedesk.nvim's (op `sla`, `casedesk.web.sla`: the same core as `:Cases sla`; op `sla_report`,
`casedesk.sla.report`, for the report), with the clock and the zone of the browser (its transitions from `Intl`, so
business hours and summer time count as in Neovim); the numbers are the shipped ones of casedesk.nvim unless changed
above, read and written by its `casedesk.sla.level_text`.

## The probe

`probe.html` checks whether pages like these work on a machine at all. It reads nothing but the folder you pick.

1. Check the file (PowerShell): `(Get-FileHash probe.html).Hash.ToLower()` must match the line of `probe.html` in
   `SHA256SUMS`.
2. Open `file:///C:/repos/casedesk-web/probe.html` in Chrome (adjust the path). No line may say `FAIL`. The module worker
   says `INFO`: from a blob it does not start on a page opened from disk, and the pages do not need it, they use the
   classic worker. A classic worker that does not start is a `FAIL`.
3. Create an **empty** test folder. Never pick a real case folder.
4. Press button 1 and pick the test folder. The page writes, reads back, renames and deletes one file in it, called
   `casedesk-web-probe.txt`, and keeps the folder in the browser's storage (IndexedDB `casedesk-web`, the database the
   real page will use).
5. Reload the page, then close and reopen Chrome, and each time press button 2. After the restart, the line "Marker of
   the previous visit" shows whether Chrome kept the page's storage (a time in both places) or wiped it (`none`).
6. Press "Copy result" and keep the text.
7. Open `chrome://policy`, filter for `FileSystem`, `File` and `URL`, and add what is set to the text.

## The engine check

`engine-check.html` starts the Lua core of casedesk.nvim in a worker and builds the reading copy of a small invented
BrowserStack device log that is part of the file (it reads no folder of this machine). Check it like the probe, open
it, wait until every line is there (the table of entries below shows the reading copy), press "Copy result" and keep
the text.

The Lua sources come from casedesk.nvim and lib.nvim at the commits of `engine.lock`; the head of each page names them.

## How it works

- The page runs the Lua core of casedesk.nvim (its pure reading-copy modules, `casedesk.web.api` and three pure modules
  of lib.nvim's reading copy: time column and gaps, filter stack, tree nodes) in wasmoon, in a worker. The door is
  `src/casedesk_web.lua`: `open` parses the logs (and the catalog), `view` gives the rows for the settings of the page
  and the groups of the side bar, `children` unfolds a row, `original` gives the original lines of an entry (its own only, where a
  compose log mixes services) or of a range, `logfiles` names the log
  extensions and the words of the levels, `case_layout` says where cases lie below the work repo and `cases` turns the
  folders, sidecars and file times the page found into the lists of the start page (`casedesk.web.cases`),
  `stream_files` names the Activity Streams of `Research/` and their mappings and `stream_view` gives a stream's tiles,
  its title and its AI summary, all cut at the placeholders of its mapping (`casedesk.web.stream`), `refs` gives the
  links of the texts of cases with kind, place and line, grouped by target, a docs page in several versions one group
  (`casedesk.web.refs`, the list of `:Case refs` and `:Cases refs`), `report` checks a time report or year file with
  the core's check, handed over by the page the first time (`casedesk.web.report_check`), `doc_view` reads a Word, Excel, PowerPoint or Markdown
  file into the document model or tables (`casedesk.office`, `casedesk.markdown`), `file_rule` names what the page
  writes (a safe and free name, the marked copy, the path in the trash and back, a new file's name and its JSON check:
  `casedesk.web.files`), `export` gives the reading copy as the Markdown file of `:Case log export` (name, heading and text:
  `lib.lua.logview.export`), `catalog_entry` appends a new entry to the catalog's text and reads it back
  (`casedesk.logview.core.catalog`) and `ink` reads, draws, erases and writes a whiteboard (`casedesk.web.ink`), `tasklink` builds what goes to tasks-web
  (a case task, the line naming a file, a checklist entry) and checks its texts (`casedesk.task_rules`, `casedesk.web.tasklink`). The files go to the VM as they are, byte for byte, beside the request (not
  inside its JSON), and the core reads them as casedesk.nvim reads a log (`core.encoding.to_utf8`): UTF-8, UTF-16 (by
  BOM or zero bytes), else Windows-1252; a file of NUL bytes (UTF-32, binary) is refused.
- The JavaScript (`src/app/`) only shows what the door answers: no parser, no decoding, no filter and no list of
  extensions of its own; everything of that comes from the pure core at the pinned commit.

## Security

- Every page carries a policy that forbids every request (`default-src 'none'`, `connect-src 'none'`), and the build
  refuses a page whose markup loads anything. The browser tests open each page and fail on any request, any violation
  of the policy and any write to an IndexedDB other than `casedesk-web`.
- The only exception is the probe's own test of that policy: it asks for `https://example.invalid/` and shows that
  the browser refused it.
- No page starts a program, installs anything or changes a setting of the machine. Nothing here is a script to run.
- Tasks go to tasks-web over a channel of the browser, never over the network; tasks-web writes them only after a yes
  there. The page itself writes nothing into a vault.
- The reading copy writes into a case folder only on a click, only with the right Chrome asked for, and only new files:
  it never overwrites a file of the case (a board saves into its own file), and *Entfernen* moves to `_Papierkorb/`.
  Outside the case it writes one file: the catalog chosen, on *Als bekannt markieren …* (appending) or *Eintrag ändern
  …* (that entry's block only), and only while it is the file the log was opened with.
- Every local HTML file in Chrome shares the origin `file://`, and with it the browser's storage: open no other local
  page you do not trust in the same Chrome profile.
- Case data never go into the browser's storage. Only the handles of the folders used and of the catalog file, and
  settings of the view, are kept there; the browser tests check every write for the text of the logs and the catalog.
- A link of the catalog to a web page opens in a new tab when you click it; the page itself loads nothing.
- A zip is read in parts (its end, its directory, the one file asked for) and unpacked in memory; a name that would lead
  out of a folder is never unpacked, and a file that unpacks to more than it declares is stopped.
- The worklog of casedesk.nvim is read only when the numbers are counted, and kept in the page's memory only; the
  browser keeps the handle of its folder, and the band and the way of counting as settings of the view.
- The browser's history (address and title of each step, kept on disk) names the view only. What a step needs to show
  its view again (the folder's id in the list of folders used, the case number, the paths of the logs and of the file)
  stays in the state of the tab's history entry (`history.state`): Chrome keeps it with the tab's session (also to
  reopen a closed tab), not in the history.

Update with `git pull`, then check the sums again.

## Building and testing

Needs Node 22 or later, pnpm, git, and the checkouts of casedesk.nvim and lib.nvim (found through `CASEDESK_NVIM_DIR`
and `LIB_NVIM_DIR`, else `REPOS_DIR/casedesk.nvim` and `REPOS_DIR/lib.nvim`; the sources are read from the git
objects of the pinned commits, not from the working tree).

```
pnpm install
pnpm build                          # casedesk.html, sla.html, probe.html, engine-check.html, SHA256SUMS
node build/pack.mjs --check         # the files in the repository are the build of the sources
node build/check-size.mjs           # each page inside its size budget (--measure prints the sizes)
node build/check-control-chars.mjs  # no control or invisible character in a tracked text file
pnpm test                           # Node: the door in wasmoon, the same answers as in Neovim, the pages
CASEDESK_WEB_COMPARE=1 pnpm test    # the same, a missing nvim is an error instead of a skipped test
pnpm e2e                            # Playwright with the system's Chrome: every page from disk
node build/bundle.mjs --report      # the bundled modules and the vim.* names they use
testing sheets run --all            # the test sheets of testing.nvim: the four pages from disk in Chrome, and the
                                    # preview of a picked invented case (TESTS/sheets/fixtures/200001-office-case)
```

The test sheets (`TESTS/sheets/*.sheet.lua`, `.testing.lua`) are the hand runs of this README as data: each page from
disk, its visible result, no request and no violation of its policy, with screenshots in `TESTS/sheets/out/` for a person
to judge. What only a person can do (Chrome's folder dialog, a restart of Chrome, the clipboard, the sums) is listed in
each sheet under `manual`.

The CI (`.github/workflows/ci.yml`) runs these on every push to `main`, on the self-hosted Windows runner of the author
(the run waits for its approval there): the control character check first, casedesk.nvim and lib.nvim cloned with the machine's git login and checked at the
commits of `engine.lock`, `--check` before the build, the build must leave the tree unchanged, then the tests in Node
and in Chrome, and an advisory `modern-web-guidance legacy-scan src`. The comparison with Neovim always runs there:
the Neovim of `build/nvim.lock` (the official Windows build, checked by its SHA256 and its version) with
`CASEDESK_WEB_COMPARE=1`. After the browser tests the test sheets run with testing.nvim at the commit of
`build/testing.lock`, strict (a skipped sheet is red); a failure keeps their screenshots with the traces.

The bundle is made by casedesk.nvim's own `scripts/web/bundle.mjs`, read from the pinned commit (`git show`), plus the
three view modules and the door. The `vim` the core sees in the browser is the core's own shim, see
[docs/SHIM.md](docs/SHIM.md). The browser tests use the invented logs of casedesk.nvim's tests (at the pinned commit)
in an invented case folder, and an invented catalog (`e2e/fixtures/log-patterns.conf`).

The script of `casedesk.html` goes into the page without its comment lines and indentation (`slim` in
`build/pack.mjs`). Strings, templates and regular expressions stay untouched, and the build refuses a result whose
tokens or line ends differ from the sources, or that does not compile. To read the code, read `src/`.

## License

MIT, see [LICENSE](LICENSE). The reading copy and the engine check bundle third-party code (Lua 5.4 via wasmoon) under
its own license, listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
