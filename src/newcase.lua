-- What the page writes into a case: `:Case new` and `:Case links add` without Neovim. The modules of casedesk.nvim
-- that do it (blueprint, templates, checklist, plan, caselinks) run here as they are, from the sources the build packs
-- with this file, in an environment of their own: what they read of a disk they get from what the page hands in, what
-- they write is kept and handed back for the page to write. Loaded once by the door `plugin` (src/casedesk_web.lua), which calls the function it returns.
local sources
local loaded = {}
local files = {} -- virtual path -> text, what the page read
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
    return { type = "file", mtime = { sec = 0, nsec = 0 } }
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

local function sidecar(m)
  return type(m) == "table" and m or {}
end

local function text_of(m, field)
  local v = sidecar(m)[field]
  return (type(v) == "string" or type(v) == "number") and tostring(v) or ""
end

local stubs = {
  ["lib.nvim.fs.read"] = read,
  ["lib.nvim.fs.write.to_file"] = keep,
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
  ["casedesk.meta"] = {
    title = function(m)
      return text_of(m, "title")
    end,
    text = text_of,
    links = function(m)
      local out = {}
      for _, url in ipairs(type(sidecar(m).links) == "table" and m.links or {}) do
        if type(url) == "string" and vim.trim(url) ~= "" then
          out[#out + 1] = vim.trim(url)
        end
      end
      return out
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

return function(p, blobs)
  sources = sources or vim.json.decode(blobs[p.sources])
  if p.op == "links_add" then
    return links_add(p)
  end
  if p.op == "sections" then
    return { sections = env.require("casedesk.caselinks").section_keys() }
  end
  if p.op == "info" then
    return info(p)
  end
  if p.op == "plan" then
    return plan(p)
  end
  error({ code = "bad_request", message = "newcase: op " .. tostring(p.op) })
end
