// sla.html without the page: the settings as kept, the zone as its transitions, the texts of a cell as Neovim writes
// them (casedesk.sla.dashboard, casedesk.sla.clock.format_duration), the newest stream of a case.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { atText, ballText, cellBar, cellText, formatDuration, isCaseFolder, newestStream, readSlaSettings, SLA_DEFAULTS, zoneTransitions } from '../src/sla/util.js';

describe('sla.html, the parts without the page', () => {
  test('the settings: field by field, anything else the default', () => {
    assert.deepEqual(readSlaSettings(null), SLA_DEFAULTS);
    const s = readSlaSettings({ priorities: ['3', '9', '1'], hideWaiting: true, sort: 'company', open: 'Offen', expanded: true, case: '123' });
    assert.deepEqual(s, { priorities: ['1', '3'], hideWaiting: true, sort: 'company', open: 'Offen', expanded: true, levels: {}, warnAt: 0.25 });
    // own SLA values in seconds and the warning threshold; a wrong field is left out
    const own = readSlaSettings({ levels: { 2: { first_response: 3600, cadence: [7200, 'x'], fix: -1 }, 7: { fix: 60 }, 3: { fix: 1.5 } }, warnAt: 0.4 });
    assert.deepEqual(own.levels, { 2: { first_response: 3600, cadence: [7200] } });
    assert.equal(own.warnAt, 0.4);
    for (const warnAt of [0, 1, '0.3', 2]) assert.equal(readSlaSettings({ warnAt }).warnAt, 0.25, String(warnAt));
    assert.deepEqual(readSlaSettings({ levels: [1, 2] }).levels, {});
    for (const open of ['../x', 'a/b', '', '.', 'C:']) assert.equal(readSlaSettings({ open }).open, 'Open', open);
    assert.equal(readSlaSettings({ sort: 'random' }).sort, 'urgent');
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

  test('the newest stream of Research/, and which folders are cases', () => {
    assert.equal(newestStream(['01_ActivityStream.md', '10_ActivityStream.md', '02_ActivityStream.md', 'notes.md']), '10_ActivityStream.md');
    assert.equal(newestStream(['01_ActivityStream.mapping.md', 'ActivityStream.md']), null);
    assert.deepEqual(['1571772', '_archive', '.git'].map(isCaseFolder), [true, false, false]);
  });
});
