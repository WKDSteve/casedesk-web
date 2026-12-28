-- The reader of a hand-written month of time, for the view Arbeitszeit of casedesk.html: asked by src/app/time.js
-- as the door `plugin` (src/casedesk_web.lua), which loads this file from the blob the page carries and calls the
-- function it returns. It is not in the bundle because no other page needs it.

--- The largest file it reads.
local MAX_TEXT = 512 * 1024

local function bad(message)
  error({ code = "bad_request", message = message })
end

--- A hand-written month of time (the lines Stefan notes for calls, meetings and mails) as `manual` entries in the form
--- of `time-blocks/1`. A day header `Mo, 13.07.:` opens a day; a line with only a time is its start (the first) or end;
--- `HH:MM - HH:MM Text` is that span; `- Text: 1h 30m` is that long and is placed after the entry before it (from the
--- start of the day, 09:00 without one). Lines that are none of these come back with their number.
---@param p table  `{ year?, areas? = { [number] = area } }`
---@param blobs string[]  the file
---@return table
return function(p, blobs)
  if type(p) ~= "table" then
    bad("params are needed")
  end
  local text = blobs[p.file]
  if type(text) ~= "string" then
    bad("params.file must name a blob")
  end
  if #text > MAX_TEXT then
    bad("the file is larger than the door reads")
  end
  local blocks = require("casedesk.worklog.blocks")
  local case_tag = require("casedesk.task_rules").case_tag
  local areas = type(p.areas) == "table" and p.areas or {}
  local year = tonumber(text:match("^\239?\187?\191?#[^\n]-(%d%d%d%d)")) or tonumber(p.year)
  local entries, cases, problems, days, seen, used = {}, {}, {}, {}, {}, {}
  local date, cursor, started, n = nil, nil, false, 0

  local function minutes(hhmm)
    local h, m = hhmm:match("^(%d%d?):(%d%d)$")
    h, m = tonumber(h), tonumber(m)
    if not h or m > 59 or h * 60 + m > 1440 then
      return nil
    end
    return h * 60 + m
  end
  local function clock(t)
    return ("%02d:%02d"):format(math.floor(t / 60), t % 60)
  end
  local function problem(why)
    problems[#problems + 1] = { line = n, why = why }
  end
  local function add(a, b, what)
    if not date then
      return problem("kein Tag davor")
    end
    if b <= a or b > 1440 then
      return problem("die Zeit passt nicht in den Tag")
    end
    what = vim.trim((what:gsub("[%c{}]", " "):gsub("%s+#", " "):gsub("^#", ""):gsub("%s+", " "):gsub(":$", "")))
    local short = what:match("%f[%d]%d%d%d%d%d+%f[%D]")
    local area = short and areas[short]
    local ref = area and (area .. "/" .. short) or nil
    local key = ("f:%s:%s:%s"):format(date, short or "-", clock(a):gsub(":", ""))
    local base, k = key, 1
    while used[key] do
      k = k + 1
      key = base .. "." .. k
    end
    used[key] = true
    entries[#entries + 1] = {
      date = date,
      start = clock(a),
      ["end"] = clock(b),
      type = "work",
      certainty = "manual",
      title = what,
      tags = area and { case_tag({ area = area, short = short }) } or {},
      key = key,
    }
    cases[#cases + 1] = ref or vim.NIL
    if not seen[date] then
      seen[date] = true
      days[#days + 1] = date
    end
    cursor = b
  end
  --- "1h 30m", "45m", "2h" at the end of a line: the text before it and the minutes.
  local function duration(s)
    local what, h, m = s:match("^(.-)%s+(%d+)h%s*(%d+)m$")
    if not what then
      what, h = s:match("^(.-)%s+(%d+)h$")
      m = what and 0
    end
    if not what then
      what, m = s:match("^(.-)%s+(%d+)m$")
      h = what and 0
    end
    if not what then
      return nil
    end
    return what, tonumber(h) * 60 + tonumber(m)
  end

  for line in (text:gsub("^\239\187\191", ""):gsub("\r\n?", "\n") .. "\n"):gmatch("([^\n]*)\n") do
    n = n + 1
    local body = vim.trim(line)
    local d, mo, rest = body:match("^%a%a%a?%.?,?%s*(%d%d?)%.(%d%d?)%.(.-)$")
    local from, to, what = body:match("^[-*]?%s*(%d%d?:%d%d)%s*%-%s*(%d%d?:%d%d)%s+(.+)$")
    if body == "" or body == "-" or body == "*" or body:sub(1, 1) == "#" then
    elseif d then
      local y = tonumber(rest:match("^(%d%d%d%d)")) or year
      local day = y and ("%04d-%02d-%02d"):format(y, tonumber(mo), tonumber(d))
      date, cursor, started = nil, nil, false
      if not y then
        problem("kein Jahr: die erste Überschrift nennt keins")
      elseif not blocks.day_number(day) then
        problem("kein Tag")
      else
        date = day
      end
    elseif body:match("^%d%d?:%d%d$") then
      local t = minutes(body)
      if not t then
        problem("keine Uhrzeit")
      elseif not started then
        started, cursor = true, t
      end
    elseif from then
      local a, b = minutes(from), minutes(to)
      if a and b then
        add(a, b, what)
      else
        problem("keine Uhrzeit")
      end
    else
      local label, len = duration((body:gsub("^[-*]%s+", "")))
      if label and len > 0 then
        local a = cursor or 9 * 60
        add(a, a + len, label)
      else
        problem("nicht gelesen")
      end
    end
  end
  table.sort(days)
  return {
    kind = "casedesk-web.time_manual",
    entries = entries,
    cases = cases,
    days = days,
    problems = problems,
  }
end
