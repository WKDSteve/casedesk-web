// casedesk.html in Chrome, from disk, with an invented case folder (the invented logs of casedesk.nvim's tests at the
// pinned commit) and an invented catalog: the folder, the list of logs, the reading copy with its unfolding, the side
// bar, the keys of Neovim, filters, time modes, repeats, merged logs and known messages. Throughout: no request, no
// violation of the policy, no write to an IndexedDB but casedesk-web, and nothing of a log or the catalog in the
// browser's storage.

import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
// @ts-expect-error a plain JavaScript module of this repository
import { fixtures } from '../build/bundle.mjs';
import { caseRead, fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';
// @ts-expect-error a plain JavaScript module of this repository
import { asTree, docx, PNG, pptx, xlsx, zipOf } from '../test/office-fixtures.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fx: Record<string, string> = fixtures();
const CATALOG = readFileSync(join(here, 'fixtures', 'log-patterns.conf'), 'utf8');

const TREE = {
  '.case.json': JSON.stringify({ case: '4711-TEST', title: 'An invented case' }),
  'assets/browserstack-device.log': fx['browserstack-device.log'],
  'assets/agent/tbox-agent.log': fx['tbox-agent.log'],
  'assets/appium-server.ndjson.log': fx['appium-server.ndjson.log'],
  'assets/merge-fileservice.log': fx['merge-fileservice.log'],
  'assets/merge-gateway.log': fx['merge-gateway.log'],
  'assets/browserstack-device.redacted.log': 'a redacted copy is never offered',
  'assets/screen.png': 'not a log',
  'Research/01_Notes.md': 'not under assets/',
  'assets/00_2026-11-25/Error Details.docx': 'not parsed by the page',
  'Research/Diagrams/Diagrams.md': '# Diagramme of an invented case',
  'Research/Diagrams/trace.txt': '2026-11-25 10:00:01 INFO invented trace line\n2026-11-25 10:00:02 ERROR invented failure\n',
  'Research/Diagrams/01_architecture.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#08c"/></svg>',
};

/** Texts of the logs and the catalog that must never reach the browser's storage. */
const SECRETS = ['clickGesture', 'Heartbeat', 'Keep-alive failed', 'FileService did not answer', 'Invented idle timeout', 'explanation'];

async function start(page: Page, catalog = false) {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '4711-folder', tree: TREE, catalog: catalog ? { name: 'log-patterns.conf', text: CATALOG } : undefined });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  return watch;
}

async function openLog(page: Page, path: string) {
  await page.locator('#logs').getByRole('button', { name: path, exact: true }).click();
  await expect(page.locator('.loghead')).toBeVisible();
}

const rows = (page: Page) => page.locator('#rows .row');
const entries = (page: Page) => page.locator('#rows .row.entry');
const cursor = (page: Page) => page.locator('#rows .row.cursor');
const keys = async (page: Page, ...ks: string[]) => {
  for (const k of ks) await page.keyboard.press(k);
};
const group = (page: Page, key: string) => page.locator(`#sidebar details[data-group="${key}"]`);

async function clean(page: Page, watch: Awaited<ReturnType<typeof watchPage>>) {
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  const writes = await idbWrites(page);
  for (const w of writes) {
    expect(w.db, 'only the own database').toBe(OWN_DB);
    for (const s of SECRETS) expect(w.json, `no "${s}" in IndexedDB`).not.toContain(s);
  }
  const stored = await page.evaluate(() => Object.entries(localStorage));
  for (const [k, v] of stored) {
    expect(k).toBe('casedesk-web.view');
    for (const s of SECRETS) expect(v).not.toContain(s);
  }
  return writes;
}

test('a case folder, its logs, the reading copy, the side bar and the keys of Neovim', async ({ page }) => {
  const watch = await start(page);

  await page.locator('#pick').click();
  await expect(page.locator('#where')).toHaveText('4711-TEST');
  const listed = page.locator('#logs tbody tr');
  await expect(listed).toHaveCount(5);
  await expect(listed.nth(0)).toContainText('agent/tbox-agent.log');
  await expect(page.locator('#logs')).not.toContainText('redacted');
  await expect(page.locator('#logs')).not.toContainText('screen.png');

  await openLog(page, 'browserstack-device.log');
  await expect(page.locator('#where')).toHaveText('4711-TEST · browserstack-device.log');
  await expect(page.locator('.loghead')).toContainText('11 Einträge');
  await expect(rows(page)).toHaveCount(11);
  await expect(page.locator('#rows .row[data-id="e7"]')).toContainText('GET /source → page source · 10 nodes (177 ms)');
  await expect(page.locator('#rows .row[data-id="e10"]')).toContainText('⚠ invalid JSON: Expected value but found unexpected end of string');
  await expect(page.locator('#rows .row.lvl-error')).toHaveCount(1);
  await expect(page.locator('#status')).toContainText('11/11 Einträge');

  // the side bar: groups with counts, a click jumps
  await expect(group(page, 'errors').locator('summary')).toHaveText('Fehler (1)');
  await expect(group(page, 'warnings').locator('summary')).toHaveText('Warnungen (1)');
  await expect(group(page, 'known').locator('summary')).toHaveText('Bekannt (kein Katalog)');
  await group(page, 'warnings').getByRole('button').click();
  await expect(cursor(page)).toHaveAttribute('data-id', 'e11');

  // unfolding a row above the cursor (a click on its mark) keeps the cursor on its row, and only there
  await page.locator('#rows .row[data-id="e3"] .mark').click();
  await expect(page.locator('#rows .row[data-id="e3/capabilities"]')).toBeVisible();
  await expect(cursor(page)).toHaveCount(1);
  await expect(cursor(page)).toHaveAttribute('data-id', 'e11');
  await page.locator('#rows .row[data-id="e3"] .mark').click();
  await expect(cursor(page)).toHaveCount(1);
  await expect(cursor(page)).toHaveAttribute('data-id', 'e11');

  // jumps as in Neovim
  await keys(page, 'g', 'g');
  await expect(cursor(page)).toHaveAttribute('data-id', 'e1');
  await keys(page, ']', 'e');
  await expect(cursor(page)).toHaveAttribute('data-id', 'e6');
  await keys(page, ']', 'w');
  await expect(cursor(page)).toHaveAttribute('data-id', 'e11');
  await keys(page, '[', 'r');
  await expect(cursor(page)).toHaveAttribute('data-id', 'e10');
  await keys(page, ']', 'e');
  await expect(page.locator('#message')).toHaveText('Kein weiterer Fehler');

  // unfold the page source, switch its mode, fold everything
  await page.locator('#rows .row[data-id="e7"]').click();
  await keys(page, 'z', 'a');
  await expect(page.locator('#rows .row[data-id="e7/info"]')).toHaveText(/10 nodes, 5 with text\/id\/description · showing 5 \(labelled; gs switches\)/);
  await expect(page.locator('#rows .row[data-id="e7/2"]')).toContainText('Button "Scan" #scan clickable focusable [800,400][1300,520]');
  await keys(page, 'g', 's');
  await expect(page.locator('#rows .row[data-id="e7/info"]')).toContainText('(all; gs switches)');
  await expect(page.locator('#status')).toContainText('Seitenquelltext: all');
  await keys(page, 'g', 's', 'g', 's');
  await expect(page.locator('#rows .row[data-id="e7/info"]')).toContainText('(labelled; gs switches)');
  await keys(page, 'j', 'j', 'z', 'c');
  await expect(page.locator('#rows .row[data-id="e7/info"]')).toHaveCount(0);
  await expect(cursor(page)).toHaveAttribute('data-id', 'e7');
  await keys(page, 'z', 'Shift+R');
  await expect(page.locator('#rows .row[data-id="e6/p1"]')).toHaveText(/request/);
  await keys(page, 'z', 'Shift+M');
  await expect(rows(page)).toHaveCount(11);

  // time: original -> UTC -> relative to the first entry, the unfolded rows stay open
  await page.locator('#rows .row[data-id="e7"]').click();
  await keys(page, 'Enter');
  await keys(page, 't', 'z');
  await expect(page.locator('#status')).toContainText('Zeit: UTC');
  await keys(page, 't', 'z');
  await expect(page.locator('#rows .row[data-id="e1"] .time')).toHaveText('+00:00:00.000');
  await expect(page.locator('#rows .row[data-id="e7/info"]')).toBeVisible();
  await expect(cursor(page)).toHaveAttribute('data-id', 'e7');
  await keys(page, 't', 'z');
  await expect(page.locator('#rows .row[data-id="e1"] .time')).toHaveText('07:58:30.904');

  // the original lines of an entry
  await page.locator('#rows .row[data-id="e10"]').click();
  await keys(page, 'g', 'Shift+O');
  await expect(page.locator('#dialog')).toContainText('browserstack-device.log, Zeilen 14');
  await expect(page.locator('#dialog pre')).toContainText('GET');
  await page.keyboard.press('Escape');
  await expect(page.locator('#dialog')).not.toBeVisible();

  // filters: add one, drop it; the menu has the same
  await keys(page, 'g', 'f');
  await page.locator('#filter-field').selectOption('text');
  await page.locator('#filter-raw').fill('/source/');
  await page.locator('#filter-raw').press('Enter');
  await expect(entries(page)).toHaveCount(2);
  await expect(page.locator('#status')).toContainText('2/11 Einträge · Filter: text=~source');
  await keys(page, 'g', 'Shift+F');
  await expect(entries(page)).toHaveCount(11);
  await page.locator('#menubutton-filter').click();
  await page.getByRole('menuitem', { name: /Nur Fehler/ }).click();
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first()).toHaveAttribute('data-id', 'e6');
  await keys(page, 'g', '0');
  await expect(entries(page)).toHaveCount(11);
  // a filter the core refuses is not kept: the next one works
  await keys(page, 'g', 'f');
  await page.locator('#filter-field').evaluate((s) => s.append(new Option('nope', 'nope')));
  await page.locator('#filter-field').selectOption('nope');
  await page.locator('#filter-raw').fill('x');
  await page.locator('#filter-raw').press('Enter');
  // the refusal is said at the field of the dialog, which stays; dropping what was typed asks first
  await expect(page.locator('#filter-raw-error')).toContainText('bad_request: filter 1: no field nope');
  await expect(page.locator('#filter-raw')).toHaveAttribute('aria-invalid', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  await keys(page, 'g', 'f');
  await page.locator('#filter-raw').fill('session');
  await page.locator('#filter-raw').press('Enter');
  await expect(page.locator('#status')).toContainText('Filter: text~session');
  await keys(page, 'g', '0');
  await expect(entries(page)).toHaveCount(11);

  // the help lists the keys
  await keys(page, 'g', '?');
  await expect(page.locator('#dialog')).toContainText(']e');
  await page.keyboard.press('Escape');

  // the line for a shortcut that opens the page as its own window
  await page.locator('#menubutton-settings').click();
  await page.getByRole('menuitem', { name: 'Startzeile für Chrome …' }).click();
  await expect(page.locator('#start-line')).toHaveValue(/^"C:\\Program Files\\Google\\Chrome\\Application\\chrome\.exe" --app="file:\/\/\/.*\/casedesk\.html"$/);
  await page.keyboard.press('Escape');

  await clean(page, watch);
});

test('repeats, exceptions, stack trees and merged logs', async ({ page }) => {
  const watch = await start(page);
  await page.locator('#pick').click();
  await openLog(page, 'agent/tbox-agent.log');

  await expect(rows(page)).toHaveCount(6);
  await expect(page.locator('#rows .row[data-id="e2"] .rep')).toContainText('×3');
  await expect(group(page, 'repeats').locator('summary')).toHaveText('Wiederholungen (1)');
  await expect(group(page, 'exceptions')).toContainText('OpenQA.Selenium.WebDriverException');
  await keys(page, 'g', 'r');
  await expect(rows(page)).toHaveCount(8);
  await expect(page.locator('#status')).toContainText('ungefaltet');
  await keys(page, 'g', 'r');
  await expect(rows(page)).toHaveCount(6);

  // the stack trace as a tree: the foreign frames fold into one row
  await group(page, 'exceptions').getByRole('button').click();
  await expect(cursor(page)).toHaveAttribute('data-id', 'e7');
  await keys(page, 'z', 'o');
  await expect(page.locator('#rows .row[data-id="e7/3"]')).toContainText('3 foreign frames (OpenQA.Selenium)');
  await expect(page.locator('#rows .row[data-id="e7/4"] .hl-LogviewOwn')).toContainText('Tricentis.Demo.Agent.Remote.KeepAlive.Ping');

  // two logs merged by time: the file column, UTC, a gap
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Log wählen …' }).click();
  await page.getByRole('checkbox', { name: 'merge-fileservice.log zusammenlegen' }).check();
  await page.getByRole('checkbox', { name: 'merge-gateway.log zusammenlegen' }).check();
  await page.locator('#merge').click();
  await expect(page.locator('#where')).toHaveText('4711-TEST · merge-fileservice.log + merge-gateway.log');
  await expect(page.locator('.loghead')).toContainText('2 logs merged');
  await expect(page.locator('#rows .row .tag').first()).toBeVisible();
  await expect(page.locator('#rows')).toContainText('merge-gateway');
  await expect(page.locator('#status')).toContainText('Zeit: UTC');
  const gaps = await group(page, 'gaps').locator('li').count();
  expect(gaps).toBeGreaterThan(0);
  await keys(page, 'g', 'g', ']', 'g');
  await expect(cursor(page)).toHaveClass(/\bgap\b/);
  await expect(cursor(page)).toContainText('without an entry');
  // UTC was the merged view's start, not a choice: the next single log shows the time as written again, and the
  // settings never kept UTC
  await keys(page, 'z', 'M');
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Log wählen …' }).click();
  await openLog(page, 'browserstack-device.log');
  await expect(page.locator('#status')).toContainText('Zeit: Original');
  expect(await page.evaluate(() => localStorage.getItem('casedesk-web.view') ?? '')).not.toContain('"utc"');

  await clean(page, watch);
});

test('the original lines of an entry of a compose log are its own, not those of the service between them', async ({ page }) => {
  const line = (service: string, time: string, text: string) => `${service.padEnd(6)} | 2026-05-06T10:${time}Z ${text}`;
  const log = [
    line('web-1', '00:01.000000001', 'ERROR request failed: InventedWebException: no answer'),
    line('db-1', '00:01.000000002', 'ERROR query failed: InventedDbException: lock'),
    line('web-1', '00:01.000000003', '   at Invented.Web.Handler.Run()'),
    line('db-1', '00:01.000000004', '   at Invented.Db.Query.Run()'),
    line('web-1', '10:00.000000001', 'INFO ready'),
  ].join('\n');
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '4711-folder', tree: { 'assets/compose.log': log } });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await openLog(page, 'compose.log');
  await page.locator('#rows .row[data-id="e1"]').click();
  await keys(page, 'g', 'Shift+O');
  await expect(page.locator('#dialog')).toContainText('compose.log, Zeilen 1–3, nur die des Eintrags');
  await expect(page.locator('#dialog pre')).toContainText('Invented.Web.Handler');
  await expect(page.locator('#dialog pre')).not.toContainText('db-1');
  await page.keyboard.press('Escape');
  // the row of a pause is no entry: it shows the line after it
  await page.locator('#rows .row.gap').click();
  await keys(page, 'g', 'Shift+O');
  await expect(page.locator('#dialog pre')).toContainText('INFO ready');
  await page.keyboard.press('Escape');
  await clean(page, watch);
});

test('an answer that comes late does not open over another log or another dialog', async ({ page }) => {
  // the requests of the named method wait in front of the worker until the test lets them go
  await page.addInitScript(() => {
    const held: (() => void)[] = [];
    const w = window as unknown as { __hold: string; __held: () => number; __go: () => void };
    w.__hold = '';
    w.__held = () => held.length;
    w.__go = () => held.splice(0).forEach((f) => f());
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      const send = () => (post as (...a: unknown[]) => void).apply(this, args);
      if (w.__hold && (args[0] as { method?: string })?.method === w.__hold) held.push(send);
      else send();
    } as typeof post;
  });
  const watch = await start(page);
  const hold = (method: string) => page.evaluate((m) => ((window as unknown as { __hold: string }).__hold = m), method);
  const held = () => page.evaluate(() => (window as unknown as { __held: () => number }).__held());
  const go = () => page.evaluate(() => (window as unknown as { __go: () => void }).__go());
  const idle = () => expect(page.locator('body')).not.toHaveAttribute('data-busy', 'true');
  const pickLog = async (name: string) => {
    await page.locator('#menubutton-file').click();
    await page.getByRole('menuitem', { name: 'Log wählen …' }).click();
    await openLog(page, name);
  };
  await page.locator('#pick').click();
  await openLog(page, 'browserstack-device.log');
  await expect(page.locator('#rows .row[data-id="e2"]')).toBeVisible();
  await page.locator('#rows .row[data-id="e2"]').click();

  // another log is open when the lines come
  await hold('original');
  await keys(page, 'g', 'Shift+O');
  await expect.poll(held).toBe(1);
  await pickLog('agent/tbox-agent.log');
  await expect(page.locator('#status')).toContainText('6/');
  await go();
  await idle();
  await expect(page.locator('#dialog')).not.toBeVisible();

  // a dialog is open when they come: it stays
  await page.locator('#rows .row[data-id="e1"]').click();
  await keys(page, 'g', 'Shift+O');
  await expect.poll(held).toBe(1);
  await page.keyboard.press('g');
  await page.keyboard.press('?');
  await expect(page.locator('#dialog')).toBeVisible();
  const title = await page.locator('#dialog h2').textContent();
  await go();
  await idle();
  await expect(page.locator('#dialog h2')).toHaveText(title ?? '');

  // the fingerprints of an entry wait the same way: another log, no window
  await page.keyboard.press('Escape');
  await hold('fingerprints');
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Eintrag in anderen Fällen …' }).click();
  await expect.poll(held).toBe(1);
  await pickLog('browserstack-device.log');
  await expect(page.locator('#status')).toContainText('11/');
  await go();
  // nothing on the page says that this answer came: give it time to do harm
  await page.waitForTimeout(500);
  await expect(page.locator('#dialog')).not.toBeVisible();

  // let through, it opens as ever
  await page.locator('#rows .row[data-id="e2"]').click();
  await hold('');
  await keys(page, 'g', 'Shift+O');
  await expect(page.locator('#dialog')).toContainText('browserstack-device.log, Zeilen');
  await page.keyboard.press('Escape');
  await clean(page, watch);
});

test('log diff: two runs from the list, a line into the reading copy; two page sources marked with m, gd, --bounds', async ({ page }) => {
  // a second run without the click request (and its response): one entry only on the left
  const run2 = fx['browserstack-device.log'].split('\n');
  run2.splice(9, 2);
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '4711-folder', tree: { ...TREE, 'assets/run2.log': run2.join('\n') } });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();

  // one log ticked is not enough
  await page.getByRole('checkbox', { name: 'browserstack-device.log zusammenlegen' }).check();
  await page.locator('#logdiff').click();
  await expect(page.locator('#message')).toContainText('genau zwei Logs');
  await page.getByRole('checkbox', { name: 'run2.log zusammenlegen' }).check();
  await page.locator('#logdiff').click();
  const d = page.locator('#dialog');
  await expect(d.locator('h2')).toHaveText('Vergleich browserstack-device.log ↔ run2.log');
  await expect(d.locator('#logdiff-counts')).toHaveText('1 nur links · 0 nur rechts · 0 geändert · 10 gleich');
  const hunk = d.locator('.logdiff-hunk');
  await expect(hunk).toHaveCount(1);
  await expect(hunk.locator('.logdiff-where')).toHaveText('nur links · Eintrag 8 links, 8 rechts');
  // a line of the left log jumps into its reading copy, at that entry
  await hunk.getByRole('button', { name: '− REQ    POST /element/<n>/click → null (<n> ms)' }).click();
  await expect(d).not.toBeVisible();
  await expect(page.locator('#where')).toHaveText('4711-TEST · browserstack-device.log');
  await expect(cursor(page)).toHaveAttribute('data-id', 'e8');

  // two entries: the two page sources, marked with m (a mark that is no colour alone), compared with gd
  const sources = page.locator('#rows .row.entry', { hasText: 'page source ·' });
  await expect(sources).toHaveCount(2);
  await keys(page, 'g', 'd');
  await expect(page.locator('#message')).toContainText('zwei Einträge markieren (0 markiert)');
  await sources.nth(0).click();
  await keys(page, 'm');
  await sources.nth(1).click();
  await keys(page, 'm');
  await expect(page.locator('#rows .row.marked')).toHaveCount(2);
  await expect(page.locator('#rows .row.marked .marked-sign')).toHaveCount(2);
  const right = await sources.nth(1).getAttribute('data-id');
  await keys(page, 'g', 'd');
  await expect(d.locator('h2')).toContainText('browserstack-device.log:');
  await expect(d.locator('.logdiff-side.left')).toContainText('−         TextView "Inventory" #title [40,20][600,90]');
  await expect(d.locator('.logdiff-side.right')).toContainText('+         TextView "Home" #title [40,20][600,90]');
  // the bounds masked too: the diff again, the checkbox kept
  await d.locator('#logdiff-bounds').check();
  await expect(d.locator('.logdiff-side.right')).toContainText('TextView "Home" #title <bounds>');
  await expect(d.locator('#logdiff-bounds')).toBeChecked();
  await d.locator('#logdiff-to-right').click();
  await expect(d).not.toBeVisible();
  await expect(cursor(page)).toHaveAttribute('data-id', right!);
  // m again on a marked entry takes its mark away
  await keys(page, 'm');
  await expect(page.locator('#rows .row.marked')).toHaveCount(1);

  await clean(page, watch);
});

test('the catalog of known messages, and a reload keeps the folder and the catalog but no content', async ({ page }) => {
  const watch = await start(page, true);
  await page.locator('#pick').click();
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Katalog-Datei wählen …' }).click();
  await expect(page.locator('#message')).toHaveText('Katalog log-patterns.conf gewählt');
  await openLog(page, 'browserstack-device.log');

  await expect(page.locator('#rows .row[data-id="e11"] .known')).toHaveText('⚑ known: Invented idle timeout');
  const known = group(page, 'known');
  await expect(known.locator('summary')).toHaveText('Bekannt (1)');
  await expect(known).toContainText('✱ Invented idle timeout · warn');
  await expect(known).toContainText('An invented explanation: the session sat idle for too long.');
  const kb = known.locator('a[href="https://example.invalid/kb/0000001"]');
  await expect(kb).toHaveText('https://example.invalid/kb/0000001');
  await expect(kb).toHaveAttribute('target', '_blank');
  await expect(known).toContainText('KB0000001');
  await expect(known).toContainText('Fall 4711');
  // the task and the ticket the catalog names: the task by its id (no vault in the browser), the ticket as a link
  await expect(known.locator('.ref').filter({ hasText: 'Task:' })).toHaveText('Task: casedesk.nvim/example-idle-fix');
  const ticket = known.locator('.ref').filter({ hasText: 'Ticket:' });
  await expect(ticket).toHaveText('Ticket: https://example.invalid/ticket/EX-0001');
  await expect(ticket.locator('a')).toHaveAttribute('href', 'https://example.invalid/ticket/EX-0001');
  await expect(ticket.locator('a')).toHaveAttribute('target', '_blank');
  await keys(page, 'g', 'g', ']', 'k');
  await expect(cursor(page)).toHaveAttribute('data-id', 'e11');
  await expect(page.locator('#message')).toHaveText('known: Invented idle timeout [warn]');

  // the broken block is reported, the others count
  await page.locator('#menubutton-catalog').click();
  await expect(page.locator('#menu-catalog')).toContainText('2 Einträge, 1 Treffer in diesem Log');
  await page.getByRole('menuitem', { name: /1 Probleme im Katalog/ }).click();
  await expect(page.locator('#dialog')).toContainText('example-broken');
  await page.keyboard.press('Escape');

  // what was kept before the reload: the folder used (its handle) and the catalog file's handle, no content
  const before = await clean(page, watch);
  expect(before.some((w) => w.json.includes('4711-folder'))).toBe(true);
  expect(before.some((w) => w.json.includes('log-patterns.conf'))).toBe(true);

  // a reload stays in its view: the log is read again, with the catalog still chosen
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page.locator('#where')).toHaveText('4711-TEST · browserstack-device.log');
  await expect(page.locator('#rows .row[data-id="e11"] .known')).toHaveText('⚑ known: Invented idle timeout');
  // the start page: the folder is in the list of folders used
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Startseite' }).click();
  await expect(page.locator('.recent')).toContainText('4711-folder');
  await page.locator('.recent').getByRole('button', { name: '4711-folder' }).click();
  await openLog(page, 'agent/tbox-agent.log');
  await expect(group(page, 'known')).toContainText('Invented lost session');
  await expect(page.locator('#rows .row[data-id="e7"] .known')).toHaveText('⚑ known: Invented lost session');

  const after = await clean(page, watch);
  expect(after.some((w) => w.json.includes('4711-folder'))).toBe(true);
});

test('the page has its icon: the SVG for the tab, the PNG for a page installed from the browser, both drawn', async ({ page }) => {
  const watch = await start(page);
  const icons = page.locator('head link[rel="icon"]');
  await expect(icons).toHaveCount(2);
  await expect(icons.nth(0)).toHaveAttribute('href', /^data:image\/svg\+xml,/);
  await expect(icons.nth(1)).toHaveAttribute('sizes', '192x192');
  await expect(icons.nth(1)).toHaveAttribute('href', /^data:image\/png;base64,/);
  // Both are pictures the browser can draw under the policy of the page (img-src data:), not just text.
  const sizes = await icons.evaluateAll((links) =>
    Promise.all(
      links.map(
        (l) =>
          new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve(img.naturalWidth);
            img.onerror = () => resolve(0);
            img.src = (l as HTMLLinkElement).href;
          }),
      ),
    ),
  );
  // The SVG has a viewBox and no width, so the browser gives it its default; the PNG is 192 px.
  expect(sizes[0]).toBeGreaterThan(0);
  expect(sizes[1]).toBe(192);
  await clean(page, watch);
});

test('a log or any other text of the assets opens in the log viewer from its preview', async ({ page }) => {
  const watch = await start(page);
  await page.locator('#pick').click();
  await expect(page.locator('#where')).toHaveText('4711-TEST');
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();

  // a log the list knows
  await page.locator('#tree').getByRole('button', { name: 'tbox-agent.log', exact: true }).click();
  await expect(page.locator('#as-log')).toHaveText('Im Log-Viewer öffnen');
  await page.locator('#as-log').click();
  await expect(page.locator('.loghead')).toBeVisible();
  await expect(page.locator('#where')).toHaveText('4711-TEST · tbox-agent.log');

  // a text outside assets/ (no log of the list): the button is there all the same
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.locator('#tab-diagrams').click();
  await page.locator('#tree').getByRole('button', { name: 'trace.txt', exact: true }).click();
  await page.locator('#as-log').click();
  await expect(page.locator('#where')).toHaveText('4711-TEST · trace.txt');
  await expect(page.locator('.loghead')).toContainText('2 Einträge');

  // Markdown is drawn, not offered to the log viewer
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.locator('#tab-diagrams').click();
  await page.locator('#tree').getByRole('button', { name: 'Diagrams.md', exact: true }).click();
  await expect(page.locator('#doc-body h3')).toBeVisible();
  await expect(page.locator('#as-log')).toHaveCount(0);

  await clean(page, watch);
});

test('the Case menu: assets by folder, a picture, a text, a copy for the system app, and the drawings', async ({ page }) => {
  const watch = await start(page);
  await page.locator('#pick').click();
  await expect(page.locator('#where')).toHaveText('4711-TEST');

  // The button reads "Fall ▾"; the other menus are reached by their id as well.
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await expect(page.locator('#tree li.dir')).toHaveText(['00_2026-11-25/', 'agent/']);

  // a file that cannot be read (this "docx" is plain text, no Office package) says why, and is offered as a copy
  await page.locator('#tree').getByRole('button', { name: 'Error Details.docx', exact: true }).click();
  await expect(page.locator('#asset-preview')).toContainText('Nicht lesbar');
  const download = page.waitForEvent('download');
  await page.locator('#as-copy').click();
  expect((await download).suggestedFilename()).toBe('Error Details.docx');

  // a log can be opened as the reading copy from here
  await page.locator('#tree').getByRole('button', { name: 'tbox-agent.log', exact: true }).click();
  await expect(page.locator('#as-log')).toBeVisible();

  // the drawings: the first picture is shown at once, as an image (never inline markup)
  await page.locator('#tab-diagrams').click();
  const img = page.locator('img.asset-image');
  await expect(img).toBeVisible();
  expect(await img.getAttribute('src')).toMatch(/^blob:/);
  expect(await page.locator('#asset-preview svg').count()).toBe(0);
  // Markdown is drawn; the switch shows its source
  await page.locator('#tree').getByRole('button', { name: 'Diagrams.md', exact: true }).click();
  await expect(page.locator('#doc-body h3')).toHaveText('Diagramme of an invented case');
  await page.locator('#md-rendered').uncheck();
  await expect(page.locator('#doc-body pre.asset-text')).toContainText('# Diagramme of an invented case');

  await clean(page, watch);
});

const SAP = 'Cases/SAP_Support/Cases';
const T0 = Date.UTC(2026, 10, 30, 8, 0);
const HOUR = 3_600_000;
/** An invented work repo: three SAP cases in three states, one CS case, a folder that is no case, one that is no area. */
const WORK = {
  [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Anmeldung schlägt fehl', company: 'Invented AG' }),
  [`${SAP}/Open/1268054/Summary.md`]: '# Summary of an invented case',
  [`${SAP}/Open/1268054/assets/browserstack-device.log`]: fx['browserstack-device.log'],
  [`${SAP}/Open/_archive/old.md`]: 'not a case',
  [`${SAP}/Closed/1100000/.case.json`]: JSON.stringify({ title: 'A closed invented case' }),
  [`${SAP}/Closed/1100000/Notes.md`]: 'notes',
  [`${SAP}/T2/1000001/Notes.md`]: 'notes',
  'Cases/SAP_Support/Notes/n.md': 'not below a state',
  'Cases/CS/Solved/42/.case.json': JSON.stringify({ title: 'Ein erfundener CS-Fall' }),
  'Cases/CS/Solved/42/a.md': 'a',
};
const WORK_TIMES = {
  [`${SAP}/Open/1268054/.case.json`]: T0 + 9 * HOUR, // the newest file, but a .json file does not count
  [`${SAP}/Open/1268054/Summary.md`]: T0 + 3 * HOUR,
  [`${SAP}/Open/1268054/assets/browserstack-device.log`]: T0,
  [`${SAP}/Closed/1100000/Notes.md`]: T0 + 2 * HOUR,
  [`${SAP}/T2/1000001/Notes.md`]: T0 + HOUR,
  'Cases/CS/Solved/42/a.md': T0 + 4 * HOUR,
};

test('the cases of the work repo: touched last, all SAP and CS cases by state, one opened; a reload reads them again', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: WORK, times: WORK_TIMES });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });

  const cases = page.locator('.start .cases');
  await expect(cases.getByRole('heading', { name: 'Fälle' })).toBeVisible();
  await page.locator('#pick-work').click();
  const recent = page.locator('#recent-cases > li');
  await expect(recent).toHaveCount(4);
  await expect(recent.locator('.link')).toHaveText(['42', '1268054', '1100000', '1000001']);
  await expect(recent.nth(1)).toContainText('Anmeldung schlägt fehl');
  await expect(recent.nth(1)).toContainText('Invented AG');
  await expect(recent.nth(1)).toContainText('Open');
  await expect(recent.nth(3)).toContainText('—');
  await expect(cases).toContainText(':Cases recent');
  await expect(page.locator('#message')).toHaveText('Fälle gelesen: SAP 3, CS 1');

  // all SAP cases, by state in the order of casedesk.nvim
  await expect(page.locator('#cases-SAP')).toHaveText('SAP Cases (3)');
  await expect(page.locator('#cases-CS')).toHaveText('CS Cases (1)');
  await page.locator('#cases-SAP').click();
  const list = page.locator('.caselist');
  await expect(list.getByRole('heading', { level: 1 })).toHaveText('SAP Cases');
  await expect(list.getByRole('heading', { level: 2 })).toHaveText(['Open (1)', 'Closed (1)', 'T2 (1)']);
  await expect(list).toContainText('A closed invented case');
  await expect(list).not.toContainText('_archive');

  // the CS cases from the File menu
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'CS Cases …' }).click();
  await expect(list.getByRole('heading', { level: 2 })).toHaveText(['Solved (1)']);
  await expect(list).toContainText('Ein erfundener CS-Fall');

  // a case opens as a case folder: its logs under assets/
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'SAP Cases …' }).click();
  await list.getByRole('button', { name: '1268054', exact: true }).click();
  await expect(page.locator('#logs')).toContainText('browserstack-device.log');
  await expect(page.locator('#where')).toHaveText('1268054');

  // kept: the handle of the work repo (and of the case folder used), no title, no company, no text of a case
  const writes = await clean(page, watch);
  expect(writes.some((w) => w.json.includes('WKDBook-Tricentis'))).toBe(true);
  for (const w of writes) for (const s of ['Anmeldung', 'Invented AG', 'closed invented', 'erfundener', 'Summary of']) expect(w.json).not.toContain(s);

  // a reload: the browser still allows reading the work repo, the cases come without a click
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page.locator('#recent-cases > li .link')).toHaveText(['42', '1268054', '1100000', '1000001']);
  await page.locator('#menubutton-settings').click();
  await page.getByRole('menuitem', { name: 'Arbeits-Repo vergessen' }).click();
  await expect(page.locator('#pick-work')).toBeVisible();
  await expect(page.locator('#recent-cases')).toHaveCount(0);
  await clean(page, watch);
});

const DAY = 24 * HOUR;
/** Invented cases to search: an open P1 quiet for three days, an open P4 touched yesterday, a closed one. */
function searchWork(now: number) {
  const tree = {
    [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Anmeldung schlägt fehl', company: 'Invented AG', product: 'Invented Suite', priority: '1 - Very High', tags: ['Licensing'] }),
    [`${SAP}/Open/1268054/Summary.md`]: 'A needle in the summary',
    [`${SAP}/Open/1268054/assets/agent.log`]: 'needle in a log',
    [`${SAP}/Open/1268055/.case.json`]: JSON.stringify({ title: 'Ein anderer Fall', company: 'Other GmbH', priority: '4 - Low' }),
    [`${SAP}/Open/1268055/Notes.md`]: 'nothing to find',
    [`${SAP}/Closed/1100000/.case.json`]: JSON.stringify({ title: 'A closed invented case', company: 'invented ag' }),
    [`${SAP}/Closed/1100000/Research/01_Notes.md`]: 'first line\n  Needle again  ',
  };
  const times = {
    [`${SAP}/Open/1268054/Summary.md`]: now - 3 * DAY,
    [`${SAP}/Open/1268054/assets/agent.log`]: now - 3 * DAY,
    [`${SAP}/Open/1268055/Notes.md`]: now - DAY,
    [`${SAP}/Closed/1100000/Research/01_Notes.md`]: now - 30 * DAY,
  };
  return { tree, times };
}

test('searching across the cases: fields as :Cases find, quiet ones as :Cases stale, the full text, a hit opens its file', async ({ page }) => {
  await spyOnIndexedDb(page);
  const { tree, times } = searchWork(Date.now());
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree, times });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(3);

  await page.locator('#search-cases-open').click();
  const view = page.locator('#search');
  await expect(view.getByRole('heading', { level: 1 })).toHaveText('Suchen in den Fällen');
  // the address and the title name the view, nothing that was searched for
  await expect(page).toHaveTitle('casedesk · Suchen');
  expect(new URL(page.url()).hash).toBe('#view=search');
  // what a field holds across the cases, to pick from: the same company without case counted once
  await expect(page.locator('#search-l-company option')).toHaveCount(2);
  await expect(page.locator('#search-l-company option').first()).toHaveAttribute('value', 'Invented AG');
  // every field, not only the first asked for
  await expect(page.locator('#search-l-priority option')).toHaveCount(2);

  // the product is a field to search too
  await expect(page.locator('#search-l-product option')).toHaveCount(1);
  await page.locator('#search-f-product').fill('suite');
  await page.locator('#search-run').click();
  await expect(page.locator('#search-cases > li .link')).toHaveText(['1268054']);
  await page.locator('#search-f-product').fill('');
  // a field: a substring without case, as :Cases find
  await page.locator('#search-f-company').fill('invented');
  await page.locator('#search-run').click();
  await expect(page.locator('#search-status')).toHaveText('2 Fälle passen.');
  await expect(page.locator('#search-cases > li .link')).toHaveText(['1268054', '1100000']);
  // the state folder narrows it
  await page.locator('#search-state').selectOption('Closed');
  await page.locator('#search-run').click();
  await expect(page.locator('#search-cases > li .link')).toHaveText(['1100000']);

  // a field and the quiet ones together: the priority still decides the days (the list before held 1100000)
  await page.locator('#search-state').selectOption('');
  await page.locator('#search-stale').check();
  await page.locator('#search-run').click();
  await expect(page.locator('#search-cases > li .link')).toHaveText(['1268054']);
  // the open ones gone quiet: a P1 three days, not the P4 of yesterday, not the closed one
  await page.locator('#search-f-company').fill('');
  await page.locator('#search-run').click();
  await expect(page.locator('#search-cases > li .link')).toHaveText(['1268054']);
  await expect(page.locator('#search-cases > li').first()).toContainText('seit 3 Tagen still (ab 1)');

  // the full text of the cases a field picks: Markdown, without assets/ ...
  await page.locator('#search-stale').uncheck();
  await page.locator('#search-f-company').fill('invented');
  await page.locator('#search-text').fill('needle');
  await page.locator('#search-run').click();
  await expect(page.locator('#search-status')).toHaveText('2 von 2 Fällen durchsucht: 2 Treffer in 2 Dateien von 2 Fällen');
  const hits = page.locator('.search-hits .link');
  await expect(hits).toHaveText(['Summary.md:1', 'Research/01_Notes.md:2']);
  await expect(page.locator('.search-line').nth(1)).toHaveText('Needle again');
  // ... and with it, the logs there too
  await page.locator('#search-assets').check();
  await page.locator('#search-run').click();
  await expect(hits).toHaveText(['assets/agent.log:1', 'Summary.md:1', 'Research/01_Notes.md:2']);
  // a Lua pattern is case-sensitive, for the fields too (only the closed case's company is lowercase)
  await page.locator('#search-mode').selectOption('re');
  await page.locator('#search-text').fill('N%a+ again');
  await page.locator('#search-run').click();
  await expect(hits).toHaveText(['Research/01_Notes.md:2']);

  // a hit opens its case and shows the file
  await hits.first().click();
  await expect(page.locator('#where')).toHaveText('1100000');
  await expect(page.locator('#tab-all')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#asset-preview h2')).toHaveText('Research/01_Notes.md');

  // Back comes to the search, which still holds what was searched for (in memory only)
  await page.goBack();
  await page.goBack();
  await expect(page.locator('#search-text')).toHaveValue('N%a+ again');

  // a hit of a substring is marked where it stands in the file shown, and scrolled to
  await page.locator('#search-mode').selectOption('sub');
  await page.locator('#search-text').fill('needle');
  await page.locator('#search-run').click();
  await page.locator('.search-hits .link', { hasText: 'Research/01_Notes.md:2' }).click();
  await expect(page.locator('#asset-preview h2')).toHaveText('Research/01_Notes.md');
  await expect
    .poll(() => page.evaluate(() => [...(CSS.highlights.get('casedesk-search-hit') ?? [])].map((r) => (r as Range).toString())))
    .toEqual(['Needle']);
  await page.goBack();
  await page.goBack();

  // the files of the cases by name and by kind, as :Cases attachments find
  await page.locator('#search-text').fill('');
  await page.locator('#search-name').fill('AGENT');
  await page.locator('#search-run').click();
  await expect(page.locator('#search-status')).toHaveText('2 von 2 Fällen durchsucht: 1 Datei in 1 Fall');
  await expect(hits).toHaveText(['assets/agent.log']);
  await page.locator('#search-name').fill('');
  await page.locator('#search-kind').selectOption('text');
  await page.locator('#search-run').click();
  await expect(hits).toHaveText(['assets/agent.log', 'Summary.md', 'Research/01_Notes.md']);
  await page.locator('#search-kind').selectOption('image');
  await page.locator('#search-run').click();
  await expect(page.locator('#search-hits')).toHaveText('Keine Datei passt.');

  // the work repo forgotten while the hits are on show: a hit opens nothing, never the file of the case open before
  await page.locator('#search-kind').selectOption('');
  await page.locator('#search-text').fill('needle');
  await page.locator('#search-run').click();
  await expect(hits).toHaveText(['assets/agent.log:1', 'Summary.md:1', 'Research/01_Notes.md:2']);
  await page.locator('#menubutton-settings').click();
  await page.getByRole('menuitem', { name: 'Arbeits-Repo vergessen' }).click();
  await hits.first().click();
  await expect(page.locator('#message')).toHaveText('Fall 1268054: nicht geöffnet');
  await expect(page.locator('#asset-preview')).toHaveCount(0);

  // kept: nothing that was searched for, no company
  const writes = await clean(page, watch);
  for (const w of writes) for (const s of ['needle', 'Needle', 'Invented AG', 'invented']) expect(w.json).not.toContain(s);
});

test('the references of the cases: one row per target, filtered by kind, place, case and text; a click opens the page, a right click the menu; a place opens its file', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // a new tab only navigates: the test answers it itself, nothing leaves the machine
  await context.route(/^https?:/, (r) => r.fulfill({ contentType: 'text/html', body: 'ok' }));
  await spyOnIndexedDb(page);
  const doc = (v: string) => `https://docs.tricentis.com/tosca-${v}/en-us/content/settings.htm`;
  const tree = {
    [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Invented one' }),
    [`${SAP}/Open/1268054/Links.md`]: ['# Links', '', '## Docs', '', `- [Settings](${doc('2026.1')}) — what the setting does`, ''].join('\n'),
    [`${SAP}/Open/1268054/Replies/01_Reply.md`]: 'see https://support-hub.tricentis.com/kb?id=kb_article_view&sysparm_article=KB0000042\n',
    [`${SAP}/Open/1268054/assets/agent.log`]: 'GET https://example.test/from-assets\n',
    [`${SAP}/Closed/1100000/.case.json`]: JSON.stringify({ title: 'Invented two' }),
    [`${SAP}/Closed/1100000/Summary.md`]: `Read [the settings](${doc('2025.2')}) and https://example-org.atlassian.net/browse/ABC-1\n`,
  };
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(2);

  await page.locator('#refs-open').click();
  await expect(page.locator('#refs-view').getByRole('heading', { level: 1 })).toHaveText('Referenzen der Fälle');
  await expect(page).toHaveTitle('casedesk · Referenzen');
  expect(new URL(page.url()).hash).toBe('#view=refs');
  const count = page.locator('#refs-count');
  const rows = page.locator('#refs-rows > li');
  // the docs page in two versions and two cases is one row, first (most cases); nothing of assets/
  await expect(count).toHaveText('3 von 3 Zielen');
  await expect(rows.first().locator('summary')).toContainText('Settings');
  await expect(rows.first().locator('summary')).toContainText('Doku · 2 Fälle · 2 Stellen · Versionen 2025.2, 2026.1');
  await expect(page.locator('#refs-view')).not.toContainText('from-assets');

  // the filters together: a kind, a place, a case, a text
  await page.locator('#refs-kind').selectOption('kb');
  await expect(count).toHaveText('1 von 3 Zielen');
  await page.locator('#refs-kind').selectOption('');
  await page.locator('#refs-place').selectOption('links');
  await expect(count).toHaveText('1 von 3 Zielen');
  await page.locator('#refs-place').selectOption('');
  await page.locator('#refs-kase').selectOption('SAP/1100000');
  await expect(count).toHaveText('2 von 3 Zielen');
  await page.locator('#refs-text').fill('atlassian');
  await expect(count).toHaveText('1 von 3 Zielen');
  await page.locator('#refs-text').fill('');
  await page.locator('#refs-kase').selectOption('');
  await page.locator('#refs-kind').selectOption('docs');

  // a click on the title goes to the page in a new tab (navigation; the page itself asks for nothing), the row stays folded
  const first = rows.first();
  const url = (await first.locator('.ref-url').textContent()) ?? '';
  expect(url).toContain('docs.tricentis.com/tosca-');
  const [popup] = await Promise.all([context.waitForEvent('page'), first.locator('a.ref-title').click()]);
  expect(popup.url()).toBe(url);
  await popup.close();
  await expect(first.locator('details')).not.toHaveAttribute('open', '');

  // a right click: the menu of the row; copy the address and the Markdown link; Escape closes it
  const menu = page.locator('#context-menu');
  await first.locator('a.ref-title').click({ button: 'right' });
  await expect(menu.getByRole('menuitem')).toHaveText(['In neuem Tab öffnen', 'Adresse kopieren', 'Als Markdown-Link kopieren', 'Im Fall zeigen', 'Andere Fälle mit dieser Referenz']);
  await menu.getByRole('menuitem', { name: 'Adresse kopieren' }).click();
  await expect(menu).toHaveCount(0);
  expect(await clipText(page)).toBe(url);
  await first.locator('a.ref-title').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Als Markdown-Link kopieren' }).click();
  expect(await clipText(page)).toBe(`[Settings](${url})`);
  // the keyboard: Shift+F10 on the row, the arrows move, Escape closes and gives the focus back
  await first.locator('summary').focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Adresse kopieren' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(first.locator('summary')).toBeFocused();
  // the cases of a target: its places unfold
  await first.locator('a.ref-title').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Andere Fälle mit dieser Referenz' }).click();
  await expect(first.locator('details')).toHaveAttribute('open', '');
  await first.locator('summary').click();
  await expect(first.locator('details')).not.toHaveAttribute('open', '');

  // a row unfolds to its places: case, file, line, the purpose of Links.md; a click opens the file in its case
  await rows.first().locator('summary').click();
  const places = rows.first().locator('.ref-places li');
  await expect(places).toHaveCount(2);
  await expect(places.filter({ hasText: 'Links.md:5' })).toContainText('what the setting does');
  await places.getByRole('button', { name: 'SAP/1100000 · Summary.md:1' }).click();
  await expect(page.locator('#where')).toContainText('1100000');

  // Back (past the case the file opened in): the view again, the filters as they were left
  await page.goBack();
  await expect(page).toHaveURL(/#view=case$/);
  await page.goBack();
  await expect(page).toHaveURL(/#view=refs$/);
  await expect(page.locator('#refs-count')).toHaveText('1 von 3 Zielen');
  await expect(page.locator('#refs-kind')).toHaveValue('docs');
  await clean(page, watch);
});

/**
 * Invented cases for the fingerprints: the open case with a log, two others with an exception of that log in their
 * Markdown, six more with an error every case has, and texts that do not count (a log, Markdown below Research/sub).
 */
function fingerprintWork() {
  const tree: Record<string, string> = {
    [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Anmeldung schlägt fehl' }),
    [`${SAP}/Open/1268054/Summary.md`]: 'SharedError again',
    [`${SAP}/Open/1268054/assets/agent.log`]: [
      '10:00:01 INFO start',
      '10:00:02 ERROR RdpConnectionException: lost the session',
      '10:00:03 ERROR SharedError: as everywhere',
      '10:00:04 ERROR NeverSeenException',
    ].join('\n'),
    [`${SAP}/Closed/1100000/.case.json`]: JSON.stringify({ title: 'A closed invented case' }),
    [`${SAP}/Closed/1100000/Research/01_Notes.md`]: 'first line\nRdpConnectionException at 0x80070524, RdpConnectionException again',
    [`${SAP}/Open/1268061/.case.json`]: JSON.stringify({ title: 'Another invented case' }),
    [`${SAP}/Open/1268061/Notes.md`]: 'saw RdpConnectionException',
    [`${SAP}/Open/1268062/.case.json`]: JSON.stringify({ title: 'Only in a log' }),
    [`${SAP}/Open/1268062/assets/x.log`]: 'NeverSeenException',
    [`${SAP}/Open/1268062/Research/sub/deep.md`]: 'NeverSeenException',
  };
  for (let i = 0; i < 6; i++) {
    tree[`${SAP}/Open/126807${i}/.case.json`] = JSON.stringify({ title: `Common ${i}` });
    tree[`${SAP}/Open/126807${i}/Summary.md`] = 'SharedError';
  }
  return tree;
}

test('the same error messages in other cases: of an entry and of the log, the too common named, a place opens its file', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: fingerprintWork() });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(10);

  // without a log open the items are off
  await page.locator('#cases-SAP').click();
  await page.locator('.caselist').getByRole('button', { name: '1268054', exact: true }).click();
  await page.locator('#menubutton-catalog').click();
  await expect(page.getByRole('menuitem', { name: 'Eintrag in anderen Fällen …' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await openLog(page, 'agent.log');

  // an entry without a fingerprint
  await page.locator('#rows .row', { hasText: 'INFO start' }).click();
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Eintrag in anderen Fällen …' }).click();
  await expect(page.locator('#fp-none')).toContainText('Keine Fehler-Fingerprints in diesem Eintrag');
  await page.keyboard.press('Escape');

  // the entry with the exception: the two other cases whose Markdown has it, where and how often; a log does not count
  await page.locator('#rows .row', { hasText: 'RdpConnectionException' }).click();
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Eintrag in anderen Fällen …' }).click();
  await expect(page.locator('#fp-status')).toHaveText(/^10 Fälle gelesen/);
  const match = page.locator('.fp-matches > li[data-fingerprint="RdpConnectionException"]');
  await expect(match.locator('h3')).toHaveText('RdpConnectionException · 2 Fälle');
  await expect(match.locator('.fp-places .link')).toHaveText(['Notes.md (1)', 'Research/01_Notes.md (2)']);
  await expect(page.locator('#fp-common')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // the whole log: the error of every case is too common to say anything, the exception only here is no match
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Log in anderen Fällen …' }).click();
  await expect(page.locator('#fp-common')).toHaveText('Zu häufig, um etwas zu sagen (in mehr als 5 Fällen): SharedError (7)');
  await expect(page.locator('.fp-matches > li')).toHaveCount(1);
  await expect(page.locator('.fp-matches')).not.toContainText('NeverSeenException');

  // a place opens that file of its case, the fingerprint marked
  await page.locator('.fp-places .link', { hasText: 'Research/01_Notes.md (2)' }).click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#where')).toHaveText('1100000');
  await expect(page.locator('#asset-preview h2')).toHaveText('Research/01_Notes.md');
  await expect
    .poll(() => page.evaluate(() => [...(CSS.highlights.get('casedesk-search-hit') ?? [])].map((r) => (r as Range).toString())))
    .toEqual(['RdpConnectionException']);

  // kept: no fingerprint, no title
  const writes = await clean(page, watch);
  for (const w of writes) for (const s of ['RdpConnectionException', 'SharedError', 'Anmeldung']) expect(w.json).not.toContain(s);
});

/** Invented cases for the similar cases: two about one Fiori problem, one about the DEX agent, one about a printer. */
function similarWork() {
  return {
    [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Unmapped Control nach Fiori Update' }),
    [`${SAP}/Open/1268054/Summary.md`]: 'Nach dem Fiori Update meldet der Browser Chrome ein Unmapped Control, Steuerelement nicht erkannt, Tabelle leer.',
    [`${SAP}/Open/1268055/.case.json`]: JSON.stringify({ title: 'Fiori Unmapped Control' }),
    [`${SAP}/Open/1268055/Notes.md`]: 'Unmapped Control im Fiori Launchpad, Steuerelement Tabelle nicht erkannt, Browser Chrome.',
    [`${SAP}/Open/1268055/Solution/Solution.md`]: '# 1268055 Solution\n\n## Status\nGelöst\n\n## Lösung\nXScan neu installiert\n\n## Schlagworte\nUnmapped Control, Fiori',
    [`${SAP}/Closed/1100000/.case.json`]: JSON.stringify({ title: 'DEX agent startet nicht' }),
    [`${SAP}/Closed/1100000/Summary.md`]: 'Der Team agent startet nicht, GPO blockiert die unattended Ausfuehrung des Dienstes.',
    [`${SAP}/Closed/1100000/Solution.md`]: '## Status\nWorkaround\n\n## Lösung\nGPO Ausnahme fuer den Distributed Execution agent gesetzt',
    [`${SAP}/Closed/1100001/.case.json`]: JSON.stringify({ title: 'Drucker druckt nicht' }),
    [`${SAP}/Closed/1100001/Summary.md`]: 'Drucker im Werk druckt leere Seiten seit dem Treiber Wechsel, Warteschlange haengt.',
    [`${SAP}/Closed/1100001/Solution/UNCONFIRMED-Solution.md`]: '## Lösung\nDrucker Treiber neu installiert',
  };
}

test('similar cases and their solutions from the overview: the reasons, the solution of a case, a search; a click opens the file', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: similarWork() });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(4);
  await page.locator('#cases-SAP').click();
  await page.locator('.caselist').getByRole('button', { name: '1268054', exact: true }).click();
  await expect(page.locator('#overview')).toHaveAttribute('aria-busy', 'false');
  await page.locator('#overview-similar').click();

  // the other Fiori case first, with the terms it shares and its solution; the printer case shares nothing
  await expect(page.locator('#sim-status')).toHaveText(/^4 Fälle gelesen/);
  const similar = page.locator('#sim-cases > li');
  await expect(similar).toHaveCount(1);
  await expect(similar.first().locator('.link').first()).toHaveText('1268055');
  await expect(similar.first().locator('.sim-terms')).toContainText('unmapped');
  await expect(similar.first().locator('.sim-solution')).toHaveText('Solution/Solution.md');

  // the solutions for the title of the case: the Fiori one; a synonym finds the DEX case; an unconfirmed is marked
  const solutions = page.locator('#sim-solutions > li');
  await expect(page.locator('#sim-query')).toHaveValue('Unmapped Control nach Fiori Update');
  await expect(solutions.first().locator('.sim-solution')).toHaveText('Solution/Solution.md');
  await expect(solutions.first()).toContainText('1268055');
  await page.locator('#sim-query').fill('dex agent');
  await page.locator('#sim-solutions-run').click();
  await expect(solutions).toHaveCount(1);
  await expect(solutions.first()).toContainText('1100000');
  await expect(solutions.first().locator('.sim-solution')).toHaveText('Solution.md');
  await page.locator('#sim-query').fill('Drucker Treiber');
  await page.locator('#sim-solutions-run').click();
  await expect(solutions.first().locator('.sim-unconfirmed')).toHaveText(' · unbestätigt');
  await expect(solutions.first().locator('.sim-solution')).toHaveText('Solution/UNCONFIRMED-Solution.md');
  await page.locator('#sim-query').fill('nichts davon');
  await page.locator('#sim-solutions-run').click();
  await expect(page.locator('#sim-solutions-none')).toHaveText('Keine Lösung passt.');

  // the solution of the similar case opens in its case
  await similar.first().locator('.sim-solution').click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#where')).toHaveText('1268055');
  await expect(page.locator('#asset-preview h2')).toHaveText('Solution/Solution.md');

  // kept: no title, no term
  const writes = await clean(page, watch);
  for (const w of writes) for (const s of ['Unmapped', 'unmapped', 'Fiori', 'Drucker']) expect(w.json).not.toContain(s);
});

/** The text on the clipboard, its line ends as LF: the clipboard of Windows gives back CRLF for what was written. */
async function clipText(page: Page): Promise<string> {
  return (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n');
}

test('the knowledge of the work repo: areas, a template copied with the contact of the case, never Notes/Credentials', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await spyOnIndexedDb(page);
  const tree = {
    [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Anmeldung schlägt fehl', name: 'Ann Example' }),
    [`${SAP}/Open/1268054/Summary.md`]: 'summary',
    'Workflow/Templates/CloseCase.md': '\uFEFFHello <<customer>>,\r\n\r\nthe case is closed.  \r\n',
    'Workflow/Templates/Wordings/Logs/TBoxLog.md': 'Please send the TBox log.\nThe needle is in it.',
    'Terminologie/TBox.md': '# TBox\n\nThe engine that runs the tests.',
    'MyDomains/Tosca/guide.pdf': 'base64:JVBERi0xLjQK',
    'Notes/Team/list.md': 'Team needle',
    'Notes/Credentials/vpn.md': 'needle secret-value-123',
    'Notes/credentials.md': 'needle secret-other-456',
  };
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(1);

  await page.locator('#knowledge-open').click();
  const view = page.locator('#knowledge');
  await expect(view.getByRole('heading', { level: 1 })).toHaveText('Wissen des Arbeits-Repos');
  await expect(page).toHaveTitle('casedesk · Wissen');
  expect(new URL(page.url()).hash).toBe('#view=knowledge');
  // a tab per area, with its files: the credentials are not among those of Notes/
  await expect(view.getByRole('tab')).toHaveText(['Workflow (2)', 'Terminologie (1)', 'MyDomains (1)', 'Notes (1)']);
  await expect(page.locator('#know-tree li')).toHaveText(['Templates/', 'CloseCase.md', 'Wordings/', 'Logs/', 'TBoxLog.md']);

  // a template copied without a case open: cleaned, the placeholder left and said so
  await page.locator('#know-tree .link', { hasText: 'CloseCase.md' }).click();
  await expect(page.locator('#asset-preview h2')).toHaveText('Workflow/Templates/CloseCase.md');
  await page.locator('#know-copy').click();
  await expect(page.locator('#message')).toHaveText('CloseCase.md: kopiert als Rich Text, <<customer>> steht noch drin (kein Fall offen)');
  expect(await clipText(page)).toBe('Hello <<customer>>,\n\nthe case is closed.');

  // with a case open, its contact takes the place of the placeholder
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Startseite' }).click();
  await page.locator('#recent-cases .link').first().click();
  await expect(page.locator('#where')).toHaveText('1268054');
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Wissen …' }).click();
  await page.locator('#know-tree .link', { hasText: 'CloseCase.md' }).click();
  await expect(page.locator('#asset-preview')).toContainText('wird zum Kontakt von Fall 1268054');
  await page.locator('#know-copy-format').selectOption('raw');
  await page.locator('#know-copy').click();
  await expect(page.locator('#message')).toHaveText('CloseCase.md: kopiert wie er ist, mit dem Kontakt von Fall 1268054');
  expect(await clipText(page)).toBe('Hello Ann Example,\n\nthe case is closed.');

  // the full text of an area: a hit opens the file, marked where it stands
  await page.locator('#know-text').fill('needle');
  await page.locator('#know-run').click();
  await expect(page.locator('#know-status')).toHaveText('2 von 2 Dateien durchsucht: 1 Treffer in 1 Dateien');
  await expect(page.locator('#know-hits .link')).toHaveText(['Workflow/Templates/Wordings/Logs/TBoxLog.md:2']);
  await page.locator('#know-hits .link').click();
  await expect(page.locator('#asset-preview h2')).toHaveText('Workflow/Templates/Wordings/Logs/TBoxLog.md');
  await expect
    .poll(() => page.evaluate(() => [...(CSS.highlights.get('casedesk-search-hit') ?? [])].map((r) => (r as Range).toString())))
    .toEqual(['needle']);

  // Notes/: the full text and the names find the team's file, never the credentials
  await page.locator('#know-tab-Notes').click();
  await expect(page.locator('#know-hits .link')).toHaveText(['Notes/Team/list.md:1']);
  await page.locator('#know-text').fill('secret');
  await page.locator('#know-run').click();
  await expect(page.locator('#know-list')).toHaveText('Kein Treffer.');
  await page.locator('#know-text').fill('');
  await page.locator('#know-name').fill('cred');
  await page.locator('#know-run').click();
  await expect(page.locator('#know-list')).toHaveText('Keine Datei und kein Ordner passt.');
  await page.locator('#know-all').click();
  await expect(page.locator('#know-tree li')).toHaveText(['Team/', 'list.md']);

  // a PDF opens in a tab of its own or as a copy
  await page.locator('#know-tab-MyDomains').click();
  await page.locator('#know-tree .link', { hasText: 'guide.pdf' }).click();
  await expect(page.locator('#as-tab')).toBeVisible();
  await expect(page.locator('#know-copy')).toHaveCount(0);

  // nothing below Notes/Credentials was ever opened, the file of that name neither
  const opened: string[] = await page.evaluate(() => (window as unknown as { __opened: () => string[] }).__opened());
  expect(opened).toContain('Notes/');
  expect(opened.filter((p) => /^Notes\/credentials/i.test(p))).toEqual([]);
  await expect(page.locator('body')).not.toContainText('secret');

  // kept: nothing that was looked for, no contact
  const writes = await clean(page, watch);
  for (const w of writes) for (const s of ['needle', 'cred', 'Ann Example']) expect(w.json).not.toContain(s);
});

test('the knowledge: a folder that cannot be read leaves its area unread, the other areas are shown', async ({ page }) => {
  const tree = {
    [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'x' }),
    [`${SAP}/Open/1268054/Summary.md`]: 'summary',
    'Workflow/Templates/CloseCase.md': 'Hello',
    'MyDomains/Tosca/guide.md': 'guide',
  };
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree, unreadable: ['Tosca'] });
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(1);
  await page.locator('#knowledge-open').click();
  await expect(page.locator('#knowledge').getByRole('tab')).toHaveText(['Workflow (1)', 'Terminologie (0)', 'MyDomains (0)', 'Notes (0)']);
  await expect(page.locator('#know-tree li')).toHaveText(['Templates/', 'CloseCase.md']);
  await page.locator('#know-tab-MyDomains').click();
  await expect(page.locator('#knowledge')).toContainText('MyDomains/ nicht gelesen: NotReadableError: Tosca cannot be read');
});

test('without showDirectoryPicker the start page stays as it was: no cases part', async ({ page }) => {
  await spyOnIndexedDb(page);
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
  });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page.locator('#pick')).toBeVisible();
  await expect(page.locator('.cases')).toHaveCount(0);
  await page.locator('#menubutton-settings').click();
  await expect(page.getByRole('menuitem', { name: 'Arbeits-Repo wählen …' })).toHaveCount(0);
  await clean(page, watch);
});

test('the work repo forgotten while its cases are read: no list of them turns up afterwards', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: WORK, times: WORK_TIMES, delayMs: 400 });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#cases-progress')).toBeVisible();
  await page.locator('#menubutton-settings').click();
  await page.getByRole('menuitem', { name: 'Arbeits-Repo vergessen' }).click();
  await expect(page.locator('#pick-work')).toBeVisible();
  // the reading ends: nothing of it is kept
  await expect(page.locator('body')).not.toHaveAttribute('data-busy', 'true', { timeout: 15_000 });
  await expect(page.locator('#recent-cases')).toHaveCount(0);
  await page.locator('#menubutton-file').click();
  await expect(page.getByRole('menuitem', { name: 'SAP Cases …' })).toHaveCount(0);
  await clean(page, watch);
});

const DIVIDER = '-'.repeat(40);
/** An invented case with a stream filed anonymized and its mapping. */
const STREAM_CASE = {
  '.case.json': JSON.stringify({ case: '100001' }),
  'assets/browserstack-device.log': fx['browserstack-device.log'],
  'Research/01_ActivityStream.md': [
    '# 100001 - `[Person 2] cannot log in` - 01_ActivityStream',
    '',
    DIVIDER,
    '',
    '[Person 1]',
    'Comment',
    '2026-11-25 09:15:00',
    '',
    'Hello [Person 2],',
    'the host [Host] answers again.',
    '',
    DIVIDER,
    '',
    'Customer added a memo',
    'at: 2026-11-24 21:27:42 GMT',
    'from: [Person 2]',
    '',
    'First message of the invented customer.',
  ].join('\n'),
  'Research/01_ActivityStream.mapping.md': [
    'Zuordnung der Platzhalter · Klartext: nie kopieren, senden oder weitergeben',
    'Personen (2)',
    '  [Person 1]  Erika Musterfrau · Erika',
    '  [Person 2]  Max Beispiel',
    'Ersetzte Werte (1)',
    '  [Host]  srv01.beispiel.example',
  ].join('\n'),
};

async function openStream(page: Page) {
  // the case is read (the menu is built when it opens, with what is known then)
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Activity Stream …' }).click();
  await expect(page.locator('#tiles')).toBeVisible();
}

test('the Activity Stream as tiles; the switch puts the plain text of the mapping in and takes it out again', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '100001-folder', tree: STREAM_CASE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await openStream(page);

  const tiles = page.locator('#tiles .tile');
  await expect(tiles).toHaveCount(2);
  // the newest first, as the ticket lists them
  await expect(tiles.nth(0).locator('header')).toContainText('[Person 1]');
  await expect(tiles.nth(0).locator('header')).toContainText('Comment');
  await expect(tiles.nth(0).locator('header')).toContainText('2026-11-25 09:15:00');
  await expect(tiles.nth(1).locator('header')).toContainText('Customer added a memo');
  await expect(tiles.nth(0)).toContainText('Hello [Person 2],');
  await expect(tiles.nth(0)).not.toContainText('Max Beispiel');
  // the title of an anonymized stream is anonymized too
  const title = page.locator('.stream > p.hint').first();
  await expect(title).toContainText('[Person 2] cannot log in');

  // the switch starts off; on: the plain text, marked, the placeholder in the tooltip
  const plain = page.locator('#stream-plain');
  await expect(plain).not.toBeChecked();
  await plain.check();
  await expect(plain).toBeFocused();
  await expect(tiles.nth(0)).toContainText('Hello Max Beispiel,');
  await expect(tiles.nth(0).locator('header')).toContainText('Erika Musterfrau');
  await expect(title.locator('mark.plain', { hasText: 'Max Beispiel' })).toHaveAttribute('title', '[Person 2]');
  await expect(tiles.nth(0).locator('mark.plain', { hasText: 'srv01.beispiel.example' })).toHaveAttribute('title', '[Host]');
  await expect(page.locator('.plain-warning')).toContainText('nicht kopieren');
  // off again: anonymous
  await plain.uncheck();
  await expect(tiles.nth(0)).toContainText('Hello [Person 2],');
  await expect(title).toContainText('[Person 2] cannot log in');
  await expect(page.locator('.plain-warning')).toHaveCount(0);

  // the oldest first
  await page.locator('#stream-oldest').check();
  await expect(tiles.nth(0).locator('header')).toContainText('Customer added a memo');

  // opened again: the switch is off again
  await plain.check();
  await openStream(page);
  await expect(page.locator('#stream-plain')).not.toBeChecked();
  await expect(tiles.nth(0)).toContainText('[Person 2]');

  // nothing of the stream or the mapping in the browser's storage
  const writes = await clean(page, watch);
  for (const w of writes) for (const s of ['Max Beispiel', 'Erika', 'srv01', 'invented customer', 'Hello']) expect(w.json).not.toContain(s);
});

test('the AI summary above a CS stream stands as a block of its own, marked, its actions a list', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, {
    name: '600003-folder',
    tree: {
      '.case.json': JSON.stringify({ case: '600003' }),
      'Research/01_ActivityStream.md': [
        '# 600003 - `Login fails` - 01_ActivityStream',
        '',
        'Case summarized by AI',
        '',
        'Issue:',
        'Login fails for the invented customer.',
        '',
        'Key Actions Taken:',
        'The customer opened the case.',
        'Support asked for the log.',
        'Service Level Agreement:',
        'SLA: Invented, State: In progress, Breached on: 2026-12-09 16:45:38',
        '',
        'Show more',
        '',
        'Share',
        'Generated by AI. Check for accuracy.',
        '',
        'Activity',
        '1',
        '1 total activities.',
        '',
        '[Person 1]',
        'Comment',
        '2026-12-10 12:20:37',
        'Hi',
        '',
        'Show less',
      ].join('\n'),
    },
  });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await openStream(page);

  const summary = page.locator('.ai-summary');
  await expect(summary.getByRole('heading', { level: 2 })).toHaveText('AI Zusammenfassung des Tickets');
  await expect(summary.getByRole('heading', { level: 3 })).toHaveText(['Issue', 'Key Actions Taken', 'Service Level Agreement']);
  await expect(summary.locator('p').first()).toHaveText('Login fails for the invented customer.');
  await expect(summary.getByRole('listitem')).toHaveText(['The customer opened the case.', 'Support asked for the log.']);
  await expect(summary.locator('.ai-note')).toHaveText('Generated by AI. Check for accuracy.');
  await expect(summary).not.toContainText('Show more');
  await expect(summary).not.toContainText('Share');
  // the entries below it, the summary in none of them
  const tiles = page.locator('#tiles .tile');
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toContainText('Hi');
  // the oldest first leaves it on top
  await page.locator('#stream-oldest').check();
  await expect(page.locator('.stream > .ai-summary + .tiles')).toHaveCount(1);
  // nothing of the summary in the browser's storage
  const writes = await clean(page, watch);
  for (const w of writes) for (const s of ['invented customer', 'Support asked']) expect(w.json).not.toContain(s);
});

test('a stream without a mapping (an older case) shows its tiles and no switch; a case without a stream has the menu item off', async ({ page }) => {
  await spyOnIndexedDb(page);
  const tree: Record<string, string> = { ...STREAM_CASE };
  delete tree['Research/01_ActivityStream.mapping.md'];
  await fakeCase(page, { name: '100001-folder', tree });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  // the case's overview links to the stream as it does to the assets
  await page.locator('#to-stream').click();
  await expect(page.locator('#tiles .tile')).toHaveCount(2);
  await expect(page.locator('#stream-plain')).toHaveCount(0);
  await clean(page, watch);
});

test('a slow machine: the picker hands the folder over late, the stream opens all the same', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '100001-folder', tree: STREAM_CASE });
  // as on a busy runner: the folder comes 800 ms after the click, so a menu opened at once knows no case yet
  await page.addInitScript(() => {
    const pick = window.showDirectoryPicker;
    window.showDirectoryPicker = async (...args: Parameters<typeof pick>) => {
      const handle = await pick.apply(window, args);
      await new Promise((r) => setTimeout(r, 800));
      return handle;
    };
  });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await openStream(page);
  await expect(page.locator('#tiles .tile')).toHaveCount(2);
  await clean(page, watch);
});

test('a case folder without Research/ has the Activity Stream item switched off', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '4711-folder', tree: { 'assets/a.log': 'one line' } });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await expect(page.locator('#to-stream')).toHaveCount(0);
  await page.locator('#menubutton-case').click();
  await expect(page.getByRole('menuitem', { name: 'Activity Stream …' })).toBeDisabled();
  await clean(page, watch);
});

test('a mapping that cannot be read leaves the stream readable, without the switch', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '100001-folder', tree: STREAM_CASE, unreadable: ['01_ActivityStream.mapping.md'] });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await openStream(page);
  await expect(page.locator('#tiles .tile')).toHaveCount(2);
  await expect(page.locator('#stream-plain')).toHaveCount(0);
  await expect(page.locator('#message')).toContainText('ist nicht lesbar');
  await clean(page, watch);
});

test('a case whose Research/ cannot be read still opens, with its logs', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '100001-folder', tree: STREAM_CASE, unreadable: ['Research'] });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await expect(page.locator('#logs')).toContainText('browserstack-device.log');
  await expect(page.locator('#to-stream')).toHaveCount(0);
  const writes = await clean(page, watch);
  expect(writes.length).toBeGreaterThan(0);
});

/** An invented case with Office files, a Markdown note naming a picture of the case, and an old binary document. */
const OFFICE_CASE = {
  '.case.json': JSON.stringify({ case: '200001' }),
  'assets/Bericht.docx': asTree(docx(PNG)),
  'assets/Tabelle.xlsx': asTree(xlsx()),
  'assets/Folien.pptx': asTree(pptx()),
  'assets/notes.md': '# Invented notes\n\nSee **this** and [the docs](https://example.invalid/docs).\n\n![a shot](img/shot.png)\n',
  'assets/img/shot.png': asTree(PNG),
  'assets/old.doc': 'not an Office package',
};

async function preview(page: Page, name: string) {
  await page.locator('#tree').getByRole('button', { name, exact: true }).click();
}

test('Word, Excel, PowerPoint and Markdown in the preview, drawn from text; an old .doc stays a copy', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '200001-folder', tree: OFFICE_CASE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();

  // Word: heading, bold, a link, the javascript: one as text, a list, a table, the picture decoded
  await preview(page, 'Bericht.docx');
  const doc = page.locator('#doc-body');
  await expect(doc.locator('h3')).toHaveText('Invented title');
  await expect(doc.locator('strong')).toHaveText('Bold');
  await expect(doc.locator('a', { hasText: 'Grüße' })).toHaveAttribute('href', 'https://example.invalid/x');
  await expect(doc.locator('a', { hasText: 'harmless' })).toHaveCount(0);
  await expect(doc).toContainText('Bold Grüße harmless');
  await expect(doc.locator('ul li')).toHaveText('first point');
  await expect(doc.locator('table td')).toHaveText(['cell one', 'cell two']);
  const pic = doc.locator('img.doc-image');
  await expect(pic).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => pic.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);
  await expect(page.locator('#as-copy')).toBeVisible();

  // Excel: a tab per sheet, column letters, values as Excel shows them
  await preview(page, 'Tabelle.xlsx');
  await expect(page.locator('#asset-preview [role=tab]')).toHaveText(['Invented', 'Second']);
  await expect(page.locator('table.sheet thead th')).toHaveText(['', 'A', 'B']);
  await expect(page.locator('table.sheet tbody tr').nth(1)).toHaveText(/2\s*2026-11-30\s*1\.5/);
  await page.locator('#asset-preview [role=tab]', { hasText: 'Second' }).click();
  await expect(page.locator('table.sheet tbody')).toContainText('on the second sheet');
  await expect(page.locator('table.sheet thead th')).toHaveText(['', 'C']);

  // PowerPoint: one section per slide
  await preview(page, 'Folien.pptx');
  await expect(page.locator('#doc-body .doc-section h3')).toHaveText('Folie 1: Invented slide');
  await expect(page.locator('#doc-body .doc-section li')).toHaveText('Point');

  // Markdown: drawn, its picture from the case, the source on the switch
  await preview(page, 'notes.md');
  await expect(page.locator('#doc-body h3')).toHaveText('Invented notes');
  await expect(page.locator('#doc-body a')).toHaveAttribute('href', 'https://example.invalid/docs');
  const shot = page.locator('#doc-body img.doc-image');
  await expect.poll(() => shot.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);
  await page.locator('#md-rendered').uncheck();
  await expect(page.locator('#doc-body pre')).toContainText('![a shot](img/shot.png)');
  await page.locator('#md-rendered').check();
  await expect(page.locator('#doc-body h3')).toHaveText('Invented notes');

  // in a window: switched back and forth it keeps one copy of its picture, and frees it when it closes
  await page.evaluate(() => {
    const live = new Set<string>();
    (window as unknown as { liveUrls: Set<string> }).liveUrls = live;
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (o: Blob | MediaSource) => {
      const u = create(o);
      live.add(u);
      return u;
    };
    URL.revokeObjectURL = (u: string) => {
      live.delete(u);
      revoke(u);
    };
  });
  const liveUrls = () => page.evaluate(() => (window as unknown as { liveUrls: Set<string> }).liveUrls.size);
  await page.locator('#as-window').click();
  const win = page.locator('#dialog #file-window');
  const winShot = win.locator('img.doc-image');
  await expect.poll(() => winShot.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);
  for (let i = 0; i < 3; i++) {
    await win.locator('#win-md-rendered').uncheck();
    await win.locator('#win-md-rendered').check();
    await expect.poll(() => winShot.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);
  }
  // the preview under the window follows the switch: one picture of each, however often they were drawn
  await expect.poll(liveUrls, 'one picture of the preview and one of the window').toBe(2);
  await page.keyboard.press('Escape');
  await expect.poll(liveUrls, 'the window gone, its picture freed; the preview keeps its own').toBe(1);
  await expect(page.locator('#doc-body img.doc-image')).toBeVisible();

  // an old binary document: no reader, a copy
  await preview(page, 'old.doc');
  await expect(page.locator('#asset-preview')).toContainText('Kopie speichern');
  await expect(page.locator('#doc-body')).toHaveCount(0);

  // nothing of a document in the browser's storage
  const writes = await clean(page, watch);
  for (const w of writes) for (const s of ['Invented title', 'cell one', 'Invented slide', 'Invented notes', 'Datum']) expect(w.json).not.toContain(s);
});

test('Back and Forward go through the views, a dialog closes on Back, a reload stays in its view; the address names no case', async ({ page }) => {
  await spyOnIndexedDb(page);
  const tree = { ...TREE, 'Research/01_ActivityStream.md': STREAM_CASE['Research/01_ActivityStream.md'] };
  await fakeCase(page, { name: '4711-folder', tree });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  const at = async (hash: string, title: string) => {
    await expect(page).toHaveURL(new RegExp(`${hash.replace(/[?&]/g, '\$&')}$`));
    await expect(page).toHaveTitle(title);
    // the address and the title go into the browser's history on disk: nothing of the case
    for (const s of ['4711', 'browserstack', 'trace', 'Research', 'assets/']) {
      expect(new URL(page.url()).hash).not.toContain(s);
      expect(await page.title()).not.toContain(s);
    }
  };
  await at('#view=start', 'casedesk');

  // forward through the views: case, a log, the assets, the drawings, a file of them, the stream
  await page.locator('#pick').click();
  await at('#view=case', 'casedesk · Fall');
  await expect(page.locator('#where')).toHaveText('4711-TEST');
  await openLog(page, 'browserstack-device.log');
  await at('#view=logs', 'casedesk · Logs');
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await at('#view=assets', 'casedesk · Assets');
  await page.locator('#tab-diagrams').click();
  await at('#view=assets&section=diagrams', 'casedesk · Diagramme');
  await page.locator('#tree').getByRole('button', { name: 'trace.txt', exact: true }).click();
  await expect(page.locator('#as-log')).toBeVisible();
  await openStream(page);
  await at('#view=stream', 'casedesk · Activity Stream');

  // a dialog makes no entry, and Back closes it: the stream stays
  await page.locator('#menubutton-settings').click();
  await page.getByRole('menuitem', { name: 'Startzeile für Chrome …' }).click();
  await expect(page.locator('#dialog')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#dialog')).toBeHidden();
  await expect(page.locator('#tiles')).toBeVisible();
  await at('#view=stream', 'casedesk · Activity Stream');

  // Back, one view after the other
  await page.goBack();
  await at('#view=assets&section=diagrams', 'casedesk · Diagramme');
  await expect(page.locator('#tree [aria-current="true"]')).toHaveText('trace.txt');
  await expect(page.locator('#as-log')).toBeVisible();
  await page.goBack();
  await at('#view=assets&section=diagrams', 'casedesk · Diagramme');
  await expect(page.locator('#tree [aria-current="true"]')).toHaveText('01_architecture.svg');
  await page.goBack();
  await at('#view=assets', 'casedesk · Assets');
  await expect(page.locator('#tab-assets')).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await at('#view=logs', 'casedesk · Logs');
  await expect(page.locator('.loghead')).toBeVisible();
  await expect(page.locator('#where')).toHaveText('4711-TEST · browserstack-device.log');
  await page.goBack();
  await at('#view=case', 'casedesk · Fall');
  await expect(page.locator('#logs')).toBeVisible();
  await page.goBack();
  await at('#view=start', 'casedesk');
  await expect(page.locator('.start')).toBeVisible();

  // and Forward again
  await page.goForward();
  await at('#view=case', 'casedesk · Fall');
  await page.goForward();
  await at('#view=logs', 'casedesk · Logs');
  await expect(page.locator('#where')).toHaveText('4711-TEST · browserstack-device.log');

  // a reload stays in the view of its entry (the browser still allows the folder)
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page.locator('.loghead')).toBeVisible();
  await expect(page.locator('#where')).toHaveText('4711-TEST · browserstack-device.log');
  await at('#view=logs', 'casedesk · Logs');
  // and Back after the reload still knows the case
  await page.goBack();
  await at('#view=case', 'casedesk · Fall');
  await expect(page.locator('#logs')).toBeVisible();

  await clean(page, watch);
});

test('a reload whose folder needs the permission again: the start page asks with one click, then the view is back', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '4711-folder', tree: TREE, askReadAfterReload: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await openLog(page, 'agent/tbox-agent.log');
  await expect(page).toHaveURL(/#view=logs$/);

  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page.locator('.pending')).toContainText('4711-folder');
  // the entry keeps its view until the click: nothing was drawn over it
  await expect(page).toHaveURL(/#view=logs$/);
  await page.locator('#grant-pending').click();
  await expect(page.locator('.loghead')).toBeVisible();
  await expect(page.locator('#where')).toHaveText('4711-TEST · tbox-agent.log');
  await expect(page.locator('.pending')).toHaveCount(0);
  await clean(page, watch);
});

test('two Backs in a row: a slow view on the way is not drawn over the one Back ended at', async ({ page }) => {
  await spyOnIndexedDb(page);
  // reading a file takes a while: drawing the log again is slower than drawing the case
  await fakeCase(page, { name: '4711-folder', tree: TREE, delayMs: 700 });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await expect(page.locator('#where')).toHaveText('4711-TEST');
  await openLog(page, 'browserstack-device.log');
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await expect(page).toHaveURL(/#view=assets$/);

  // Back to the log (slow), and at once Back to the case
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/#view=logs$/);
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/#view=case$/);
  await expect(page.locator('#logs')).toBeVisible();
  // once the log would have been read, the case is still what is shown, and the entry is still the case's
  await page.waitForTimeout(2000);
  await expect(page.locator('#logs')).toBeVisible();
  await expect(page.locator('.loghead')).toHaveCount(0);
  expect(await page.evaluate(() => history.state?.view)).toBe('case');
  await expect(page).toHaveURL(/#view=case$/);
  await clean(page, watch);
});

test.describe('the numbers of the monthly goal', () => {
  test.use({ timezoneId: 'Europe/Vienna' });
  /** An invented work repo with the sidecars' `created`, and an invented worklog of casedesk.nvim beside it. */
  const GOAL_WORK = {
    [`${SAP}/Open/2000001/.case.json`]: JSON.stringify({ created: '2026-12-01T10:00:00+01:00', title: 'Erfundener Fall eins' }),
    [`${SAP}/Closed/2000002/.case.json`]: JSON.stringify({ created: '2026-12-02', title: 'Erfundener Fall zwei' }),
    [`${SAP}/Open/2000003/.case.json`]: JSON.stringify({ created: '2026-12-02T15:00:00+01:00' }),
    'Cases/CS/Solved/42/.case.json': JSON.stringify({ created: '2026-11-20T10:00:00+01:00' }),
    '2026-11_host.jsonl': '{"v":1,"kind":"away","t":"2026-11-02T09:00:00+01:00","to":"2026-11-02T09:10:00+01:00"}\n',
    '2026-12_host.jsonl': [
      '{"v":1,"kind":"span","t":"2026-12-03T09:00:00+01:00","to":"2026-12-03T11:30:00+01:00","case":"SAP/2000001"}',
      '{"v":1,"kind":"state","t":"2026-12-04T12:00:00+01:00","case":"SAP/2000002","from_state":"Open","to_state":"Closed"}',
      '',
    ].join('\n'),
  };

  test('a tile on the start page, and a view of days, months and the band over ranges; Back goes through the ranges', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-10T10:00:00+01:00'));
    await spyOnIndexedDb(page);
    await fakeCase(page, { name: 'WKDBook-Tricentis', tree: GOAL_WORK });
    const watch = await watchPage(page, 'casedesk.html');
    await page.goto(pageUrl('casedesk.html'));
    await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
    await page.locator('#pick-work').click();

    // the tile: three taken on by the 10th, 25 to 30 a month is 8.3 to 10 by then (7 of 21 working days in Austria)
    const tile = page.locator('#goal-tile');
    await expect(tile).toContainText('angenommen: 3 von 25–30, unter dem Band nach Plan (-5 zur Untergrenze)');
    await expect(tile).toContainText('Noch 14 Arbeitstage');
    await expect(tile).toContainText('Worklog-Ordner');

    // the worklog: its folder chosen once (here the same in-memory folder holds it)
    await page.locator('#menubutton-settings').click();
    await page.getByRole('menuitem', { name: 'Worklog-Ordner wählen …' }).click();
    await expect(page.locator('#message')).toHaveText('Worklog-Ordner WKDBook-Tricentis gewählt');
    await expect(tile).not.toContainText('Worklog-Ordner');

    // the view: this month
    await page.locator('#to-numbers').click();
    await expect(page).toHaveURL(/#view=numbers$/);
    await expect(page).toHaveTitle('casedesk · Zahlen');
    await expect(page.locator('#nr-range')).toHaveText('1.12.2026 – 31.12.2026');
    await expect(page.locator('#nr-summary')).toHaveText('angenommen 3 · geschlossen 1 · bearbeitet 2 · Arbeitszeit 2:30');
    // the worklog knows every day of December: no note on unknown days
    await expect(page.locator('.numbers')).not.toContainText('Das Worklog beginnt');
    await expect(page.locator('#nr-chart-cases g.col')).toHaveCount(31);
    await expect(page.locator('#nr-chart-cases svg')).toHaveAttribute('role', 'img');
    const dec = page.locator('#nr-months tbody tr').first();
    await expect(dec.locator('th')).toHaveText('2026-12');
    await expect(dec.locator('td')).toHaveText(['3', '1', '2', '2:30', '3 von 25–30, unter dem Band nach Plan (-5 zur Untergrenze)']);

    // a day: its cases, each opens the case
    await page.locator('#nr-chart-cases g.col[data-date="2026-12-02"] .hit').click();
    await expect(page.locator('#nr-day h3')).toHaveText('2.12.2026: angenommen 2');
    await expect(page.locator('#nr-day li')).toHaveText(['SAP/2000002 · Closed', 'SAP/2000003 · Open']);
    // the table of the days says the same without the chart
    await page.locator('.nr-days summary').click();
    await expect(page.locator('#nr-days tbody tr').nth(2).locator('td')).toHaveText(['0', '2:30', '']);

    // another way of counting; then a band of 2 to 3, which three taken on by the 10th lie beyond
    await page.locator('input[name="nr-metric"][value="worked"]').check();
    await expect(page.locator('#nr-chart-cases figcaption')).toHaveText('Fälle je Tag (bearbeitet)');
    await page.locator('input[name="nr-metric"][value="assigned"]').check();
    await page.locator('#nr-low').fill('2');
    // Tab leaves the field: the change draws the view anew, and the field moved to keeps the focus
    await page.locator('#nr-low').press('Tab');
    await expect(page.locator('#nr-months tbody tr').first().locator('td').last()).toContainText('von 2–30');
    await expect(page.locator('#nr-high')).toBeFocused();
    await page.locator('#nr-high').fill('3');
    await page.locator('#nr-high').dispatchEvent('change');
    await expect(page.locator('#nr-months tbody tr').first().locator('td').last()).toHaveText('3 von 2–3, über dem Band nach Plan (+2 zur Untergrenze)');

    // the month before, then a year; Back goes through the ranges
    await page.locator('#nr-prev').click();
    await expect(page.locator('#nr-range')).toHaveText('1.11.2026 – 30.11.2026');
    await expect(page.locator('#nr-summary')).toContainText('angenommen 1 ·');
    await page.locator('#nr-kind').selectOption('year');
    await expect(page.locator('#nr-range')).toHaveText('1.1.2026 – 31.12.2026');
    await expect(page.locator('#nr-chart-cases g.col, #nr-chart-cases g.unknown')).toHaveCount(365);
    // the worklog begins on 2 November: the days before are unknown, never zero
    await expect(page.locator('.numbers')).toContainText('Das Worklog beginnt am 2.11.2026');
    await expect(page.locator('#nr-summary')).toHaveText('angenommen 4 · geschlossen – · bearbeitet – · Arbeitszeit 2:30');
    await page.goBack();
    await expect(page.locator('#nr-range')).toHaveText('1.11.2026 – 30.11.2026');
    await page.goBack();
    await expect(page.locator('#nr-range')).toHaveText('1.12.2026 – 31.12.2026');

    // a free range keeps its days when it moves
    await page.locator('#nr-kind').selectOption('free');
    await page.locator('#nr-since').fill('2026-12-01');
    await page.locator('#nr-since').dispatchEvent('change');
    await page.locator('#nr-until').fill('2026-12-10');
    await page.locator('#nr-until').dispatchEvent('change');
    await expect(page.locator('#nr-range')).toHaveText('1.12.2026 – 10.12.2026');
    await page.locator('#nr-prev').click();
    await expect(page.locator('#nr-range')).toHaveText('21.11.2026 – 30.11.2026');

    // kept: the handles and the settings of the view; no line of the worklog, no case number in the browser's storage
    const writes = await clean(page, watch);
    for (const w of writes) for (const s of ['"kind":"span"', 'SAP/2000001', 'Erfundener']) expect(w.json).not.toContain(s);
    const stored = await page.evaluate(() => localStorage.getItem('casedesk-web.view') ?? '');
    expect(stored).toContain('"goalLow":2');
    expect(stored).not.toContain('2000001');
  });
});

test('packed logs: a rotated one, a .gz and the logs in a zip are listed and open; a .gz that lies about its size is refused', async ({ page }) => {
  const gz = gzipSync(Buffer.from(fx['tbox-agent.log']));
  // the same stream with an end that declares 10 bytes: stopped while unpacked
  const liar = Buffer.from(gz);
  liar.writeUInt32LE(10, liar.length - 4);
  // 120 kB that do not pack, declaring 100 MiB: within the core's bounds, over the 64 MiB a log may have
  const huge = gzipSync(randomBytes(120 * 1024));
  huge.writeUInt32LE(100 * 1024 * 1024, huge.length - 4);
  const zip = zipOf([
    ['logs/inner-device.log', fx['browserstack-device.log'], true],
    ['readme.md', '# not a log', true],
    ['logs/inner.redacted.log', 'a redacted copy', false],
  ]);
  await spyOnIndexedDb(page);
  await fakeCase(page, {
    name: '4712-folder',
    tree: {
      '.case.json': JSON.stringify({ case: '4712-TEST' }),
      'assets/old/device.log.1': fx['browserstack-device.log'],
      'assets/agent.log.gz': asTree(new Uint8Array(gz)),
      'assets/liar.log.gz': asTree(new Uint8Array(liar)),
      'assets/huge.log.gz': asTree(new Uint8Array(huge)),
      'assets/notes.md.gz': asTree(new Uint8Array(gzipSync(Buffer.from('# no log')))),
      'assets/bundle.zip': asTree(zip),
    },
  });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();

  // the list: as :Case log view offers them; no redacted copy, no packed Markdown
  const names = page.locator('#logs tbody td button');
  await expect(names).toHaveText(['agent.log.gz', 'bundle.zip::logs/inner-device.log', 'huge.log.gz', 'liar.log.gz', 'old/device.log.1']);
  await expect(page.locator('#logs tbody tr').first().locator('td.size')).toContainText('(gepackt)');

  // a .gz opens as the log inside it
  await openLog(page, 'agent.log.gz');
  await expect(page.locator('#where')).toHaveText('4712-TEST · agent.log.gz');
  await expect(page.locator('.loghead')).toContainText('Tosca TBox log');
  // a log in a zip
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Logs …' }).click();
  await openLog(page, 'bundle.zip::logs/inner-device.log');
  await expect(page.locator('#where')).toHaveText('4712-TEST · inner-device.log');
  // a rotated one
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Logs …' }).click();
  await openLog(page, 'old/device.log.1');

  // the liar: refused while unpacked, the page says why
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Logs …' }).click();
  await page.locator('#logs').getByRole('button', { name: 'liar.log.gz', exact: true }).click();
  await expect(page.locator('#message')).toContainText('liar.log.gz: nicht entpackt');
  await expect(page.locator('.loghead')).toHaveCount(0);
  // a packed log larger than a log may be is refused by the size it declares, before anything is unpacked
  await page.locator('#logs').getByRole('button', { name: 'huge.log.gz', exact: true }).click();
  await expect(page.locator('#message')).toContainText('huge.log.gz: entpackt größer als 64');
  await clean(page, watch);
});

test('the whole case in a tab of its own: replies, notes and research beside the assets, no trash; each opens in the preview', async ({ page }) => {
  await spyOnIndexedDb(page);
  const tree = {
    ...TREE,
    'Replies/01_Reply.md': '# Antwort an den Kunden\n\nEin erfundener Entwurf.',
    'Notes.md': 'notes of an invented case',
    '_Papierkorb/assets/old.txt': 'removed before',
  };
  await fakeCase(page, { name: '4711-folder', tree });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await expect(page.locator('#where')).toHaveText('4711-TEST');
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();

  await page.locator('#tab-all').click();
  await expect(page).toHaveURL(/#view=assets&section=all$/);
  await expect(page).toHaveTitle('casedesk · Ganzer Fall');
  const tree_ = page.locator('#tree');
  for (const folder of ['Replies/', 'Research/', 'assets/', 'Diagrams/']) await expect(tree_).toContainText(folder);
  await expect(tree_.locator('li.file[data-path="Notes.md"]')).toHaveCount(1);
  // the trash has a tab of its own, not a folder in this one
  await expect(tree_).not.toContainText('_Papierkorb');
  await expect(tree_).not.toContainText('old.txt');

  // a reply opens in the preview as Markdown, a log of the assets in the log viewer
  await tree_.getByRole('button', { name: '01_Reply.md', exact: true }).click();
  await expect(page.locator('#doc-body h3')).toHaveText('Antwort an den Kunden');
  await tree_.getByRole('button', { name: 'browserstack-device.log', exact: true }).click();
  await page.locator('#as-log').click();
  await expect(page.locator('#where')).toHaveText('4711-TEST · browserstack-device.log');

  // Back: the reply again, in the whole case
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(/#view=assets&section=all$/);
  await expect(page.locator('#tab-all')).toHaveAttribute('aria-selected', 'true');
  await clean(page, watch);
});

test('the SLA line of the overview: a Low case is ohne Uhr without clocks, a case set to Sev 0 says so', async ({ page }) => {
  for (const [name, meta, want] of [
    ['123457', { priority: '4 - Low' }, /^SLA: ohne Uhr$/],
    ['123458', { priority: '2 - High', escalation: { severity: 'sev0', since: '2026-11-25T08:00:00Z' } }, /^SLA \(Sev 0\): Ball .*Erstreaktion/],
  ] as const) {
    await fakeCase(page, { name, tree: { '.case.json': JSON.stringify({ case: name, created: '2026-11-25T08:00:00Z', ...meta }) } });
    await page.goto(pageUrl('casedesk.html'));
    await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
    await page.locator('#pick').click();
    await expect(page.locator('#overview-sla')).toHaveText(want);
  }
});

test('the SLA line of the overview counts a SAP case by the SAP levels and a CS case by those of the normal support', async ({ page }) => {
  // two invented cases with the same sidecar, taken on two business hours ago: only the area tells them apart
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00+01:00'));
  const meta = JSON.stringify({ created: '2026-12-10T10:00:00+01:00', priority: '2 - High', title: 'Ein erfundener Fall' });
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: { [`${SAP}/Open/2000011/.case.json`]: meta, 'Cases/CS/Open/2000012/.case.json': meta } });
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  const line = page.locator('#overview-sla');
  const lines: Record<string, string> = {};
  for (const [area, short] of [['SAP', '2000011'], ['CS', '2000012']] as const) {
    await page.locator(`#cases-${area}`).click();
    await page.locator('.caselist').getByRole('button', { name: short, exact: true }).click();
    await expect(line).toContainText('Erstreaktion');
    lines[area] = (await line.textContent()) ?? '';
    await page.goBack();
    await page.goBack();
  }
  // High, the update due: twelve business hours after the start for SAP, thirty-two in the normal support (a weekend between)
  expect(lines.SAP).toContain('Rückmeldung ● 1T 1h');
  expect(lines.CS).toContain('Rückmeldung ● 5T 1h');
});

test('the overview on top of a case: the card, the clocks, the versions, State.md and Task.md in brief, the sessions', async ({ page }) => {
  await spyOnIndexedDb(page);
  const snow = 'https://support-hub.tricentis.com/now/x_ttng2_sapresolve_case/0123456789abcdef0123456789abcdef';
  const resolve = 'https://resolve.sap.com/site#resolve-Display/Incident/002075129400001234_123456_2026';
  const tree = {
    '.case.json': JSON.stringify({ case: '123456', year: 2026, title: 'Login\nfails', company: 'Example AG', priority: '2 - High', name: 'Ann Example', links: [snow, resolve, 'https://www.w3.org/2001/XMLSchema'], tags: ['config'] }),
    'State.md': '# State\n\n## Problem in einem Satz\n\nLogin fails after the update.\n\n## Stand der Bearbeitung\n\nAsked for the agent log.\n\n## Angefordert\n\n| Was | Angefordert | Geliefert |\n| --- | --- | --- |\n| Agent log | 2026-12-01 | |\n',
    'Task.md': '# Task\n\n## Ziel\n\nLogin works again.\n',
    'assets/ToscaSupportInfo.txt': [
      'TCSupportInfo Version 1.2.3',
      'Tosca Testsuite Version: 25.1.7',
      'Tbox Home Directory: C:\\Tricentis\\TBox',
      '',
      'C:\\Tricentis\\TBox',
      '    Tricentis.AutomationBase.dll',
      '    Version: 34.8.0.280 (280)',
      '    Example_Custom_Controls.dll',
    ].join('\r\n'),
  };
  // two sittings: 09:00 to 09:40, and the support info four hours later
  const t0 = Date.UTC(2026, 10, 25, 8, 0, 0);
  const times = { '.case.json': t0, 'State.md': t0 + 20 * 60_000, 'Task.md': t0 + 40 * 60_000, 'assets/ToscaSupportInfo.txt': t0 + 4 * 3_600_000 };
  await fakeCase(page, { name: '123456', tree, times });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();

  const card = page.locator('#overview');
  await expect(card).toHaveAttribute('aria-busy', 'false');
  await expect(card.locator('dd[data-key="title"]')).toHaveText('Login fails');
  await expect(card.locator('dd[data-key="company"]')).toHaveText('Example AG');
  await expect(card.locator('dd[data-key="name"]')).toHaveText('Ann Example');
  await expect(card.locator('dd[data-key="priority"]')).toHaveText('2 - High');
  await expect(card.locator('dd[data-key="links"]')).toHaveText('2');
  await expect(card.locator('dd[data-key="cause"]')).toHaveText('config');
  await expect(card.locator('#overview-sla')).toContainText('SLA:');
  await expect(card.locator('#overview-versions')).toContainText('Testsuite 25.1.7 · TBox 34.8.0.280 (280)');
  await expect(card.locator('#overview-versions')).toContainText('Example_Custom_Controls.dll');
  // State.md and Task.md in brief, what is still owed
  await expect(card.locator('[data-file="State.md"]')).toContainText('Login fails after the update.');
  await expect(card.locator('[data-file="State.md"]')).toContainText('Agent log (angefordert 2026-12-01)');
  await expect(card.locator('[data-file="Task.md"]')).toContainText('Login works again.');
  // the sittings as a bar
  await expect(card.locator('#overview-sessions li')).toHaveCount(2);
  await expect(card.locator('#overview-sessions h3')).toHaveText('Arbeitssitzungen (2, mindestens 40m)');
  // the case's links open in a tab of their own, without a way back to this page
  for (const [id, url] of [
    ['#overview-snow', snow],
    ['#overview-resolve', resolve],
  ]) {
    await expect(card.locator(id)).toHaveAttribute('href', url);
    await expect(card.locator(id)).toHaveAttribute('target', '_blank');
    await expect(card.locator(id)).toHaveAttribute('rel', 'noopener noreferrer');
  }
  // a heading of the brief opens the file in the file view
  await card.getByRole('button', { name: 'Stand der Bearbeitung', exact: true }).click();
  await expect(page.locator('#tab-all')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#asset-preview')).toContainText('Asked for the agent log.');
  await clean(page, watch);
});

test('the overview of a case without State.md, Task.md, support info or links: only the card, the logs below as before', async ({ page }) => {
  const watch = await start(page);
  await page.locator('#pick').click();
  const card = page.locator('#overview');
  await expect(card).toHaveAttribute('aria-busy', 'false');
  await expect(card.locator('dd[data-key="title"]')).toHaveText('An invented case');
  await expect(card.locator('[data-file]')).toHaveCount(0);
  await expect(card.locator('#overview-versions')).toHaveCount(0);
  await expect(card.locator('footer')).toHaveCount(0);
  await expect(page.locator('#logs tbody tr')).toHaveCount(5);
  await clean(page, watch);
});

/** Invented cases for the references of one case: Links.md with groups and purposes, a link repeated elsewhere, a case without it. */
function caseRefsWork() {
  const doc = 'https://docs.tricentis.com/tosca-2026.1/en-us/content/settings.htm';
  return {
    [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Invented one' }),
    [`${SAP}/Open/1268054/Links.md`]: ['# Links', '', '## Tickets', '', '- [Ticket](https://example-org.atlassian.net/browse/ABC-1) — the ticket of the customer', '', '## Docs & references', '', `- [Settings](${doc}) — what the setting does`, ''].join('\n'),
    [`${SAP}/Open/1268054/Summary.md`]: `Read ${doc} and https://support-hub.tricentis.com/kb?id=kb_article_view&sysparm_article=KB0000042\n`,
    [`${SAP}/Open/1268054/Replies/01_Reply.md`]: 'see [the page](https://learn.microsoft.com/page)\n',
    [`${SAP}/Open/1268054/assets/agent.log`]: 'GET https://example.test/from-assets\n',
    [`${SAP}/Closed/1100000/.case.json`]: JSON.stringify({ title: 'Invented two' }),
    [`${SAP}/Closed/1100000/Summary.md`]: 'only https://learn.microsoft.com/two\n',
  };
}

test('the references of the open case name the docs links on another Tosca version than the customer\'s', async ({ page }) => {
  const work = {
    [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Invented one', tosca_version: '25.1.7' }),
    [`${SAP}/Open/1268054/Replies/01_Reply.md`]: 'Read https://docs.tricentis.com/tosca-2026.1/en-us/content/a.htm and https://docs.tricentis.com/tosca-2025.1/en-us/content/b.htm\n',
  };
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: work });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(1);
  await page.locator('#cases-SAP').click();
  await page.locator('.caselist').getByRole('button', { name: '1268054', exact: true }).click();
  await expect(page.locator('#overview')).toHaveAttribute('aria-busy', 'false');
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Referenzen …' }).click();
  const notice = page.locator('#refs-doclinks');
  await expect(notice.locator('p')).toHaveText('1 Doku-Link auf andere Tosca-Version (Kunde: 2025.1, Quelle: .case.json)');
  await expect(notice.locator('li')).toHaveCount(1);
  await expect(notice.locator('li a')).toHaveAttribute('href', 'https://docs.tricentis.com/tosca-2026.1/en-us/content/a.htm');
  await expect(notice.locator('li')).toContainText('Replies/01_Reply.md');
  await clean(page, watch);
});

test('the references of the open case: Links.md first with its groups and purposes, the rest by kind; a place opens its file', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: caseRefsWork() });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(2);
  await page.locator('#cases-SAP').click();
  await page.locator('.caselist').getByRole('button', { name: '1268054', exact: true }).click();
  await expect(page.locator('#overview')).toHaveAttribute('aria-busy', 'false');

  // Fall → Referenzen …: this case alone; the entries of Links.md under their headings with the purpose, the rest by kind
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Referenzen …' }).click();
  await expect(page.locator('#refs-view').getByRole('heading', { level: 1 })).toHaveText('Referenzen dieses Falls');
  expect(new URL(page.url()).hash).toBe('#view=caserefs');
  await expect(page.locator('#refs-count')).toHaveText('4 von 4 Zielen');
  await expect(page.locator('#refs-rows .refs-head')).toHaveText(['Tickets', 'Docs & references', 'KB', 'Microsoft']);
  await expect(page.locator('#refs-kase')).toHaveCount(0);
  await expect(page.locator('#refs-nolinks')).toBeHidden();
  await expect(page.locator('#refs-view')).not.toContainText('from-assets');
  // no Tosca version known for this case: no notice
  await expect(page.locator('#refs-doclinks')).toHaveCount(0);
  const rows = page.locator('#refs-rows > li:not(.refs-head)');
  await expect(rows.nth(1).locator('summary')).toContainText('Settings');
  await expect(rows.nth(1).locator('summary')).toContainText('what the setting does');
  // a link of Links.md that is written in Summary.md too stays one row, with both places
  await rows.nth(1).locator('summary').click({ position: { x: 600, y: 5 } });
  const places = rows.nth(1).locator('.ref-places li');
  await expect(places).toHaveCount(2);
  await expect(places.first()).toContainText('Links.md:');
  await expect(places.last()).toContainText('Summary.md:1');
  // the filters work as over all cases
  await page.locator('#refs-kind').selectOption('kb');
  await expect(page.locator('#refs-count')).toHaveText('1 von 4 Zielen');
  await page.locator('#refs-kind').selectOption('');
  await page.locator('#refs-text').fill('learn.microsoft');
  await expect(page.locator('#refs-count')).toHaveText('1 von 4 Zielen');
  await page.locator('#refs-text').fill('');

  // a place opens its file in this case; Back brings the view again
  await rows.nth(1).locator('summary').click({ position: { x: 600, y: 5 } });
  await places.last().getByRole('button').click();
  await expect(page.locator('#asset-preview h2')).toHaveText('Summary.md');
  await page.goBack();
  await expect(page).toHaveURL(/#view=caserefs$/);
  await expect(page.locator('#refs-rows .refs-head')).toHaveCount(4);

  // the tab beside Assets leads here too
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Assets …' }).click();
  await expect(page.locator('#tab-refs')).toBeVisible();
  await page.locator('#tab-refs').click();
  await expect(page.locator('#refs-view').getByRole('heading', { level: 1 })).toHaveText('Referenzen dieses Falls');

  const writes = await clean(page, watch);
  for (const w of writes) for (const s of ['atlassian', 'microsoft', 'Invented', 'settings']) expect(w.json).not.toContain(s);
});

test('the references of an open case without Links.md: the view says so and names the command', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: caseRefsWork() });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(2);
  await page.locator('#cases-SAP').click();
  await page.locator('.caselist').getByRole('button', { name: '1100000', exact: true }).click();
  await expect(page.locator('#overview')).toHaveAttribute('aria-busy', 'false');
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Referenzen …' }).click();
  await expect(page.locator('#refs-nolinks')).toContainText(':Case links add');
  await expect(page.locator('#refs-nolinks')).toContainText('die Seite schreibt sie nicht');
  await expect(page.locator('#refs-rows .refs-head')).toHaveText(['Microsoft']);
  const writes = await clean(page, watch);
  for (const w of writes) for (const s of ['microsoft', 'Invented']) expect(w.json).not.toContain(s);
});

test('catalog proposals from the cases: a fingerprint of two cases that the catalog does not name, into the catalog with its cases', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: fingerprintWork(), catalog: { name: 'log-patterns.conf', text: CATALOG }, writable: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#menubutton-catalog').click();
  await expect(page.getByRole('menuitem', { name: 'Vorschläge aus den Fällen …' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Katalog-Datei wählen …' }).click();
  await page.locator('#pick-work').click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(10);

  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Vorschläge aus den Fällen …' }).click();
  // two cases carry it; SharedError is in too many cases to say anything, the log of a case does not count
  const found = page.locator('#fp-results li[data-fingerprint]');
  await expect(found).toHaveCount(1);
  await expect(found).toContainText('RdpConnectionException · 2 Fälle');
  await found.getByRole('button', { name: 'Als bekannt markieren …' }).click();
  await expect(page.locator('#known-text')).toHaveValue('RdpConnectionException');
  await expect(page.locator('#known-links')).toHaveValue('case:SAP/1100000, case:SAP/1268061');
  await page.locator('#known-title').fill('RDP connection lost');
  await page.locator('#known-save').click();
  await expect(page.getByText('Eintrag [rdp-connection-lost] in log-patterns.conf geschrieben')).toBeVisible();
  const text = await page.evaluate(async () => {
    const [h] = await (window as unknown as { showOpenFilePicker(): Promise<FileSystemFileHandle[]> }).showOpenFilePicker();
    return (await h.getFile()).text();
  });
  expect(text.startsWith(CATALOG)).toBe(true);
  expect(text.slice(CATALOG.length)).toContain('literal  = "RdpConnectionException"');
  expect(watch.errors).toEqual([]);
  expect(await violations(page)).toEqual([]);
});
