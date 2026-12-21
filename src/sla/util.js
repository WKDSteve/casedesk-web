// sla.html, the parts without the page: the zone of the browser as its transitions, the texts of a cell as the SLA
// dashboard of Neovim writes them (casedesk.sla.dashboard), the newest stream of a case, the settings of the view.
// The reckoning is the core's (door `sla`); these only turn its data into words. build/pack.mjs puts this file in front
// of src/sla/main.js as one classic script; test/sla.test.mjs imports it as a module.

/** The sorts of the table, as Neovim names them. */
export const SLA_SORTS = { urgent: 'dringendste zuerst', priority: 'nach Priorität', company: 'nach Firma' };

/** The settings of the view (localStorage; never a case). `notify`: the browser's notifications are wanted. */
export const SLA_DEFAULTS = { priorities: ['1', '2', '3', '4'], hideWaiting: false, sort: 'urgent', open: 'Open', expanded: false, levels: {}, warnAt: 0.25, notify: false, profile: 'gold', window: '', profileLevels: {} };

/**
 * The SLA profiles of casedesk.nvim (`casedesk.sla.defaults`, docs/SLA.md "Profile") the cases can count by, in the
 * order offered: Gold (the normal support), Platinum, SAP (the case SLA of the Escalation Playbook).
 */
export const SLA_PROFILES = { gold: 'Gold', platinum: 'Platinum', sap: 'SAP' };

/** The windows a whole profile can count in (as `:Cases sla window`); '' leaves each priority its own. */
export const SLA_WINDOWS = { '': 'je Priorität', business: 'Bürozeit', '24x7': '24x7' };

/** The name of a level of the SLA numbers: `P2`, and `S0` for Sev 0 (a severity, no priority). */
export const levelTag = (digit) => (digit === '0' ? 'S0' : `P${digit}`);

/** The column Pr of a row: the priority (`P?` for none), and Sev 0 where the case is set to it. */
export const prText = (r) => (r.digit ? `P${r.digit}${r.sev0 ? ' Sev 0' : ''}` : 'P?');

/** The column Ball of a row: `ohne Uhr` for a level without any clock (SAP's Low), else whose turn it is. */
export const rowBall = (r) => (r.no_clock ? { text: 'ohne Uhr', hl: 'dim' } : { text: ballText(r.ball), hl: r.ball.hl });

/** The three clocks of a row, as the columns name them. */
export const SLA_CLOCKS = { first: 'Erstreaktion', update: 'Rückmeldung', fix: 'Korrektur' };

/**
 * The clocks of the rows below the warning threshold (`warn`, ▲) or overdue (`over`, ✖), as the core marks a cell
 * (`hl`): one entry per clock, `key` names case, clock and state (a clock that goes from ▲ to ✖ is a new entry).
 */
export function slaAlarms(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.error) continue;
    for (const clock of Object.keys(SLA_CLOCKS)) {
      const c = r[clock];
      if (c && (c.hl === 'warn' || c.hl === 'over')) out.push({ key: `${r.id}|${clock}|${c.hl}`, id: r.id, clock, hl: c.hl, remaining: c.remaining });
    }
  }
  return out;
}

/**
 * One step of the notifications, after each reckoning. `prev`: the state of the step before (`{ root, open, keys }`) or
 * null; `rows`: the rows of this reckoning; `from`: what they were read from (`root`, the folder's handle, and `open`, the
 * name of the folder of open cases; another one is a first reading again); `why`: `read`, `tick` or `view` (see
 * reckon in main.js). Gives the new state, the alarms now, the clocks to notify (`fresh`: new at ▲ or ✖ since the step
 * before; none on a first reading or a change of the view) and the summary of a first reading (or null). The state
 * holds the alarms now: a clock that leaves ▲ (a reply sent) and comes back later is new again. A case that cannot be
 * read this time keeps its keys, so it is not notified again once it can.
 */
export function alarmStep(prev, rows, from, why) {
  const now = slaAlarms(rows);
  const first = !prev || prev.root !== from.root || prev.open !== from.open;
  const fresh = first || why === 'view' ? [] : now.filter((a) => !prev.keys.has(a.key));
  const broken = new Set((Array.isArray(rows) ? rows : []).filter((r) => r?.error).map((r) => r.id));
  const kept = first ? [] : [...prev.keys].filter((k) => broken.has(k.slice(0, k.indexOf('|'))));
  return {
    state: { root: from.root, open: from.open, keys: new Set([...kept, ...now.map((a) => a.key)]) },
    now,
    fresh,
    summary: first && why !== 'view' ? alarmSummary(now) : null,
  };
}

/** The title of the tab: the cases with a clock overdue and (the others) below the threshold in front, `(2✖ 1▲) …`. */
export function alarmTitle(alarms, base) {
  const over = new Set(alarms.filter((a) => a.hl === 'over').map((a) => a.id));
  const warn = new Set(alarms.filter((a) => a.hl === 'warn' && !over.has(a.id)).map((a) => a.id));
  const parts = [];
  if (over.size) parts.push(`${over.size}✖`);
  if (warn.size) parts.push(`${warn.size}▲`);
  return parts.length ? `(${parts.join(' ')}) ${base}` : base;
}

/**
 * The text of a notification for one clock: the case's number, the clock, the time left or over. Never the title or
 * the company: a notification lands in the system's notification centre.
 */
export function alarmNote(a) {
  const left = typeof a.remaining === 'number' ? formatDuration(Math.abs(a.remaining)) : '';
  const what = a.hl === 'over' ? 'überfällig' : 'knapp';
  const body = a.hl === 'over' ? (left ? `seit ${left} überfällig` : 'überfällig') : left ? `noch ${left}` : 'unter der Warnschwelle';
  return { title: `${a.hl === 'over' ? '✖' : '▲'} ${a.id}: ${SLA_CLOCKS[a.clock]} ${what}`, body };
}

/** The one text on the first reading: how many clocks are overdue and below the threshold already, or null. */
export function alarmSummary(alarms) {
  if (!alarms.length) return null;
  const over = alarms.filter((a) => a.hl === 'over').length;
  const warn = alarms.length - over;
  return { title: 'SLA', body: [over ? `${over} ${over === 1 ? 'Uhr' : 'Uhren'} überfällig` : '', warn ? `${warn} knapp` : ''].filter(Boolean).join(', ') };
}

/** The most seconds an own SLA value may be (as casedesk.sla.level_text: longer than any contract). */
const MAX_SLA_SECONDS = 5 * 52 * 7 * 86400;
const slaSeconds = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_SLA_SECONDS;

/**
 * Own SLA values as kept (`{ [digit]: { first_response?, cadence?, fix? } }`, seconds; `false` for "this level has no
 * such clock", as `-` is typed): a wrong field is left out.
 */
export function readSlaLevels(raw) {
  const out = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  // '0': SAP's Sev 0, which tightens the clocks of a case set to it
  for (const d of ['0', '1', '2', '3', '4']) {
    const v = raw[d];
    if (typeof v !== 'object' || v === null) continue;
    const clean = {};
    if (slaSeconds(v.first_response) || v.first_response === false) clean.first_response = v.first_response;
    if (slaSeconds(v.fix) || v.fix === false) clean.fix = v.fix;
    if (v.cadence === false) clean.cadence = false;
    else if (Array.isArray(v.cadence) && slaSeconds(v.cadence[0])) clean.cadence = slaSeconds(v.cadence[1]) ? [v.cadence[0], v.cadence[1]] : [v.cadence[0]];
    if (Object.keys(clean).length) out[d] = clean;
  }
  return out;
}

/** The settings as kept, checked field by field; anything else is the default. */
export function readSlaSettings(raw) {
  const s = { ...SLA_DEFAULTS, priorities: [...SLA_DEFAULTS.priorities], levels: {}, profileLevels: {} };
  if (typeof raw !== 'object' || raw === null) return s;
  if (Array.isArray(raw.priorities)) s.priorities = ['1', '2', '3', '4'].filter((d) => raw.priorities.includes(d));
  if (typeof raw.hideWaiting === 'boolean') s.hideWaiting = raw.hideWaiting;
  if (Object.hasOwn(SLA_SORTS, raw.sort)) s.sort = raw.sort;
  // the name of the folder of the open cases: one name, no path
  if (typeof raw.open === 'string' && /^[^/\\:*?"<>|]{1,64}$/.test(raw.open) && raw.open !== '.' && raw.open !== '..') s.open = raw.open;
  if (typeof raw.expanded === 'boolean') s.expanded = raw.expanded;
  s.levels = readSlaLevels(raw.levels);
  if (Object.hasOwn(SLA_PROFILES, raw.profile)) s.profile = raw.profile;
  if (Object.hasOwn(SLA_WINDOWS, raw.window)) s.window = raw.window;
  // the own values of the profiles other than SAP (`levels` holds SAP's, as before there were profiles)
  if (typeof raw.profileLevels === 'object' && raw.profileLevels !== null && !Array.isArray(raw.profileLevels)) {
    for (const p of Object.keys(SLA_PROFILES)) {
      if (p === 'sap') continue;
      const own = readSlaLevels(raw.profileLevels[p]);
      if (Object.keys(own).length) s.profileLevels[p] = own;
    }
  }
  if (typeof raw.warnAt === 'number' && raw.warnAt > 0 && raw.warnAt < 1) s.warnAt = raw.warnAt;
  if (typeof raw.notify === 'boolean') s.notify = raw.notify;
  return s;
}

/**
 * The zone as its transitions `[{ at, offset }]` (epoch seconds; offset in seconds east of UTC) from `from` to `to`
 * (epoch seconds), read from `offsetAt(epochMs)` (minutes east, as `-Date#getTimezoneOffset()`): the first entry is the
 * offset at `from`, then one per change, found to the second.
 */
export function zoneTransitions(from, to, offsetAt) {
  const off = (s) => offsetAt(s * 1000) * 60;
  const out = [{ at: from, offset: off(from) }];
  const step = 6 * 3600;
  for (let a = from; a < to; a += step) {
    const b = Math.min(a + step, to);
    if (off(a) === off(b)) continue;
    // the change lies in (a, b]: the first second with the new offset
    let lo = a;
    let hi = b;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (off(mid) === off(a)) lo = mid;
      else hi = mid;
    }
    out.push({ at: hi, offset: off(hi) });
  }
  return out;
}

/** A duration as Neovim writes it (`casedesk.sla.clock.format_duration`): `2T 3h`, `3h 20m`, `45m`, `-1h 5m`. */
export function formatDuration(seconds) {
  const sign = seconds < 0 ? '-' : '';
  const s = Math.abs(seconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const parts = [];
  if (days > 0) parts.push(`${days}T`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  if (days === 0) parts.push(`${minutes}m`);
  return sign + parts.join(' ');
}

const slaPad2 = (n) => String(n).padStart(2, '0');

/** `31.03.` or `31.03. 14:05` of an epoch in the browser's zone, as Neovim writes `%d.%m.` and `%d.%m. %H:%M`. */
export function formatAt(epoch, withTime) {
  const d = new Date(epoch * 1000);
  const day = `${slaPad2(d.getDate())}.${slaPad2(d.getMonth() + 1)}.`;
  return withTime ? `${day} ${slaPad2(d.getHours())}:${slaPad2(d.getMinutes())}` : day;
}

/** A time of the columns *Kunde* and *Gesendet*: `31.03. 14:05`, or `-` without one (as Neovim writes it). */
export function atText(epoch) {
  return typeof epoch === 'number' ? formatAt(epoch, true) : '-';
}

/** The text of a cell (`casedesk.sla.dashboard`, as_cell): the time left, `erfüllt`, `bis …`, `-`, `?`; `PF` behind. */
export function cellText(c) {
  let text;
  if (c.state === 'none') text = '-';
  else if (c.state === 'unknown') text = '?';
  else if (c.state === 'met') text = 'erfüllt';
  else if (c.state === 'stopped') text = typeof c.until_at === 'number' ? `bis ${formatAt(c.until_at, true)}` : 'Kunde';
  else text = formatDuration(typeof c.remaining === 'number' ? c.remaining : 0);
  return c.product_defect ? `${text} PF` : text;
}

/** The bar of what is left of the budget (`███░░░`), or ''. */
export function cellBar(c) {
  return typeof c.fill === 'number' ? '█'.repeat(c.fill) + '░'.repeat(Math.max(0, 6 - c.fill)) : '';
}

/** Whose turn, as Neovim writes it: `Wir`, `Kunde`, `Entwicklung`, `vereinbart bis 31.03.`, `keine Priorität`. */
export function ballText(b) {
  if (!b || b.kind === 'none') return 'keine Priorität';
  if (b.kind === 'customer') return 'Kunde';
  if (b.kind === 'pending') return typeof b.until_at === 'number' ? `vereinbart bis ${formatAt(b.until_at, false)}` : 'vereinbart';
  if (b.kind === 'development') return 'Entwicklung';
  return 'Wir';
}

/** The newest Activity Stream among the names of `Research/` (`NN_ActivityStream.md`, the highest NN), or null. */
export function newestStream(names) {
  let best = null;
  let at = -1;
  for (const name of names) {
    const m = /^(\d{1,4})_ActivityStream\.md$/.exec(name);
    if (m && Number(m[1]) > at) {
      at = Number(m[1]);
      best = name;
    }
  }
  return best;
}

/** Whether a folder below the open cases is a case (`_archive`, `.git` and the like are not). */
export function isCaseFolder(name) {
  return !/^[._]/.test(name);
}

/**
 * The quote of a count of the report (door `sla_report`, `casedesk.sla.report`) as `:Cases sla report` writes it: the
 * core's whole per mille as a percent with one decimal (`66.7%`), `–` without a reply counted.
 */
export function permilleText(permille) {
  if (!Number.isInteger(permille) || permille < 0) return '–';
  return `${Math.floor(permille / 10)}.${permille % 10}%`;
}

/** A line of the report as `:Cases sla report` writes it: `1/2 (50.0%) met, 0 ohne last_reply_sent`. */
export function quoteText(g) {
  return `${g.met}/${g.total} (${permilleText(g.permille)}) met, ${g.nodata} ohne last_reply_sent`;
}

/** The own SLA values of the profile shown (`levels` for SAP, `profileLevels[profile]` for the others). */
export function ownSlaLevels(s) {
  return s.profile === 'sap' ? s.levels : (s.profileLevels[s.profile] ?? {});
}

/** The same, changed: a copy of the settings with `own` as the own values of the profile shown. */
export function withOwnSlaLevels(s, own) {
  if (s.profile === 'sap') return { ...s, levels: own };
  const profileLevels = { ...s.profileLevels };
  if (Object.keys(own).length) profileLevels[s.profile] = own;
  else delete profileLevels[s.profile];
  return { ...s, profileLevels };
}
