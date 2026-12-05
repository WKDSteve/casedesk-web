-- .testing.lua -- what the test sheets of this repository run against (testing.nvim, docs/SHEETS.md there). The sheets
-- in TESTS/sheets open the built pages from disk (file://) in the system's Chrome; build them first (`pnpm build`).
-- casedesk-web has no Lua spec: run them with `testing sheets run --all` from the root of the repository.

return {
  sheets = {
    -- playwright-core is an exact devDependency (package.json), so the runner finds it in ./node_modules; the pages
    -- are used in Chrome, so the sheets run there and are a reported skip without it
    browser = { playwright_dir = ".", channel = "chrome" },
  },
}
