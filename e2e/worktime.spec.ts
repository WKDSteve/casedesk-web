// casedesk.html and the work time: the worklog of casedesk.nvim as calendar entries of a day (door `time_blocks`),
// merged or exact, pauses, time away and notes only when asked for, a case opened from its entry, and the entries chosen
// handed to tasks-web (`time_import` into the area `Zeit`). tasks-web is played by a second tab of a page from disk, as
// in tasks.spec.ts. Every case, number and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';

const SAP = 'Cases/SAP_Support/Cases';

/** An invented work repo with one case, and an invented worklog of one day (CET) beside it. */
const WORK = {
  [`${SAP}/Open/2000001/.case.json`]: JSON.stringify({ created: '2026-12-01T10:00:00+01:00', title: 'Erfundener Fall eins' }),
  '2026-12_host.jsonl': [
    '{"v":1,"kind":"span","t":"2026-12-03T09:00:00+01:00","to":"2026-12-03T10:00:00+01:00","case":"SAP/2000001"}',
    '{"v":1,"kind":"span","t":"2026-12-03T10:20:00+01:00","to":"2026-12-03T10:40:00+01:00","case":"SAP/2000001"}',
    '{"v":1,"kind":"break","t":"2026-12-03T12:00:00+01:00","to":"2026-12-03T12:30:00+01:00","note":"Mittag"}',
    '{"v":1,"kind":"span","t":"2026-12-03T13:00:00+01:00","to":"2026-12-03T14:00:00+01:00","case":"CS/42"}',
    '{"v":1,"kind":"manual","t":"2026-12-03T15:30:00+01:00","minutes":30,"case":"SAP/2000001","note":"Anruf erfunden"}',
    '{"v":1,"kind":"away","t":"2026-12-03T16:00:00+01:00","to":"2026-12-03T16:20:00+01:00"}',
    '',
  ].join('\n'),
};

/** What must never reach the browser's storage: a line of the worklog, a case as the worklog names it, a note (the folder
 * of a case opened is kept by its handle in the list of folders used, as for every case). */
const SECRETS = ['"kind":"span"', 'SAP/2000001', 'Anruf erfunden', 'Erfundener'];

/** The other tab, as tasks-web with the vault `tricentis-vault` open; it records what it was handed. */
async function fakeTasksWeb(other: Page) {
  await other.goto(pageUrl('probe.html'));
  await other.evaluate(() => {
    const w = window as unknown as { __got: unknown[] };
    w.__got = [];
    const c = new BroadcastChannel('tasks-web.handoff');
    const reply = (id: unknown, body: Record<string, unknown>) =>
      c.postMessage({ schema: 'tasks-handoff/1', to: 'casedesk-web', from: 'tasks-web', id, ...body });
    c.addEventListener('message', (ev) => {
      const d = ev.data as Record<string, unknown>;
      if (d['to'] !== 'tasks-web') return;
      w.__got.push(d);
      if (d['type'] === 'hello') reply(d['id'], { type: 'here', vault: 'tricentis-vault', writable: true });
      if (d['type'] === 'ops') reply(d['id'], { type: 'answer', ok: true, data: {} });
    });
  });
  return () => other.evaluate(() => (window as unknown as { __got: Record<string, unknown>[] }).__got);
}

test.use({ timezoneId: 'Europe/Vienna' });

test('the work time of a day: merged or exact, pauses and notes on request, a case opened, the chosen handed to tasks-web', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-12-03T18:00:00+01:00'));
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: WORK });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });

  // without a worklog folder the view says where it lies and offers to choose it
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Arbeitszeit …' }).click();
  await expect(page).toHaveURL(/#view=time$/);
  await expect(page).toHaveTitle('casedesk · Arbeitszeit');
  await expect(page.locator('#worktime')).toContainText('worklog.dir');
  await page.locator('#time-pick').click();
  await expect(page.locator('#time-range')).toHaveText('3.12.2026');

  // merged: the two sittings of 2000001 are one block, rounded; CS/42 its own; the time by hand; no pause, no time away
  const rows = page.locator('#time-body tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(page.locator('#time-sum')).toHaveText('Summe: Arbeitszeit 3:15');
  await expect(rows.nth(0).locator('td')).toHaveText(['', '09:00–10:45', 'Arbeitszeit', 'SAP 2000001', 'wahrscheinlich', '']);
  await expect(rows.nth(2).locator('td')).toHaveText(['', '15:00–15:30', 'Arbeitszeit', 'SAP 2000001', 'nachgetragen', '']);
  await expect(page.locator('#time-body .time-block')).toHaveCount(3);
  await expect(page.locator('#time-body')).not.toContainText('Anruf erfunden');

  // exact, with pauses, time away and notes
  await page.locator('input[name="time-mode"][value="exact"]').check();
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(1).locator('td').nth(1)).toHaveText('10:20–10:40');
  await page.locator('#time-breaks').check();
  await page.locator('#time-away').check();
  await expect(rows).toHaveCount(6);
  await expect(page.locator('#time-sum')).toHaveText('Summe: Arbeitszeit 2:50 · Pause 0:30 · weg 0:20');
  await page.locator('#time-notes').check();
  await expect(page.locator('#time-notes-hint')).toBeVisible();
  await expect(page.locator('#time-body')).toContainText('Anruf erfunden');

  // without the cases of the work repo a case is not a link; with them its entry opens it, and Back comes back
  await expect(rows.nth(0).getByRole('button')).toHaveCount(0);
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Startseite' }).click();
  await page.locator('#pick-work').click();
  await expect(page.locator('#cases-heading')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#view=time$/);
  await expect(rows).toHaveCount(6);
  await rows.nth(0).getByRole('button', { name: 'SAP 2000001' }).click();
  await expect(page).toHaveURL(/#view=case$/);
  await page.goBack();
  await expect(page).toHaveURL(/#view=time$/);
  await expect(rows).toHaveCount(6);

  // a free range keeps its days when it moves; then back to the day
  await page.locator('#time-kind').selectOption('free');
  await page.locator('#time-since').fill('2026-12-01');
  await page.locator('#time-since').dispatchEvent('change');
  await page.locator('#time-until').fill('2026-12-03');
  await page.locator('#time-until').dispatchEvent('change');
  await expect(page.locator('#time-range')).toHaveText('1.12.2026 – 3.12.2026');
  await page.locator('#time-prev').click();
  await expect(page.locator('#time-range')).toHaveText('28.11.2026 – 30.11.2026');
  await page.goBack();
  await page.goBack();
  await page.goBack();
  await expect(page.locator('#time-range')).toHaveText('3.12.2026');
  await expect(rows).toHaveCount(6);

  // two entries left out; the rest to tasks-web, into the area Zeit, the day named
  const other = await context.newPage();
  const got = await fakeTasksWeb(other);
  await page.bringToFront();
  await rows.nth(1).getByRole('checkbox').uncheck();
  await rows.nth(5).getByRole('checkbox').uncheck();
  await expect(page.locator('#time-send')).toHaveText('In den Kalender von tasks übernehmen (4)');
  await page.locator('#time-send').click();
  await expect(page.locator('#message')).toContainText('Arbeitszeit 3.12.2026: geschrieben');
  const ops = (await got()).filter((d) => d['type'] === 'ops');
  expect(ops).toHaveLength(1);
  const op = ops[0]['op'] as { op: string; area: string; doc: { schema: string; source: string; days: string[]; entries: { start: string; type: string; note?: string }[] } };
  expect([op.op, op.area, op.doc.schema, op.doc.source]).toEqual(['time_import', 'Zeit', 'time-blocks/1', 'casedesk']);
  expect(op.doc.days).toEqual(['2026-12-03']);
  expect(op.doc.entries.map((e) => `${e.type} ${e.start}`)).toEqual(['work 09:00', 'break 12:00', 'work 13:00', 'work 15:00']);
  expect(op.doc.entries[3].note).toBe('Anruf erfunden');

  // the browser's storage holds handles and the settings of the view only
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db, 'only the own database').toBe(OWN_DB);
    for (const s of SECRETS) expect(w.json, `no "${s}" in IndexedDB`).not.toContain(s);
  }
  for (const [k, v] of await page.evaluate(() => Object.entries(localStorage))) {
    // the stand-in tab is probe.html, which keeps its marker there (the origin file:// is shared)
    if (k === 'casedesk-web-probe-marker') continue;
    expect(k).toBe('casedesk-web.view');
    for (const s of SECRETS) expect(v).not.toContain(s);
  }
});

test('tasks-web refuses the entries as invalid: its words shown as they are, nothing else happens', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-12-03T18:00:00+01:00'));
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: WORK });
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Arbeitszeit …' }).click();
  await page.locator('#time-pick').click();
  await expect(page.locator('#time-body tbody tr')).toHaveCount(3);
  // tasks-web refuses a field (or, an older one, the operation itself)
  const other = await context.newPage();
  await other.goto(pageUrl('probe.html'));
  await other.evaluate(() => {
    const c = new BroadcastChannel('tasks-web.handoff');
    c.addEventListener('message', (ev) => {
      const d = ev.data as Record<string, unknown>;
      if (d['to'] !== 'tasks-web') return;
      const reply = (body: Record<string, unknown>) => c.postMessage({ schema: 'tasks-handoff/1', to: 'casedesk-web', from: 'tasks-web', id: d['id'], ...body });
      if (d['type'] === 'hello') reply({ type: 'here', vault: 'tricentis-vault', writable: true });
      else reply({ type: 'answer', ok: false, error: { code: 'invalid_argument', message: 'operation not taken' } });
    });
  });
  await page.bringToFront();
  await page.locator('#time-send').click();
  await expect(page.locator('#message')).toHaveText('Arbeitszeit 3.12.2026: nicht geschrieben. tasks-web: operation not taken');
});

test('a vault without the area Zeit: the words of tasks-web shown as they are', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-12-03T18:00:00+01:00'));
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: WORK });
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Arbeitszeit …' }).click();
  await page.locator('#time-pick').click();
  await expect(page.locator('#time-body tbody tr')).toHaveCount(3);
  const words = 'the vault tricentis-vault has no area Zeit: a folder Zeit/ROADMAP/ in it makes one (nothing makes it by itself)';
  const other = await context.newPage();
  await other.goto(pageUrl('probe.html'));
  await other.evaluate((message) => {
    const c = new BroadcastChannel('tasks-web.handoff');
    c.addEventListener('message', (ev) => {
      const d = ev.data as Record<string, unknown>;
      if (d['to'] !== 'tasks-web') return;
      const reply = (body: Record<string, unknown>) => c.postMessage({ schema: 'tasks-handoff/1', to: 'casedesk-web', from: 'tasks-web', id: d['id'], ...body });
      if (d['type'] === 'hello') reply({ type: 'here', vault: 'tricentis-vault', writable: true });
      else reply({ type: 'answer', ok: false, error: { code: 'unknown_area', message } });
    });
  }, words);
  await page.bringToFront();
  await page.locator('#time-send').click();
  await expect(page.locator('#message')).toHaveText(`Arbeitszeit 3.12.2026: nicht geschrieben. tasks-web: ${words}`);
});
