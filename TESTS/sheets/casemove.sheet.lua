-- TESTS/sheets/casemove.sheet.lua -- moving a case in casedesk.html from disk (switch "Fälle verschieben"): closed,
-- into the trash of its area and back, against a real folder (pick_dir: a throwaway copy of
-- TESTS/sheets/fixtures/casemove-repo, all invented). After each step the files are walked through the same handle
-- the page uses: whole at one place, nothing left at the other, no mark of a move. What a stand-in handle cannot
-- show (Chrome refusing a file name, a file held open, OneDrive, a large log) stays for a person.

-- every file of the picked folder, as sorted paths
local FILES = [[(async () => {
  const out = [];
  const walk = async (dir, at) => {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'directory') await walk(h, at + name + '/');
      else out.push(at + name);
    }
  };
  await walk(await window.showDirectoryPicker(), '');
  return out.sort();
})()]]

-- the three files of the moved case are below `place`, and no file of it or of a move is anywhere else
local function case_is_at(place)
  return ([[(%s).then((all) => {
    const mine = all.filter((p) => /(^|\/)200002\//.test(p) || p.includes('.casedesk-'));
    const want = ['.case.json', 'Notes.md', 'assets/trace.log'].map((f) => 'Cases/CS/%s/' + f).sort();
    return JSON.stringify(mine) === JSON.stringify(want);
  })]]):format(FILES, place)
end

local FILE_MENU = "#menubutton-file"

return {
  id = "casedesk-case-move",
  title = "casedesk.html from disk: a case is closed, put into the trash of its area and taken back, whole each time",
  task = "casedesk-web/abnahme-runde-casedesk-web-in-der-echten-app-im-browser-und",
  engine = "browser",
  pick_dir = "TESTS/sheets/fixtures/casemove-repo",
  sizes = { { cols = 1300, rows = 900 } },
  steps = {
    { open = "casedesk.html" },
    { wait = "document.body.dataset.state === 'ready'", timeout = 30000, note = "the Lua core started" },
    { click = "#pick-work", note = "the work repo: the copy of the invented one" },
    { wait = "!!document.querySelector('#recent-cases .link')", timeout = 20000, note = "its cases are read" },
    { click = "#menubutton-settings" },
    { click = { role = "menuitemcheckbox", name = "Fälle verschieben (Erprobung)" }, note = "switched on" },

    { click = { role = "button", name = "200002" }, note = "open the case" },
    { wait = "(document.querySelector('#where')?.textContent || '').includes('200002')", timeout = 10000 },
    { click = FILE_MENU },
    { click = { role = "menuitem", name = "Fall verschieben …" } },
    { wait = "!!document.querySelector('#move-case')" },
    { shot = "move-dialog" },
    { click = { role = "radio", name = "Solved" } },
    { click = "#move-go" },
    { wait = "!!document.querySelector('#outcome-later')", timeout = 15000, note = "asks for solution or outcome" },
    { click = "#outcome-later" },
    { wait = "document.querySelector('#status').textContent.includes('Cases/CS/Solved/200002/')", timeout = 15000 },
    { expect = case_is_at("Solved/200002"), note = "closed: whole under Solved, nothing under Open, no mark" },

    { click = FILE_MENU },
    { click = { role = "menuitem", name = "Fall verschieben …" } },
    { click = "#move-case input[value*='apierkorb'], #move-case label:last-of-type input", note = "the trash" },
    { click = "#move-go" },
    { wait = "!document.querySelector('#dialog').open", timeout = 15000 },
    { expect = case_is_at("_Papierkorb/Solved/200002"), note = "in the trash of its area, whole, nothing left" },

    { click = FILE_MENU },
    { click = { role = "menuitem", name = "Papierkorb und Umzüge …" } },
    { wait = "!!document.querySelector('#moves-restore-0')" },
    { shot = "trash" },
    { click = "#moves-restore-0" },
    { wait = "!document.querySelector('#moves-trashed')", timeout = 15000 },
    { expect = case_is_at("Solved/200002"), note = "taken back: whole where it was, the trash empty of it" },

    { expect = "performance.getEntriesByType('resource').length === 0", note = "no resource was loaded" },
  },
  judge = {
    "the dialogs say clearly where the case goes and what happens to it",
  },
  manual = {
    "on the real drive of the work repo (OneDrive among them) a case with a large log is closed and reopened whole",
    "a file of the case held open by another program: the page names what it could not remove",
    "a shortcut file (.url, .lnk) in the case: the page names it and the case stays whole where it was",
    "the modification times after a move do not get in the way of daily work",
  },
}
