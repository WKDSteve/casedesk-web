-- TESTS/sheets/sla.sheet.lua -- the start of sla.html from disk (README, "The SLA dashboard"): the page asks for the
-- folder of the cases of an area, the Lua core starts, no request and no violation of its policy, in the light and the
-- dark scheme. Picking a real folder (Chrome's dialog), the table over real cases and the permission after a restart
-- stay for a person; e2e/sla.spec.ts drives the table with an in-memory folder of invented cases.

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
  id = "sla-from-disk",
  title = "sla.html from disk: the start asks for the cases folder, the core starts, without a request",
  task = "casedesk-web/page-sla-html-read-the-case-tree-table-folding-settings-size",
  engine = "browser",
  sizes = { { cols = 1300, rows = 900 } },
  steps = {
    { open = "sla.html" },
    {
      wait = "document.body.dataset.state === 'ready'",
      timeout = 30000,
      note = "the Lua core has started",
    },
    {
      expect = "document.querySelector('#sla-pick').textContent.includes('Fall-Ordner wählen')",
      note = "the button for the folder of the cases",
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
    "the start reads well in both schemes: the heading, the status, the text about what the page reads, the button",
  },
  manual = {
    "SHA256SUMS: (Get-FileHash sla.html).Hash.ToLower() matches the line of sla.html",
    "Fall-Ordner wählen with Chrome's real dialog on Cases/SAP_Support/Cases: the open cases are listed",
    "the table matches :Cases sla dashboard in Neovim for the same cases at the same time",
    "after a restart of Chrome the page offers Zugriff erlauben, and the table follows",
    "Meldungen des Browsers on: Chrome asks for the permission; allowed, the switch stays on",
    "with the tab in the background, a clock that goes to ▲ or ✖ shows a Windows notification"
      .. " (number, clock, time; no company)",
    "a click on that notification brings the tab back and marks the case's row",
    "the title of the tab counts the cases, (n✖ m▲), also with notifications off",
    "Report (v): the counts per priority and anchor match :Cases sla report in Neovim for the same area and year"
      .. " (Neovim counts every area with an SLA; compare with one area's cases only)",
    "Report: Jahr narrows the counts to the cases of that year; a miss's number opens the case in casedesk.html",
  },
}
