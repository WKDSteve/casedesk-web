-- The rules of moving a case folder to another state folder, for a page that cannot rename a folder: asked by
-- src/app/casemove.js, which does the writing. The rules themselves are the core's (`casedesk.web.lifecycle` of
-- casedesk.nvim, at the commit of engine.lock); no page but casedesk.html needs them, so the bundle leaves them out and
-- the part of the view `casemove` hands their source in. Loaded once by the door `plugin` (src/casedesk_web.lua), which
-- calls the function this file returns.
local rules

local function bad(message)
  error({ code = "bad_request", message = message })
end

--- `p.rules` names the blob with the source of the rules; `p.op` what is asked:
---
--- - `plan` (`area`, `state`, `short`, `to`): the folders `from` and `to`, `label`;
--- - `kind` (`names`, `out`): `is`;
--- - `next` (`old`, `new`): `step`, `where`, `why`;
--- - `mark` (`role`, `from`, `to`, `at`): `text`;
--- - `read` (`text` of a mark): `mark` (`role`, `from`, `to`), null for a text that is none.
---
--- Every answer names the two marks (`mark_in`, `mark_out`).
return function(p, blobs)
  if not rules then
    local chunk, err = load(blobs[p.rules], "@casedesk.web.lifecycle", "t")
    if not chunk then
      bad("rules: " .. tostring(err))
    end
    package.preload["casedesk.web.lifecycle"] = chunk
    rules = require("casedesk.web.lifecycle")
  end
  local out =
    { kind = "casedesk-web.case_move", mark_in = rules.MOVE_IN, mark_out = rules.MOVE_OUT }
  if p.op == "plan" then
    local plan, why = rules.plan(p.area, p.state, p.short, p.to)
    if not plan then
      bad(why)
    end
    out.from, out.to, out.label = plan.from, plan.to, plan.label
  elseif p.op == "kind" then
    out.is = rules.kind(p.names, p.out)
  elseif p.op == "next" then
    local n = rules.next(p.old, p.new)
    out.step, out.where, out.why = n.step, n.where or vim.NIL, n.why
  elseif p.op == "mark" then
    local text, why = rules.mark(p.role, p.from, p.to, p.at)
    if not text then
      bad(why)
    end
    out.text = text
  elseif p.op == "read" then
    out.mark = rules.read(p.text) or vim.NIL
  else
    bad("params.op must be plan, kind, next, mark or read")
  end
  return out
end
