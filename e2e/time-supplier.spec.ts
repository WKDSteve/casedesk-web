// casedesk.html as a supplier of the tasks calendar: tasks-web asks on its channel who supplies time entries, this page
// answers while a worklog folder is chosen, and delivers the blocks of a range only after the person allowed it in a
// dialog, for every request anew. tasks-web is played by a second tab of a page from disk (as in worktime.spec.ts).
// Every case, number and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';

const SAP = 'Cases/SAP_Support/Cases';
const WORK = {
  [`${SAP}/Open/2000001/.case.json`]: JSON.stringify({ created: '2026-12-01T10:00:00+01:00', title: 'Erfundener Fall eins' }),
  '2026-12_host.jsonl': [
    '{"v":1,"kind":"span","t":"2026-12-03T09:00:00+01:00","to":"2026-12-03T10:00:00+01:00","case":"SAP/2000001"}',
    '{"v":1,"kind":"break","t":"2026-12-03T12:00:00+01:00","to":"2026-12-03T12:30:00+01:00","note":"Mittag"}',
    '{"v":1,"kind":"manual","t":"2026-12-03T15:30:00+01:00","minutes":30,"case":"SAP/2000001","note":"Anruf erfunden"}',
    '',
  ].join('\n'),
};
const SECRETS = ['"kind":"span"', 'SAP/2000001', 'Anruf erfunden', 'Erfundener'];

type Msg = Record<string, unknown>;

/** The other tab as tasks-web: it asks, and keeps what comes back to it. */
async function fakeTasksWeb(other: Page) {
  await other.goto(pageUrl('probe.html'));
  await other.evaluate(() => {
    const w = window as unknown as { __got: unknown[]; __ask(body: Record<string, unknown>): void };
    w.__got = [];
    const c = new BroadcastChannel('tasks-web.handoff');
    c.addEventListener('message', (ev) => {
      const d = ev.data as Record<string, unknown>;
      if (d['to'] === 'tasks-web') w.__got.push(d);
    });
    w.__ask = (body) => c.postMessage({ schema: 'tasks-handoff/1', from: 'tasks-web', ...body });
  });
  const ask = (body: Msg) => other.evaluate((b) => (window as unknown as { __ask(b: Msg): void }).__ask(b), body);
  const got = () => other.evaluate(() => (window as unknown as { __got: Msg[] }).__got);
  const answer = async (id: string) => {
    await expect.poll(async () => (await got()).some((m) => m['id'] === id)).toBe(true);
    return (await got()).find((m) => m['id'] === id)!;
  };
  return { ask, got, answer };
}

const HELLO = { to: '*', type: 'hello', want: 'time-entries' };
const READ = { to: 'casedesk-web', type: 'read', what: 'time-entries', since: '2026-12-03', until: '2026-12-03', mode: 'exact', away: false, breaks: true };

test.use({ timezoneId: 'Europe/Vienna' });

test('asked by tasks-web: here only with a worklog folder; delivered after Erlauben, refused after Ablehnen, a wrong request refused at once', async ({ page, context }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: WORK, writable: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  const tw = await fakeTasksWeb(await context.newPage());

  // without a worklog folder: no answer
  await tw.ask({ ...HELLO, id: 'h1' });
  await page.waitForTimeout(500);
  expect((await tw.got()).filter((m) => m['id'] === 'h1')).toEqual([]);

  // the worklog folder chosen: here, with the options
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Arbeitszeit …' }).click();
  await page.locator('#time-pick').click();
  await expect(page.locator('#time-body')).toBeVisible();
  await tw.ask({ ...HELLO, id: 'h2' });
  const here = await tw.answer('h2');
  expect(here).toMatchObject({ from: 'casedesk-web', type: 'here', supplies: 'time-entries', name: 'casedesk', options: { modes: ['merged', 'exact'], away: true, breaks: true, notes: true } });
  // a hello that wants something else gets no answer from this page
  await tw.ask({ ...HELLO, want: 'tasks', id: 'h3' });
  await page.waitForTimeout(300);
  expect((await tw.got()).filter((m) => m['id'] === 'h3')).toEqual([]);

  // a read with notes: the dialog names range, cut and the notes; nothing goes out before Erlauben
  await tw.ask({ ...READ, notes: true, id: 'r1' });
  const dlg = page.locator('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('3.12.2026');
  await expect(dlg).toContainText('genau');
  await expect(dlg).toContainText('Pausen');
  await expect(page.locator('#supply-notes')).toContainText('mit den Notizen');
  expect((await tw.got()).filter((m) => m['id'] === 'r1')).toEqual([]);
  // a second request while this one waits is refused as busy
  await tw.ask({ ...READ, id: 'r2' });
  expect(await tw.answer('r2')).toMatchObject({ type: 'answer', ok: false, error: { code: 'busy' } });
  await page.locator('#supply-allow').click();
  const delivered = await tw.answer('r1');
  expect(delivered).toMatchObject({ type: 'answer', ok: true });
  const doc = (delivered['data'] as { doc: { schema: string; source: string; days: string[]; entries: { type: string; note?: string }[] } }).doc;
  expect(doc.schema).toBe('time-blocks/1');
  expect(doc.source).toBe('casedesk');
  expect(doc.days).toEqual(['2026-12-03']);
  expect(doc.entries.some((e) => e.type === 'break'), 'pauses were asked for').toBe(true);
  expect(doc.entries.some((e) => e.type === 'away')).toBe(false);
  expect(JSON.stringify(doc.entries)).toContain('Anruf erfunden');
  await expect(dlg).not.toBeVisible();

  // without notes asked: none in the answer; Ablehnen refuses
  await tw.ask({ ...READ, id: 'r3' });
  await expect(page.locator('#supply-notes')).toContainText('ohne Notizen');
  await page.locator('#supply-deny').click();
  expect(await tw.answer('r3')).toMatchObject({ type: 'answer', ok: false, error: { code: 'refused' } });
  // closed with Esc is refused as well
  await tw.ask({ ...READ, id: 'r4' });
  await expect(dlg).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await tw.answer('r4')).toMatchObject({ ok: false, error: { code: 'refused' } });
  // the notes stay out when not asked for: allowed once more
  await tw.ask({ ...READ, id: 'r5' });
  await page.locator('#supply-allow').click();
  const plain = await tw.answer('r5');
  expect(JSON.stringify(plain)).not.toContain('Anruf erfunden');

  // a wrong request: refused at once, field named, no dialog
  await tw.ask({ ...READ, mode: 'fine', id: 'r6' });
  expect(await tw.answer('r6')).toMatchObject({ ok: false, error: { code: 'invalid_argument', message: expect.stringMatching(/^mode/) } });
  await tw.ask({ ...READ, since: '2026-01-01', until: '2026-12-31', id: 'r7' });
  expect(await tw.answer('r7')).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
  await expect(dlg).not.toBeVisible();

  // the worklog gone before Erlauben (the file moved away, or the right to read it lost): nothing is delivered, not
  // an empty range that would clear the calendar there
  await tw.ask({ ...READ, id: 'r8' });
  await expect(dlg).toBeVisible();
  await page.evaluate(async () => {
    const root = await (window as unknown as { showDirectoryPicker(): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker();
    await root.removeEntry('2026-12_host.jsonl');
  });
  // the `close` event of the dialog before is queued and may arrive only now: it does not answer this request
  await page.locator('#dialog').dispatchEvent('close');
  await page.locator('#supply-allow').click();
  expect(await tw.answer('r8')).toMatchObject({ ok: false, error: { code: 'failed' } });

  // denied, and the next dialog opened before the `close` event of this one arrives: refused all the same, at once
  await tw.ask({ ...READ, id: 'r9' });
  await expect(dlg).toBeVisible();
  await page.evaluate(() => {
    document.getElementById('supply-deny')!.click();
    for (const key of ['g', '?']) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
  await expect(dlg).toBeVisible();
  await expect(page.locator('#supply-allow')).toHaveCount(0);
  expect(await tw.answer('r9')).toMatchObject({ ok: false, error: { code: 'refused' } });

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page)).toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db).toBe(OWN_DB);
    for (const s of SECRETS) expect(w.json).not.toContain(s);
  }
});
