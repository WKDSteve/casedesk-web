-- TESTS/sheets/casedesk-office.sheet.lua -- the preview of a case's Office files and Markdown in casedesk.html from
-- disk, with a picked case folder (pick_dir: a throwaway copy of TESTS/sheets/fixtures/200001-office-case, made by
-- make-office-case.mjs from the helpers of e2e/app.spec.ts). The functions of the hand run "Vorschau, Schreiben in den
-- Fall und Klartext-Schalter" as far as invented files go: Word, Excel and PowerPoint drawn from their text, a
-- Markdown note drawn with its picture and as its source. What stays for a person: how it reads (judge) and the real
-- files of the work repo, the 24 MB workbook among them (manual).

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

-- the picture of the preview is decoded (a blob: URL of the page, never a request)
local PICTURE = [[(() => {
  const i = document.querySelector('#doc-body img.doc-image');
  return !!i && i.src.startsWith('blob:') && i.complete && i.naturalWidth === 1;
})()]]

local function text(selector)
  return ("[...document.querySelectorAll(%q)].map((e) => e.textContent.trim())"):format(selector)
end

return {
  id = "casedesk-office-preview",
  title = "casedesk.html from disk: a picked case's Word, Excel, PowerPoint and Markdown drawn in the preview",
  task = "casedesk-web/abnahme-runde-casedesk-web-in-der-echten-app-im-browser-und",
  engine = "browser",
  pick_dir = "TESTS/sheets/fixtures/200001-office-case",
  sizes = { { cols = 1300, rows = 900 } },
  steps = {
    { open = "casedesk.html" },
    {
      wait = "document.body.dataset.state === 'ready'",
      timeout = 30000,
      note = "the start page is there and its Lua core started",
    },
    { click = "#pick", note = "Fallordner wählen …: the copy of the invented case" },
    {
      wait = "(document.querySelector('#where')?.textContent || '').trim() !== ''",
      note = "the case is open (the menu Fall is built when it opens)",
    },
    { click = "#menubutton-case" },
    { click = { role = "menuitem", name = "Assets …" } },

    { click = { role = "button", name = "Bericht.docx" } },
    {
      wait = "document.querySelector('#doc-body h3')?.textContent === 'Invented title'",
      timeout = 10000,
      note = "Word: the heading drawn from the document",
    },
    {
      expect = text("#doc-body table td") .. ".join('|') === 'cell one|cell two'",
      note = "Word: the table with its cells",
    },
    { wait = PICTURE, note = "Word: the picture of the document at its place" },
    { shot = "word" },

    { click = { role = "button", name = "Tabelle.xlsx" } },
    {
      wait = text("#asset-preview [role=tab]") .. ".join('|') === 'Invented|Second'",
      timeout = 10000,
      note = "Excel: a tab per sheet",
    },
    {
      expect = text("table.sheet thead th") .. ".join('|') === '|A|B'",
      note = "Excel: the column letters",
    },
    { shot = "excel" },
    { click = { role = "tab", name = "Second" } },
    {
      wait = "document.querySelector('table.sheet tbody')?.textContent.includes('on the second sheet')",
      note = "Excel: the second sheet",
    },

    { click = { role = "button", name = "Folien.pptx" } },
    {
      wait = text("#doc-body .doc-section h3") .. ".join('|') === 'Folie 1: Invented slide'",
      timeout = 10000,
      note = "PowerPoint: one section per slide",
    },
    { shot = "powerpoint" },

    { click = { role = "button", name = "notes.md" } },
    {
      wait = "document.querySelector('#doc-body h3')?.textContent === 'Invented notes'",
      timeout = 10000,
      note = "Markdown: drawn",
    },
    { wait = PICTURE, note = "Markdown: its picture from the case folder" },
    { shot = "markdown" },
    { click = "#md-rendered", note = "the switch Gerendert off: the source" },
    {
      wait = "document.querySelector('#asset-preview pre.asset-text')?.textContent.startsWith('# Invented notes')",
      note = "Markdown: the source as it is in the file",
    },
    { shot = "markdown-source" },
    { click = "#md-rendered", note = "drawn again" },
    { wait = "document.querySelector('#doc-body h3')?.textContent === 'Invented notes'" },

    {
      expect = "performance.getEntriesByType('resource').length === 0",
      note = "no resource was loaded",
    },
    {
      expect = "(" .. VIOLATIONS .. ").then((v) => v.length === 0)",
      note = "no violation of the page's policy",
    },
    { scheme = "dark" },
    { shot = "markdown-dark" },
    { scheme = "light" },
  },
  judge = {
    "Word, Excel and PowerPoint read well in the preview: headings, tables and the picture at their place",
    "the Markdown note reads well drawn and as its source, in the light and the dark scheme",
  },
  manual = {
    "a real docx, xlsx and pptx of a case in the work repo open readable, tables and pictures at their place",
    "the large real workbook (about 24 MB) shows its start and does not hang the page",
  },
}
