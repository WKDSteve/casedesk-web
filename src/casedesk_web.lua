---@module 'casedesk_web'
--- The door of casedesk-web: what the page asks of the Lua core of casedesk.nvim, one JSON document per answer.
---
--- Runs in two VMs: in the browser (wasmoon, Lua 5.4, with src/vim-shim.lua as `vim`) and in Neovim (LuaJIT,
--- `nvim -l`), so that a test can compare both answers. Uses only the pure core of the reading copy
--- (`lib.lua.logview.*` of lib.nvim, `casedesk.logview.doc` with the Tosca formats of `casedesk.logview.formats`,
--- `casedesk.logview.core.catalog`, `casedesk.web.api`) and the pure parts of its view (`lib.nvim.logview`:
--- `clock` for the time column and gaps, `filter` for the filter stack, `nodes` for what an entry unfolds to).
---
--- The files (a log, a catalog) come as extra arguments of `door`, not inside the JSON request: decoding megabytes of
--- JSON in Lua is slow. A request names them by number (`blob = 1`). They are a file's bytes as they are (the page
--- hands them in with `lua_pushlstring`, src/engine.js), and the door reads them as casedesk.nvim reads a log:
--- `lib.lua.logview.encoding.to_utf8` (UTF-16, Windows-1252, NUL padding). Text that is UTF-8 already passes
--- unchanged.
---
--- The log the page shows stays in this VM (`S`) between calls: `open` parses it, `view` gives the rows for the
--- settings of the page, `children` unfolds a row. Nothing of it leaves the page's memory.

local M = {}

M.SCHEMA = 2

--- Widest source shown on a row (`view.render.SOURCE_WIDTH`).
M.SOURCE_WIDTH = 40

--- Code points of a UTF-8 string, without `utf8` (LuaJIT has none).
---@param s string
---@return string[]
local function chars(s)
  local out = {}
  for ch in s:gmatch("[%z\1-\127\194-\244][\128-\191]*") do
    out[#out + 1] = ch
  end
  return out
end

--- `view.render.short_source`: the last two dotted parts, cut to `SOURCE_WIDTH` characters.
---@param source string
---@return string
function M.short_source(source)
  local last2 = source:match("([^%.]+%.[^%.]+)$") or source
  local cs = chars(last2)
  if #cs > M.SOURCE_WIDTH then
    last2 = table.concat(cs, "", 1, M.SOURCE_WIDTH - 1) .. "…"
  end
  return last2
end

--- Defaults of the view (casedesk.nvim's `log_view.delta_ms`, `log_view.gap_minutes`).
M.DELTA_MS = 250
M.GAP_MINUTES = 5

--- Most lines `original` gives at once.
M.MAX_ORIGINAL = 400

--- The open log: nil until `open`.
---@class CasedeskWeb.State
---@field doc Casedesk.Logview.Doc
---@field texts string[]  the text of each file (a merged view has several)
---@field lines table<integer, string[]>  the lines of a file, split on the first `original`
---@field tags string[]|nil  the file tag of each file (merged view)
---@field catalog table|nil  `{ items, problems, by_entry }`
---@field mode string  the page source mode
---@field nodes table<string, table>  the tree nodes handed out, by id
---@field range? table  the time range shown (`lib.lua.logview.range`, door `range`), until the next `open`
---@type CasedeskWeb.State|nil
local S = nil

local function bad(message)
  error({ code = "bad_request", message = message })
end

local function need_open()
  if not S then
    error({ code = "not_open", message = "no log is open (open first)" })
  end
  return S
end

--- The first time of a doc (the zero of the time mode "relative"), or nil when no entry has one.
---@param doc table
---@return integer|nil
local function first_time(doc)
  local base
  for _, e in ipairs(doc.entries) do
    if e.t_ms and (not base or e.t_ms < base) then
      base = e.t_ms
    end
  end
  return base
end

--- A file named by `blob` in a request, as text: its bytes read by `core.encoding.to_utf8`. A file that is no text
--- (NUL bytes: UTF-32, binary) is refused.
---@param blobs string[]
---@param n any
---@param what string
---@param soft? boolean  a file that is no text answers `nil, reason` instead of refusing the request
---@return string|nil text
---@return string|nil reason
local function blob(blobs, n, what, soft)
  local bytes = type(n) == "number" and blobs[n] or nil
  if type(bytes) ~= "string" then
    bad(what .. ": blob " .. tostring(n) .. " is not there")
  end
  local text, err = require("lib.lua.logview.encoding").to_utf8(bytes)
  if not text then
    if soft then
      return nil, tostring(err)
    end
    bad(what .. ": " .. tostring(err))
  end
  return text
end

--- The level an entry counts as for `]e`/`]w` and the side bar (`view.init`'s `level_of`): its own, or -- in a format
--- that writes none -- the tier of its text.
---@param doc Casedesk.Logview.Doc
---@param e Casedesk.Logview.Entry
---@return string|nil
local function level_of(doc, e)
  if e.level or doc.format.has_levels then
    return e.level
  end
  local tier = require("lib.lua.logview.tier").of(e.text)
  return tier == 1 and "error" or tier == 2 and "warn" or nil
end

local function is_error(level)
  return level == "error" or level == "fatal"
end

--- The exception an entry carries: the type of its stack trace or of its text, nil without one.
---@param e Casedesk.Logview.Entry
---@return string|nil
local function exception_of(e)
  local stack = require("lib.lua.logview.stack")
  local _, t = stack.find_type(e.text)
  if t then
    return t
  end
  for _, part in ipairs(e.body or {}) do
    if part.kind == "stack" and type(part.value) == "table" then
      for i, line in ipairs(part.value.lines or {}) do
        if i > stack.MAX_SCAN then
          break
        end
        local _, ty = stack.find_type(line)
        if ty then
          return ty
        end
      end
      return "stack trace"
    end
  end
  return nil
end

--- One catalog item as the side bar shows it and "Eintrag ändern …" fills its dialog with.
---@param item Casedesk.Logview.CatalogItem
---@param index integer
---@return table
local function catalog_item(item, index)
  return {
    index = index,
    id = item.id,
    title = item.title,
    explain = item.explain or "",
    severity = item.severity,
    links = item.links or {},
    -- the task of the fix and a ticket (log-patterns.md), optional
    task = item.task or vim.NIL,
    ticket = item.ticket or vim.NIL,
    -- what the entry recognises (one of the two) and the formats it is for: the dialog that changes it
    literal = item.literal or vim.NIL,
    pattern = item.pattern or vim.NIL,
    formats = item.formats or vim.NIL,
  }
end

--- The settings of `view`, checked.
---@param p table|nil
---@return table
local function view_settings(p)
  p = p or {}
  local clock = require("lib.nvim.logview.clock")
  local tz = p.time or "original"
  if not clock.valid(tz) then
    bad("time must be one of original, utc, relative")
  end
  local delta = p.delta_ms == nil and M.DELTA_MS or p.delta_ms
  local gap = p.gap_minutes == nil and M.GAP_MINUTES or p.gap_minutes
  if type(delta) ~= "number" or type(gap) ~= "number" then
    bad("delta_ms and gap_minutes must be numbers")
  end
  local filters = p.filters or {}
  if type(filters) ~= "table" then
    bad("filters must be a list")
  end
  return {
    tz = tz,
    repeats = p.repeats ~= false,
    delta_ms = math.floor(delta),
    gap_ms = math.floor(gap * 60000),
    filters = filters,
  }
end

--- The filter stack of `view.filter` for the clauses of the page: `{ field, raw }`, `raw` as typed (`/…/` a Lua
--- pattern, `!` in front excludes), parsed by the core's `parse_text`.
---@param doc Casedesk.Logview.Doc
---@param tags string[]|nil
---@param list table[]
---@return Casedesk.Logview.Filter
local function make_filter(doc, tags, list)
  local filter = require("lib.nvim.logview.filter")
  local fields = filter.fields(function(e)
    return level_of(doc, e)
  end, function(e)
    return tags and e.file and tags[e.file] or nil
  end)
  local h = filter.new(fields)
  for i, c in ipairs(list) do
    if type(c) ~= "table" or type(c.field) ~= "string" or type(c.raw) ~= "string" then
      bad(("filter %d must be { field, raw }"):format(i))
    end
    if not fields[c.field] then
      bad(("filter %d: no field %s"):format(i, c.field))
    end
    local clause = filter.parse_text(c.raw)
    if not clause then
      bad(("filter %d is empty"):format(i))
    end
    clause.field = c.field
    h.stack[#h.stack + 1] = clause
  end
  return h
end

--- The view's tree-node context for `view.nodes`.
local function node_ctx()
  return {
    mode = function()
      return S and S.mode or "labelled"
    end,
    on_pagesource = function() end,
  }
end

--- A node as the page gets it.
---@param n table
---@return table
local function node_out(n)
  return {
    id = n.id,
    label = n.label,
    spans = n.spans or {},
    hl = n.hl or vim.NIL,
    expandable = n.expandable == true,
    pagesource = (n.data and n.data.pagesource) and true or false,
    src = n.data and n.data.src or vim.NIL,
  }
end

--- Parse the logs (one, or several merged by time) and keep them as the open log.
---@param p table  `{ logs = { { name, blob } ... }, catalog? = { blob } }`
---@param blobs string[]
---@return table
local function open(p, blobs)
  if type(p) ~= "table" or type(p.logs) ~= "table" or #p.logs == 0 then
    bad("params.logs (a list) is needed")
  end
  local doc_mod = require("casedesk.logview.doc")
  local docs, texts = {}, {}
  for i, l in ipairs(p.logs) do
    if type(l) ~= "table" or type(l.name) ~= "string" or l.name == "" then
      bad(("logs[%d].name is needed"):format(i))
    end
    local name = l.name:match("[^/\\]+$") or l.name
    texts[i] = blob(blobs, l.blob, "logs[" .. i .. "]")
    docs[i] = doc_mod.build(texts[i], name)
  end
  local merge = require("lib.lua.logview.merge")
  local doc = #docs == 1 and docs[1] or merge.build(docs)
  local tags
  if #docs > 1 then
    tags = {}
    for i, f in ipairs(doc.files) do
      tags[i] = f.tag
    end
  end

  -- a catalog that is no text (a binary file chosen as the catalog) leaves the log readable: shown without a catalog,
  -- the reason in `catalog_error`
  local catalog, catalog_error
  if p.catalog ~= nil then
    local core_catalog = require("casedesk.logview.core.catalog")
    local text, err =
      blob(blobs, type(p.catalog) == "table" and p.catalog.blob or nil, "catalog", true)
    if text then
      local items, problems = core_catalog.parse(text, "log-patterns.conf")
      local match = core_catalog.match(doc, items)
      catalog =
        { items = items, problems = problems, by_entry = match.by_entry, count = match.count }
    else
      catalog_error = err
    end
  end

  local prev_mode = S and S.mode or "labelled"
  S = {
    doc = doc,
    texts = texts,
    lines = {},
    tags = tags,
    catalog = catalog,
    mode = prev_mode,
    nodes = {},
  }

  local header = require("lib.lua.logview.header")
  local files = {}
  for i, d in ipairs(docs) do
    files[i] = {
      name = d.path,
      tag = tags and tags[i] or vim.NIL,
      format = d.format.id,
      label = d.known and d.format.label or "unknown format",
      known = d.known,
      lines = d.lines,
      entries = #d.entries,
    }
  end
  local items = {}
  for k, item in ipairs(catalog and catalog.items or {}) do
    items[k] = catalog_item(item, k)
  end
  return {
    kind = "casedesk-web.open",
    schema = M.SCHEMA,
    format = { id = doc.format.id, label = doc.format.label },
    known = doc.known,
    confidence = doc.confidence and string.format("%.3f", doc.confidence) or vim.NIL,
    report = doc.report == true,
    has_levels = doc.format.has_levels == true,
    lines = doc.lines,
    bytes = doc.bytes,
    entries = #doc.entries,
    header = header.summary(doc.header),
    files = files,
    merged = #docs > 1,
    catalog = catalog and {
      items = items,
      problems = catalog.problems,
      count = catalog.count,
      size = #catalog.items,
    } or vim.NIL,
    catalog_error = catalog_error or vim.NIL,
  }
end

--- The catalog items a row matches: of its entry, or of every member of a folded run.
---@param pos integer
---@param e Casedesk.Logview.Entry
---@return integer[]|nil
local function known_of(pos, e)
  local c = S and S.catalog
  if not c then
    return nil
  end
  local n = e.rep and e.rep.n or 1
  local seen, out = {}, {}
  for p = pos, pos + n - 1 do
    for _, k in ipairs(c.by_entry[p] or {}) do
      if not seen[k] then
        seen[k] = true
        out[#out + 1] = k
      end
    end
  end
  table.sort(out)
  return #out > 0 and out or nil
end

--- The entries the reading copy shows for the settings `set`, as `{ pos, e }` (a folded run is one item at the
--- position of its first entry), and the filter stack: fold -> range -> filter, `view.init`'s order.
---@param s CasedeskWeb.State
---@param set table  `view_settings`
---@return table[] items
---@return Casedesk.Logview.Filter h
local function view_items(s, set)
  local doc = s.doc
  local collapse = require("lib.lua.logview.collapse")
  local list = set.repeats and collapse.run(doc.entries) or doc.entries
  local items, pos = {}, 1
  for k, e in ipairs(list) do
    items[k] = { pos = pos, e = e }
    pos = pos + (e.rep and e.rep.n or 1)
  end
  -- the time range (door `range`, `gz` in Neovim) before the filters, as `view.init` does
  if s.range then
    items = (require("lib.lua.logview.range").apply(items, s.range, first_time(doc)))
  end
  local h = make_filter(doc, s.tags, set.filters)
  return h:apply(items), h
end

--- The rows of the open log for the page's settings, and the groups of the side bar.
---@param p table|nil  `{ time, repeats, filters, delta_ms, gap_minutes }`
---@return table
local function view(p)
  local s = need_open()
  local set = view_settings(p)
  local doc = s.doc
  local clock = require("lib.nvim.logview.clock")
  local collapse = require("lib.lua.logview.collapse")
  local nodes = require("lib.nvim.logview.nodes")

  local items, h = view_items(s, set)
  local shown = {}
  for k, it in ipairs(items) do
    shown[k] = it.e
  end
  local steps = clock.steps(shown, set.delta_ms, set.gap_ms)
  local base = clock.base(doc.entries)

  s.nodes = {}
  local ctx = node_ctx()
  local rows = {}
  local groups =
    { errors = {}, warnings = {}, exceptions = {}, gaps = {}, repeats = {}, known = {} }
  local known_rows = {}
  local unzoned = 0
  for k, it in ipairs(items) do
    local e = it.e
    local step = steps[k]
    if step and step.gap then
      local id = "g" .. it.pos
      local label = ("── %s without an entry ──"):format(clock.gap_text(step.gap))
      rows[#rows + 1] = { type = "gap", id = id, label = label, ms = step.gap, src = e.src }
      groups.gaps[#groups.gaps + 1] =
        { id = id, label = clock.gap_text(step.gap), time = clock.text(e, set.tz, base) }
    end
    local node = nodes.entry(it.pos, e, ctx)
    s.nodes[node.id] = node
    local level = level_of(doc, e)
    local time = clock.text(e, set.tz, base)
    if set.tz == "utc" and e.t_ms and not e.offset_min then
      unzoned = unzoned + 1
    end
    local known = known_of(it.pos, e)
    local row = {
      type = "entry",
      id = node.id,
      pos = it.pos,
      src = e.src,
      src_end = e.src_end,
      file = e.file or vim.NIL,
      tag = (s.tags and e.file) and s.tags[e.file] or vim.NIL,
      time = time,
      kind = e.kind or "",
      level = e.level or vim.NIL,
      class = level or vim.NIL,
      source = (e.source and e.source ~= "") and M.short_source(e.source) or vim.NIL,
      text = e.text,
      note = e.note or vim.NIL,
      rep = e.rep and collapse.label(e.rep) or vim.NIL,
      delta = step and step.delta or vim.NIL,
      known = known or vim.NIL,
      expandable = node.expandable == true,
      pagesource = node.data.pagesource and true or false,
      request = (e.dir ~= nil or e.kind == "REQ" or e.kind == "RESP"),
    }
    rows[#rows + 1] = row
    local ref = { id = node.id, time = time, text = e.text }
    if is_error(level) then
      groups.errors[#groups.errors + 1] = ref
    end
    if level == "warn" then
      groups.warnings[#groups.warnings + 1] = ref
    end
    local ex = exception_of(e)
    if ex then
      groups.exceptions[#groups.exceptions + 1] = { id = node.id, time = time, text = ex }
    end
    if e.rep then
      groups.repeats[#groups.repeats + 1] =
        { id = node.id, time = time, text = row.rep .. "  " .. e.text }
    end
    for _, ki in ipairs(known or {}) do
      local list_k = known_rows[ki]
      if not list_k then
        list_k = {}
        known_rows[ki] = list_k
      end
      list_k[#list_k + 1] = ref
    end
  end
  if s.catalog then
    for ki, item in ipairs(s.catalog.items) do
      if known_rows[ki] then
        local g = catalog_item(item, ki)
        g.rows = known_rows[ki]
        groups.known[#groups.known + 1] = g
      end
    end
  end
  local filter = require("lib.nvim.logview.filter")
  return {
    kind = "casedesk-web.view",
    schema = M.SCHEMA,
    rows = rows,
    groups = groups,
    status = {
      shown = #items,
      total = #doc.entries,
      filter = filter.summary(h.stack),
      time = set.tz,
      unzoned = unzoned,
      mode = s.mode,
    },
  }
end

--- What a node of the view unfolds to, in the page source mode `mode`.
---@param p table  `{ ids = { ... }, mode? }`
---@return table
local function children(p)
  local s = need_open()
  if type(p) ~= "table" or type(p.ids) ~= "table" then
    bad("params.ids (a list) is needed")
  end
  if p.mode ~= nil then
    local pagesource = require("lib.lua.logview.pagesource")
    local ok = false
    for _, m in ipairs(pagesource.MODES) do
      ok = ok or m == p.mode
    end
    if not ok then
      bad("mode must be one of labelled, all, clickable")
    end
    s.mode = p.mode
  end
  local out = {}
  for _, id in ipairs(p.ids) do
    local node = s.nodes[id]
    if not node then
      bad("no node " .. tostring(id) .. " (view first)")
    end
    local kids = {}
    if type(node.children) == "function" then
      node.children(node, function(list)
        kids = list
      end)
    elseif type(node.children) == "table" then
      kids = node.children
    end
    local list = {}
    for k, n in ipairs(kids) do
      s.nodes[n.id] = n
      list[k] = node_out(n)
    end
    out[#out + 1] = { id = id, children = list }
  end
  return { kind = "casedesk-web.children", schema = M.SCHEMA, mode = s.mode, nodes = out }
end

--- The H1 of a file casedesk writes into a case (`render.headline` with the default `headline_format` of
--- casedesk.nvim): case, title, file name without extension.
M.HEADLINE_FORMAT = "# %s - `%s` - %s"

--- Columns of the timeline in an export (`integrations.timeline.EXPORT_COLUMNS` of casedesk.nvim).
M.EXPORT_COLUMNS = 24

--- The next `NN_` of a folder whose names are `taken` (`ui.add.next_nn_prefix`): one above the largest, `00` first.
---@param taken string[]
---@return string
local function next_nn(taken)
  local max_n = -1
  for _, name in ipairs(taken) do
    local n = type(name) == "string" and name:match("^(%d+)_")
    if n then
      max_n = math.max(max_n, tonumber(n) --[[@as integer]])
    end
  end
  return ("%02d"):format(max_n + 1)
end

--- The rows an unfolded node shows below its entry, as the reading copy's snapshot lists them (`view.snapshot`):
--- indented by depth, `- ` open, `+ ` closed, two spaces a leaf; only nodes in `open` are walked into.
---@param s CasedeskWeb.State
---@param node table
---@param unfolded table<string, true>
---@param depth integer  of the node's children (1 below an entry)
---@param out string[]
local function body_rows(s, node, unfolded, depth, out)
  local kids = {}
  if type(node.children) == "function" then
    node.children(node, function(list)
      kids = list
    end)
  elseif type(node.children) == "table" then
    kids = node.children
  end
  for _, n in ipairs(kids) do
    s.nodes[n.id] = n
    local is_open = unfolded[n.id] == true and n.expandable == true
    local mark = n.expandable and (is_open and "- " or "+ ") or "  "
    out[#out + 1] = string.rep("  ", depth - 1) .. mark .. n.label
    if is_open then
      body_rows(s, n, unfolded, depth + 1, out)
    end
  end
end

--- The reading copy as Markdown, as `:Case log export` files it in a case: what the page shows now (the settings of
--- `view`, the nodes in `open` unfolded, the timeline when `timeline`) under the case's H1, named as the next
--- `Research/NN_LogView.md` among the names `taken` there. `meta` is the case's `.case.json` (its title).
---@param p table  `{ time, repeats, filters, delta_ms, gap_minutes, open = { id }, timeline?, short, meta?, taken }`
---@param blobs string[]
---@return table  `{ dir = "Research", name, text }`
local function export_call(p, blobs)
  local s = need_open()
  if type(p) ~= "table" then
    bad("params are needed")
  end
  if type(p.short) ~= "string" or p.short == "" then
    bad("params.short (the case) is needed")
  end
  if type(p.taken) ~= "table" then
    bad("params.taken (the names in Research/) is needed")
  end
  local unfolded = {}
  for _, id in ipairs(type(p.open) == "table" and p.open or {}) do
    if type(id) == "string" then
      unfolded[id] = true
    end
  end
  local set = view_settings(p)
  local doc = s.doc
  local clock = require("lib.nvim.logview.clock")
  local items, h = view_items(s, set)
  local shown = {}
  for k, it in ipairs(items) do
    shown[k] = it.e
  end
  local steps = clock.steps(shown, set.delta_ms, set.gap_ms)
  local base = clock.base(doc.entries)

  local nodes = require("lib.nvim.logview.nodes")
  local ctx = node_ctx()
  local out_items, bodies = {}, {}
  for k, it in ipairs(items) do
    local e = it.e
    local step = steps[k]
    if step and step.gap then
      out_items[#out_items + 1] = { gap = step.gap }
    end
    out_items[#out_items + 1] = e.rep and { i = it.pos, n = e.rep.n, e = e } or { i = it.pos }
    local node = nodes.entry(it.pos, e, ctx)
    s.nodes[node.id] = node
    if unfolded[node.id] and node.expandable then
      local rows = {}
      body_rows(s, node, unfolded, 1, rows)
      bodies[it.pos] = rows
    end
  end

  local tl
  if p.timeline == true then
    local c = s.catalog
    -- inside the range and the filters, as the reading copy's timeline export (`integrations.timeline.model`)
    local all = {}
    for i, e in ipairs(doc.entries) do
      all[i] = { pos = i, e = e }
    end
    local t_items = s.range
        and (require("lib.lua.logview.range").apply(all, s.range, first_time(doc)))
      or all
    t_items = h:apply(t_items)
    tl = require("lib.lua.logview.timeline").build(t_items, {
      range = s.range,
      mode = s.range and s.range.mode or set.tz,
      base = first_time(doc),
      columns = M.EXPORT_COLUMNS,
      gap_ms = set.gap_ms,
      slow_ms = 5000,
      level_of = function(e)
        return level_of(doc, e)
      end,
      tag_of = s.tags and function(e)
        return e.file and s.tags[e.file] or nil
      end or nil,
      known = c and c.by_entry or nil,
      known_title = c and function(k)
        return c.items[k] and c.items[k].title or "?"
      end or nil,
    })
  end

  local filter = require("lib.nvim.logview.filter")
  local export = require("lib.lua.logview.export")
  local lines = export.document(doc, {
    bodies = bodies,
    items = out_items,
    time = function(e)
      return clock.text(e, set.tz, base)
    end,
    tz = set.tz,
    filter = filter.summary(h.stack),
    shown = #items,
    tag = s.tags and function(e)
      return e.file and s.tags[e.file] or nil
    end or nil,
    timeline = tl or nil,
    timeline_variant = tl and "table" or nil,
  })
  -- as `log_export`: the case's H1 first, the document's own heading becomes a line of text
  local name = doc.path:match("[^/\\]+$") or doc.path
  lines[1] = ("Lesekopie von `%s`"):format(name)
  local title = ""
  if p.meta ~= nil and p.meta ~= vim.NIL then
    local meta = blob(blobs, p.meta, "meta", true)
    title = meta and require("casedesk.web.cases").card(meta).title or ""
  end
  local taken = {}
  for _, n in ipairs(p.taken) do
    if type(n) == "string" then
      taken[#taken + 1] = n
    end
  end
  local stem = next_nn(taken) .. "_LogView"
  local head = M.HEADLINE_FORMAT:format(p.short, title, stem)
  return {
    kind = "casedesk-web.export",
    schema = M.SCHEMA,
    dir = "Research",
    name = stem .. ".md",
    text = head .. "\n\n" .. table.concat(lines, "\n"),
  }
end

--- An id for `text` not yet in `taken` (`catalog.new_id` of casedesk.nvim): lower case, runs of other characters
--- `-`, at most 60 characters, `-2`, `-3`, ... when taken.
---@param text string
---@param taken table<string, true>
---@return string
local function catalog_id(text, taken)
  local base = text:lower():gsub("[^%w]+", "-"):gsub("^%-+", ""):gsub("%-+$", "")
  if base == "" then
    base = "entry"
  end
  base = base:sub(1, 60)
  local id, n = base, 2
  while taken[id] do
    id = ("%s-%d"):format(base, n)
    n = n + 1
  end
  return id
end

--- The catalog file of a call (`p.blob`) as text. It must be UTF-8 already: its bytes are kept as they are.
---@param p table
---@param blobs string[]
---@return string
local function catalog_text(p, blobs)
  local bytes = type(p.blob) == "number" and blobs[p.blob] or nil
  if type(bytes) ~= "string" then
    bad("catalog: blob " .. tostring(p.blob) .. " is not there")
  end
  local text = blob(blobs, p.blob, "catalog")
  if text ~= bytes then
    bad("the catalog is not UTF-8: change it in Neovim")
  end
  return text
end

--- The fields of an entry as the page sends them, checked: `{ literal?, pattern?, title, explain?, severity, links?,
--- formats? }` (an empty text or list is left out; `catalog.parse` checks the rest when the file is read again).
---@param e table
---@return table
local function catalog_fields(e)
  local function str(key, need)
    local v = e[key]
    if v == nil or v == vim.NIL or v == "" then
      if need then
        bad("entry." .. key .. " is needed")
      end
      return nil
    end
    if type(v) ~= "string" then
      bad("entry." .. key .. " must be text")
    end
    return v
  end
  local function strings(key)
    local v = e[key]
    if v == nil or v == vim.NIL then
      return nil
    end
    if type(v) ~= "table" then
      bad("entry." .. key .. " must be a list")
    end
    local out = {}
    for _, s in ipairs(v) do
      if type(s) ~= "string" then
        bad("entry." .. key .. " holds text only")
      end
      if s ~= "" then
        out[#out + 1] = s
      end
    end
    return #out > 0 and out or nil
  end
  return {
    literal = str("literal"),
    pattern = str("pattern"),
    title = str("title", true),
    explain = str("explain"),
    severity = str("severity") or "warn",
    links = strings("links"),
    formats = strings("formats"),
  }
end

--- A new entry of the catalog ("als bekannt markieren …"): the block `catalog.render` writes, appended to the
--- catalog file as it was read (`blob`), checked by reading the whole file again with `catalog.parse` -- the entry
--- must be there and nothing else may change.
---@param p table  `{ blob, entry = { literal? | pattern?, title, explain?, severity?, links?, formats? }, added }`
---@param blobs string[]
---@return table  `{ id, text }`
local function catalog_entry(p, blobs)
  if type(p) ~= "table" or type(p.entry) ~= "table" then
    bad("params.entry is needed")
  end
  local text = catalog_text(p, blobs)
  if type(p.added) ~= "string" or not p.added:match("^%d%d%d%d%-%d%d%-%d%d$") then
    bad("params.added (YYYY-MM-DD) is needed")
  end
  local catalog = require("casedesk.logview.core.catalog")
  local before, problems_before = catalog.parse(text, "log-patterns.conf")
  local taken = {}
  for _, it in ipairs(before) do
    taken[it.id] = true
  end
  local item = catalog_fields(p.entry)
  item.added = p.added
  item.id = catalog_id(item.title, taken)
  local block = catalog.render(item)
  -- a file whose last line has no newline would glue it to the block (`log_catalog.append`)
  local sep = (text ~= "" and text:sub(-1) ~= "\n") and "\n\n" or "\n"
  local new = text .. sep .. table.concat(block, "\n") .. "\n"
  local after, problems_after = catalog.parse(new, "log-patterns.conf")
  if #problems_after > #problems_before then
    -- the problem the new block brings, without the file's name and line
    bad((problems_after[#problems_after]:gsub("^[^:]*:%d+: ", "")))
  end
  if #after ~= #before + 1 or after[#after].id ~= item.id then
    bad("the entry is not read back from the catalog")
  end
  return { kind = "casedesk-web.catalog_entry", schema = M.SCHEMA, id = item.id, text = new }
end

--- An entry as `catalog.render` writes it, for comparing two entries (render writes the fields, not where the block
--- stands in the file).
---@param item table
---@return string
local function catalog_block(item)
  return table.concat(require("casedesk.logview.core.catalog").render(item), "\n")
end

--- An entry of the catalog changed ("Eintrag ändern …"): the lines of its block (`line` .. `last_line` of
--- `catalog.parse`) replaced by the block `catalog.render` writes for the new fields, in the catalog file as it was
--- read (`blob`). The id, `added`, `task` and `ticket` stay. Checked by reading the whole file again: the same entries
--- in the same order, this one with the new fields, every other one as it was.
---@param p table  `{ blob, id, entry = { literal? | pattern?, title, explain?, severity?, links?, formats? } }`
---@param blobs string[]
---@return table  `{ id, text }`
local function catalog_change(p, blobs)
  if type(p) ~= "table" or type(p.entry) ~= "table" then
    bad("params.entry is needed")
  end
  if type(p.id) ~= "string" or p.id == "" then
    bad("params.id is needed")
  end
  local text = catalog_text(p, blobs)
  local catalog = require("casedesk.logview.core.catalog")
  local before, problems_before = catalog.parse(text, "log-patterns.conf")
  local at
  for i, it in ipairs(before) do
    if it.id == p.id then
      at = i
    end
  end
  if not at then
    bad(("[%s] is not in the catalog (anymore)"):format(p.id))
  end
  local old = before[at]
  local item = catalog_fields(p.entry)
  item.id, item.added, item.task, item.ticket = old.id, old.added, old.task, old.ticket

  local lines = {}
  for line in (text .. "\n"):gmatch("([^\n]*)\n") do
    lines[#lines + 1] = line
  end
  -- the text ends with its newline: the loop above gives one empty line more, which stays out
  local ends_with_newline = text:sub(-1) == "\n"
  if ends_with_newline then
    lines[#lines] = nil
  end
  -- What the new block cannot keep stops the change: a comment between the keys or after a value, a broken line.
  -- A line the old entry's own block holds (spaces aside) is kept, a `#` in a value or in a long text included.
  local function bare(l)
    return (l:gsub("%s", ""))
  end
  local kept, broken = {}, {}
  for _, l in ipairs(catalog.render(old)) do
    kept[bare(l)] = true
  end
  -- render writes a text of one line inline: the lines of each text, as they stood between `"""`
  for _, v in pairs(old) do
    if type(v) == "string" then
      for l in (v .. "\n"):gmatch("([^\n]*)\n") do
        kept[bare(l)] = true
      end
    end
  end
  for _, pr in ipairs(problems_before) do
    local n = tonumber(pr:match("^[^:]*:(%d+): "))
    if n then
      broken[n] = true
    end
  end
  for i = old.line, old.last_line do
    local l = bare(lines[i])
    if broken[i] or (l:find("#", 1, true) and not kept[l]) then
      bad(
        ("line %d of [%s] would be lost (a comment or a broken line): change it in the file"):format(
          i,
          old.id
        )
      )
    end
  end
  -- a file with CRLF keeps its line ends; the block of render has none of its own
  local eol = text:find("\r\n", 1, true) and "\r" or ""
  local out = {}
  for i = 1, old.line - 1 do
    out[#out + 1] = lines[i]
  end
  for _, l in ipairs(catalog.render(item)) do
    out[#out + 1] = l .. eol
  end
  for i = old.last_line + 1, #lines do
    out[#out + 1] = lines[i]
  end
  local new = table.concat(out, "\n") .. (ends_with_newline and "\n" or "")

  local after, problems_after = catalog.parse(new, "log-patterns.conf")
  if #problems_after > #problems_before then
    bad((problems_after[#problems_after]:gsub("^[^:]*:%d+: ", "")))
  end
  local same = #after == #before
  for i = 1, same and #after or 0 do
    local want = i == at and catalog_block(item) or catalog_block(before[i])
    if catalog_block(after[i]) ~= want then
      same = false
    end
  end
  if not same then
    bad("the entry is not read back from the catalog as changed")
  end
  return { kind = "casedesk-web.catalog_change", schema = M.SCHEMA, id = item.id, text = new }
end

--- The original lines of an entry (`entry`, its row's id), or `from` .. `to` of file `file` (1 without one), at most
--- `MAX_ORIGINAL`. An entry of a compose log holds lines that are not next to each other: `numbers` names each line
--- given, `count` how many there are. Asked for one entry at a time: `own_lines.ranges` of a folded run reads the whole
--- log, which is too much for every row of the view.
---@param p table  `{ entry }` or `{ from, to, file? }`
---@return table
local function original(p)
  local s = need_open()
  local ranges, f
  if type(p) == "table" and type(p.entry) == "string" then
    local node = s.nodes[p.entry]
    local e = node and node.data and node.data.entry
    if not e then
      bad("no entry " .. p.entry)
    end
    ranges, f = require("lib.lua.logview.own_lines").ranges(s.doc, e), e.file or 1
  elseif type(p) ~= "table" or type(p.from) ~= "number" or type(p.to) ~= "number" then
    bad("params.entry or params.from and params.to are needed")
  else
    ranges, f = { { math.floor(p.from), math.floor(p.to) } }, p.file or 1
  end
  local text = s.texts[f]
  if not text then
    bad("no file " .. tostring(f))
  end
  local lines = s.lines[f]
  if not lines then
    lines = require("lib.lua.logview.entries").lines(text)
    s.lines[f] = lines
  end
  local out, numbers, count = {}, {}, 0
  for _, r in ipairs(ranges) do
    local from, to = math.max(1, r[1]), math.min(#lines, r[2])
    count = count + math.max(0, to - from + 1)
    for i = from, math.min(to, from + M.MAX_ORIGINAL - #out - 1) do
      out[#out + 1], numbers[#numbers + 1] = lines[i], i
    end
  end
  return {
    kind = "casedesk-web.original",
    schema = M.SCHEMA,
    file = f,
    name = s.doc.files and s.doc.files[f] and s.doc.files[f].path or s.doc.path,
    from = numbers[1] or math.max(1, ranges[1][1]),
    to = numbers[#numbers] or math.min(#lines, ranges[#ranges][2]),
    total = #lines,
    count = count,
    numbers = numbers,
    lines = out,
  }
end

--- Most hunks `log_diff` hands out, and most lines of a side of one hunk (the rest is counted, not sent).
M.MAX_DIFF_HUNKS = 500
M.MAX_DIFF_LINES = 200

--- The lines `from` .. `from + count - 1` of a side, at most `MAX_DIFF_LINES`: `{ text, entry?, line? }` each (a log
--- side names the entry a line is and the line of the log it starts on).
---@param side table  `Casedesk.Web.LogdiffSide`
---@param from integer
---@param count integer
---@return table[] lines
---@return integer more  lines left out
local function diff_lines(side, from, count)
  local out = {}
  for i = from, from + math.min(count, M.MAX_DIFF_LINES) - 1 do
    out[#out + 1] = side.src and { text = side.lines[i], entry = i, line = side.src[i] }
      or { text = side.lines[i] }
  end
  return out, count - #out
end

--- `:Case log diff` (`casedesk.web.logdiff`): two logs compared one line per entry (`op = "files"`), or two entries
--- of the open log in full (`op = "entries"`, by their position as `view` hands it out), ids, times and numbers masked
--- (`bounds`: the bounds of a page source too). The hunks in the order of the logs, each with its lines.
---@param p table  `{ op = "files", logs = { { name, blob }, { name, blob } }, bounds? }`
---  or `{ op = "entries", entries = { pos, pos }, bounds? }`
---@param blobs string[]
---@return table  `{ names, sizes, counts, capped, hunks, more }`; a hunk `{ kind, a_start, a_count, b_start, b_count,
---  left, right, left_more, right_more }`
local function log_diff(p, blobs)
  if type(p) ~= "table" then
    bad("params are needed")
  end
  local logdiff = require("casedesk.web.logdiff")
  local opts = { bounds = p.bounds == true }
  local sides, names = {}, {}
  if p.op == "files" then
    if type(p.logs) ~= "table" or #p.logs ~= 2 then
      bad("params.logs (two logs) is needed")
    end
    local doc_mod = require("casedesk.logview.doc")
    for i, l in ipairs(p.logs) do
      if type(l) ~= "table" or type(l.name) ~= "string" or l.name == "" then
        bad(("logs[%d].name is needed"):format(i))
      end
      local name = l.name:match("[^/\\]+$") or l.name
      local doc = doc_mod.build(blob(blobs, l.blob, "logs[" .. i .. "]"), name)
      sides[i] = logdiff.doc_side(doc, opts)
      names[i] = name
    end
  elseif p.op == "entries" then
    local s = need_open()
    if type(p.entries) ~= "table" or #p.entries ~= 2 then
      bad("params.entries (two positions) is needed")
    end
    for i, pos in ipairs(p.entries) do
      local e = type(pos) == "number" and s.doc.entries[pos] or nil
      if not e then
        bad(("entries[%d]: no entry %s"):format(i, tostring(pos)))
      end
      sides[i] = logdiff.entry_side(e, opts)
      -- as Neovim names a side: the file, the line the entry starts on, its kind
      local f = s.doc.files and s.doc.files[e.file or 1]
      local file = f and f.path or s.doc.path
      names[i] = ("%s:%d %s"):format(file:match("[^/\\]+$") or file, e.src, e.kind or "")
    end
  else
    bad("params.op is files or entries")
  end
  local r = logdiff.compare(sides[1], sides[2])
  local hunks = {}
  for i = 1, math.min(#r.hunks, M.MAX_DIFF_HUNKS) do
    local h = r.hunks[i]
    local left, left_more = diff_lines(sides[1], h[1], h[2])
    local right, right_more = diff_lines(sides[2], h[3], h[4])
    hunks[i] = {
      kind = (h[2] > 0 and h[4] > 0) and "changed" or h[2] > 0 and "left" or "right",
      a_start = h[1],
      a_count = h[2],
      b_start = h[3],
      b_count = h[4],
      left = left,
      right = right,
      left_more = left_more,
      right_more = right_more,
    }
  end
  return {
    kind = "casedesk-web.log_diff",
    schema = M.SCHEMA,
    op = p.op,
    names = names,
    sizes = { #sides[1].lines, #sides[2].lines },
    counts = r.counts,
    capped = r.capped,
    hunks = hunks,
    more = #r.hunks - #hunks,
  }
end

--- One entry for the engine check: its head row and how many lines it unfolds to.
---@param e Casedesk.Logview.Entry
---@param normalize table
---@return table
local function entry_view(e, normalize)
  local unfolded = 0
  for _, part in ipairs(e.body or {}) do
    unfolded = unfolded + #normalize.part_lines(part, nil, "")
  end
  return {
    line = e.src,
    line_end = e.src_end,
    time = e.time or vim.NIL,
    t_ms = e.t_ms or vim.NIL,
    kind = e.kind,
    level = e.level or vim.NIL,
    source = e.source or vim.NIL,
    text = e.text,
    note = e.note or vim.NIL,
    parts = #(e.body or {}),
    unfolded = unfolded,
  }
end

--- The reading copy of one log text in one piece (the engine check).
---@param text string
---@param name string
---@return table
function M.reading_copy(text, name)
  local doc = require("casedesk.logview.doc").build(text, name)
  local normalize = require("lib.lua.logview.normalize")
  local entries = {}
  for i, e in ipairs(doc.entries) do
    entries[i] = entry_view(e, normalize)
  end
  return {
    kind = "casedesk-web.reading_copy",
    schema = M.SCHEMA,
    path = doc.path,
    format = doc.format.id,
    label = doc.format.label,
    known = doc.known,
    -- three decimals: a float's last digits differ between LuaJIT and Lua 5.4 in text
    confidence = doc.confidence and string.format("%.3f", doc.confidence) or vim.NIL,
    lines = doc.lines,
    bytes = doc.bytes,
    entries = entries,
    normalized = normalize.doc_lines(doc),
  }
end

--- Where the page looks for cases below the root of the work repo (`casedesk.web.cases`).
---@return table
local function case_layout()
  local cases = require("casedesk.web.cases")
  return {
    kind = "casedesk-web.case_layout",
    schema = M.SCHEMA,
    areas = cases.areas(),
    meta = cases.META,
    mark_out = cases.MOVE_OUT,
    recent = cases.RECENT,
  }
end

--- One case as the page gets it.
---@param c Casedesk.Web.Case
---@return table
local function case_out(c)
  return {
    area = c.area,
    state = c.state,
    short = c.short,
    title = c.title or vim.NIL,
    company = c.company or vim.NIL,
    touched = c.touched or vim.NIL,
    problem = c.problem or vim.NIL,
    -- when the case was taken on, as the sidecar says it: what the counts of the monthly goal start from (`goal`)
    created = c.created or vim.NIL,
  }
end

--- The cases of each day over a range, the three ways the monthly goal counts them and the time worked
--- (`casedesk.web.goal`). The page gives the cases it read (with `created`), the worklog files it may read as blobs,
--- and the UTC offset of each day from its own clock.
---@param p table  `{ since, until, today?, offset?, offsets?, cases, worklogs? = { blob }, target, areas?, holidays? }`
---@param blobs string[]
---@return table
local function goal_of(p, blobs)
  if type(p) ~= "table" or type(p.cases) ~= "table" then
    bad("params.cases (a list) is needed")
  end
  local worklogs = {}
  for i, n in ipairs(type(p.worklogs) == "table" and p.worklogs or {}) do
    worklogs[i] = blob(blobs, n, "worklogs[" .. i .. "]")
  end
  local function opt(v)
    if v == vim.NIL then
      return nil
    end
    return v
  end
  local r, err = require("casedesk.web.goal").series({
    since = p.since,
    ["until"] = p["until"],
    today = opt(p.today),
    offset = opt(p.offset),
    offsets = opt(p.offsets),
    cases = p.cases,
    worklogs = worklogs,
    target = opt(p.target),
    areas = opt(p.areas),
    holidays = opt(p.holidays),
  })
  if not r then
    bad(tostring(err))
  end
  return {
    kind = "casedesk-web.goal",
    schema = M.SCHEMA,
    since = r.since,
    ["until"] = r["until"],
    days = r.days,
    months = r.months,
    totals = r.totals,
    worklog_since = r.worklog_since or vim.NIL,
    band = r.band,
  }
end

--- The timeline of the open log (`lib.lua.logview.timeline`, built as op `logview` of `casedesk.web.api` builds it:
--- gaps from 5 minutes, slow requests from 5 seconds): columns with their counts, a lane per log of a merge, the events
--- (errors, known messages of the catalog, gaps, sessions, slow requests) with the position of their entry. The levels
--- are the reading copy's (`level_of`), the known messages the catalog's of the open log. `nil` (`vim.NIL`) when no
--- entry has a time.
---@param p table|nil  `{ tz? = "original"|"utc"|"relative", columns? }`
---@return table
local function timeline_call(p)
  local s = need_open()
  local range = require("lib.lua.logview.range")
  local timeline = require("lib.lua.logview.timeline")
  p = type(p) == "table" and p or {}
  local mode = (p.tz == nil or p.tz == vim.NIL) and "original" or p.tz
  if not range.valid_mode(mode) then
    bad("params.tz must be original, utc or relative")
  end
  local columns = (p.columns == nil or p.columns == vim.NIL) and 60 or p.columns
  if type(columns) ~= "number" or columns ~= math.floor(columns) or columns < 1 then
    bad("params.columns must be a whole number of columns")
  end
  local doc = s.doc
  local base = first_time(doc)
  local items = {}
  for i, e in ipairs(doc.entries) do
    items[i] = { pos = i, e = e }
  end
  -- inside the range, on its clock (as op `logview`): a click on a column zooms in
  if s.range then
    items = (range.apply(items, s.range, base))
    mode = s.range.mode
  end
  local c = s.catalog
  local t = timeline.build(items, {
    range = s.range,
    mode = mode,
    base = base,
    columns = columns,
    gap_ms = 5 * 60000,
    slow_ms = 5000,
    level_of = function(e)
      return level_of(doc, e)
    end,
    tag_of = s.tags and function(e)
      return e.file and s.tags[e.file] or nil
    end or nil,
    known = c and c.by_entry or nil,
    known_title = c and function(k)
      return c.items[k] and c.items[k].title or ("catalog item " .. k)
    end or nil,
  })
  return { kind = "casedesk-web.timeline", schema = M.SCHEMA, timeline = t or vim.NIL }
end

--- The time range of the open log (`gz` in Neovim, `lib.lua.logview.range`): a text as the core reads it
--- (`00:00-01:00`, `24:00-25:00`, `2026-10-30 23:00..`, `+2h` from the entry `cursor`), or the bounds of a column of
--- the timeline (`from`, `to` in ms on the clock of `tz`); `clear` takes it away. `view` and `timeline` show only the
--- entries inside it until the next `open`. A text the core cannot read is `bad_request` with its reason.
---@param p table|nil  `{ text?, cursor?, from?, to?, tz?, clear? }`
---@return table
local function range_call(p)
  local s = need_open()
  local range = require("lib.lua.logview.range")
  p = type(p) == "table" and p or {}
  if p.clear == true then
    s.range = nil
    return { kind = "casedesk-web.range", schema = M.SCHEMA, range = vim.NIL }
  end
  local mode = (p.tz == nil or p.tz == vim.NIL) and "original" or p.tz
  if not range.valid_mode(mode) then
    bad("params.tz must be original, utc or relative")
  end
  local doc = s.doc
  local base = first_time(doc)
  local r
  if type(p.text) == "string" then
    local cursor = type(p.cursor) == "number" and doc.entries[p.cursor] or nil
    local err
    r, err = range.parse(p.text, range.context(doc.entries, mode, base, cursor))
    if not r then
      bad(tostring(err))
    end
  elseif
    type(p.from) == "number"
    and type(p.to) == "number"
    and p.from == math.floor(p.from)
    and p.to == math.floor(p.to)
    and p.to > p.from
  then
    r = {
      from = p.from,
      to = p.to,
      mode = mode,
      text = "",
      undated = range.undated(doc.entries) or nil,
    }
  else
    bad("params.text, or params.from and params.to (whole ms, from before to), is needed")
  end
  s.range = r
  local items = {}
  for i, e in ipairs(doc.entries) do
    items[i] = { pos = i, e = e }
  end
  local kept = range.apply(items, r, base)
  return {
    kind = "casedesk-web.range",
    schema = M.SCHEMA,
    range = {
      from = r.from or vim.NIL,
      to = r.to or vim.NIL,
      mode = r.mode,
      label = range.label(r),
      kept = #kept,
      total = #doc.entries,
    },
  }
end

--- The most days one call of `time_blocks` cuts (a free range of the work time view).
M.MAX_TIME_DAYS = 62

--- The worklog of a range of days as calendar entries (`casedesk.worklog.blocks`, `time-blocks/1`): the document tasks
--- imports, the minutes per type, and per entry the case it belongs to (`AREA/short`, for the page's click; not part
--- of the document). The page gives the worklog files it may read as blobs and the UTC offset of each day from its own
--- clock; titles are the core's (`SAP 1571772`), never a case's title or company.
---@param p table  `{ since, until, offset?, offsets?, tz?, mode?, away?, breaks?, notes?, worklogs = { blob } }`
---@param blobs string[]
---@return table
local function time_blocks(p, blobs)
  if type(p) ~= "table" then
    bad("params are needed")
  end
  local blocks = require("casedesk.worklog.blocks")
  local record = require("casedesk.worklog.record")
  local first, last = blocks.day_number(tostring(p.since)), blocks.day_number(tostring(p["until"]))
  if not first or not last or last < first then
    bad("params.since and params.until must be days YYYY-MM-DD, since not after until")
  end
  if last - first + 1 > M.MAX_TIME_DAYS then
    bad(("at most %d days at once"):format(M.MAX_TIME_DAYS))
  end
  local days = {}
  for n = first, last do
    days[#days + 1] = blocks.civil(n)
  end
  local function opt(v)
    if v == vim.NIL then
      return nil
    end
    return v
  end
  -- the worklog: every file's records in time order (the order of the files breaks a tie), as `casedesk.web.goal`
  local records, size = {}, 0
  for i, n in ipairs(type(p.worklogs) == "table" and p.worklogs or {}) do
    local text = blob(blobs, n, "worklogs[" .. i .. "]")
    size = size + #text
    if size > require("casedesk.web.goal").MAX_WORKLOG then
      bad("the worklog is larger than the door reads")
    end
    for _, r in ipairs(record.decode_text(text)) do
      records[#records + 1] = { i = #records + 1, r = r }
    end
  end
  table.sort(records, function(a, b)
    if a.r.t ~= b.r.t then
      return a.r.t < b.r.t
    end
    return a.i < b.i
  end)
  local since = nil
  local by_tag = {}
  for i, x in ipairs(records) do
    records[i] = x.r
    since = since and math.min(since, x.r.t) or x.r.t
    local area, short = tostring(x.r.case or ""):match("^([^/]+)/(.+)$")
    if area then
      by_tag[require("casedesk.task_rules").case_tag({ area = area, short = short })] = x.r.case
    end
  end
  local doc, err = blocks.doc(records, {
    days = days,
    offset = opt(p.offset),
    offsets = opt(p.offsets),
    tz = type(p.tz) == "string" and p.tz or nil,
    mode = opt(p.mode),
    away = p.away == true,
    breaks = p.breaks == true,
    notes = p.notes == true,
  })
  if not doc then
    bad(tostring(err))
  end
  local cases = {}
  for i, e in ipairs(doc.entries) do
    cases[i] = (e.tags and e.tags[1] and by_tag[e.tags[1]]) or vim.NIL
  end
  local worklog_since = vim.NIL
  if since then
    -- the first day of the worklog in the zone of the first day asked for (a note in the view, nothing counted)
    local off = (type(p.offsets) == "table" and p.offsets[days[1]]) or p.offset or 0
    if type(off) ~= "number" then
      off = 0
    end
    worklog_since = blocks.civil(math.floor((since + off * 60) / 86400))
  end
  return {
    kind = "casedesk-web.time_blocks",
    schema = M.SCHEMA,
    doc = doc,
    cases = cases,
    minutes = blocks.minutes(doc),
    worklog_since = worklog_since,
  }
end

--- The sums of entries as the page shows them (after its changes, with the hand-written ones): per type over all of
--- them, and the work time of each day. The rule is the core's (`blocks.minutes`): a minute two entries of one type and
--- day share counts once. A work entry for the whole day counts 24 hours.
---@param p table  `{ entries }`, entries of `time-blocks/1`
---@return table `{ kind, total = { [type] = minutes }, days = { [date] = minutes of work } }`
local function time_minutes(p)
  if type(p) ~= "table" or type(p.entries) ~= "table" then
    bad("entries are needed")
  end
  local blocks = require("casedesk.worklog.blocks")
  local all, per_day = {}, {}
  for _, e in ipairs(p.entries) do
    if type(e) == "table" and type(e.date) == "string" then
      if e.all_day and e.type == "work" then
        e = { type = e.type, date = e.date, start = "00:00", ["end"] = "24:00" }
      end
      all[#all + 1] = e
      per_day[e.date] = per_day[e.date] or {}
      table.insert(per_day[e.date], e)
    end
  end
  local days = {}
  for date, entries in pairs(per_day) do
    days[date] = blocks.minutes({ entries = entries }).work or 0
  end
  return { kind = "casedesk-web.time_minutes", total = blocks.minutes({ entries = all }), days = days }
end

--- The SLA levels of sla.html: the shipped ones of casedesk.nvim (`casedesk.sla.defaults`) of one SLA profile (`sap`,
--- `gold`, `platinum`; docs/SLA.md "Profile" of casedesk.nvim) with the page's own values laid over them (`{ [digit]
--- = { first_response?, cadence?, fix? } }`, seconds, as `casedesk.sla.settings` keeps them in Neovim; `false`: this
--- level has no such clock); a value that is neither is left out.
---@param overrides any
---@param profile any  the profile, `sap` when none is named
---@return table<string, table> levels
---@return table hours  the business hours
---@return table<string, boolean> changed
local function sla_levels(overrides, profile)
  local shipped = require("casedesk.sla.defaults").build()
  local lt = require("casedesk.sla.level_text")
  if profile ~= nil and profile ~= vim.NIL and not shipped.profiles[profile] then
    bad(("no SLA profile %s (%s)"):format(
      tostring(profile),
      table.concat(require("casedesk.sla.defaults").PROFILES, ", ")
    ))
  end
  local base = shipped.profiles[(profile ~= nil and profile ~= vim.NIL) and profile or "sap"]
  local levels, changed = {}, {}
  for digit, level in pairs(base) do
    local copy = {}
    for k, v in pairs(level) do
      copy[k] = v
    end
    local ov = type(overrides) == "table" and overrides[digit] or nil
    changed[digit] = false
    if type(ov) == "table" then
      if lt.seconds_ok(ov.first_response) then
        copy.first_response, changed[digit] = ov.first_response, true
      elseif ov.first_response == false then
        copy.first_response, changed[digit] = nil, true
      end
      if lt.seconds_ok(ov.fix) then
        copy.fix, changed[digit] = ov.fix, true
      elseif ov.fix == false then
        copy.fix, changed[digit] = nil, true
      end
      if ov.cadence == false or (type(ov.cadence) == "table" and next(ov.cadence) == nil) then
        copy.cadence, changed[digit] = {}, true
      elseif type(ov.cadence) == "table" and lt.seconds_ok(ov.cadence[1]) then
        copy.cadence = { ov.cadence[1] }
        if lt.seconds_ok(ov.cadence[2]) then
          copy.cadence[2] = ov.cadence[2]
        end
        changed[digit] = true
      end
    end
    -- a level that ships without a fix (SAP, Gold, Platinum) has no window for one either: an own fix counts in the
    -- level's own, else the core reads a nil window and every row of that priority is an error
    if copy.fix and not copy.fix_window then
      copy.fix_window = copy.window
    end
    levels[digit] = copy
  end
  return levels, shipped.business_hours, changed
end

--- The own SLA values of sla.html, written and read as Neovim writes them (`casedesk.sla.level_text`):
--- - `op = "list"`, `overrides`: per priority its label, its values as one line (`4h 3d/14d 6w`) and whether they are
---   the page's own;
--- - `op = "parse"`, `text`: a line as typed, as seconds (`bad_request` with the reason of the core);
--- - `op = "import"`, `blob`: an `sla-dashboard.json` of Neovim, field by field: the values, the warning threshold and
---   the view (a field that is wrong is left out, as `casedesk.sla.settings` reads the file).
---@param p table
---@param blobs string[]
---@return table
local function sla_levels_call(p, blobs)
  if type(p) ~= "table" then
    bad("params are needed")
  end
  local lt = require("casedesk.sla.level_text")
  local out = { kind = "casedesk-web.sla_levels", schema = M.SCHEMA }
  if p.op == "list" then
    local levels, hours, changed = sla_levels(p.overrides, p.profile)
    out.levels = {}
    -- "0": SAP's Sev 0 (no other profile has it)
    for _, digit in ipairs({ "0", "1", "2", "3", "4" }) do
      local level = levels[digit]
      if level then
        out.levels[#out.levels + 1] = {
          digit = digit,
          label = level.label,
          text = lt.format_level(level, hours),
          changed = changed[digit],
        }
      end
    end
  elseif p.op == "parse" then
    local _, hours = sla_levels(nil)
    local level, err = lt.parse_level(type(p.text) == "string" and p.text or "", hours)
    if not level then
      bad(tostring(err))
    end
    -- a clock typed as `-` comes back as false: JSON has no "absent" a page could keep apart from "not changed"
    out.level = {
      first_response = level.first_response or false,
      fix = level.fix or false,
      cadence = (level.cadence and level.cadence[1]) and level.cadence or false,
    }
  elseif p.op == "import" then
    local text = blob(blobs, p.blob, "import")
    local ok, raw = pcall(vim.json.decode, text)
    -- an object: a JSON list is a table in Lua too
    if not ok or type(raw) ~= "table" or (next(raw) ~= nil and vim.islist(raw)) then
      bad("the file is no JSON object (sla-dashboard.json of Neovim)")
    end
    ---@param saved any
    ---@param profile string
    ---@return table
    local function own_of(saved, profile)
      local own = {}
      if type(saved) ~= "table" then
        return own
      end
      local levels, _, changed = sla_levels(saved, profile)
      for digit, yes in pairs(changed) do
        if yes then
          local l = levels[digit]
          own[digit] = {
            first_response = l.first_response or false,
            cadence = (l.cadence and l.cadence[1]) and l.cadence or false,
            fix = l.fix or false,
          }
        end
      end
      return own
    end
    out.overrides = own_of(raw.sla, "sap")
    -- the other profiles (`profiles` of casedesk.sla.settings), and the profile chosen there for all areas
    local profiles = {}
    if type(raw.profiles) == "table" then
      for _, name in ipairs(require("casedesk.sla.defaults").PROFILES) do
        if name ~= "sap" and type(raw.profiles[name]) == "table" then
          local own = own_of(raw.profiles[name], name)
          if next(own) then
            profiles[name] = own
          end
        end
      end
    end
    out.profiles = next(profiles) and profiles or vim.empty_dict()
    local shipped = require("casedesk.sla.defaults").build().profiles
    out.profile = (type(raw.profile) == "string" and shipped[raw.profile]) and raw.profile or vim.NIL
    out.warn_at = (type(raw.warn_at) == "number" and raw.warn_at > 0 and raw.warn_at < 1)
        and raw.warn_at
      or vim.NIL
    local v = type(raw.view) == "table" and raw.view or {}
    local kept = {}
    if type(v.priorities) == "table" then
      local picked = {}
      for _, d in ipairs(v.priorities) do
        if d == "1" or d == "2" or d == "3" or d == "4" then
          picked[#picked + 1] = d
        end
      end
      -- none of them one: no priorities taken (casedesk.sla.settings keeps the default then)
      if #picked > 0 then
        kept.priorities = picked
      end
    end
    if type(v.hide_waiting) == "boolean" then
      kept.hide_waiting = v.hide_waiting
    end
    if v.sort == "urgent" or v.sort == "priority" or v.sort == "company" then
      kept.sort = v.sort
    end
    out.view = kept
  else
    bad("params.op must be list, parse or import")
  end
  return out
end

--- The SLA file of casedesk.nvim (`sla_file`, `SLA_Times.md` of the work repo) in the tab SLA-Zeiten of sla.html,
--- read and changed by the core (`casedesk.sla.file`):
--- - `op = "tables"`, `blob`: its tables as written, every section's (`tables`), and the rows the clocks cannot read
---   (`problems` of `parse`, `Zeile N: why`);
--- - `op = "set"`, `blob`, `line`, `col`, `value`: the text with that one cell set (`set_cell`: checked as its column
---   is read, only that line written anew), and its tables and problems again; `bad_request` with the reason of the
---   core when the value is not taken. The page writes the text back itself.
---@param p table
---@param blobs string[]
---@return table
local function sla_file_call(p, blobs)
  if type(p) ~= "table" then
    bad("params are needed")
  end
  local file = require("casedesk.sla.file")
  local text = blob(blobs, p.blob, "sla_file")
  local _, hours = sla_levels(nil)
  local from, to = tonumber(hours and hours.from) or 8, tonumber(hours and hours.to) or 18
  local business_day = math.max(1, to - from) * 3600
  local out = { kind = "casedesk-web.sla_file", schema = M.SCHEMA }
  if p.op == "set" then
    local changed, why = file.set_cell(text, p.line, p.col, p.value, business_day)
    if not changed then
      bad(tostring(why))
    end
    text = changed
    out.text = text
  elseif p.op ~= "tables" then
    bad("params.op must be tables or set")
  end
  out.tables = file.tables(text)
  out.problems = file.parse(text, business_day).problems
  return out
end

--- The SLA profile the cases of an area count by when the page names none (`areas[].sla_profile` of
--- `casedesk.config.DEFAULTS`, which the core bundle does not carry; test/engine.test.mjs keeps the two equal).
local AREA_PROFILE = { SAP = "sap", CS = "gold" }

--- The request of the core (`casedesk.web.sla`) from the params of door `sla` or `sla_report`: the cases with
--- their blobs decoded, the levels with the own values laid over. Without a `profile` the `area` of the cases
--- decides it (casedesk.html, which shows one case of a known area); with neither the core takes `sap`.
---@param p table
---@param blobs string[]
---@return table
local function sla_request(p, blobs)
  if type(p) ~= "table" or type(p.cases) ~= "table" then
    bad("params.cases (a list) is needed")
  end
  local function opt(v)
    if v == vim.NIL then
      return nil
    end
    return v
  end
  local cases = {}
  for i, c in ipairs(p.cases) do
    if type(c) ~= "table" or (type(c.id) ~= "string" and type(c.id) ~= "number") then
      bad(("cases[%d] must be { id, sidecar, stream? }"):format(i))
    end
    local out = { id = tostring(c.id) }
    if opt(c.sidecar) ~= nil then
      -- not a text: an empty sidecar, which the core names as a row with its error
      out.sidecar = blob(blobs, c.sidecar, "cases[" .. i .. "].sidecar", true) or ""
    end
    if opt(c.stream) ~= nil then
      out.stream_text = blob(blobs, c.stream, "cases[" .. i .. "].stream", true)
    end
    cases[i] = out
  end
  local profile = opt(p.profile)
  if profile == nil and type(opt(p.area)) == "string" then
    profile = AREA_PROFILE[p.area]
  end
  -- own values (`overrides`, door `sla_levels`): the shipped levels with them laid over, and their business hours
  local levels, hours = opt(p.levels), opt(p.business_hours)
  if opt(p.overrides) ~= nil then
    levels, hours = sla_levels(p.overrides, profile)
  end
  return {
    now = p.now,
    zone = p.zone,
    cases = cases,
    levels = levels,
    business_hours = hours,
    warn_at = opt(p.warn_at),
    sla_file_sections = opt(p.sla_file_sections),
    view = opt(p.view),
    profile = profile,
    window = opt(p.window),
  }
end

--- A function of the core (`casedesk.web.sla`) over a request; its error as a bad request.
---@param name "run"|"report"
---@param req table
---@return table
local function sla_core(name, req)
  local ok, r = pcall(require("casedesk.web.sla")[name], req)
  if not ok then
    -- without the "file:line: " Lua puts in front of a message
    bad((tostring(r):gsub("^[^\n]-:%d+: ", "")))
  end
  return r
end

--- The SLA dashboard of sla.html: op `sla` of the core (`casedesk.web.sla`, the reckoning of `:Cases sla`) over the
--- cases the page read. Each sidecar and stream comes as a blob and is decoded as a log is read (UTF-8, UTF-16,
--- Windows-1252); a sidecar that is no text becomes a row with its error, a stream that is none is left out.
---@param p table  `{ now, zone, cases = { { id, sidecar = blob, stream? = blob } }, levels?, business_hours?,
---  warn_at?, sla_file_sections?, view?, profile?, area? }`
---@param blobs string[]
---@return table
local function sla_call(p, blobs)
  local r = sla_core("run", sla_request(p, blobs))
  return {
    kind = "casedesk-web.sla",
    schema = M.SCHEMA,
    rows = r.rows,
    hidden = r.hidden,
    counts = r.counts,
  }
end

--- Door `sla_report`: `:Cases sla report` over the cases the page read (every state of an area), the same
--- reckoning as door `sla` (`casedesk.sla.report`): the counts per priority and anchor, per month the clock
--- started in, the misses, the years of the sidecars for the choice, the cases counted and the broken ones.
---@param p table  as door `sla` without `view` and `warn_at`, and `year?` (a text such as "2026"; none: all)
---@param blobs string[]
---@return table
local function sla_report_call(p, blobs)
  local req = sla_request(p, blobs)
  local year = p.year
  if year == vim.NIL then
    year = nil
  end
  if year ~= nil and (type(year) ~= "string" or not year:match("^%d%d%d%d$")) then
    bad('params.year must be a year such as "2026"')
  end
  req.year = year
  local r = sla_core("report", req)
  return {
    kind = "casedesk-web.sla-report",
    schema = M.SCHEMA,
    groups = r.groups,
    months = r.months,
    outliers = r.outliers,
    years = r.years,
    cases = r.cases,
    broken = r.broken,
  }
end

--- What the page found below the root of the work repo, as cases: each area by state, and the ones
--- touched last (`:Cases recent`). A sidecar comes as a blob (its bytes, read as a log is read); one
--- that is no text shows nothing.
---@param p table  `{ found = { { area, state, name, meta? = blob, files? = { { path, ms } }, out?, bin? } }, n? }`; `out` is
---  the text of the mark of a given-up original, `bin` the names in the trash folder of the same case and state
---@param blobs string[]
---@return table
local function cases_of(p, blobs)
  if type(p) ~= "table" or type(p.found) ~= "table" then
    bad("params.found (a list) is needed")
  end
  local n = p.n
  if n ~= nil and (type(n) ~= "number" or n < 0) then
    bad("params.n must be a number of cases")
  end
  local cases = require("casedesk.web.cases")
  local trash = require("casedesk.web.files").TRASH

  --- Whether `f` is what a decided move into the trash of its area left behind: its mark names that folder, and the
  --- case stands there (not an undecided copy). The list does not read the trash, so `scan` cannot see this itself.
  local function left_by_trash_move(f)
    if type(f.bin) ~= "table" or #f.bin == 0 or type(f.out) ~= "string" then
      return false
    end
    for _, name in ipairs(f.bin) do
      if name == cases.MOVE_IN then
        return false
      end
    end
    local ok, mark = pcall(vim.json.decode, f.out)
    if
      not ok
      or type(mark) ~= "table"
      or mark.role ~= "outgoing"
      or type(mark.to) ~= "table"
    then
      return false
    end
    return mark.to[#mark.to - 1] == trash and mark.to[#mark.to] == f.state
  end

  local found, left = {}, 0
  for i, f in ipairs(p.found) do
    if type(f) ~= "table" then
      bad(("found[%d] must be { area, state, name }"):format(i))
    end
    local meta
    if f.meta ~= nil and f.meta ~= vim.NIL then
      meta = blob(blobs, f.meta, "found[" .. i .. "].meta", true)
    end
    if left_by_trash_move(f) then
      left = left + 1
    else
      found[#found + 1] = {
        area = f.area,
        state = f.state,
        name = f.name,
        meta = meta,
        files = type(f.files) == "table" and f.files or nil,
      }
    end
  end
  local r = cases.scan(found, n and math.floor(n) or nil)
  local areas = {}
  for i, a in ipairs(r.areas) do
    local groups = {}
    for k, g in ipairs(a.groups) do
      local list = {}
      for j, c in ipairs(g.cases) do
        list[j] = case_out(c)
      end
      groups[k] = { state = g.state, cases = list }
    end
    areas[i] = { name = a.name, count = a.count, groups = groups }
  end
  local recent = {}
  for i, c in ipairs(r.recent) do
    recent[i] = case_out(c)
  end
  return {
    kind = "casedesk-web.cases",
    schema = M.SCHEMA,
    areas = areas,
    recent = recent,
    skipped = r.skipped + left,
    moving = r.moving + left,
  }
end

--- Which files of a case's `Research/` are Activity Streams, each with the name of its mapping when
--- that is among the names too (`casedesk.web.stream`).
---@param p table  `{ names = { ... } }`
---@return table
local function stream_files(p)
  if type(p) ~= "table" or type(p.names) ~= "table" then
    bad("params.names (a list) is needed")
  end
  local stream = require("casedesk.web.stream")
  local present = {}
  for _, n in ipairs(p.names) do
    if type(n) == "string" then
      present[n] = true
    end
  end
  local out = {}
  for _, n in ipairs(p.names) do
    if stream.is_stream(n) then
      local m = stream.mapping_name(n)
      out[#out + 1] = { name = n, mapping = present[m] and m or vim.NIL }
    end
  end
  table.sort(out, function(a, b)
    return a.name < b.name
  end)
  return { kind = "casedesk-web.stream_files", schema = M.SCHEMA, streams = out }
end

--- A list of segments as the page gets them.
---@param segs table[]|nil
---@return table
local function segments_out(segs)
  if not segs then
    return vim.NIL
  end
  local out = {}
  for i, s in ipairs(segs) do
    out[i] = s.placeholder and { placeholder = s.placeholder, values = s.values }
      or { text = s.text }
  end
  return out
end

--- A stream as tiles, cut at the placeholders of its mapping when one is handed in, and the AI
--- summary the ticket writes above a CS stream (`summary`, null without one). Both files come as
--- blobs, read as a log is read.
---@param p table  `{ stream = blob, mapping? = blob }`
---@param blobs string[]
---@return table
local function stream_view(p, blobs)
  if type(p) ~= "table" then
    bad("params.stream (a blob) is needed")
  end
  local text = blob(blobs, p.stream, "stream")
  local mapping
  if p.mapping ~= nil and p.mapping ~= vim.NIL then
    mapping = blob(blobs, p.mapping, "mapping", true)
  end
  local v = require("casedesk.web.stream").view(text, mapping)
  local tiles = {}
  for i, t in ipairs(v.tiles) do
    tiles[i] = {
      actor = segments_out(t.actor),
      kind = t.kind or vim.NIL,
      time = t.time or vim.NIL,
      body = segments_out(t.body),
    }
  end
  -- the ticket's AI summary above a CS stream: its sections, each line cut like a tile's text
  local summary = vim.NIL
  if v.summary then
    local sections = {}
    for i, sec in ipairs(v.summary.sections) do
      local items = {}
      for j, item in ipairs(sec.items) do
        items[j] = segments_out(item)
      end
      sections[i] = { heading = sec.heading, items = items }
    end
    summary = { sections = sections, note = v.summary.note or vim.NIL }
  end
  return {
    kind = "casedesk-web.stream_view",
    schema = M.SCHEMA,
    title = v.title or vim.NIL,
    -- the title cut like a tile's text: an anonymized stream carries it anonymized
    title_segments = v.title_segments and segments_out(v.title_segments) or vim.NIL,
    format = v.format,
    mapped = v.mapped,
    tiles = tiles,
    summary = summary,
  }
end

--- The references of the cases (`casedesk.web.refs`, the list `:Case refs` and `:Cases refs` show): every link of
--- the texts handed in, with its kind and place, the groups over them (a group's `refs` are 1-based positions in
--- `refs`) and the counts per kind and place. Each file is `{ path, blob, case? }`: `path` from the case folder,
--- the text a blob read as a log is read (a file that is no text counts as empty), `case` a name the page chose.
---@param p table  `{ files = { { path, blob, case? } }, snow_url_format?, tosca_version? }` (`doc_links` of the answer: the
--- doc links on another Tosca version than `tosca_version`, `casedesk.web.doclinks`)
---@param blobs string[]
---@return table
local function refs_of(p, blobs)
  if type(p) ~= "table" or type(p.files) ~= "table" then
    bad("params.files (a list) is needed")
  end
  local refs = require("casedesk.web.refs")
  local files = {}
  for i, f in ipairs(p.files) do
    if type(f) ~= "table" or type(f.path) ~= "string" or f.path == "" then
      bad("params.files[" .. i .. "].path is needed")
    end
    files[i] = {
      path = f.path,
      text = blob(blobs, f.blob, f.path, true) or "",
      case = type(f.case) == "string" and f.case or nil,
    }
  end
  local r = refs.of_files(files, {
    snow_url_format = type(p.snow_url_format) == "string" and p.snow_url_format or nil,
  })
  local out = {}
  for i, ref in ipairs(r.refs) do
    local place = ref.place
    out[i] = {
      url = ref.url,
      text = ref.text or vim.NIL,
      line = ref.line,
      kind = ref.kind,
      ticket = ref.ticket or vim.NIL,
      host = ref.host,
      place = {
        kind = place.kind,
        path = place.path,
        case = place.case or vim.NIL,
        group = place.group or vim.NIL,
        purpose = place.purpose or vim.NIL,
      },
    }
  end
  local groups = {}
  for i, g in ipairs(r.groups) do
    groups[i] = {
      key = g.key,
      kind = g.kind,
      url = g.url,
      text = g.text or vim.NIL,
      count = g.count,
      cases = g.cases,
      versions = g.versions,
      refs = g.refs,
    }
  end
  return {
    kind = "casedesk-web.refs",
    schema = M.SCHEMA,
    refs = out,
    groups = groups,
    counts = r.counts,
    kinds = refs.KINDS,
    places = refs.PLACES,
    doc_links = require("casedesk.web.doclinks").check(files, {
      tosca_version = type(p.tosca_version) == "string" and p.tosca_version or nil,
    }),
  }
end

--- A time report or year file of casedesk.nvim (`docs/zeit-report.md`, `zeit-report/1`, `zeit-jahr/1`), checked by
--- the core: op `report` of `casedesk.web.api` with `casedesk.web.report_check`. The check is not in the bundle (it
--- would grow every page): the page hands its source over as the blob `check`, the first time it is needed, and the
--- door puts it into `package.preload`. A file that is no JSON object is invalid with that reason, not a failed call.
---@param p table  `{ text, check? }`: the blobs of the file and of the check's source
---@param blobs string[]
---@return table  `{ kind, schema, valid, errors, format }`
local function report_of(p, blobs)
  if type(p) ~= "table" then
    bad("params (a table) are needed")
  end
  local api = require("casedesk.web.api")
  local name = api.CHECK_MODULE
  if p.check ~= nil and package.preload[name] == nil and package.loaded[name] == nil then
    local chunk, err = load(blob(blobs, p.check, "check"), "@" .. name, "t")
    if not chunk then
      bad("check: " .. tostring(err))
    end
    package.preload[name] = function(...)
      return chunk(...)
    end
  end
  local text = blob(blobs, p.text, "text")
  local out = { kind = "casedesk-web.report", schema = M.SCHEMA }
  local okd, doc = pcall(vim.json.decode, text)
  if not okd or type(doc) ~= "table" then
    out.valid, out.errors, out.format = false, { "the file is no JSON object" }, vim.NIL
    return out
  end
  -- the text itself goes in as `doc`: a JSON object, so the request is one; the core reads it as Neovim does
  local answer = vim.json.decode(api.call('{"op":"report","doc":' .. text .. "}"))
  if answer.ok ~= true then
    -- the check not handed over, or a doc the core cannot take: the page sent what it should not
    bad(tostring(answer.error))
  end
  local r = answer.result
  out.valid = r.valid == true
  out.errors = {}
  for i, e in ipairs(type(r.errors) == "table" and r.errors or {}) do
    out.errors[i] = tostring(e)
  end
  out.format = type(r.format) == "string" and r.format or vim.NIL
  return out
end

--- A zip of the case (`casedesk.web.zip`): `dir` the place of its directory from the end of the file, `entries` what
--- it holds (safe names only), `member` where the bytes of one member lie. The page reads those parts of the file and
--- unpacks a member itself.
---@param p table  `{ op = "dir", blob }`, `{ op = "entries", blob }` or `{ op = "member", entry, blob }`
---@param blobs string[]
---@return table
local function zip_call(p, blobs)
  if type(p) ~= "table" then
    bad("params (a table) are needed")
  end
  local zip = require("casedesk.web.zip")
  local bytes = type(p.blob) == "number" and blobs[p.blob] or nil
  if type(bytes) ~= "string" then
    bad("zip: blob " .. tostring(p.blob) .. " is not there")
  end
  local r, err
  if p.op == "dir" then
    r, err = zip.directory(bytes)
  elseif p.op == "entries" then
    r, err = zip.entries(bytes)
    if r then
      for _, e in ipairs(r.entries) do
        e.modified = e.modified or vim.NIL
        e.refusal = e.refusal or vim.NIL
      end
    end
  elseif p.op == "member" then
    r, err = zip.member(p.entry, bytes)
  elseif p.op == "gz" then
    -- the blob is the first bytes of the file and its last four
    if #bytes < 7 then
      bad("zip: gz needs the head and the last four bytes")
    end
    r, err = zip.gzip(bytes:sub(1, -5), bytes:sub(-4), p.packed)
  else
    bad("params.op is dir, entries, member or gz")
  end
  if not r then
    error({ code = "unreadable", message = tostring(err) })
  end
  return {
    kind = "casedesk-web.zip",
    schema = M.SCHEMA,
    op = p.op,
    result = r,
    tail = zip.TAIL,
    max_depth = zip.MAX_DEPTH,
  }
end

--- A document for a preview: Markdown (read as a log is read) as the document model of
--- `casedesk.markdown`, a Word, Excel or PowerPoint file (its bytes as they are) through
--- `casedesk.office`. A file of another kind is `unsupported`; one that cannot be read says why.
---@param p table  `{ name, blob }`
---@param blobs string[]
---@return table
local function doc_view(p, blobs)
  if type(p) ~= "table" or type(p.name) ~= "string" or p.name == "" then
    bad("params.name (a string) is needed")
  end
  local ext = (p.name:match("%.(%w+)$") or ""):lower()
  if ext == "md" or ext == "markdown" then
    local text = blob(blobs, p.blob, "doc")
    return {
      kind = "casedesk-web.doc_view",
      schema = M.SCHEMA,
      doc = "markdown",
      blocks = require("casedesk.markdown").model(text),
      images = {},
    }
  end
  local office = require("casedesk.office")
  if not office.kind(p.name) then
    error({ code = "unsupported", message = "no preview for " .. p.name })
  end
  local bytes = type(p.blob) == "number" and blobs[p.blob] or nil
  if type(bytes) ~= "string" then
    bad("doc: blob " .. tostring(p.blob) .. " is not there")
  end
  local v, err = office.view(p.name, bytes)
  if not v then
    error({ code = "unreadable", message = tostring(err) })
  end
  local images = {}
  for i, im in ipairs(v.images or {}) do
    images[i] = {
      part = im.part,
      mime = im.mime or vim.NIL,
      start = im.start or vim.NIL,
      packed = im.packed or vim.NIL,
      method = im.method or vim.NIL,
    }
  end
  return {
    kind = "casedesk-web.doc_view",
    schema = M.SCHEMA,
    doc = v.kind,
    blocks = v.blocks or vim.NIL,
    sheets = v.sheets or vim.NIL,
    images = images,
  }
end

--- The names and paths the page writes into a case by (`casedesk.web.files`): `op` is `new` (`name`, `kind`),
--- `free` (`name`), `marked` (`name`), each free among `taken`; `trash` and `restore` (`path`); `json` (`text`).
---@param p table
---@return table
local function file_rule(p)
  if type(p) ~= "table" or type(p.op) ~= "string" then
    bad("params.op is needed")
  end
  local files = require("casedesk.web.files")
  local taken = type(p.taken) == "table" and p.taken or {}
  local out = { kind = "casedesk-web.file_rule", schema = M.SCHEMA }
  if p.op == "new" or p.op == "free" then
    local name, err
    if p.op == "new" then
      name, err = files.new_name(p.name, p.kind)
    else
      name, err = files.safe_name(p.name)
    end
    if not name then
      bad(err or "no name")
    end
    out.name = files.free_name(name, taken)
  elseif p.op == "marked" then
    if type(p.name) ~= "string" then
      bad("params.name is needed")
    end
    out.name = files.marked_name(p.name, taken)
  elseif p.op == "trash" or p.op == "restore" then
    local path = p.op == "trash" and files.trash_path(p.path) or files.restore_path(p.path)
    if not path then
      bad("no " .. p.op .. " path for " .. tostring(p.path))
    end
    out.path = path
  elseif p.op == "json" then
    out.problem = files.json_problem(type(p.text) == "string" and p.text or "") or vim.NIL
  else
    bad("unknown op " .. p.op)
  end
  out.trash = files.TRASH
  return out
end

--- The whiteboard (`casedesk.web.ink`, tasks-desktop's `tasks-ink/1`): `op` is `open` (a board file as `blob`, or a
--- new board), `path` (the outline of one `stroke`), `erase` (`strokes`, the eraser's `trail`, `radius`: the strokes
--- kept), `save` (`doc`, `palette`, `title`: the board file and its SVG preview).
---@param p table
---@param blobs string[]
---@return table
local function ink_call(p, blobs)
  if type(p) ~= "table" or type(p.op) ~= "string" then
    bad("params.op is needed")
  end
  local ink = require("casedesk.web.ink")
  local out = { kind = "casedesk-web.ink", schema = M.SCHEMA }
  local function paths(doc)
    local pages = {}
    for i, page in ipairs(doc.pages) do
      local list = {}
      for k, s in ipairs(page.strokes) do
        list[k] = ink.stroke_path(s)
      end
      pages[i] = list
    end
    return pages
  end
  if p.op == "open" then
    local doc
    if p.blob ~= nil and p.blob ~= vim.NIL then
      doc = ink.parse(blob(blobs, p.blob, "board"))
      if not doc then
        error({ code = "unreadable", message = "no board of tasks-ink/1" })
      end
    else
      doc = ink.empty()
    end
    out.doc, out.paths = doc, paths(doc)
  elseif p.op == "path" then
    local doc = ink.from_data({ schema = ink.SCHEMA, pages = { { strokes = { p.stroke } } } })
    local s = doc and doc.pages[1].strokes[1]
    if not s then
      bad("no stroke of tasks-ink/1")
    end
    out.d = ink.stroke_path(s)
  elseif p.op == "erase" then
    local doc = ink.from_data({ schema = ink.SCHEMA, pages = { { strokes = p.strokes } } })
    if not doc or #doc.pages[1].strokes ~= #(type(p.strokes) == "table" and p.strokes or {}) then
      bad("strokes that are not all of tasks-ink/1")
    end
    out.kept = ink.erase(
      doc.pages[1].strokes,
      type(p.trail) == "table" and p.trail or {},
      tonumber(p.radius) or 10
    )
  elseif p.op == "save" then
    local doc = ink.from_data(p.doc)
    if not doc then
      bad("no board of tasks-ink/1")
    end
    out.json = ink.serialize(doc)
    out.svg =
      ink.preview_svg(doc, type(p.palette) == "table" and p.palette or {}, tostring(p.title or ""))
  else
    bad("unknown op " .. p.op)
  end
  return out
end

--- A sidecar handed in as a blob, decoded (in memory only), or nil.
---@param blobs string[]
---@param n any
---@return table|nil
local function sidecar_of(blobs, n)
  if n == nil or n == vim.NIL then
    return nil
  end
  local ok, m = pcall(vim.json.decode, blob(blobs, n, "sidecar"))
  return ok and type(m) == "table" and m or nil
end

--- The plain values of an Activity Stream's mapping (the names and hosts behind its placeholders), or nil.
---@param blobs string[]
---@param n any
---@return string[]|nil
local function mapping_values(blobs, n)
  if n == nil or n == vim.NIL then
    return nil
  end
  local out = {}
  for _, e in ipairs(require("casedesk.web.stream").mapping(blob(blobs, n, "mapping", true))) do
    for _, v in ipairs(e.values or {}) do
      out[#out + 1] = v
    end
    for _, v in ipairs(e.forms or {}) do
      out[#out + 1] = v
    end
  end
  return out
end

---@param v any
---@return string|nil
local function opt(v)
  return type(v) == "string" and v or nil
end

--- What the page hands to tasks-web, built by the core (`casedesk.web.tasklink`): `op` is `choices` (kinds, waits,
--- vault areas), `case_task` (a follow-up task of the case and the checks of its texts), `ref_line` (the line naming
--- a file of the case), `note` (that line in a task's notes), `entry` (a new checklist entry), `entry_ref` (that line
--- in an entry's text) or `case_tasks` (the open tasks of the case among those tasks-web sent).
---@param p table
---@param blobs string[]
---@return table
local function tasklink_call(p, blobs)
  if type(p) ~= "table" or type(p.op) ~= "string" then
    bad("params.op is needed")
  end
  local link = require("casedesk.web.tasklink")
  local function case_of()
    local c = p.case
    if type(c) ~= "table" or type(c.area) ~= "string" or type(c.short) ~= "string" then
      bad("params.case { area, short } is needed")
    end
    return { area = c.area, short = c.short }
  end
  local out = { kind = "casedesk-web.tasklink", schema = M.SCHEMA }
  if p.op == "choices" then
    out.choices = link.choices()
  elseif p.op == "case_task" then
    local r = link.case_task({
      case = case_of(),
      sidecar = sidecar_of(blobs, p.sidecar),
      title = opt(p.title) or "",
      kind = opt(p.kind),
      wait = opt(p.wait),
      waiting_for = opt(p.waiting_for),
      acceptance = opt(p.acceptance),
      followup = opt(p.followup),
      vault_area = opt(p.vault_area),
      notes = p.notes ~= nil and p.notes ~= vim.NIL and blob(blobs, p.notes, "notes", true) or nil,
      files = type(p.files) == "table" and p.files or nil,
      extra = mapping_values(blobs, p.mapping),
      today = opt(p.today) or bad("params.today is needed"),
    })
    out.tag, out.area, out.problem, out.check =
      r.tag, r.area or vim.NIL, r.problem or vim.NIL, r.check
    out.request = r.request or vim.NIL
    out.remind = r.after_new and r.after_new.patch.remind or vim.NIL
  elseif p.op == "ref_line" then
    out.line = link.ref_line(case_of(), opt(p.path) or "") or vim.NIL
  elseif p.op == "note" then
    out.request = link.note_request(
      opt(p.id) or bad("params.id"),
      opt(p.line) or bad("params.line"),
      opt(p.etag)
    )
  elseif p.op == "entry" then
    local r = link.entry({
      list = opt(p.list) or "",
      case = case_of(),
      title = opt(p.title) or "",
      text = opt(p.text),
      ref = opt(p.ref),
      sidecar = sidecar_of(blobs, p.sidecar),
      extra = mapping_values(blobs, p.mapping),
    })
    out.problem, out.check, out.request = r.problem or vim.NIL, r.check, r.request or vim.NIL
  elseif p.op == "entry_ref" then
    out.request = link.entry_ref_request(
      opt(p.id) or bad("params.id"),
      opt(p.body),
      opt(p.line) or bad("params.line"),
      opt(p.etag)
    ) or vim.NIL
  elseif p.op == "case_tasks" then
    out.tasks = link.case_tasks(type(p.tasks) == "table" and p.tasks or {}, case_of())
  else
    bad("unknown op " .. p.op)
  end
  return out
end

--- Searching across the cases the page read (`casedesk.web.search`), as `:Cases find`, `:Cases stale` and
--- `:Cases grep` do in Neovim. `op`: `fields` (the cases whose sidecar matches `kv`), `values` (what a field holds
--- across them), `stale` (the open ones gone quiet at `now`), `readable` (which of `paths` the full text reads),
--- `names` (which of `paths` have a name matching `pattern`, `:Cases attachments find`) or `grep` (the matching lines
--- of `files`). A case is `{ id, state?, open?, meta? = blob, touched? }`, a file
--- `{ id, path, text = blob }`; sidecars and files are read as a log is read (UTF-8, UTF-16, ...). `exact`/`re` pick
--- the match rule.
---@param p table
---@param blobs string[]
---@return table
local function search_of(p, blobs)
  if type(p) ~= "table" or type(p.op) ~= "string" then
    bad("params.op is needed")
  end
  local search = require("casedesk.web.search")
  local how = { exact = p.exact == true, re = p.re == true }
  local function cases()
    if type(p.cases) ~= "table" then
      bad("params.cases (a list) is needed")
    end
    local out = {}
    for i, c in ipairs(p.cases) do
      if type(c) ~= "table" then
        bad(("cases[%d] must be { id, state, open, meta?, touched? }"):format(i))
      end
      local meta
      if c.meta ~= nil and c.meta ~= vim.NIL then
        meta = blob(blobs, c.meta, "cases[" .. i .. "].meta", true)
      end
      out[i] = {
        id = c.id,
        state = opt(c.state),
        open = c.open == true,
        meta = meta,
        touched = type(c.touched) == "number" and c.touched or nil,
      }
    end
    return out
  end
  local out = { kind = "casedesk-web.search", schema = M.SCHEMA, op = p.op }
  if p.op == "fields" then
    if type(p.kv) ~= "table" or vim.islist(p.kv) and #p.kv > 0 then
      bad("params.kv (an object of field = pattern) is needed")
    end
    -- a pattern is text; anything else (null, a number the page should not send) counts as "the field is set"
    local kv = {}
    for k, v in pairs(p.kv) do
      kv[k] = type(v) == "string" and v or ""
    end
    out.ids = search.fields(cases(), kv, how)
  elseif p.op == "values" then
    out.values = search.values(cases(), opt(p.field) or bad("params.field"))
  elseif p.op == "stale" then
    if type(p.now) ~= "number" then
      bad("params.now (ms) is needed")
    end
    local days = p.days
    if days == vim.NIL then
      days = nil
    end
    if days ~= nil and (type(days) ~= "number" or days < 0) then
      bad("params.days must be a number of days")
    end
    out.rows = search.stale(cases(), p.now, { days = days and math.floor(days) or nil })
  elseif p.op == "readable" then
    if type(p.paths) ~= "table" then
      bad("params.paths (a list) is needed")
    end
    local keep = {}
    for _, path in ipairs(p.paths) do
      if search.readable(path, p.assets == true) then
        keep[#keep + 1] = path
      end
    end
    out.paths = keep
  elseif p.op == "names" then
    -- the files whose name matches (`:Cases attachments find`): the rule of the full text on the last part of a path
    if type(p.paths) ~= "table" then
      bad("params.paths (a list) is needed")
    end
    local pattern = opt(p.pattern) or bad("params.pattern is needed")
    local keep = {}
    for _, path in ipairs(p.paths) do
      if type(path) == "string" and search.matches(path:match("[^/]*$"), pattern, how) then
        keep[#keep + 1] = path
      end
    end
    out.paths = keep
  elseif p.op == "grep" then
    if type(p.files) ~= "table" then
      bad("params.files (a list) is needed")
    end
    local files = {}
    for i, f in ipairs(p.files) do
      if type(f) ~= "table" or type(f.path) ~= "string" then
        bad(("files[%d] must be { id, path, text }"):format(i))
      end
      -- a file that is no text (a broken encoding) finds nothing, the others are still searched
      files[i] =
        { id = f.id, path = f.path, text = (blob(blobs, f.text, "files[" .. i .. "].text", true)) }
    end
    local r = search.grep(files, opt(p.pattern), how)
    out.hits, out.total, out.files = r.hits, r.total, r.files
  else
    bad("unknown op " .. p.op)
  end
  return out
end

--- The knowledge of the work repo outside the cases (`casedesk.web.knowledge`): `op` is `layout` (the areas),
--- `shown` (which of `paths` the page may list: never `Notes/Credentials`), `readable` (which of them the full text
--- reads), `names` (which have a name matching `pattern`), `grep` (the matching lines of `files`, each
--- `{ id, path, text = blob }`) or `copy` (the text of `text` as it goes to the clipboard, `<<customer>>` the
--- contact of the sidecar `meta` when one is handed in). `exact`/`re` pick the match rule.
---@param p table
---@param blobs string[]
---@return table
local function knowledge_of(p, blobs)
  if type(p) ~= "table" or type(p.op) ~= "string" then
    bad("params.op is needed")
  end
  local knowledge = require("casedesk.web.knowledge")
  local search = require("casedesk.web.search")
  local how = { exact = p.exact == true, re = p.re == true }
  local function paths(keep)
    if type(p.paths) ~= "table" then
      bad("params.paths (a list) is needed")
    end
    local out = {}
    for _, path in ipairs(p.paths) do
      if type(path) == "string" and keep(path) then
        out[#out + 1] = path
      end
    end
    return out
  end
  local out = { kind = "casedesk-web.knowledge", schema = M.SCHEMA, op = p.op }
  if p.op == "layout" then
    out.areas = knowledge.AREAS
  elseif p.op == "shown" then
    out.paths = paths(function(path)
      return knowledge.area_of(path) ~= nil
    end)
  elseif p.op == "readable" then
    out.paths = paths(knowledge.readable)
  elseif p.op == "names" then
    local pattern = opt(p.pattern) or bad("params.pattern is needed")
    out.paths = paths(function(path)
      return knowledge.area_of(path) ~= nil and search.matches(path:match("[^/]*$"), pattern, how)
    end)
  elseif p.op == "grep" then
    if type(p.files) ~= "table" then
      bad("params.files (a list) is needed")
    end
    local files = {}
    for i, f in ipairs(p.files) do
      if type(f) ~= "table" or type(f.path) ~= "string" then
        bad(("files[%d] must be { id, path, text }"):format(i))
      end
      files[i] =
        { id = f.id, path = f.path, text = (blob(blobs, f.text, "files[" .. i .. "].text", true)) }
    end
    local r = knowledge.grep(files, opt(p.pattern), how)
    out.hits, out.total, out.files = r.hits, r.total, r.files
  elseif p.op == "copy" then
    if not knowledge.readable(p.path) then
      bad("params.path must be a text file of the knowledge")
    end
    local text = blob(blobs, p.text, "text")
    local name
    if p.meta ~= nil and p.meta ~= vim.NIL then
      name = knowledge.contact((blob(blobs, p.meta, "meta", true)))
    end
    local filled, left = knowledge.fill(text, name)
    out.text, out.left, out.filled = filled, left, name ~= nil and filled ~= knowledge.clean(text)
  else
    bad("unknown op " .. p.op)
  end
  return out
end

--- A text handed in as a blob, or nil when none was (`n` absent) or it is no text.
---@param blobs string[]
---@param n any
---@param what string
---@return string|nil
local function soft_text(blobs, n, what)
  if n == nil or n == vim.NIL then
    return nil
  end
  return (blob(blobs, n, what, true))
end

--- The overview on top of a case (`casedesk.web.overview`): `op` is `files` (the work sessions from `files`, each
--- `{ path, mtime }` in epoch seconds, and which of them is the ToscaSupportInfo to read) or `card` (the infocard
--- from the sidecar `meta`, the parts of `state` (`State.md`) and `task` (`Task.md`), and the versions of
--- `supportinfo`; each a blob, absent when the case has no such file). `area`, `short` and `case_state` name the case.
---@param p table
---@param blobs string[]
---@return table
local function overview_of(p, blobs)
  if type(p) ~= "table" or type(p.op) ~= "string" then
    bad("params.op is needed")
  end
  local overview = require("casedesk.web.overview")
  local out = { kind = "casedesk-web.overview", schema = M.SCHEMA, op = p.op }
  if p.op == "files" then
    if type(p.files) ~= "table" then
      bad("params.files (a list) is needed")
    end
    out.supportinfo = overview.supportinfo_pick(p.files) or vim.NIL
    local sessions = {}
    for i, s in ipairs(overview.sessions(p.files)) do
      sessions[i] = { start = s.start, finish = s.finish, files = #s.events, artifact = s.artifact }
    end
    out.sessions = sessions
    out.gap_minutes = overview.SESSION_GAP_MINUTES
  elseif p.op == "card" then
    if type(p.short) ~= "string" or p.short == "" then
      bad("params.short is needed")
    end
    local card = overview.card(
      soft_text(blobs, p.meta, "meta"),
      { short = p.short, area = opt(p.area), state = opt(p.case_state) }
    )
    out.rows, out.snow, out.resolve = card.rows, card.snow or vim.NIL, card.resolve or vim.NIL
    out.problem = card.problem or vim.NIL
    local state = soft_text(blobs, p.state, "state")
    if state then
      local s = overview.state(state)
      out.state = { file = overview.STATE, parts = s.parts, open = s.open }
    else
      out.state = vim.NIL
    end
    local task = soft_text(blobs, p.task, "task")
    out.task = task and { file = overview.TASK, parts = overview.task(task).parts } or vim.NIL
    local si = soft_text(blobs, p.supportinfo, "supportinfo")
    if si then
      local d = overview.versions(si)
      local function entries(list)
        local r = {}
        for i, e in ipairs(list) do
          r[i] = { name = e.name, version = e.version or vim.NIL }
        end
        return r
      end
      out.versions = {
        testsuite = d.testsuite or vim.NIL,
        tbox_build = d.tbox_build or vim.NIL,
        api_core = d.api_core or vim.NIL,
        report_created = d.report_created or vim.NIL,
        watched = entries(d.watched),
        unusual = entries(d.unusual),
      }
    else
      out.versions = vim.NIL
    end
  else
    bad("unknown op " .. p.op)
  end
  return out
end

--- The error fingerprints (`casedesk.web.api.fingerprints`, `casedesk.web.fingerprints`): `op` is `entry` (those of
--- the own lines of the entry `entry`, or of the lines `from` .. `to` of file `file` of the open log), `log` (those of the whole open log), `text`
--- (those of `text`), `case` (those of the files of one case, each `{ path, text = blob }`, and where each occurs; the
--- files `:Case fingerprint` does not read are left out) or `lookup` (the other cases of `prints` over `cases`, each
--- `{ id, prints }`: the index with its cut-off is built from them; `exclude` is the case asked from).
---@param p table
---@param blobs string[]
---@return table
local function fingerprints_of(p, blobs)
  if type(p) ~= "table" or type(p.op) ~= "string" then
    bad("params.op is needed")
  end
  local api = require("casedesk.web.api")
  local fps = require("casedesk.web.fingerprints")
  local out = { kind = "casedesk-web.fingerprints", schema = M.SCHEMA, op = p.op }
  if p.op == "entry" then
    out.prints = api.fingerprints(table.concat(original(p).lines, "\n"))
  elseif p.op == "log" then
    out.prints = api.fingerprints(table.concat(need_open().texts, "\n"))
  elseif p.op == "text" then
    out.prints = api.fingerprints(opt(p.text) or bad("params.text is needed"))
  elseif p.op == "case" then
    if type(p.files) ~= "table" then
      bad("params.files (a list) is needed")
    end
    local files = {}
    for i, f in ipairs(p.files) do
      if type(f) ~= "table" or type(f.path) ~= "string" then
        bad(("files[%d] must be { path, text }"):format(i))
      end
      files[i] = { path = f.path, text = (blob(blobs, f.text, "files[" .. i .. "].text", true)) }
    end
    local r = fps.of_files(files)
    out.prints = r.prints
    -- the places as a list: a JSON object of fingerprints would lose their order
    local where = {}
    for i, fp in ipairs(r.prints) do
      where[i] = { fingerprint = fp, places = r.where[fp] }
    end
    out.where = where
  elseif p.op == "lookup" then
    if type(p.cases) ~= "table" or type(p.prints) ~= "table" then
      bad("params.cases and params.prints (lists) are needed")
    end
    local index = fps.index(p.cases)
    out.matches = fps.lookup(index, p.prints, opt(p.exclude))
    -- of the prints asked for, those too common to count, with their number of cases
    local common = {}
    for _, fp in ipairs(p.prints) do
      if type(fp) == "string" and index.common[fp] then
        common[#common + 1] = { fingerprint = fp, cases = index.common[fp] }
      end
    end
    out.common = common
    out.cases = index.cases
    out.ceiling = index.ceiling
  else
    bad("unknown op " .. p.op)
  end
  return out
end

--- The lexical searches over the cases (`casedesk.web.similar`, the rules of `:Case similar` and `:Cases
--- solutions`, with the shipped synonyms): `op` is `case` (what the searches need of one case, from its sidecar
--- `meta` and its files, each `{ path, text = blob }`: the term counts `tf`, the title, and its solution file parsed),
--- `rank` (the cases most like case `id` among `cases`, each `{ id, tf }`; `n` hits, default 5) or `solutions` (the
--- solutions for `query` among `cases`, each `{ id, short, title, keywords, text, unconfirmed }`). Scores go out as
--- whole per mille: the order is the core's, the number only for showing.
---@param p table
---@param blobs string[]
---@return table
local function similar_of(p, blobs)
  if type(p) ~= "table" or type(p.op) ~= "string" then
    bad("params.op is needed")
  end
  local core = require("casedesk.web.similar")
  local out = { kind = "casedesk-web.similar", schema = M.SCHEMA, op = p.op }
  if p.op == "case" then
    if type(p.files) ~= "table" then
      bad("params.files (a list) is needed")
    end
    local files = {}
    for i, f in ipairs(p.files) do
      if type(f) ~= "table" or type(f.path) ~= "string" then
        bad(("files[%d] must be { path, text }"):format(i))
      end
      files[i] = { path = f.path, text = (blob(blobs, f.text, "files[" .. i .. "].text", true)) }
    end
    local title = ""
    if p.meta ~= nil then
      local search = require("casedesk.web.search")
      title = search.comparable(search.decode((blob(blobs, p.meta, "meta", true))), "title") or ""
    end
    local parts = core.case_parts(title, files)
    out.title = title
    out.tf = parts.tf
    out.solution = parts.solution or vim.NIL
  elseif p.op == "rank" then
    if type(p.cases) ~= "table" or type(p.id) ~= "string" then
      bad("params.cases (a list) and params.id are needed")
    end
    local docs = {}
    for _, c in ipairs(p.cases) do
      if type(c) == "table" and type(c.id) == "string" then
        docs[#docs + 1] = { id = c.id, tf = type(c.tf) == "table" and c.tf or {} }
      end
    end
    local hits, err, terms = core.rank(docs, p.id, type(p.n) == "number" and math.floor(p.n) or 5)
    local list = {}
    for i, h in ipairs(hits) do
      list[i] = { id = h.id, permille = math.floor(h.score * 1000 + 0.5), terms = h.terms }
    end
    out.hits = list
    out.error = err or vim.NIL
    out.terms = terms or vim.NIL
    out.min_terms = core.MIN_DOC_TERMS
  elseif p.op == "solutions" then
    if type(p.cases) ~= "table" then
      bad("params.cases (a list) is needed")
    end
    local docs = {}
    for _, c in ipairs(p.cases) do
      if type(c) == "table" and type(c.id) == "string" and type(c.text) == "string" then
        docs[#docs + 1] = {
          id = c.id,
          short = type(c.short) == "string" and c.short or nil,
          title = type(c.title) == "string" and c.title or "",
          keywords = type(c.keywords) == "table" and c.keywords or {},
          text = c.text,
          unconfirmed = c.unconfirmed == true,
        }
      end
    end
    local hits, err =
      core.search_solutions(docs, opt(p.query), core.synonym_rules(core.DEFAULT_SYNONYMS))
    local list = {}
    for i, h in ipairs(hits) do
      list[i] = {
        id = h.id,
        terms = h.terms,
        matched = h.matched,
        wanted = h.wanted,
        phrase = h.phrase,
        unconfirmed = h.unconfirmed,
      }
    end
    out.hits = list
    out.error = err or vim.NIL
  else
    bad("unknown op " .. p.op)
  end
  return out
end

--- The formats a text goes to the clipboard in: `html` (rich text: HTML with the Markdown as plain text beside it, the
--- way a browser copies out of a rendered page), `plain` (the Markdown with every link written out) and `raw` (as it
--- is). The same three as `:Markdown copy html|plain|raw` of markdown.nvim.
M.CLIP_FORMATS = { html = true, plain = true, raw = true }

---@param s string
---@return string
local function strip_angle(s)
  return s:match("^<(.+)>$") or s
end

---@param s string
---@return string
local function trim(s)
  return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

--- The target of a link as written in its parentheses: without the brackets of `<target>` and without a title
--- (`(url "Title")`, `(url 'Title')`, `(url (Title))`).
---@param inner string  what stands between the parentheses
---@return string
local function link_target(inner)
  local t = trim(inner)
  local angled = t:match("^(%b<>)")
  if angled then
    return angled:sub(2, -2)
  end
  return t:match("^(%S+)%s+[\"'(]") or t
end

--- One line outside a fence with its links written out. The text of a link holds no bracket (`[a] and [b](u)` is
--- the link `b`), the target may hold balanced parentheses (`wiki/Foo_(bar)`), and a code span stays as it is.
---@param line string
---@return string
local function plain_line(line)
  local parts = {}
  local pos = 1
  while pos <= #line do
    local s, e = line:find("(`+).-%1", pos)
    local before = s and line:sub(pos, s - 1) or line:sub(pos)
    before = before:gsub("(!?)%[([^%[%]]*)%](%b())", function(_, text, paren)
      local t = link_target(paren:sub(2, -2))
      if t == "" then
        return nil
      end
      text = trim(text)
      if text == "" or strip_angle(text) == t then
        return t
      end
      return ("%s (%s)"):format(text, t)
    end)
    before = before:gsub("<(https?://[^%s>]+)>", "%1")
    parts[#parts + 1] = before
    if not s then
      break
    end
    parts[#parts + 1] = line:sub(s, e)
    pos = e + 1
  end
  return table.concat(parts)
end

--- The lines with every inline Markdown link written out: `[text](target)` becomes `text (target)`, or the target
--- alone when the text is empty or the target itself (`<target>` too); an image `![alt](src)` the same. An autolink
--- `<https://…>` loses its brackets. Fenced code blocks (``` or ~~~) stay as they are. The rules of `plain_lines` in
--- markdown.nvim (`:Markdown copy plain`), so Neovim and the page copy alike.
---@param lines string[]
---@return string[]
function M.plain_lines(lines)
  local out = {}
  local in_fence = false
  for i, line in ipairs(lines) do
    if line:match("^%s*[`~][`~][`~]") then
      in_fence = not in_fence
    elseif not in_fence then
      line = plain_line(line)
    end
    out[i] = line
  end
  return out
end

--- A text as it goes to the clipboard in `format` (`M.CLIP_FORMATS`): `text` is the plain text, `html` the rich text
--- beside it (`html` only; `casedesk.markdown.to_html`, the reader of lib.nvim's `lib.lua.markdown_html`).
---@param p table  `{ format, text = blob }`
---@param blobs string[]
---@return table
local function clip_call(p, blobs)
  if type(p) ~= "table" or not M.CLIP_FORMATS[p.format] then
    bad("params.format must be html, plain or raw")
  end
  local text = blob(blobs, p.text, "text")
  local out = { kind = "casedesk-web.clip", schema = M.SCHEMA, format = p.format, html = vim.NIL }
  if p.format == "raw" then
    out.text = text
    return out
  end
  local lines = vim.split((text:gsub("\r\n", "\n")), "\n", { plain = true })
  if p.format == "plain" then
    out.text = table.concat(M.plain_lines(lines), "\n")
  else
    out.text = text
    out.html = require("casedesk.markdown").to_html(lines)
  end
  return out
end

--- A module a page packs apart (a lazy part) and hands over: loaded once from the blob `code`, then called.
local plugins = {}
local function plugin_call(p, blobs)
  local name = tostring(p.name)
  if not plugins[name] then
    local chunk, err = load(blob(blobs, p.code, "code"), "@" .. name, "t")
    if not chunk then
      bad("code: " .. tostring(err))
    end
    plugins[name] = chunk()
  end
  return plugins[name](p, blobs)
end

--- The methods of the door. `params` is the decoded `params` of the request, `blobs` the texts handed in beside it.
local METHODS = {
  hello = function()
    local api = vim.json.decode(require("casedesk.web.api").call('{"op":"version"}'))
    return {
      kind = "casedesk-web.hello",
      schema = M.SCHEMA,
      lua = _VERSION,
      jit = type(jit) == "table" and jit.version or vim.NIL,
      api = api.ok and api.result.version or vim.NIL,
    }
  end,
  -- which files are logs (the extensions) and the words of the tiers, from the pure core: the page needs no copy
  logfiles = function()
    local lf = require("casedesk.web.api").logfiles()
    return {
      kind = "casedesk-web.logfiles",
      schema = M.SCHEMA,
      extensions = lf.extensions,
      tiers = lf.tiers,
    }
  end,
  -- which of the paths a page found are logs, and of which kind (`casedesk.web.api.log_names`)
  log_names = function(params)
    if type(params) ~= "table" or type(params.paths) ~= "table" then
      bad("params.paths (a list) is needed")
    end
    local ok, r = pcall(require("casedesk.web.api").log_names, params.paths, params.member == true)
    if not ok then
      -- without the "file:line: " Lua puts in front of a message
      bad((tostring(r):gsub("^.-:%d+: ", "")))
    end
    return { kind = "casedesk-web.log_names", schema = M.SCHEMA, logs = r }
  end,
  reading_copy = function(params, blobs)
    if type(params) ~= "table" or type(params.name) ~= "string" or params.name == "" then
      bad("params.name (a string) is needed")
    end
    return M.reading_copy(blob(blobs, params.blob, "reading_copy"), params.name)
  end,
  case_layout = case_layout,
  cases = cases_of,
  search = search_of,
  knowledge = knowledge_of,
  overview = overview_of,
  fingerprints = fingerprints_of,
  similar = similar_of,
  goal = goal_of,
  time_blocks = time_blocks,
  time_minutes = time_minutes,
  sla = sla_call,
  sla_report = sla_report_call,
  sla_levels = sla_levels_call,
  sla_file = sla_file_call,
  timeline = timeline_call,
  range = range_call,
  stream_files = stream_files,
  stream_view = stream_view,
  refs = refs_of,
  report = report_of,
  doc_view = doc_view,
  clip = clip_call,
  plugin = plugin_call,
  zip = zip_call,
  file_rule = file_rule,
  ink = ink_call,
  tasklink = tasklink_call,
  open = open,
  view = view,
  children = children,
  export = export_call,
  catalog_entry = catalog_entry,
  catalog_change = catalog_change,
  original = original,
  log_diff = log_diff,
  close = function()
    S = nil
    return { kind = "casedesk-web.closed", schema = M.SCHEMA }
  end,
}

--- One call: the answer as "<code>\n<json>", code empty for an answer. Never throws: an error is an answer too
--- (`casedesk-web.error`), so the page always reads one JSON document.
---@param method string
---@param request string  JSON of `{ "params": {...} }`, or empty
---@param ... string  texts the request names by number (`blob = 1`)
---@return string
function M.door(method, request, ...)
  local blobs = { ... }
  local ok, result = pcall(function()
    local fn = METHODS[method]
    if not fn then
      error({ code = "unknown_method", message = "no method " .. tostring(method) })
    end
    local params
    if request and request ~= "" then
      local decoded = vim.json.decode(request)
      params = type(decoded) == "table" and decoded.params or nil
    end
    return fn(params, blobs)
  end)
  if ok then
    return "\n" .. vim.json.encode(result)
  end
  local code, message = "internal", tostring(result)
  if type(result) == "table" then
    code, message = tostring(result.code or code), tostring(result.message or message)
  end
  return code
    .. "\n"
    .. vim.json.encode({
      kind = "casedesk-web.error",
      schema = M.SCHEMA,
      code = code,
      message = message,
    })
end

return M
