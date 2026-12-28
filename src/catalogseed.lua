-- "Katalog → Vorschläge aus den Fällen" of casedesk.html (`:Case log catalog seed`): the fingerprints that several cases
-- carry and the catalog does not name yet. The cut-off for what is too common is `casedesk.web.fingerprints.index`, the
-- choice and the block `casedesk.logview.core.catalog.seed`, both of the core; this file only joins them. Asked by
-- src/app/fingerprints.js as the door `plugin` (src/casedesk_web.lua), which loads it from the blob the page carries.

--- The most proposals at once (`casedesk.ui.log_catalog.SEED_MAX`).
local MAX = 40

local function bad(message)
  error({ code = "bad_request", message = message })
end

return function(p, blobs)
  local text = blobs[p.catalog]
  if type(text) ~= "string" then
    bad("params.catalog must name a blob")
  end
  if type(p.cases) ~= "table" then
    bad("params.cases (a list) is needed")
  end
  local catalog = require("casedesk.logview.core.catalog")
  local index = require("casedesk.web.fingerprints").index(p.cases)
  local seen = {}
  for fp, ids in pairs(index.by_fingerprint) do
    -- a case is named with its area, as the command names it (`casedesk.ui.common.case_label` with the two areas of
    -- the work repo the page reads)
    local nrs = {}
    for i, id in ipairs(ids) do
      nrs[i] = id
    end
    seen[fp] = nrs
  end
  local items = catalog.parse(text, "log-patterns.conf")
  local out = {}
  for _, b in ipairs(catalog.seed(seen, items, { min_cases = 2, max = MAX })) do
    out[#out + 1] = { literal = b.literal, links = b.links, cases = #b.links }
  end
  return { kind = "casedesk-web.catalog_seed", items = out }
end
