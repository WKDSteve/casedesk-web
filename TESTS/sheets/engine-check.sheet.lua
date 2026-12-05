-- TESTS/sheets/engine-check.sheet.lua -- the hand run of engine-check.html (README, "The engine check"): the page from
-- disk starts the Lua core in its worker and builds the reading copy of the invented BrowserStack log it carries, with
-- no request and no violation of its policy. "Copy result" (the clipboard) stays for a person.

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
  id = "engine-check-from-disk",
  title = "engine-check.html from disk: the Lua core builds the reading copy of the test log, without a request",
  task = "casedesk-web/testblatt-fuer-die-seiten",
  engine = "browser",
  sizes = { { cols = 1100, rows = 900 } },
  steps = {
    { open = "engine-check.html" },
    {
      wait = "/^(done|fail)$/.test(document.body.dataset.state || '')",
      timeout = 30000,
      note = "the check has ended",
    },
    { expect = "document.body.dataset.state === 'done'", note = "it ended well" },
    {
      expect = [[['env', 'unpack', 'start', 'hello', 'copy-doc']
        .every((id) => document.querySelector('#row-' + id + ' td.state').classList.contains('ok'))]],
      note = "every line is ok: environment, unpacking, start of the worker, Lua, the reading copy",
    },
    {
      expect = "document.querySelector('#row-hello').textContent.includes('Lua 5.4')",
      note = "the VM is Lua 5.4",
    },
    {
      expect = "document.querySelectorAll('#entries tr').length === 11",
      note = "the reading copy has the 11 entries of the test log",
    },
    {
      expect = "performance.getEntriesByType('resource').length === 0",
      note = "no resource was loaded",
    },
    {
      expect = "(" .. VIOLATIONS .. ").then((v) => v.length === 0)",
      note = "no violation of the page's policy",
    },
    { shot = "done" },
  },
  judge = {
    "the table of entries reads like the reading copy in Neovim: time, kind, summary per row",
    "the head names the commits of casedesk.nvim and lib.nvim of engine.lock",
  },
  manual = {
    "SHA256SUMS: (Get-FileHash engine-check.html).Hash.ToLower() matches the line of engine-check.html",
    'Copy result puts the text on the clipboard; it starts with "casedesk-web engine check"',
  },
}
