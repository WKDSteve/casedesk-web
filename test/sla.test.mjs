// sla.html without the page: the settings as kept, the zone as its transitions, the texts of a cell as Neovim writes
// them (casedesk.sla.dashboard, casedesk.sla.clock.format_duration), the newest stream of a case.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { alarmNote, alarmStep, alarmSummary, alarmTitle, atText, ballText, cellBar, cellText, formatDuration, isCaseFolder, levelTag, newestStream, ownSlaLevels, permilleText, prText, quoteText, rowBall, readSlaSettings, SLA_DEFAULTS, slaAlarms, withOwnSlaLevels, zoneTransitions } from '../src/sla/util.js';

describe('sla.html, the parts without the page', () => {
  test('the settings: field by field, anything else the default', () => {
    assert.deepEqual(readSlaSettings(null), SLA_DEFAULTS);
    const s = readSlaSettings({ priorities: ['3', '9', '1'], hideWaiting: true, sort: 'company', open: 'Offen', expanded: true, case: '123' });
    assert.deepEqual(s, { priorities: ['1', '3'], hideWaiting: true, sort: 'company', open: 'Offen', expanded: true, levels: {}, warnAt: 0.25, notify: false, profile: 'gold', window: '', profileLevels: {} });
    assert.equal(readSlaSettings({ notify: true }).notify, true);
    assert.equal(readSlaSettings({ notify: 'yes' }).notify, false);
    // own SLA values in seconds and the warning threshold; a wrong field is left out
    const own = readSlaSettings({ levels: { 2: { first_response: 3600, cadence: [7200, 'x'], fix: -1 }, 7: { fix: 60 }, 3: { fix: 1.5 } }, warnAt: 0.4 });
    assert.deepEqual(own.levels, { 2: { first_response: 3600, cadence: [7200] } });
    assert.equal(own.warnAt, 0.4);
    for (const warnAt of [0, 1, '0.3', 2]) assert.equal(readSlaSettings({ warnAt }).warnAt, 0.25, String(warnAt));
    assert.deepEqual(readSlaSettings({ levels: [1, 2] }).levels, {});
    for (const open of ['../x', 'a/b', '', '.', 'C:']) assert.equal(readSlaSettings({ open }).open, 'Open', open);
    assert.equal(readSlaSettings({ sort: 'random' }).sort, 'urgent');
  });

  test('the SLA profile, its window and its own values: Gold by default, SAP keeps the values of before', () => {
    assert.equal(SLA_DEFAULTS.profile, 'gold');
    assert.equal(readSlaSettings({ profile: 'platinum' }).profile, 'platinum');
    assert.equal(readSlaSettings({ profile: 'bronze' }).profile, 'gold');
    assert.equal(readSlaSettings({ window: '24x7' }).window, '24x7');
    assert.equal(readSlaSettings({ window: '10x5' }).window, '');
    // false: this level has no such clock (typed as -)
    const s = readSlaSettings({ levels: { 2: { fix: 60 } }, profileLevels: { gold: { 1: { first_response: false, cadence: false, fix: 'x' } }, sap: { 1: { fix: 60 } }, bronze: { 1: { fix: 60 } } } });
    assert.deepEqual(s.profileLevels, { gold: { 1: { first_response: false, cadence: false } } });
    assert.deepEqual(ownSlaLevels(s), s.profileLevels.gold);
    assert.deepEqual(ownSlaLevels({ ...s, profile: 'sap' }), { 2: { fix: 60 } }, 'SAP: the values kept before there were profiles');
    assert.deepEqual(ownSlaLevels({ ...s, profile: 'platinum' }), {});
    const changed = withOwnSlaLevels(s, { 3: { fix: 120 } });
    assert.deepEqual(changed.profileLevels.gold, { 3: { fix: 120 } });
    assert.deepEqual(changed.levels, s.levels);
    assert.equal(withOwnSlaLevels(s, {}).profileLevels.gold, undefined, 'no empty entry kept');
    assert.deepEqual(withOwnSlaLevels({ ...s, profile: 'sap' }, {}).levels, {});
  });

  test('the zone: the offset at the start, then each change to the second', () => {
    // an invented zone: +60 min, +120 from second 1000003 to 2000007, then +60 again
    const offsetAt = (ms) => (ms >= 1_000_003_000 && ms < 2_000_007_000 ? 120 : 60);
    assert.deepEqual(zoneTransitions(0, 3_000_000, offsetAt), [
      { at: 0, offset: 3600 },
      { at: 1_000_003, offset: 7200 },
      { at: 2_000_007, offset: 3600 },
    ]);
    assert.deepEqual(zoneTransitions(0, 100_000, () => 0), [{ at: 0, offset: 0 }]);
  });

  test('a duration as Neovim writes it', () => {
    const cases = [
      [0, '0m'],
      [59, '0m'],
      [3661, '1h 1m'],
      [86400, '1T 0h'],
      [90061, '1T 1h'],
      [-300, '-5m'],
      [-93600, '-1T 2h'],
    ];
    for (const [s, text] of cases) assert.equal(formatDuration(s), text, String(s));
  });

  test('a cell: its text, PF behind, the bar of six', () => {
    assert.equal(cellText({ state: 'none' }), '-');
    assert.equal(cellText({ state: 'unknown' }), '?');
    assert.equal(cellText({ state: 'met' }), 'erfüllt');
    assert.equal(cellText({ state: 'stopped' }), 'Kunde');
    assert.match(cellText({ state: 'stopped', until_at: 1774854000 }), /^bis \d\d\.\d\d\. \d\d:\d\d$/);
    assert.equal(cellText({ state: 'warn', remaining: 5400 }), '1h 30m');
    assert.equal(cellText({ state: 'ok', remaining: 7200, product_defect: true }), '2h 0m PF');
    assert.equal(cellBar({ fill: 2 }), '██░░░░');
    assert.equal(cellBar({ fill: 0 }), '░░░░░░');
    assert.equal(cellBar({}), '');
  });

  test('the times of the columns Kunde and Gesendet', () => {
    assert.match(atText(1774854000), /^\d\d\.\d\d\. \d\d:\d\d$/);
    assert.equal(atText(undefined), '-');
    assert.equal(atText(null), '-');
  });

  test('whose turn', () => {
    assert.equal(ballText({ kind: 'us' }), 'Wir');
    assert.equal(ballText({ kind: 'customer' }), 'Kunde');
    assert.equal(ballText({ kind: 'development' }), 'Entwicklung');
    assert.equal(ballText({ kind: 'none' }), 'keine Priorität');
    assert.match(ballText({ kind: 'pending', until_at: 1774854000 }), /^vereinbart bis \d\d\.\d\d\.$/);
  });

  test('a level, the column Pr and the column Ball: Sev 0 named, a level without any clock ohne Uhr', () => {
    assert.deepEqual(['0', '2'].map(levelTag), ['S0', 'P2']);
    assert.equal(prText({ digit: '2' }), 'P2');
    assert.equal(prText({ digit: '2', sev0: true }), 'P2 Sev 0');
    assert.equal(prText({}), 'P?');
    assert.deepEqual(rowBall({ no_clock: true, ball: { kind: 'us', hl: 'ok' } }), { text: 'ohne Uhr', hl: 'dim' });
    assert.deepEqual(rowBall({ ball: { kind: 'us', hl: 'ok' } }), { text: 'Wir', hl: 'ok' });
    // own values of Sev 0 are kept like any level's
    assert.deepEqual(readSlaSettings({ levels: { 0: { first_response: 600 } } }).levels, { 0: { first_response: 600 } });
  });

  test('the alarms: the clocks at ▲ and ✖, the title of the tab, the texts of a notification', () => {
    const cell = (hl, remaining) => ({ hl, remaining, glyph: '' });
    const rows = [
      { id: '1', company: 'Alpha', title: 'secret', first: cell('ok'), update: cell('over', -7800), fix: cell('warn', 5400) },
      { id: '2', first: cell('warn', 600), update: cell('wait'), fix: cell('ok') },
      { id: '3', first: cell('dim'), update: cell('ok'), fix: cell('ok') },
      { id: '4', error: 'broken' },
    ];
    const alarms = slaAlarms(rows);
    assert.deepEqual(alarms.map((a) => a.key), ['1|update|over', '1|fix|warn', '2|first|warn']);
    assert.deepEqual(slaAlarms(null), []);
    // a case counts once, by its worst clock
    assert.equal(alarmTitle(alarms, 'casedesk SLA'), '(1✖ 1▲) casedesk SLA');
    assert.equal(alarmTitle(alarms.filter((a) => a.hl === 'warn'), 'casedesk SLA'), '(2▲) casedesk SLA');
    assert.equal(alarmTitle([], 'casedesk SLA'), 'casedesk SLA');
    assert.deepEqual(alarmNote(alarms[0]), { title: '✖ 1: Rückmeldung überfällig', body: 'seit 2h 10m überfällig' });
    assert.deepEqual(alarmNote(alarms[2]), { title: '▲ 2: Erstreaktion knapp', body: 'noch 10m' });
    // no title, no company in what goes to the system
    for (const a of alarms) for (const s of ['Alpha', 'secret']) assert.ok(!JSON.stringify(alarmNote(a)).includes(s));
    assert.deepEqual(alarmSummary(alarms), { title: 'SLA', body: '1 Uhr überfällig, 2 knapp' });
    assert.equal(alarmSummary([]), null);
  });

  test('the steps of the notifications: a summary first, then each clock new at ▲ or ✖ once', () => {
    const row = (id, update, fix = 'ok') => ({ id, first: { hl: 'ok' }, update: { hl: update, remaining: 60 }, fix: { hl: fix, remaining: 60 } });
    const fresh = (s) => s.fresh.map((a) => a.key);
    const here = { root: {}, open: 'Open' };

    // the first reading: one summary, nothing one by one
    let s = alarmStep(null, [row('1', 'warn'), row('2', 'ok')], here, 'read');
    assert.deepEqual(fresh(s), []);
    assert.deepEqual(s.summary, { title: 'SLA', body: '1 knapp' });
    // the minute: ▲ to ✖ is new, as is a clock that comes to ▲; what stays is not notified again
    s = alarmStep(s.state, [row('1', 'over'), row('2', 'warn')], here, 'tick');
    assert.deepEqual(fresh(s), ['1|update|over', '2|update|warn']);
    assert.equal(s.summary, null);
    s = alarmStep(s.state, [row('1', 'over'), row('2', 'warn')], here, 'read');
    assert.deepEqual(fresh(s), []);
    // a case that cannot be read keeps its keys: readable again, it is not notified again
    s = alarmStep(s.state, [row('1', 'over'), { id: '2', error: 'busy' }], here, 'tick');
    s = alarmStep(s.state, [row('1', 'over'), row('2', 'warn')], here, 'tick');
    assert.deepEqual(fresh(s), []);
    // a reply sent: the clock leaves ▲; when it comes back later, it is new again
    s = alarmStep(s.state, [row('1', 'over'), row('2', 'ok')], here, 'tick');
    s = alarmStep(s.state, [row('1', 'over'), row('2', 'warn')], here, 'tick');
    assert.deepEqual(fresh(s), ['2|update|warn']);
    // a change of the view (P4 shown again): the new base, nothing notified
    s = alarmStep(s.state, [row('1', 'over'), row('2', 'warn'), row('4', 'over', 'warn')], here, 'view');
    assert.deepEqual(fresh(s), []);
    assert.equal(s.summary, null);
    s = alarmStep(s.state, [row('1', 'over'), row('2', 'warn'), row('4', 'over', 'warn')], here, 'tick');
    assert.deepEqual(fresh(s), []);

    // another folder (or another folder of open cases): a first reading again, even after a minute of the old one
    const other = { root: {}, open: 'Open' };
    s = alarmStep(s.state, [row('7', 'over')], other, 'read');
    assert.deepEqual(fresh(s), []);
    assert.deepEqual(s.summary, { title: 'SLA', body: '1 Uhr überfällig' });
    s = alarmStep(s.state, [row('7', 'over')], { root: other.root, open: 'Offen' }, 'read');
    assert.ok(s.summary);
  });

  test('the newest stream of Research/, and which folders are cases', () => {
    assert.equal(newestStream(['01_ActivityStream.md', '10_ActivityStream.md', '02_ActivityStream.md', 'notes.md']), '10_ActivityStream.md');
    assert.equal(newestStream(['01_ActivityStream.mapping.md', 'ActivityStream.md']), null);
    assert.deepEqual(['1571772', '_archive', '.git'].map(isCaseFolder), [true, false, false]);
  });
});

describe('the quote of the report', () => {
  test('per mille as :Cases sla report writes it, a dash without a reply counted', () => {
    assert.equal(permilleText(667), '66.7%');
    assert.equal(permilleText(1000), '100.0%');
    assert.equal(permilleText(0), '0.0%');
    assert.equal(permilleText(5), '0.5%');
    for (const v of [undefined, null, -1, 1.5, '500']) assert.equal(permilleText(v), '–', String(v));
    assert.equal(quoteText({ met: 1, missed: 1, nodata: 0, total: 2, permille: 500 }), '1/2 (50.0%) met, 0 ohne last_reply_sent');
    assert.equal(quoteText({ met: 0, missed: 0, nodata: 2, total: 0 }), '0/0 (–) met, 2 ohne last_reply_sent');
  });
});
