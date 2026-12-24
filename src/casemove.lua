-- SPIKE: the rules of moving a case folder to another state folder, for a page that cannot rename a folder
-- (src/app/casemove.js does the writing, test/casemove.test.mjs checks both). They belong into the core of
-- casedesk.nvim (a module `casedesk.web.lifecycle` beside `casedesk.web.files`); until the pin carries it they live
-- here, loaded by the door `plugin` only where a case is moved, so that no other page carries them.

local function bad(message)
  error({ code = "bad_request", message = message })
end

--- The two files a case folder carries while it moves to another state folder (door `case_move`): the copy has
--- `MOVE_IN` from before its first file, the original gets `MOVE_OUT` once the copy is whole and checked.
local MOVE_IN = ".casedesk-incoming.json"
local MOVE_OUT = ".casedesk-outgoing.json"

--- Where a case goes, what a folder is and what the next step of a move is (the answers of this file, by `op`).
---
--- A browser cannot rename a folder, so a move is a copy, and the case must be whole in exactly one place at every
--- moment. Which folder is the case:
---
--- - a folder with `MOVE_IN` is never the case (a copy that is not whole, not checked or not decided);
--- - a folder with a readable `MOVE_OUT` is the case as long as its copy still has `MOVE_IN` (or is not there);
--- - any other folder with something in it is the case. A folder with nothing in it is none.
---
--- So the move is decided by one step that cannot stop half way: `MOVE_IN` is removed from the copy. Before it the
--- copy is thrown away, after it the original is. `MOVE_OUT` is written before that step and means nothing while it
--- is being written (a file that is empty or no JSON): the original is then still an ordinary case.
---
--- - `op = "plan"`, `area`, `state`, `short`, `to`: a state of the area, `"open"` (its open state), `"trash"`, or
---   `"restore"` for a case in the trash (`state` is then the state it had). Answers the folders `from` and `to`
---   (path parts below the work repo, without the case), the names `mark_in` and `mark_out`, and `label`.
--- - `op = "kind"`, `names` (what is in the folder; nil: it is not there), `out` (the text of its `MOVE_OUT`):
---   `missing`, `case`, `incoming`, `outgoing`, `deciding` (a case with a `MOVE_OUT` that says nothing) or `unknown`.
--- - `op = "next"`, `old`, `new` (two kinds): `step` is `copy`, `drop_new`, `finish`, `unmark`, `done` or `stop`
---   (with `why`), `where` the folder that is the case now (`from`, `to`, or null when nobody can say).
--- - `op = "mark"`, `role`, `from`, `to`, `at`: the text of a mark.
---@param p table
---@return table
local function case_move(p)
  if type(p) ~= "table" or type(p.op) ~= "string" then
    bad("params.op is needed")
  end
  local cases = require("casedesk.web.cases")
  local trash = require("casedesk.web.files").TRASH
  local out = { kind = "casedesk-web.case_move", mark_in = MOVE_IN, mark_out = MOVE_OUT }
  -- the shim of the page has neither vim.tbl_contains nor vim.list_extend
  local function has(list, v)
    for _, x in ipairs(list) do
      if x == v then
        return true
      end
    end
    return false
  end
  if p.op == "plan" then
    local area
    for _, a in ipairs(cases.areas()) do
      if a.name == p.area then
        area = a
      end
    end
    if not area then
      bad("no area " .. tostring(p.area))
    end
    if not cases.is_case(p.short) then
      bad("no case number: " .. tostring(p.short))
    end
    if not has(area.states, p.state) then
      bad(("area %s has no state %s"):format(area.name, tostring(p.state)))
    end
    local function below(...)
      local path = {}
      for _, part in ipairs(area.dir) do
        path[#path + 1] = part
      end
      for _, part in ipairs({ ... }) do
        path[#path + 1] = part
      end
      return path
    end
    if p.to == "restore" then
      out.from, out.to, out.label = below(trash, p.state), below(p.state), p.state
    elseif p.to == "trash" then
      out.from, out.to, out.label = below(p.state), below(trash, p.state), "Papierkorb"
    else
      local to = p.to == "open" and area.open or p.to
      if not has(area.states, to) then
        bad(("area %s has no state %s"):format(area.name, tostring(p.to)))
      end
      if to == p.state then
        bad(("%s is already %s"):format(p.short, to))
      end
      out.from, out.to, out.label = below(p.state), below(to), to
    end
  elseif p.op == "kind" then
    local names = p.names
    if type(names) ~= "table" or #names == 0 then
      out.is = "missing"
    elseif has(names, MOVE_IN) and has(names, MOVE_OUT) then
      out.is = "unknown"
    elseif has(names, MOVE_IN) then
      out.is = "incoming"
    elseif has(names, MOVE_OUT) then
      local ok, m = pcall(vim.json.decode, type(p.out) == "string" and p.out or "")
      out.is = (ok and type(m) == "table" and m.role == "outgoing") and "outgoing" or "deciding"
    else
      out.is = "case"
    end
  elseif p.op == "next" then
    local old, new = p.old, p.new
    local plain = old == "case" or old == "deciding"
    out.where = vim.NIL
    if plain and new == "missing" then
      -- a mark that says nothing goes before anything else is done
      out.step, out.where = old == "deciding" and "unmark" or "copy", "from"
    elseif plain and new == "incoming" then
      -- a move that stopped before it was decided: the original is whole, the copy goes
      out.step, out.where = "drop_new", "from"
    elseif old == "outgoing" and new == "incoming" then
      -- the copy is whole and checked, only the deciding step is missing: it is taken now
      out.step, out.where = "finish", "from"
    elseif old == "outgoing" and new == "case" then
      -- decided: the rest of the original goes
      out.step, out.where = "finish", "to"
    elseif old == "outgoing" and new == "missing" then
      -- given up for a copy that is not there: the original is the case, its mark goes
      out.step, out.where = "unmark", "from"
    elseif old == "missing" and new == "case" then
      out.step, out.where = "done", "to"
    else
      out.step = "stop"
      if plain and new == "case" then
        out.why = "the case is in both folders"
      elseif old == "incoming" then
        out.why = "the folder to move is itself the unfinished copy of another move"
      elseif new == "outgoing" then
        out.why = "the target still holds what an earlier move left there"
      elseif old == "unknown" or new == "unknown" then
        out.why = "a folder carries both marks of a move"
      else
        out.why = ("nothing to move (%s, %s)"):format(tostring(old), tostring(new))
      end
    end
  elseif p.op == "mark" then
    if p.role ~= "incoming" and p.role ~= "outgoing" then
      bad("params.role must be incoming or outgoing")
    end
    out.text = vim.json.encode({ v = 1, role = p.role, from = p.from, to = p.to, at = p.at })
      .. "\n"
  else
    bad("params.op must be plan, kind, next or mark")
  end
  return out
end

return case_move
