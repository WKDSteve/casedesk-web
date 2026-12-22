-- TESTS/sheets/probe.sheet.lua -- the hand run of probe.html (README, "The probe") as far as a browser can do it
-- alone: the page from disk, its startup checks, no request and no violation of its policy but the one it makes on
-- purpose (its test of the CSP fetches https://example.invalid/ and must be refused). The folder picker, the reload and
-- the restart of Chrome need a person (`manual`); e2e/probe.spec.ts covers the picker with an in-memory folder.

-- The violations of the page's policy since it loaded: a ReportingObserver with `buffered` also gets the reports from
-- before it was made (a sheet has no script that runs before the page).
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
  id = "probe-from-disk",
  title = "probe.html from disk: the startup checks pass, no request, the policy refuses the probe's own fetch",
  task = "casedesk-web/testblatt-fuer-die-seiten",
  engine = "browser",
  sizes = { { cols = 1100, rows = 900 } },
  steps = {
    { open = "probe.html" },
    {
      wait = "!!document.querySelector('#row-time')",
      timeout = 20000,
      note = "the startup checks are done",
    },
    {
      expect = [[['env', 'fsa', 'wasm', 'worker-classic', 'filler', 'idb', 'csp']
        .every((id) => document.querySelector('#row-' + id + ' td.state').classList.contains('ok'))]],
      note = "every startup check is ok: environment, folder access, WebAssembly, worker, IndexedDB, CSP",
    },
    {
      expect = "document.querySelectorAll('#rows td.state.fail').length === 0",
      note = "no line says FAIL: the module worker, which cannot start from disk, says INFO",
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
      expect = "(" .. VIOLATIONS .. [[).then((v) => v.length > 0
        && v.every((x) => x.endsWith(' https://example.invalid/')))]],
      note = "the one violation is the probe's own test of the CSP (and the watch sees it)",
    },
    { shot = "start" },
  },
  judge = {
    "every row of the startup checks reads as ok, none is cut off",
    "the buttons 1 and 2 and Copy result are visible and named as in the README",
  },
  manual = {
    "SHA256SUMS: (Get-FileHash probe.html).Hash.ToLower() matches the line of probe.html",
    "button 1 with the real folder dialog of Chrome, an empty test folder: write, read back, move, delete are ok",
    "reload, then close and reopen Chrome, button 2 each time: the marker of the previous visit survives (a time)",
    "Copy result puts the text on the clipboard; chrome://policy filtered for FileSystem, File and URL",
  },
}
