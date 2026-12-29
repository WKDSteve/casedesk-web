-- What the page writes into a case: `:Case new`, `:Case links add`, the upkeep and `:Case solution` without Neovim. The modules of casedesk.nvim
-- that do it (blueprint, templates, checklist, plan, caselinks) run here as they are, from the sources the build packs
-- with this file, in an environment of their own: what they read of a disk they get from what the page hands in, what
-- they write is kept and handed back for the page to write. Loaded once by the door `plugin` (src/casedesk_web.lua), which calls the function it returns.
local sources
local loaded = {}
local files = {} -- virtual path -> text, what the page read
local mtimes = {} -- virtual path -> seconds, where the page said when a file changed
local dirs = {} -- virtual directory -> list of {name, kind}
local notes = {}
local written = {} -- virtual path -> what a module of casedesk.nvim wrote, taken by the page to write it

local function add_file(path, text)
  files[path] = text
  local dir, name = path:match("^(.*)/([^/]+)$")
  local kind = "file"
  while dir do
    dirs[dir] = dirs[dir] or {}
    local seen = false
    for _, e in ipairs(dirs[dir]) do
      if e.name == name then
        seen = true
      end
    end
    if seen then
      break
    end
    dirs[dir][#dirs[dir] + 1] = { name = name, type = kind }
    kind = "directory"
    dir, name = dir:match("^(.*)/([^/]+)$")
  end
end

local function stat(path)
  if files[path] then
    return { type = "file", mtime = { sec = mtimes[path] or 0, nsec = 0 } }
  end
  if dirs[path] then
    return { type = "directory", mtime = { sec = 0, nsec = 0 } }
  end
  return nil
end

local uv = {
  fs_stat = stat,
  fs_realpath = function(path)
    return path
  end,
  fs_scandir = function(dir)
    return dirs[dir] and { list = dirs[dir], i = 0 } or nil
  end,
  fs_scandir_next = function(h)
    h.i = h.i + 1
    local e = h.list[h.i]
    if e then
      return e.name, e.type
    end
  end,
}

local vimx = setmetatable({
  uv = uv,
  loop = uv,
  fs = {
    joinpath = function(...)
      return (table.concat({ ... }, "/"):gsub("/+", "/"))
    end,
    dirname = function(p)
      return p:match("^(.*)/[^/]*$") or "."
    end,
    basename = function(p)
      return p:match("[^/]*$")
    end,
  },
  fn = {
    stdpath = function()
      return "C:/nvim"
    end,
    fnamemodify = function(p, mods)
      local name = p:match("[^/]*$")
      if mods == ":t:r" then
        return (name:match("^(.+)%.[^.]*$") or name)
      end
      if mods == ":h" then
        return p:match("^(.*)/[^/]*$") or "."
      end
      error("fnamemodify " .. mods)
    end,
  },
  inspect = tostring,
  deepcopy = function(t)
    local function copy(v)
      if type(v) ~= "table" then
        return v
      end
      local out = {}
      for k, x in pairs(v) do
        out[k] = copy(x)
      end
      return out
    end
    return copy(t)
  end,
  tbl_extend = function(_, ...)
    local out = {}
    for _, t in ipairs({ ... }) do
      for k, v in pairs(t) do
        out[k] = v
      end
    end
    return out
  end,
}, { __index = vim })

local function read(path)
  local text = files[path]
  if text then
    return text
  end
  return nil, "not there: " .. tostring(path)
end

-- Nothing reaches a disk here: what a module writes is kept, as lib.nvim.fs.write.to_file would write it (a newline
-- at the end), and read back by the modules that look at it again.
local function keep(path, text)
  text = tostring(text)
  if text:sub(-1) ~= "\n" then
    text = text .. "\n"
  end
  written[path] = text
  add_file(path, text)
  return true
end

local function json_read(path)
  local text, err = read(path)
  if not text then
    return nil, "read failed: " .. tostring(err)
  end
  local ok, value = pcall(vim.json.decode, text)
  if not ok then
    return nil, tostring(value)
  end
  return value
end

local stubs = {
  ["lib.nvim.fs.read"] = read,
  ["lib.nvim.fs.write.to_file"] = keep,
  -- what casedesk.meta reads and writes a sidecar with (lib.nvim.fs.json writes the same text and a newline)
  ["lib.nvim.fs.json"] = {
    read = json_read,
    write = function(path, tbl)
      return keep(path, vim.json.encode(tbl))
    end,
  },
  ["lib.nvim.cross.fs.mutate"] = {
    retry = function(fn)
      return fn()
    end,
  },
  ["lib.nvim.normalize"] = {
    to_string_list = function(list, opts)
      local out = {}
      for _, v in ipairs(list) do
        if type(v) == "string" then
          v = opts and opts.trim and vim.trim(v) or v
          if v ~= "" then
            out[#out + 1] = v
          end
        end
      end
      return out
    end,
  },
  ["lib.lua.null"] = {
    is_null = function(v)
      return v == vim.NIL
    end,
  },
  -- only the list of all SWAT tickets and the tags of other cases use these; neither is here
  ["casedesk.pto"] = {},
  ["casedesk.registry"] = {},
  ["lib.nvim.fs.mkdirp"] = function()
    return true
  end,
  -- the scaffold of a missing Links.md (`casedesk.caselinks.ensure`)
  ["casedesk.apply"] = {
    run = function(actions)
      for _, a in ipairs(actions) do
        if a.kind == "write" then
          keep(a.path, table.concat(a.lines, "\n"))
        end
      end
      return {}
    end,
    errors = function()
      return true, {}
    end,
  },
  ["lib.nvim.fs.collect_recursive"] = {
    files = function()
      return {}
    end,
  },
  ["lib.nvim.notify"] = {
    create = function()
      local function note(msg)
        notes[#notes + 1] = tostring(msg)
      end
      return { info = function() end, warn = note, error = note }
    end,
  },
}

local env = setmetatable({ vim = vimx }, { __index = _G })
env.unpack = table.unpack or rawget(_G, "unpack")
function env.require(name)
  if loaded[name] ~= nil then
    return loaded[name]
  end
  local value = stubs[name]
  if name == "casedesk.config" then
    value = env.require("casedesk.config.DEFAULTS")
  end
  if value == nil then
    local source = sources.modules[name]
    if source == nil then
      value = require(name)
    else
      local chunk, err = load(source, "@" .. name:gsub("%.", "/") .. ".lua", "t", env)
      if not chunk then
        error(err)
      end
      value = chunk(name)
    end
  end
  loaded[name] = value == nil and true or value
  return loaded[name]
end

local function config()
  return env.require("casedesk.config")
end

-- What the page chose is "the work repo" of the configuration.
local function relative(path)
  local root = config().repo_root
  assert(path:sub(1, #root + 1) == root .. "/", "outside the work repo: " .. path)
  return path:sub(#root + 2)
end

local function opt(v)
  if v == vim.NIL or type(v) ~= "string" or v == "" then
    return nil
  end
  return v
end

--- What the form needs to know before it asks for a plan.
local function info(p)
  local new_case = env.require("casedesk.new_case")
  local render = env.require("casedesk.render")
  local short = new_case.short_of(opt(p.number) or "")
  local hint = new_case.area_hint(opt(p.number))
  local areas, listed = {}, {}
  for _, a in ipairs(config().areas) do
    areas[#areas + 1] = a.name
  end
  for _, rel in ipairs(config().wording_dirs or {}) do
    listed[#listed + 1] = relative(config().workflow_templates_dir .. "/" .. rel)
  end
  local resolve
  if hint and config().area(hint).snow_prefix and render.is_plausible_case_number(short) then
    local prefix = config().resolve_prefixes[1]
    if prefix then
      resolve = env.require("casedesk.links").resolve_url(short, tostring(os.date("%Y")), prefix)
    end
  end
  return {
    short = short,
    area = hint or vim.NIL,
    error = new_case.number_error(short) or vim.NIL,
    areas = areas,
    resolve = resolve or vim.NIL,
    worknote = relative(config().workflow_templates_dir .. "/WorkNote.md"),
    wording_dirs = listed,
  }
end

--- The folders and files of the new case, as paths below the work repo.
local function plan(p)
  local new_case = env.require("casedesk.new_case")
  files, dirs, notes, loaded["casedesk.wordings"] = {}, {}, {}, nil
  local root = config().repo_root
  for path, text in pairs(type(p.files) == "table" and p.files or {}) do
    add_file(root .. "/" .. path, text)
  end
  for name, text in pairs(sources.templates) do
    add_file("casedesk/templates/" .. name, text)
  end
  local short = new_case.short_of(opt(p.number) or "")
  local err = new_case.number_error(short)
  if err then
    return { error = err }
  end
  local area
  for _, a in ipairs(config().areas) do
    if a.name == p.area then
      area = a
    end
  end
  if not area then
    return { error = "Area fehlt" }
  end
  local dir = area.dir .. "/" .. area.default_state .. "/" .. short
  local made = new_case.build({
    short = short,
    area = area.name,
    dir = dir,
    title = opt(p.title),
    company = opt(p.company),
    name = opt(p.name),
    snow_link = opt(p.snow_link),
    resolve_link = opt(p.resolve_link),
  })
  local folders, out = {}, {}
  for _, a in ipairs(made.actions) do
    local rel = a.path:sub(#dir + 2)
    if a.kind == "mkdir" then
      folders[#folders + 1] = rel
    elseif a.kind == "write" then
      -- as lib.nvim.fs.write.to_file writes it: a newline at the end
      local text = table.concat(a.lines, "\n")
      if text:sub(-1) ~= "\n" then
        text = text .. "\n"
      end
      out[#out + 1] = { path = rel, text = text }
    end
  end
  -- what a file says about where its text came from (the WorkNote template), as the dry-run of `:Case new` shows it
  for _, a in ipairs(made.actions) do
    if a.note then
      notes[#notes + 1] = a.note
    end
  end
  for _, m in ipairs(made.template_errors) do
    notes[#notes + 1] = m
  end
  for _, m in ipairs(made.problems) do
    notes[#notes + 1] = m
  end
  -- the paths of the configuration stand for the work repo the person chose: say them as they are below it
  for i, m in ipairs(notes) do
    local at = m:find(root .. "/", 1, true)
    while at do
      m = m:sub(1, at - 1) .. m:sub(at + #root + 1)
      at = m:find(root .. "/", 1, true)
    end
    notes[i] = m
  end
  return {
    short = short,
    area = area.name,
    states = area.states,
    area_dir = relative(area.dir),
    dir = relative(dir),
    folders = folders,
    files = out,
    meta = config().meta_filename,
    sidecar = vim.json.encode(made.sidecar) .. "\n",
    notes = notes,
  }
end

--- `:Case links add`: the Links.md of the open case with the link in it.
local function links_add(p)
  local caselinks = env.require("casedesk.caselinks")
  files, dirs, written = {}, {}, {}
  for name, text in pairs(sources.templates) do
    add_file("casedesk/templates/" .. name, text)
  end
  local dir = config().repo_root .. "/case"
  local entry = { short = opt(p.short) or "", dir = dir }
  local path = caselinks.path_of(entry)
  if opt(p.links) then
    add_file(path, p.links)
  end
  local m = {}
  if opt(p.sidecar) then
    local ok, decoded = pcall(vim.json.decode, p.sidecar)
    m = ok and type(decoded) == "table" and decoded or {}
  end
  local result, err = caselinks.add(entry, m, {
    url = opt(p.url) or "",
    purpose = opt(p.purpose) or "",
    label = opt(p.label),
    section = opt(p.section),
  })
  if not result then
    return { error = err }
  end
  return {
    name = path:sub(#dir + 2),
    text = written[path],
    section = result.section,
    created = opt(p.links) == nil,
  }
end

--- The virtual folder of the open case.
local function case_dir()
  files, dirs, mtimes, written, notes = {}, {}, {}, {}, {}
  return config().repo_root .. "/case"
end

--- `.case.json` as the page read it; nil where there is none.
local function open_sidecar(p)
  local dir = case_dir()
  -- an empty file is a file (meta refuses it as not JSON), only JSON null is none
  if type(p.sidecar) == "string" then
    add_file(dir .. "/" .. config().meta_filename, p.sidecar)
  end
  return dir
end

--- The sidecar as `meta.read` gives it, or the reason it is not readable.
local function read_sidecar(dir)
  return env.require("casedesk.meta").read(dir)
end

local function sidecar_answer(dir)
  local path = dir .. "/" .. config().meta_filename
  return { name = config().meta_filename, text = written[path] }
end

--- `meta.patch`: the sidecar with `fields` set, every other field as it is.
local function patch_sidecar(dir, p, fields)
  local ok, err = env.require("casedesk.meta").patch(dir, opt(p.short) or "", fields)
  if not ok then
    return { error = tostring(err) }
  end
  return sidecar_answer(dir)
end

--- `:Case state`: State.md brought up to date with the files under assets/.
local function state_md(p)
  local state_file = env.require("casedesk.state_file")
  local dir = case_dir()
  for _, a in ipairs(type(p.assets) == "table" and p.assets or {}) do
    local path = dir .. "/" .. config().assets_dirname .. "/" .. a.path
    add_file(path, "")
    mtimes[path] = tonumber(a.mtime) or 0
  end
  local before = type(p.text) == "string" and p.text or nil
  local text = before or table.concat(state_file.skeleton(opt(p.short) or ""), "\n")
  local after = state_file.update(text, state_file.attachments(dir))
  return {
    name = state_file.FILENAME,
    text = after,
    created = before == nil,
    unchanged = after == before,
    open = #state_file.open_requests(after),
  }
end

--- The file the SWAT stand of a case lives in (the `swat` node of the blueprint, as `ui/swats.lua` finds it).
local function swat_path()
  local node = env.require("casedesk.blueprint").node_for(nil, "swat")
  return node and node.path or "SWAT/Technicals.md"
end

local function swat_info(p)
  local swats = env.require("casedesk.swats")
  local tickets = {}
  for _, t in ipairs(swats.parse(opt(p.text))) do
    tickets[#tickets + 1] = { ticket = t.ticket, state = t.state, date = t.date }
  end
  return { path = swat_path(), tickets = tickets, states = swats.STATES }
end

--- `:Case swat state`: the stand of one ticket, dated `today`.
local function swat_set(p)
  local swats = env.require("casedesk.swats")
  local ticket = vim.trim(opt(p.ticket) or ""):upper()
  if not ticket:match("^%u+%-%d+$") then
    return { error = ("keine Ticketnummer: %s (SWAT-1234)"):format(ticket) }
  end
  if not swats.is_state(p.state) then
    return { error = "Stand fehlt" }
  end
  return {
    name = swat_path(),
    text = swats.set(opt(p.text) or "", ticket, p.state, p.today),
    ticket = ticket,
  }
end

local function tags_info(p)
  local tags = env.require("casedesk.tags")
  local dir = open_sidecar(p)
  local m, err = read_sidecar(dir)
  if err then
    return { error = tostring(err) }
  end
  local current = tags.of(m)
  local proposed = current
  if #proposed == 0 then
    proposed = tags.suggest(env.require("casedesk.meta").title(m) .. "\n" .. (opt(p.summary) or ""))
  end
  return {
    vocabulary = config().root_cause_tags,
    current = current,
    default = table.concat(proposed, ", "),
  }
end

--- `:Case tag`: the root causes of the case; `-` clears them.
local function tags_set(p)
  local tags = env.require("casedesk.tags")
  local input = vim.trim(opt(p.input) or "")
  if input == "" then
    return { error = "Tags eingeben (- löscht sie)" }
  end
  local wanted = input == "-" and {} or tags.parse(input)
  local unknown = tags.unknown(wanted)
  if #unknown > 0 then
    return {
      error = ("unbekannt: %s; erlaubt sind: %s"):format(
        table.concat(unknown, ", "),
        table.concat(config().root_cause_tags, ", ")
      ),
    }
  end
  local out = patch_sidecar(open_sidecar(p), p, { tags = wanted })
  out.tags = wanted
  return out
end

local function route_info(p)
  local dir = open_sidecar(p)
  local m, err = read_sidecar(dir)
  if err then
    return { error = tostring(err) }
  end
  return {
    targets = config().routing_targets,
    current = env.require("casedesk.meta").text(m, "routed_to"),
  }
end

--- `:Case route`: the department the case was handed to.
local function route_set(p)
  local known = false
  for _, t in ipairs(config().routing_targets) do
    known = known or t == p.target
  end
  if not known then
    return { error = "Abteilung wählen" }
  end
  return patch_sidecar(open_sidecar(p), p, { routed_to = p.target })
end

--- What `:Case close` asks once a case lies in `state` (`offer_solution` and `offer_routing_target` of casedesk.nvim):
--- a case filed away without a solution says why it has none (`outcome`, one of `config.case_outcomes`), and one
--- handed on says to whom. `ask_solution` and `ask_route` are the two questions of the core; the page adds that a
--- case whose outcome is recorded is not asked again.
local function closing_info(p)
  local core = require("casedesk.web.similar")
  local meta = env.require("casedesk.meta")
  local c = config()
  local dir = open_sidecar(p)
  local m, err = read_sidecar(dir)
  if err then
    return { error = c.meta_filename .. " ist nicht lesbar: " .. tostring(err) }
  end
  local state = opt(p.state)
  local function among(states)
    for _, s in ipairs(states or {}) do
      if s == state then
        return true
      end
    end
    return false
  end
  local solution = core.solution_file(p.entries, c.solution_dirname, c.solution_filename)
  local outcome = opt(meta.text(m, "outcome"))
  local routed = opt(meta.text(m, "routed_to"))
  return {
    outcomes = c.case_outcomes,
    outcome = outcome or vim.NIL,
    solution = solution or vim.NIL,
    routed_to = routed or vim.NIL,
    ask_solution = among(c.solution_reminder_states) and not solution and not outcome,
    ask_route = among(c.routing_prompt_states) and not routed,
  }
end

--- Why the case has no solution: one of `config.case_outcomes` into the sidecar, as `:Case close` records it.
local function outcome_set(p)
  local known = false
  for _, o in ipairs(config().case_outcomes) do
    known = known or o == p.outcome
  end
  if not known then
    return { error = "Ausgang wählen" }
  end
  return patch_sidecar(open_sidecar(p), p, { outcome = p.outcome })
end

local function product_info(p)
  local dir = open_sidecar(p)
  local m, err = read_sidecar(dir)
  if err then
    return { error = tostring(err) }
  end
  return { current = env.require("casedesk.meta").text(m, "product") }
end

--- The product field of the card (the infocard's form of casedesk.nvim): free text, an empty input takes it away.
local function product_set(p)
  local dir = open_sidecar(p)
  local input = vim.trim(opt(p.input) or "")
  if input ~= "" then
    return patch_sidecar(dir, p, { product = input })
  end
  local meta = env.require("casedesk.meta")
  local current, err = meta.read(dir)
  if err then
    return { error = tostring(err) }
  end
  if not current or meta.text(current, "product") == "" then
    return { error = "Kein Produkt gesetzt" }
  end
  -- `patch` cannot take a field away: a nil is not a field of the table it walks
  current.product = nil
  local ok, why = meta.write(dir, current)
  if not ok then
    return { error = tostring(why) }
  end
  return sidecar_answer(dir)
end

local function sla_info()
  local actions = env.require("casedesk.sla.actions")
  local list = {}
  for _, s in ipairs(actions.ACTIONS) do
    list[#list + 1] = { id = s.id, label = s.label, needs_until = s.needs_until == true }
  end
  return { actions = list }
end

--- `:Case sla log`: one action written into `sla_log`, in the zone of the browser.
local function sla_log(p)
  local calendar = env.require("casedesk.sla.calendar")
  local actions = env.require("casedesk.sla.actions")
  return calendar.with(calendar.from_transitions(p.zone, p.now), function()
    local spec = actions.spec(p.action)
    if not spec then
      return { error = "Aktion wählen" }
    end
    local at, until_at, err
    if spec.needs_until then
      at = p.now
      until_at, err = actions.parse_until(opt(p.when), p.now)
    else
      at, err = actions.parse_when(opt(p.when), p.now)
    end
    if err then
      return { error = err, at = "when" }
    end
    local dir = open_sidecar(p)
    local ok, why = actions.record(
      { dir = dir, short = opt(p.short) or "" },
      p.action,
      { at = at, until_at = until_at }
    )
    if not ok then
      return { error = tostring(why) }
    end
    local out = sidecar_answer(dir)
    out.done = actions.describe(p.action, until_at)
    return out
  end)
end

--- Where a case may hold its solution: the folder of `config.solution_dirname`, the same name with an `s` (the
--- corpus has both) and a file of `config.solution_filename` beside the other files of the case.
local function solution_places()
  local c = config()
  return { dirs = { c.solution_dirname, c.solution_dirname .. "s" }, file = c.solution_filename }
end

--- The file a solution is written to, relative to the case folder (`casedesk.solution.path`).
local function solution_target(solution, dir)
  return solution.path(dir):sub(#dir + 2)
end

--- `:Case solution` before it writes: the solution the case has (`exists`, as the page listed it in `entries`; the
--- core picks among the places), or what the form asks for: the statuses, the one the template starts with and the
--- sections in the order of the file.
local function solution_info(p)
  local solution = env.require("casedesk.solution")
  local core = require("casedesk.web.similar")
  local c = config()
  local dir = open_sidecar(p)
  -- the headline of the file is made of the sidecar: one that does not read makes no solution
  local _, err = read_sidecar(dir)
  if err then
    return { error = c.meta_filename .. " ist nicht lesbar: " .. tostring(err) }
  end
  local name = solution_target(solution, dir)
  local path, canonical = core.solution_file(p.entries, c.solution_dirname, c.solution_filename)
  if path then
    return { name = name, exists = path, canonical = canonical, unconfirmed = core.unconfirmed(path) }
  end
  for file, text in pairs(sources.templates) do
    add_file("casedesk/templates/" .. file, text)
  end
  local lines = solution.template_lines({ short = opt(p.short) or "", dir = dir })
  local sections = {}
  for _, key in ipairs(solution.SECTIONS) do
    if key ~= "status" then
      sections[#sections + 1] = { key = key, label = solution.LABELS[key] }
    end
  end
  return {
    name = name,
    statuses = c.solution_statuses,
    status = solution.parse(table.concat(lines, "\n")).status,
    status_label = solution.LABELS.status,
    sections = sections,
  }
end

--- The new `Solution/Solution.md` of `:Case solution` (`casedesk.solution.template_lines`: the headline of the case
--- and the template), with the status chosen and what the form holds under the heading of each section. What comes out
--- is read back as `:Cases solutions` reads it (`casedesk.solution.parse`): a section that would not be found again
--- as it was typed (a line in it reads as a heading) is refused at its field (`at`).
local function solution_plan(p)
  local solution = env.require("casedesk.solution")
  local core = require("casedesk.web.similar")
  local c = config()
  local dir = open_sidecar(p)
  -- the headline of the file is made of the sidecar: one that does not read makes no solution
  local _, err = read_sidecar(dir)
  if err then
    return { error = c.meta_filename .. " ist nicht lesbar: " .. tostring(err) }
  end
  local taken = core.solution_file(p.entries, c.solution_dirname, c.solution_filename)
  if taken then
    return { error = "Der Fall hat schon eine Lösung: " .. taken }
  end
  local known = false
  for _, s in ipairs(c.solution_statuses) do
    known = known or s == p.status
  end
  if not known then
    return { error = "Status wählen", at = "status" }
  end
  local bodies = { status = p.status }
  local typed = type(p.sections) == "table" and p.sections or {}
  for _, key in ipairs(solution.SECTIONS) do
    local text = key ~= "status" and typed[key] or nil
    if type(text) == "string" then
      -- empty lines around it and spaces at its end go; the indent of its first line stays (an indented line is
      -- text or code, never a heading)
      text = text:gsub("\r", ""):gsub("%s+$", "")
      while text:match("^[ \t]*\n") do
        text = text:gsub("^[ \t]*\n", "", 1)
      end
      if text ~= "" then
        bodies[key] = text
      end
    end
  end

  for file, text in pairs(sources.templates) do
    add_file("casedesk/templates/" .. file, text)
  end
  local lines = solution.template_lines({ short = opt(p.short) or "", dir = dir })
  local key_of = {}
  for _, key in ipairs(solution.SECTIONS) do
    key_of["## " .. solution.LABELS[key]] = key
  end
  local function is_status(line)
    for _, s in ipairs(c.solution_statuses) do
      if vim.trim(line) == s then
        return true
      end
    end
    return false
  end
  local out, placed, i = {}, {}, 1
  while i <= #lines do
    local key = key_of[lines[i]]
    out[#out + 1] = lines[i]
    i = i + 1
    if key and bodies[key] then
      placed[key] = true
      out[#out + 1] = ""
      for _, l in ipairs(vim.split(bodies[key], "\n", { plain = true })) do
        out[#out + 1] = l
      end
      -- what the template holds under this heading: empty lines, and the status it starts with; another line stays
      while i <= #lines and not lines[i]:match("^#+%s") do
        if not (vim.trim(lines[i]) == "" or (key == "status" and is_status(lines[i]))) then
          out[#out + 1] = lines[i]
        end
        i = i + 1
      end
      if i <= #lines then
        out[#out + 1] = ""
      end
    end
  end
  for _, key in ipairs(solution.SECTIONS) do
    if bodies[key] and not placed[key] then
      return { error = "Die Vorlage hat keinen Abschnitt " .. solution.LABELS[key], at = key }
    end
  end

  local text = table.concat(out, "\n") .. "\n"
  local parsed = solution.parse(text)
  for _, key in ipairs(solution.SECTIONS) do
    if key ~= "status" and (parsed.sections[key] or "") ~= vim.trim(bodies[key] or "") then
      return {
        error = "Eine Zeile, die wie eine Überschrift beginnt (#, ## … und ein Leerzeichen), liest die Suche als Überschrift: der Abschnitt wäre dort zu Ende. Die Zeile einrücken oder umschreiben.",
        at = key,
      }
    end
  end
  if parsed.status ~= p.status then
    return { error = "Der Status wäre nicht mehr zu lesen", at = "status" }
  end
  local empty = {}
  for _, key in ipairs(solution.SECTIONS) do
    if not bodies[key] then
      empty[#empty + 1] = solution.LABELS[key]
    end
  end
  return { name = solution_target(solution, dir), text = text, status = parsed.status, keywords = parsed.keywords, empty = empty }
end

local ops = {
  links_add = links_add,
  sections = function()
    return { sections = env.require("casedesk.caselinks").section_keys() }
  end,
  info = info,
  plan = plan,
  state_md = state_md,
  swat_info = swat_info,
  swat_set = swat_set,
  tags_info = tags_info,
  tags_set = tags_set,
  route_info = route_info,
  route_set = route_set,
  closing_info = closing_info,
  outcome_set = outcome_set,
  product_info = product_info,
  product_set = product_set,
  sla_info = sla_info,
  sla_log = sla_log,
  solution_places = solution_places,
  solution_info = solution_info,
  solution_plan = solution_plan,
}

return function(p, blobs)
  sources = sources or vim.json.decode(blobs[p.sources])
  local op = ops[p.op]
  if not op then
    error({ code = "bad_request", message = "newcase: op " .. tostring(p.op) })
  end
  return op(p)
end
