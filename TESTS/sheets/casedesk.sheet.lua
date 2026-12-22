-- TESTS/sheets/casedesk.sheet.lua -- the start of casedesk.html from disk (README, "The reading copy", step 1): the
-- start page with its button for the case folder, no request and no violation of its policy, in the light and the dark
-- scheme. Picking a real case folder (Chrome's dialog), the permission after a restart and the shortcut line stay for a
-- person; e2e/app.spec.ts drives the folder views with an in-memory folder.

-- The violations of the page's policy since it loaded (see probe.sheet.lua).
local VIOLATIONS = [[new Promise((done) => {
  const seen = [];
  const o = new ReportingObserver((rs) => seen.push(...rs), { types: ['csp-violation'], buffered: true });
  o.observe();
  setTimeout(() => {
    seen.push(...o.takeRecords());
    o.disconnect();
    done(seen.map((r) => r.body.effectiveDirective + ' ' + r.body.blockedURL));
  }, 300);
})]]

return {
  id = "casedesk-from-disk",
  title = "casedesk.html from disk: the start page asks for the case folder, without a request",
  task = "casedesk-web/testblatt-fuer-die-seiten",
  engine = "browser",
  sizes = { { cols = 1300, rows = 900 } },
  steps = {
    { open = "casedesk.html" },
    {
      wait = "!!document.querySelector('#pick')",
      timeout = 20000,
      note = "the start page shows its button for the case folder",
    },
    {
      expect = "document.querySelector('#pick').textContent.includes('Fallordner wählen')",
      note = "the button is named as in the README",
    },
    {
      expect = [[document.querySelector('meta[http-equiv="Content-Security-Policy"]').content
        .includes("default-src 'none'")]],
      note = "the page forbids every request by its policy",
    },
    {
      expect = "performance.getEntriesByType('resource').length === 0",
      note = "no resource was loaded",
    },
    {
      expect = "(" .. VIOLATIONS .. ").then((v) => v.length === 0)",
      note = "no violation of the page's policy",
    },
    { scheme = "light" },
    { shot = "start-light" },
    { scheme = "dark" },
    { shot = "start-dark" },
  },
  judge = {
    "the start page reads well in both schemes: menu bar, the text about what the page reads, the button",
    "nothing of a case shows before a folder is picked",
  },
  manual = {
    "SHA256SUMS: (Get-FileHash casedesk.html).Hash.ToLower() matches the line of casedesk.html",
    "Fallordner wählen with Chrome's real dialog on a case folder: the logs of assets/ are listed, one opens",
    "after a restart of Chrome the start page offers Zugriff erlauben und weiter, and the view follows",
    "Einstellungen, Startzeile für Chrome: the line opens the page as its own window",
    -- e2e/catalog-entry.spec.ts covers the change on an invented catalog; the real file is only on the work machine
    "Katalog: Eintrag ändern … on a known message with a copy of the real log-patterns.conf: git diff shows only that "
      .. "block changed, :Case log view in Neovim reads the file without a problem",
    -- e2e/write.spec.ts covers the eraser by mouse; the eraser end of a pen (buttons 32) cannot be sent by CDP
    "Markieren and Whiteboard with a real pen: its eraser end takes a mark, Ctrl+Z brings it back",
    -- e2e/app.spec.ts covers the search on invented cases; the counts of Neovim are only known on the work repo
    "Suchen … on the real work repo: a company finds as many cases as :Cases find company=<it>, Nur offene, die zu "
      .. "lange liegen as many as :Cases stale, a word of the full text the same hits as :Cases grep; Abbrechen stops",
    -- e2e/app.spec.ts covers the knowledge on an invented work repo; the real folders and the clipboard of Windows
    -- are only there
    "Wissen … on the real work repo: the four tabs list Workflow, Terminologie, MyDomains and Notes, Notes shows no "
      .. "Credentials; Text kopieren als Normal on a wording with <<customer>> and a case open pastes the contact into "
      .. "Outlook as plain text, the same as :Case clipboard <wording>",
    -- e2e/knowledge-search.spec.ts covers it on 720 invented files in memory; a real disk is slower
    "Wissen … on MyDomains of the real work repo: typing a name and a full text does not stutter, and the second full "
      .. "text comes faster than the first",
    -- e2e/copy-format.spec.ts reads the clipboard of Chrome; what a real ticket field makes of it is only seen there
    "Text kopieren als Rich Text on a Summary.md with links pastes into a ServiceNow field and an Outlook mail with "
      .. "the links as links; als Links ausgeschrieben pastes into a plain text field as text (url)",
    -- e2e/app.spec.ts covers the overview on an invented case; the real sidecars, support infos and file times are
    -- only in the work repo
    "Überblick on three real cases (one with a ToscaSupportInfo): the card and the versions read as :Case info and "
      .. ":Case versions, the SLA line as the case's row in sla.html, the sessions as :Case timeline; SNOW öffnen and "
      .. "Resolve öffnen open the ticket in a new tab",
    -- e2e/app.spec.ts covers the fingerprints on invented cases; which real cases share an error is only known there
    "Log in anderen Fällen … on a real log with an exception: the cases and fingerprints are those :Case fingerprint "
      .. "lists for that case, a place opens its file with the fingerprint marked",
    -- e2e/app.spec.ts covers the similar cases on invented cases; the real ranking is only known on the work repo
    "Ähnliche Fälle und Lösungen … on three real cases: the cases, their order and the shared terms are those "
      .. ":Case similar shows, a search finds the same solutions as :Cases solutions <query>",
    -- e2e/app.spec.ts covers the log diff on the invented logs; two real runs of one customer are only in the cases
    "Zwei angekreuzte vergleichen … on two real runs of a case, and m m gd on two page sources of a real log: the "
      .. "places and the numbers are those :Case log diff writes without diff.nvim, a line opens its entry",
  },
}
