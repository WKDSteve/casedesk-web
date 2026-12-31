// sla.html in Chrome, from disk: a case tree of the invented cases of casedesk.nvim's SLA fixture
// (TESTS/fixtures/web-sla/requests.json at the pin) gives the rows the core gives for the same request: the same cases
// in the same order, each cell with the same glyph and text. The expected rows come from the door in Node (wasmoon,
// the same bundle); the comparison with Neovim itself is test/engine.test.mjs. Also: the view's settings and keys, the
// clock moving on, no request, nothing of a case in the browser's storage; the notifications and the title of the tab.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { LuaFactory } from 'wasmoon';
import { bundle, slaRequests } from '../build/bundle.mjs';
import { WebEngine } from '../src/engine.js';
import { alarmNote, alarmSummary, alarmTitle, atText, cellText, formatAt, formatDuration, permilleText, prText, rowBall, slaAlarms } from '../src/sla/util.js';
import { slaDoor, slaTree } from '../test/sla-fixtures.mjs';
import { fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';

type Cell = { glyph: string; state: string; until_at?: number; remaining?: number; product_defect?: boolean };
type Row = { id: string; digit?: string; company: string; no_clock?: boolean; sev0?: boolean; ball: { kind: string; until_at?: number; hl: string }; first: Cell; update: Cell; fix: Cell; last_customer_at?: number; last_reply_sent?: number; error?: string };

// the fixture's zone is that of Vienna (CET/CEST); the page reads its zone from the browser
test.use({ timezoneId: 'Europe/Vienna' });
process.env.TZ = 'Europe/Vienna';

// the cases of the fixture are SAP cases, reckoned with SAP's levels; the page counts by Gold unless told otherwise
// (casedesk.nvim's default area CS). A test that keeps settings of its own names the profile itself.
// Written from a page, not from an init script: an init script that touches localStorage makes Chrome lose, now and
// then, what the page kept there when it is reloaded.
test.beforeEach(async ({ page }, testInfo) => {
  // an empty file of the same origin (file://), so that nothing of a page of the build runs
  const blank = testInfo.outputPath('seed.html');
  await mkdir(dirname(blank), { recursive: true });
  await writeFile(blank, '<!doctype html><title>seed</title>');
  await page.goto(pathToFileURL(blank).href);
  await page.evaluate(() => window.localStorage.setItem('casedesk-web.sla', JSON.stringify({ profile: 'sap' })));
});

const REQUESTS = slaRequests();
const FIXTURE = REQUESTS.find((r) => r.mustBeOk && r.name.includes('summer time'))!.request;
/** The fixture's request with one more invented case that has a reply sent (the column Gesendet). */
const SUMMER = {
  ...FIXTURE,
  cases: [
    ...(FIXTURE.cases as Record<string, unknown>[]),
    {
      id: '200099',
      sidecar: { priority: '2 - High', created: '2026-03-27T16:00:00Z', company: 'Omega', title: 'Replied', last_reply_sent: '2026-03-29T08:00:00Z' },
      stream_text: (FIXTURE.cases as { stream_text?: string }[])[0].stream_text,
    },
  ],
};

/** The rows the door gives for a request, in Node, written as the page writes them. */
async function expected(request: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<string[][]> {
  const engine = await WebEngine.create({ factory: new LuaFactory(), bundle: await bundle() });
  try {
    const { params, blobs } = slaDoor(request);
    const r = engine.call('sla', JSON.stringify({ params: { ...params, ...extra } }), blobs);
    expect(r.code, r.text).toBeNull();
    const rows = JSON.parse(r.text).rows as Row[];
    return rows.map((row) =>
      row.error
        ? ['–', row.id]
        : [prText(row), row.id, row.company, rowBall(row).text, ...[row.first, row.update, row.fix].map((c) => `${c.glyph} ${cellText(c)}`), atText(row.last_customer_at), atText(row.last_reply_sent)],
    );
  } finally {
    engine.close();
  }
}

/** The rows of the page's table: the cells as text, a cell of a clock as its glyph and text (no bar). */
async function shown(page: import('@playwright/test').Page): Promise<string[][]> {
  return page.locator('#sla-table tbody tr').evaluateAll((trs) =>
    trs.map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => {
        const glyph = td.querySelector('.glyph')?.textContent;
        return glyph ? `${glyph} ${td.querySelector('.text')?.textContent ?? ''}` : (td.textContent ?? '').trim();
      }),
    ),
  );
}

test('the cases of the fixture give the rows of the core; settings and keys; no request, nothing of a case kept', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  await spyOnIndexedDb(page);
  // the stand-in with getDirectoryHandle and getFileHandle (the real API the page uses to walk); the page writes nothing
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  const watch = await watchPage(page, 'sla.html');
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page).toHaveTitle('casedesk SLA');

  await page.locator('#sla-pick').click();
  await expect(page.locator('#sla-folder')).toHaveText('Cases');
  const want = await expected({ ...SUMMER, view: { priorities: ['1', '2', '3', '4'], hide_waiting: false, sort: 'urgent' } });
  await expect(page.locator('#sla-table tbody tr')).toHaveCount(want.length);
  // the fixture has a message of the customer and a reply sent somewhere: the columns are not all '-'
  expect(want.some((r) => r.length === 9 && /\d/.test(r[7])), 'a time in Kunde').toBe(true);
  expect(want.some((r) => r.length === 9 && /\d/.test(r[8])), 'a time in Gesendet').toBe(true);
  const got = await shown(page);
  // an error row: its number and why; the page writes the why, the comparison takes the number
  expect(got.map((r) => (r[0] === '–' ? r.slice(0, 2) : r))).toEqual(want);
  await expect(page.locator('#sla-counts')).toContainText(`von ${(SUMMER.cases as unknown[]).length} Cases`);

  // P2 off with its key, the waiting hidden in the settings, sorted by company: as the core does with that view
  await page.keyboard.press('2');
  await page.locator('#sla-settings summary').click();
  await page.locator('#sla-hide-waiting').check();
  await page.locator('#sla-sort').selectOption('company');
  const filtered = await expected({ ...SUMMER, view: { priorities: ['1', '3', '4'], hide_waiting: true, sort: 'company' } });
  await expect(page.locator('#sla-table tbody tr')).toHaveCount(filtered.length);
  expect((await shown(page)).map((r) => (r[0] === '–' ? r.slice(0, 2) : r))).toEqual(filtered);
  await expect(page.locator('#sla-settings-summary')).toHaveText('P1 P3 P4 · Wartende ausgeblendet · nach Firma · Profil SAP');
  // the settings are kept over a reload; the folder's permission holds here, so the table is read again
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page.locator('#sla-table tbody tr')).toHaveCount(filtered.length);
  await expect(page.locator('#sla-p2')).not.toBeChecked();

  // the clock moves on: a minute later the table is reckoned again with the new time
  const before = await shown(page);
  await page.clock.setFixedTime(new Date(((SUMMER.now as number) + 3 * 3600) * 1000));
  await page.clock.runFor(61_000);
  await expect.poll(async () => JSON.stringify(await shown(page))).not.toBe(JSON.stringify(before));

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db, 'only the own database').toBe(OWN_DB);
    for (const s of ['Alpha', 'priority', 'Assigned to']) expect(w.json).not.toContain(s);
  }
  for (const [k, v] of await page.evaluate(() => Object.entries(localStorage))) {
    expect(k).toBe('casedesk-web.sla');
    for (const s of ['Alpha', '200001']) expect(v).not.toContain(s);
  }
});

test('a folder without the folder of open cases says so; another name in the settings finds them', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER, 'Offen'), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await expect(page.locator('#sla-missing')).toContainText('Open');
  await expect(page.locator('#sla-empty')).toHaveText('Keine offenen Cases mit SLA.');
  await page.locator('#sla-settings summary').click();
  await page.locator('#sla-open').fill('Offen');
  await page.locator('#sla-open').dispatchEvent('change');
  await expect(page.locator('#sla-table tbody tr')).toHaveCount((SUMMER.cases as unknown[]).length);
  await expect(page.locator('#sla-missing')).toHaveCount(0);
});

test('every control is a target of at least 24 px, every field writes 16 px (start, table, settings open)', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  const problems = () =>
    page.evaluate(() => {
      const out: string[] = [];
      for (const el of document.querySelectorAll('button, summary, select, input')) {
        if ((el as HTMLElement).offsetParent === null) continue;
        // a checkbox or radio button is clicked by its label too: the label is the target
        const box = (['checkbox', 'radio'].includes((el as HTMLInputElement).type) ? (el.closest('label') ?? el) : el).getBoundingClientRect();
        if (box.width < 23.5 || box.height < 23.5) out.push(`${el.outerHTML.slice(0, 60)} ${Math.round(box.width)}x${Math.round(box.height)}`);
        if (el.matches('input:not([type=checkbox]):not([type=radio]), select') && parseFloat(getComputedStyle(el).fontSize) < 16) out.push(`${el.outerHTML.slice(0, 60)} font ${getComputedStyle(el).fontSize}`);
      }
      return out;
    });
  expect(await problems(), 'start').toEqual([]);
  await page.locator('#sla-pick').click();
  await expect(page.locator('#sla-table tbody tr')).toHaveCount((SUMMER.cases as unknown[]).length);
  await page.locator('#sla-settings summary').click();
  expect(await problems(), 'table and settings').toEqual([]);
});

test('own SLA values typed as in Neovim, the warning threshold, an sla-dashboard.json of Neovim; kept as numbers only', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  const rows = page.locator('#sla-table tbody tr');
  await expect(rows).toHaveCount((SUMMER.cases as unknown[]).length);
  const view = { view: { priorities: ['1', '2', '3', '4'], hide_waiting: false, sort: 'urgent' } };
  const same = async (extra: Record<string, unknown>) => {
    const want = await expected({ ...SUMMER, ...view }, extra);
    await expect.poll(async () => JSON.stringify((await shown(page)).map((r) => (r[0] === '–' ? r.slice(0, 2) : r)))).toBe(JSON.stringify(want));
  };
  await page.locator('#sla-settings summary').click();
  await expect(page.locator('#sla-level-2')).toHaveValue('6h 12h -');

  // P2 with a fix of two minutes: as the core reckons with the same own values
  await page.locator('#sla-level-2').fill('6h 12h 2m');
  await page.locator('#sla-level-2').dispatchEvent('change');
  await expect(page.locator('#sla-level-2-changed')).toHaveText('geändert');
  await same({ overrides: { 2: { first_response: 21600, cadence: [43200], fix: 120 } }, warn_at: 0.25 });
  // a line the core cannot read: its reason at the field, nothing changes
  await page.locator('#sla-level-3').fill('4h');
  await page.locator('#sla-level-3').dispatchEvent('change');
  await expect(page.locator('#sla-level-3-error')).toContainText('drei Werte');
  await expect(page.locator('#sla-level-3')).toHaveAttribute('aria-invalid', 'true');
  // back to the values of casedesk.nvim; then a threshold of 50 %
  await page.locator('#sla-reset-2').click();
  await expect(page.locator('#sla-level-2')).toHaveValue('6h 12h -');
  await page.locator('#sla-warn').fill('50');
  await page.locator('#sla-warn').dispatchEvent('change');
  await same({ warn_at: 0.5 });
  await page.locator('#sla-warn').fill('0');
  await page.locator('#sla-warn').dispatchEvent('change');
  await expect(page.locator('#sla-warn-error')).toBeVisible();

  // an sla-dashboard.json of Neovim: its values, threshold and view
  const file = JSON.stringify({ sla: { 3: { first_response: 3600, cadence: [86400], fix: 604800 } }, warn_at: 0.4, view: { priorities: ['2', '3'], hide_waiting: false, sort: 'priority' } });
  await page.locator('#sla-import-file').setInputFiles({ name: 'sla-dashboard.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await expect(page.locator('#sla-status')).toContainText('sla-dashboard.json übernommen');
  await expect(page.locator('#sla-level-3')).toHaveValue('1h 1d 1w');
  await expect(page.locator('#sla-warn')).toHaveValue('40');
  const imported = await expected({ ...SUMMER, view: { priorities: ['2', '3'], hide_waiting: false, sort: 'priority' } }, { overrides: { 3: { first_response: 3600, cadence: [86400], fix: 604800 } }, warn_at: 0.4 });
  await expect.poll(async () => JSON.stringify((await shown(page)).map((r) => (r[0] === '–' ? r.slice(0, 2) : r)))).toBe(JSON.stringify(imported));

  // kept: numbers and the view, over a reload; no case
  const kept = await page.evaluate(() => localStorage.getItem('casedesk-web.sla') ?? '');
  expect(JSON.parse(kept).levels).toEqual({ 3: { first_response: 3600, cadence: [86400], fix: 604800 } });
  for (const s of ['Alpha', '200001', 'Assigned']) expect(kept).not.toContain(s);
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect.poll(async () => JSON.stringify((await shown(page)).map((r) => (r[0] === '–' ? r.slice(0, 2) : r)))).toBe(JSON.stringify(imported));
});

test('the SLA profile and the window: Gold, Platinum, SAP by a radio button or p, the window by f, as the core reckons', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await expect(page.locator('#sla-table tbody tr')).toHaveCount((SUMMER.cases as unknown[]).length);
  const view = { view: { priorities: ['1', '2', '3', '4'], hide_waiting: false, sort: 'urgent' } };
  const same = async (extra: Record<string, unknown>) => {
    const want = await expected({ ...SUMMER, ...view }, extra);
    await expect.poll(async () => JSON.stringify((await shown(page)).map((r) => (r[0] === '–' ? r.slice(0, 2) : r)))).toBe(JSON.stringify(want));
  };
  await page.locator('#sla-settings summary').click();
  await expect(page.locator('#sla-profile-sap')).toBeChecked();
  await same({ profile: 'sap' });

  await page.locator('#sla-profile-gold').check();
  await expect(page.locator('#sla-level-2')).toHaveValue('16h 32h -');
  await expect(page.locator('#sla-level-4')).toHaveCount(0);
  await same({ profile: 'gold' });
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem('casedesk-web.sla'))) ?? '{}').profile).toBe('gold');

  // p goes on to Platinum (P1 without a first response), f counts it around the clock
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press('p');
  await expect(page.locator('#sla-profile-platinum')).toBeChecked();
  await expect(page.locator('#sla-level-1')).toHaveValue('- 8h -');
  await page.keyboard.press('f');
  await page.keyboard.press('f');
  await expect(page.locator('#sla-window-24x7')).toBeChecked();
  await same({ profile: 'platinum', window: '24x7' });

  // own values belong to the profile they were typed in: SAP keeps its own
  await page.locator('#sla-level-1').fill('1h 8h -');
  await page.locator('#sla-level-1').dispatchEvent('change');
  await expect(page.locator('#sla-level-1-changed')).toHaveText('geändert');
  await page.locator('#sla-profile-sap').check();
  await expect(page.locator('#sla-level-1-changed')).toHaveCount(0);
  await page.locator('#sla-window-own').check();
  await same({ profile: 'sap' });
});

test('two reckonings close together: the table shows the newer one, also when the older one finishes later', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  // the next call `sla` reaches the worker 1.5 s late (once, when the test says so): the older reckoning finishes last
  await page.addInitScript(() => {
    const w = window as unknown as { __delaySla?: boolean };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, msg: unknown, transfer?: unknown) {
      const m = msg as { type?: string; method?: string };
      if (w.__delaySla && m?.type === 'call' && m.method === 'sla') {
        w.__delaySla = false;
        setTimeout(() => post.call(this, msg, transfer as Transferable[]), 1500);
        return;
      }
      return post.call(this, msg, transfer as Transferable[]);
    } as typeof Worker.prototype.postMessage;
  });
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await expect(page.locator('#sla-table tbody tr')).toHaveCount((SUMMER.cases as unknown[]).length);
  await page.evaluate(() => ((window as unknown as { __delaySla: boolean }).__delaySla = true));
  await page.keyboard.press('2');
  await page.keyboard.press('3');
  const want = await expected({ ...SUMMER, view: { priorities: ['1', '4'], hide_waiting: false, sort: 'urgent' } });
  // after the late answer of the older one has come in
  await page.waitForTimeout(2500);
  expect((await shown(page)).map((r) => (r[0] === '–' ? r.slice(0, 2) : r))).toEqual(want);
});

/** The case the tests open in casedesk.html: its folder as the stand-in of casedesk.html's tab. */
const OPENED = { '.case.json': JSON.stringify({ case: '200001', title: 'P2 over the change' }), 'assets/a.log': '2026-03-27 17:00:00 INFO invented\n' };

/**
 * casedesk.html's tab gets the case folder as its stand-in, and a handle that comes over the channel is that stand-in
 * again: a structured clone drops the methods of the fakes (a real handle stays whole), as fakeCase does for IndexedDB.
 */
async function casedeskTab(target: import('@playwright/test').Page | import('@playwright/test').BrowserContext) {
  await fakeCase(target as import('@playwright/test').Page, { name: '200001', tree: OPENED });
  await target.addInitScript(() => {
    const add = BroadcastChannel.prototype.addEventListener;
    BroadcastChannel.prototype.addEventListener = function (this: BroadcastChannel, type: string, fn: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) {
      if (type !== 'message' || typeof fn !== 'function') return add.call(this, type, fn, o);
      return add.call(this, type, async (ev: Event) => {
        const d = (ev as MessageEvent).data as Record<string, unknown> | null;
        const handle = d?.handle as { kind?: string; name?: string } | undefined;
        if (handle?.kind === 'directory' && typeof (handle as { values?: unknown }).values !== 'function') {
          const root = await (window as unknown as { showDirectoryPicker(): Promise<unknown> }).showDirectoryPicker();
          return fn({ data: { ...d, handle: root } } as unknown as Event);
        }
        return fn(ev);
      }, o);
    } as typeof BroadcastChannel.prototype.addEventListener;
  });
}

test('a case number opens the case in casedesk.html, which is open in another tab', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  const other = await context.newPage();
  await casedeskTab(other);
  await other.goto(pageUrl('casedesk.html'));
  await expect(other.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });

  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await page.getByRole('button', { name: 'Fall 200001 in casedesk.html öffnen' }).click();
  await expect(page.locator('#sla-status')).toContainText('in casedesk.html geöffnet');
  await expect(page.locator('#sla-handover')).toHaveCount(0);
  await expect(other).toHaveURL(/#view=case$/);
  await expect(other.locator('#where')).toContainText('200001');
  // the address and the title name the view, never the case
  expect(other.url()).not.toContain('200001');
  expect(await other.title()).not.toContain('200001');
});

test('without casedesk.html the page offers to open it, and the case follows once it is there', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  // the tab casedesk.html opens in gets the case folder (a script of the context reaches the new tab before its page)
  await casedeskTab(context);
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await page.getByRole('button', { name: 'Fall 200001 in casedesk.html öffnen' }).click();
  await expect(page.locator('#sla-handover')).toContainText('casedesk.html ist nicht offen');
  const [opened] = await Promise.all([context.waitForEvent('page'), page.locator('#sla-open-casedesk').click()]);
  await expect(opened.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(opened).toHaveURL(/#view=case$/);
  await expect(opened.locator('#where')).toContainText('200001');
  await expect(page.locator('#sla-handover')).toHaveCount(0);
});

/** The rows the door gives for a request, in Node, as the page gets them (all priorities, the default view). */
async function rowsOf(request: Record<string, unknown>): Promise<Row[]> {
  const engine = await WebEngine.create({ factory: new LuaFactory(), bundle: await bundle() });
  try {
    const { params, blobs } = slaDoor({ ...request, view: { priorities: ['1', '2', '3', '4'], hide_waiting: false, sort: 'urgent' } });
    const r = engine.call('sla', JSON.stringify({ params }), blobs);
    expect(r.code, r.text).toBeNull();
    return JSON.parse(r.text).rows as Row[];
  } finally {
    engine.close();
  }
}

/**
 * The browser's notifications as a stand-in: what the page shows is kept in `__notes`, each one in `__shown` (a click
 * on it is a click event); the permission starts as `permission`, `requestPermission` answers `__answer`.
 */
async function fakeNotifications(page: import('@playwright/test').Page, permission: string) {
  await page.addInitScript((start) => {
    const w = window as unknown as { __notes: unknown[]; __shown: EventTarget[]; __asked: number; __answer: string; Notification: unknown };
    w.__notes = [];
    w.__shown = [];
    w.__asked = 0;
    w.__answer = 'granted';
    class FakeNotification extends EventTarget {
      static permission = start;
      static async requestPermission() {
        w.__asked += 1;
        FakeNotification.permission = w.__answer;
        return w.__answer;
      }
      constructor(title: string, options: Record<string, unknown> = {}) {
        super();
        w.__notes.push({ title, ...options });
        w.__shown.push(this);
      }
      close() {}
    }
    w.Notification = FakeNotification;
  }, permission);
}

const notes = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { __notes: { title: string; body: string; tag: string }[] }).__notes);

test('notifications: one summary on the first reading, then once per clock that goes to ▲ or ✖; the title counts', async ({ page }) => {
  const now = SUMMER.now as number;
  const later = now + 3 * 3600;
  const before = slaAlarms(await rowsOf(SUMMER));
  const after = slaAlarms(await rowsOf({ ...SUMMER, now: later }));
  const seen = new Set(before.map((a) => a.key));
  const fresh = after.filter((a) => !seen.has(a.key));
  expect(before.length, 'clocks at ▲ or ✖ at the start').toBeGreaterThan(0);
  expect(fresh.length, 'clocks that go to ▲ or ✖ in the three hours').toBeGreaterThan(0);

  await page.clock.setFixedTime(new Date(now * 1000));
  await fakeNotifications(page, 'granted');
  await page.addInitScript(() => window.localStorage.setItem('casedesk-web.sla', JSON.stringify({ notify: true, profile: 'sap' })));
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await expect(page.locator('#sla-table tbody tr')).toHaveCount((SUMMER.cases as unknown[]).length);
  await expect(page).toHaveTitle(alarmTitle(before, 'casedesk SLA'));
  // the first reading: what stands so already is one summary with the numbers, not one notification each
  expect(await notes(page)).toEqual([{ ...alarmSummary(before), tag: 'casedesk-sla-summary', lang: 'de' }]);

  // three hours on: each clock that went to ▲ or ✖ once, with its number, clock and time only
  await page.clock.setFixedTime(new Date(later * 1000));
  await page.clock.runFor(61_000);
  await expect.poll(async () => (await notes(page)).length).toBe(1 + fresh.length);
  expect((await notes(page)).slice(1)).toEqual(fresh.map((a) => ({ ...alarmNote(a), tag: `casedesk-sla-${a.key}`, lang: 'de' })));
  await expect(page).toHaveTitle(alarmTitle(after, 'casedesk SLA'));
  const words = (SUMMER.cases as { sidecar?: { company?: string; title?: string } }[]).flatMap((c) => [c.sidecar?.company, c.sidecar?.title]).filter((s): s is string => !!s && s.length > 2);
  for (const n of await notes(page)) for (const s of words) expect(JSON.stringify(n), 'no company, no title').not.toContain(s);

  // the next minute, the same clocks: nothing again; a filter off and on again: nothing either
  await page.clock.runFor(61_000);
  await page.keyboard.press('2');
  await page.keyboard.press('2');
  await page.keyboard.press('r');
  await page.waitForTimeout(500);
  expect((await notes(page)).length).toBe(1 + fresh.length);

  // a click on a notification: the tab in front, the case's row marked and its number focused
  await page.evaluate(() => (window as unknown as { __shown: EventTarget[] }).__shown[1].dispatchEvent(new Event('click')));
  const row = page.locator(`#sla-table tbody tr[data-id="${fresh[0].id}"]`);
  await expect(row).toHaveClass(/flagged/);
  await expect(row.locator('.case-link')).toBeFocused();
  await expect(page.locator('#sla-table tbody tr.flagged')).toHaveCount(1);

  // nothing of a case in the settings
  for (const [, v] of await page.evaluate(() => Object.entries(localStorage))) for (const a of after) expect(v).not.toContain(a.id);
});

test('a filter switched back on and read again at once notifies nothing: the older reckoning is not the base', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  await fakeNotifications(page, 'granted');
  await page.addInitScript(() => window.localStorage.setItem('casedesk-web.sla', JSON.stringify({ notify: true, profile: 'sap' })));
  // the next call `sla` reaches the worker 1.5 s late (once, when the test says so): the reading after it overtakes it
  await page.addInitScript(() => {
    const w = window as unknown as { __delaySla?: boolean };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, msg: unknown, transfer?: unknown) {
      const m = msg as { type?: string; method?: string };
      if (w.__delaySla && m?.type === 'call' && m.method === 'sla') {
        w.__delaySla = false;
        setTimeout(() => post.call(this, msg, transfer as Transferable[]), 1500);
        return;
      }
      return post.call(this, msg, transfer as Transferable[]);
    } as typeof Worker.prototype.postMessage;
  });
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  const rows = page.locator('#sla-table tbody tr');
  await expect(rows).toHaveCount((SUMMER.cases as unknown[]).length);
  const all = await rowsOf(SUMMER);
  const hidden = slaAlarms(all.filter((r) => r.digit === '2'));
  expect(hidden.length, 'P2 has a clock at ▲ or ✖').toBeGreaterThan(0);
  const before = (await notes(page)).length;
  await page.keyboard.press('2');
  await expect(rows).toHaveCount(all.filter((r) => r.digit !== '2').length);
  await page.evaluate(() => ((window as unknown as { __delaySla: boolean }).__delaySla = true));
  await page.keyboard.press('2');
  await page.keyboard.press('r');
  await expect(rows).toHaveCount(all.length);
  await page.waitForTimeout(2000);
  expect((await notes(page)).length).toBe(before);
});

test('the switch asks for the permission; refused or not there: the page says so, the title still counts', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  await fakeNotifications(page, 'default');
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await expect(page.locator('#sla-table tbody tr')).toHaveCount((SUMMER.cases as unknown[]).length);
  // off by default: the title counts all the same, nothing is notified
  await expect(page).toHaveTitle(/^\(\d+[✖▲]/);
  expect(await notes(page)).toEqual([]);
  await page.locator('#sla-settings summary').click();
  await expect(page.locator('#sla-notify')).not.toBeChecked();

  // refused
  await page.evaluate(() => ((window as unknown as { __answer: string }).__answer = 'denied'));
  await page.locator('#sla-notify').click();
  await expect(page.locator('#sla-status')).toContainText('erlaubt dieser Seite keine Meldungen');
  await expect(page.locator('#sla-notify')).not.toBeChecked();
  expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(1);

  // allowed: on, kept, nothing notified for what stands already
  await page.evaluate(() => {
    const w = window as unknown as { __answer: string; Notification: { permission: string } };
    w.__answer = 'granted';
    w.Notification.permission = 'default';
  });
  await page.locator('#sla-notify').check();
  await expect(page.locator('#sla-notify')).toBeChecked();
  await expect(page.locator('#sla-settings-summary')).toContainText('Meldungen an');
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem('casedesk-web.sla'))) ?? '{}').notify).toBe(true);
  expect(await notes(page)).toEqual([]);

  // a browser without notifications
  await page.locator('#sla-notify').uncheck();
  await page.evaluate(() => delete (window as unknown as { Notification?: unknown }).Notification);
  await page.locator('#sla-notify').click();
  await expect(page.locator('#sla-status')).toContainText('zeigt keine Meldungen');
  await expect(page.locator('#sla-notify')).not.toBeChecked();
  await expect(page).toHaveTitle(/^\(\d+[✖▲]/);
});

test("Chrome's own notifications on file://: with the permission granted, each new clock shows", async ({ page, context }) => {
  // the page from disk is a secure context; Chrome shows a notification once the permission is there (the prompt
  // itself, and whether the system shows it, stay a check by hand: casedesk-web/abnahme-sla-html-gegen-das-dashboard-in-neovim-auf-dem)
  const now = SUMMER.now as number;
  const later = now + 3 * 3600;
  const seen = new Set(slaAlarms(await rowsOf(SUMMER)).map((a) => a.key));
  const fresh = slaAlarms(await rowsOf({ ...SUMMER, now: later })).filter((a) => !seen.has(a.key));
  expect(fresh.length).toBeGreaterThan(0);

  await context.grantPermissions(['notifications']);
  // Chrome's Notification, watched: each one made and whether Chrome showed it
  await page.addInitScript(() => {
    const Real = window.Notification;
    const w = window as unknown as { __real: { title: string; state: string }[]; Notification: unknown };
    w.__real = [];
    class Watched extends Real {
      constructor(title: string, options?: NotificationOptions) {
        super(title, options);
        const rec = { title, state: 'made' };
        w.__real.push(rec);
        this.addEventListener('show', () => (rec.state = 'show'));
        this.addEventListener('error', () => (rec.state = 'error'));
      }
    }
    Object.defineProperty(Watched, 'permission', { get: () => Real.permission });
    Object.defineProperty(Watched, 'requestPermission', { value: Real.requestPermission.bind(Real) });
    w.Notification = Watched;
  });
  await page.clock.setFixedTime(new Date(now * 1000));
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await expect(page.locator('#sla-table tbody tr')).toHaveCount((SUMMER.cases as unknown[]).length);
  await page.locator('#sla-settings summary').click();
  await page.locator('#sla-notify').check();
  await expect(page.locator('#sla-notify')).toBeChecked();

  await page.clock.setFixedTime(new Date(later * 1000));
  await page.clock.runFor(61_000);
  const real = () => page.evaluate(() => (window as unknown as { __real: { title: string; state: string }[] }).__real);
  await expect.poll(async () => (await real()).map((n) => n.state).join(','), { timeout: 10_000 }).toBe(fresh.map(() => 'show').join(','));
  expect((await real()).map((n) => n.title)).toEqual(fresh.map((a) => alarmNote(a).title));
});

type Count = { digit: string; label: string; met: number; missed: number; nodata: number; permille?: number; month?: string };
type Report = { groups: Count[]; months: Count[]; outliers: { id: string; digit: string; label: string; since: number; deadline: number; delta: number }[]; years: string[]; cases: number; broken: { id: string }[] };

/** The answer of door `sla_report` in Node (wasmoon, the same bundle) for the cases of a request. */
async function expectedReport(request: Record<string, unknown>, year?: string): Promise<Report> {
  const engine = await WebEngine.create({ factory: new LuaFactory(), bundle: await bundle() });
  try {
    const { params, blobs } = slaDoor(request);
    const { view: _view, warn_at: _warn, ...rest } = params as Record<string, unknown>;
    const r = engine.call('sla_report', JSON.stringify({ params: { ...rest, ...(year ? { year } : {}) } }), blobs);
    expect(r.code, r.text).toBeNull();
    return JSON.parse(r.text) as Report;
  } finally {
    engine.close();
  }
}

/** The rows of a table of the report as text. */
async function reportRows(page: import('@playwright/test').Page, id: string): Promise<string[][]> {
  return page.locator(`#${id} tbody tr`).evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => (td.textContent ?? '').trim())));
}

const countRow = (g: Count) => [String(g.met), String(g.missed), permilleText(g.permille), String(g.nodata)];

test('the tab Report: the cases of every state counted as :Cases sla report counts them, per year; the keys of the tabs', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  await spyOnIndexedDb(page);
  // closed, of 2025: assigned on a Monday morning, replied two days later (P2: 6 business hours), so a miss with its delay
  const late = ['Activity', '', '1 total activities.', '', 'Field changes', '2026-03-02 09:00:00', 'Assigned to', 'Jane Agent was Empty', ''].join('\n');
  const closed = { id: '200098', sidecar: { priority: '2 - High', year: '2025', company: 'Theta', title: 'Closed late', created: '2026-03-02T08:00:00Z', last_reply_sent: '2026-03-04T12:00:00Z' }, stream_text: late };
  const all = { ...SUMMER, cases: [...(SUMMER.cases as Record<string, unknown>[]), closed] };
  // a folder of the area that starts with `_` holds no state; its cases do not count
  const tree = { ...slaTree(SUMMER), ...slaTree({ cases: [closed] }, 'Closed'), ...slaTree({ cases: [{ ...closed, id: '200097' }] }, '_archive') };
  await fakeCase(page, { name: 'Cases', tree, writable: true });
  const watch = await watchPage(page, 'sla.html');
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  // the clocks show the open cases only
  await expect(page.locator('#sla-table tbody tr')).toHaveCount((SUMMER.cases as unknown[]).length);
  await expect(page.locator('#sla-tab-clocks')).toHaveAttribute('aria-selected', 'true');

  // a tablist holds its tabs and nothing else
  await expect(page.locator('[role=tablist] > *')).toHaveCount(3);
  await expect(page.locator('[role=tablist] > :not([role=tab])')).toHaveCount(0);
  await page.keyboard.press('v');
  await expect(page.locator('#sla-tab-report')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#sla-panel')).toHaveAttribute('aria-labelledby', 'sla-tab-report');
  const want = await expectedReport(all);
  expect(want.outliers.length, 'the fixture has a miss').toBeGreaterThan(0);
  await expect(page.locator('#sla-report-groups tbody tr')).toHaveCount(want.groups.length);
  expect(await reportRows(page, 'sla-report-groups')).toEqual(want.groups.map((g) => [`P${g.digit}`, g.label, ...countRow(g)]));
  expect(await reportRows(page, 'sla-report-months')).toEqual(want.months.map((m) => [m.month!, `P${m.digit}`, m.label, ...countRow(m)]));
  expect(await reportRows(page, 'sla-report-outliers')).toEqual(want.outliers.map((o) => [o.id, `P${o.digit}`, o.label, formatAt(o.since, true), formatAt(o.deadline, true), `+${formatDuration(o.delta)}`]));
  await expect(page.locator('#sla-report-counts')).toContainText(`${want.cases} Cases mit Priorität`);
  await expect(page.locator('#sla-report-counts')).toContainText('aus 2 Ordnern (Closed, Open)');
  await expect(page.locator('#sla-report-counts')).toContainText(`${want.broken.length} nicht lesbar`);
  await expect(page.locator('#sla-year option')).toHaveText(['Alle Jahre', ...want.years]);

  // one year: the cases whose sidecar names it
  await page.locator('#sla-year').selectOption('2025');
  const y2025 = await expectedReport(all, '2025');
  await expect.poll(async () => JSON.stringify(await reportRows(page, 'sla-report-groups'))).toBe(JSON.stringify(y2025.groups.map((g) => [`P${g.digit}`, g.label, ...countRow(g)])));
  expect(await reportRows(page, 'sla-report-outliers')).toEqual(y2025.outliers.map((o) => [o.id, `P${o.digit}`, o.label, formatAt(o.since, true), formatAt(o.deadline, true), `+${formatDuration(o.delta)}`]));
  await expect(page.locator('#sla-year')).toHaveValue('2025');
  // the number keys of the clocks do nothing here
  await page.keyboard.press('2');
  await expect(page.locator('#sla-report-groups tbody tr')).toHaveCount(y2025.groups.length);

  // the arrow keys move between the tabs; the chosen year stays with the report
  await page.locator('#sla-tab-report').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#sla-tab-clocks')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#sla-tab-clocks')).toBeFocused();
  await expect(page.locator('#sla-table tbody tr')).toHaveCount((SUMMER.cases as unknown[]).length);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#sla-tab-report')).toBeFocused();
  await expect(page.locator('#sla-year')).toHaveValue('2025');
  // End: the last tab, the SLA file; back to the report, its year still chosen
  await page.keyboard.press('End');
  await expect(page.locator('#sla-tab-times')).toBeFocused();
  await expect(page.locator('#sla-file-pick')).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#sla-year')).toHaveValue('2025');

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db, 'only the own database').toBe(OWN_DB);
    for (const s of ['Theta', '200098', 'priority']) expect(w.json).not.toContain(s);
  }
  for (const [, v] of await page.evaluate(() => Object.entries(localStorage))) for (const s of ['Theta', '200098', '2025']) expect(v).not.toContain(s);
});

test('a report over more cases than one reckoning takes keeps the newest, whatever their state, and says so', async ({ page }) => {
  await page.clock.setFixedTime(new Date((SUMMER.now as number) * 1000));
  // 2001 invented cases, sidecars only: the oldest (the lowest number) is the only one of 2024 and lies in Closed,
  // which comes first by name; the newest lie in Open
  const tree: Record<string, string> = { 'Closed/100000/.case.json': JSON.stringify({ priority: '2 - High', year: '2024' }) };
  for (let n = 100001; n <= 102000; n++) tree[`Open/${n}/.case.json`] = JSON.stringify({ priority: '2 - High', year: '2026' });
  await fakeCase(page, { name: 'Cases', tree, writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await expect(page.locator('#sla-counts')).toBeVisible({ timeout: 30_000 });
  await page.locator('#sla-tab-report').click();
  await expect(page.locator('#sla-report-counts')).toContainText('1 weitere nicht gelesen (höchstens 2000)', { timeout: 60_000 });
  await expect(page.locator('#sla-report-counts')).toContainText('2000 Cases mit Priorität');
  await expect(page.locator('#sla-year option')).toHaveText(['Alle Jahre', '2026']);
});

test('the tab SLA-Zeiten: the tables of the SLA file, a cell checked by the core and written back, a change from outside wins', async ({ page }) => {
  const SLA_TIMES = [
    '# SLA-Zeiten (erfunden)',
    '',
    '## SAP',
    '',
    '| Stufe | Name | Fenster | Erstreaktion | Update | Lösung |',
    '| --- | --- | --- | --- | --- | --- |',
    '| 1 | Very High | 24x7 | 1 h | 1 h | 4 h |',
    '| 2 | High | 24x7 | 2 h | 6 h | 3 BT |',
    '',
    '## ESC-OLA',
    '',
    '| Stufe | Name | Erstreaktion |',
    '| --- | --- | --- |',
    '| 0 | Sev 0 | 30 min |',
    '',
  ].join('\r\n');
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true, catalog: { name: 'SLA_Times.md', text: SLA_TIMES } });
  const watch = await watchPage(page, 'sla.html');
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await page.getByRole('tab', { name: 'SLA-Zeiten' }).click();
  await page.locator('#sla-file-pick').click();
  await expect(page.locator('#sla-file-name')).toHaveText('SLA_Times.md');
  await expect(page.locator('section.sla-times h2')).toHaveText(['SAP', 'ESC-OLA']);
  const first = page.getByLabel('SAP, Stufe 1: Erstreaktion');
  await expect(first).toHaveValue('1 h');

  // a time the core cannot read: its words at the field, nothing written
  const read = () => page.evaluate(async () => {
    const [h] = await (window as unknown as { showOpenFilePicker: () => Promise<FileSystemFileHandle[]> }).showOpenFilePicker();
    return (await h.getFile()).text();
  });
  await first.fill('bald');
  await first.press('Tab');
  await expect(page.locator('#sla-cell-7-4-error')).toContainText('keine Zeit');
  expect(await read()).toBe(SLA_TIMES);

  // a good one: only that line written anew, CRLF and everything else as it was
  await first.fill('45 min');
  await first.press('Tab');
  await expect(page.locator('#sla-status')).toContainText('SLA_Times.md: Zeile 7 geschrieben');
  const after = await read();
  expect(after).toBe(SLA_TIMES.replace('| 1 | Very High | 24x7 | 1 h | 1 h | 4 h |', '| 1 | Very High | 24x7 | 45 min | 1 h | 4 h |'));
  await expect(page.getByLabel('SAP, Stufe 1: Erstreaktion')).toHaveValue('45 min');

  // the file changed from outside: read again, nothing written over it
  const outside = after.replace('| 0 | Sev 0 | 30 min |', '| 0 | Sev 0 | 20 min |');
  await page.evaluate(async (text) => {
    const [h] = await (window as unknown as { showOpenFilePicker: () => Promise<FileSystemFileHandle[]> }).showOpenFilePicker();
    const w = await h.createWritable();
    await w.write(text);
    await w.close();
  }, outside);
  const second = page.getByLabel('SAP, Stufe 2: Lösung');
  await second.fill('5 BT');
  await second.press('Tab');
  await expect(page.locator('#sla-status')).toContainText('wurde inzwischen geändert: neu gelesen, nichts geschrieben');
  await expect(page.getByLabel('ESC-OLA, Stufe 0: Erstreaktion')).toHaveValue('20 min');
  await expect(page.getByLabel('SAP, Stufe 2: Lösung')).toHaveValue('3 BT');
  expect(await read()).toBe(outside);

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db, 'only the own database').toBe(OWN_DB);
    expect(w.json, 'no text of the SLA file in IndexedDB').not.toContain('Very High');
  }
});

test('the tab SLA-Zeiten: an SLA file with a byte order mark takes one change after another and keeps its mark', async ({ page }) => {
  const BOM = String.fromCharCode(0xfeff);
  const SLA_TIMES = BOM + ['## SAP', '', '| Stufe | Name | Erstreaktion | Update |', '| --- | --- | --- | --- |', '| 1 | Very High | 1 h | 1 h |', ''].join('\n');
  await fakeCase(page, { name: 'Cases', tree: slaTree(SUMMER), writable: true, catalog: { name: 'SLA_Times.md', text: SLA_TIMES } });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  await page.getByRole('tab', { name: 'SLA-Zeiten' }).click();
  await page.locator('#sla-file-pick').click();
  const bytes = () => page.evaluate(async () => {
    const [h] = await (window as unknown as { showOpenFilePicker: () => Promise<FileSystemFileHandle[]> }).showOpenFilePicker();
    return Array.from(new Uint8Array(await (await h.getFile()).arrayBuffer()));
  });
  const text = async () => new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(await bytes()));

  const first = page.getByLabel('SAP, Stufe 1: Erstreaktion');
  await first.fill('45 min');
  await first.press('Tab');
  await expect(page.locator('#sla-status')).toContainText('SLA_Times.md: Zeile 5 geschrieben');
  expect(await text()).toBe(SLA_TIMES.replace('| 1 h | 1 h |', '| 45 min | 1 h |'));

  // the second change is written too: the page does not take its own last writing for a change from outside
  const second = page.getByLabel('SAP, Stufe 1: Update');
  await second.fill('2 h');
  await second.press('Tab');
  await expect.poll(text).toBe(SLA_TIMES.replace('| 1 h | 1 h |', '| 45 min | 2 h |'));
  await expect(page.locator('#sla-status')).not.toContainText('inzwischen geändert');
  expect((await bytes()).slice(0, 3), 'the mark kept').toEqual([0xef, 0xbb, 0xbf]);
});

test('a Low case stands as ohne Uhr, a case set to Sev 0 as such; the S0 row of the SLA values', async ({ page }) => {
  const now = SUMMER.now as number;
  const stream = (FIXTURE.cases as { stream_text?: string }[])[0].stream_text;
  const created = '2026-03-27T16:00:00Z';
  const request = {
    ...SUMMER,
    cases: [
      { id: '300001', sidecar: { priority: '4 - Low', created, company: 'Alpha' }, stream_text: stream },
      { id: '300002', sidecar: { priority: '2 - High', created, company: 'Beta', escalation: { severity: 'sev0', since: created } }, stream_text: stream },
      { id: '300003', sidecar: { created, company: 'Gamma' } },
    ],
  };
  await page.clock.setFixedTime(new Date(now * 1000));
  await fakeCase(page, { name: 'Cases', tree: slaTree(request), writable: true });
  await page.goto(pageUrl('sla.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#sla-pick').click();
  const low = page.locator('#sla-table tbody tr[data-id="300001"]');
  await expect(low.locator('td').nth(0)).toHaveText('P4');
  await expect(low.locator('td').nth(3)).toHaveText('ohne Uhr');
  await expect(page.locator('#sla-table tbody tr[data-id="300002"] td').nth(0)).toHaveText('P2 Sev 0');
  await expect(page.locator('#sla-table tbody tr[data-id="300003"] td').nth(3)).toHaveText('keine Priorität');
  await page.locator('#sla-settings summary').click();
  await expect(page.locator('label[for="sla-level-0"]')).toContainText('S0 Sev 0');
  await expect(page.locator('#sla-level-0')).toHaveValue('1h 1h -');
  await page.locator('#sla-profile-gold').check();
  await expect(page.locator('#sla-level-0')).toHaveCount(0);
});
