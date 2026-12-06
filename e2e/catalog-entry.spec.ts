// casedesk.html, Katalog -> Als bekannt markieren …: the message under the cursor as a new entry of the catalog file.
// The block comes from the core (door `catalog_entry`), the page writes the whole file at once and only while it is the
// file the log was opened with; a block the core refuses is said at the field; a write that fails leaves the file as
// it was. The log is an invented fixture of casedesk.nvim's tests, the catalog the one of the browser tests.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
// @ts-expect-error a plain JavaScript module of this repository
import { fixtures, root } from '../build/bundle.mjs';
import { fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';

const fx: Record<string, string> = fixtures();
const LOG = 'browserstack-device.log';
const CATALOG = readFileSync(join(root, 'e2e', 'fixtures', 'log-patterns.conf'), 'utf8');

async function openLog(page: Page) {
  await spyOnIndexedDb(page);
  await fakeCase(page, {
    name: '4711',
    tree: { '.case.json': JSON.stringify({ case: '4711' }), [`assets/${LOG}`]: fx[LOG] },
    catalog: { name: 'log-patterns.conf', text: CATALOG },
    writable: true,
  });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Katalog-Datei wählen …' }).click();
  await page.locator('#pick').click();
  await page.locator('#logs').getByRole('button', { name: LOG, exact: true }).click();
  await expect(page.locator('.loghead')).toBeVisible();
  return watch;
}

const catalogText = (page: Page) =>
  page.evaluate(async () => {
    const [h] = await (window as unknown as { showOpenFilePicker(): Promise<FileSystemFileHandle[]> }).showOpenFilePicker();
    return (await h.getFile()).text();
  });

async function markKnown(page: Page, fields: { title: string; kind?: 'literal' | 'pattern'; text?: string }) {
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Als bekannt markieren …' }).click();
  await page.locator('#known-title').fill(fields.title);
  if (fields.kind) await page.locator('#known-kind').selectOption(fields.kind);
  if (fields.text !== undefined) await page.locator('#known-text').fill(fields.text);
  await page.locator('#known-save').click();
}

async function clean(page: Page, watch: Awaited<ReturnType<typeof watchPage>>) {
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db).toBe(OWN_DB);
    expect(w.json).not.toContain('Unknown mobile command');
  }
}

test('a new entry: appended to the catalog as it was, read again, the row known', async ({ page }) => {
  const watch = await openLog(page);
  await markKnown(page, { title: 'Mobile command not known', text: 'Unknown mobile command' });
  await expect(page.getByText('Eintrag [mobile-command-not-known] in log-patterns.conf geschrieben')).toBeVisible();
  await expect(page.locator('dialog')).not.toBeVisible();
  const text = await catalogText(page);
  expect(text.startsWith(CATALOG), 'the file as it was, the block after it').toBe(true);
  expect(text.slice(CATALOG.length)).toMatch(/\[mobile-command-not-known\]\nliteral {2}= "Unknown mobile command"\ntitle {4}= "Mobile command not known"\n/);
  // the log is read again with the new entry: its row is known now
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Nächste bekannte Meldung' }).click();
  await expect(page.locator('#rows .row.cursor')).toContainText('Unknown mobile command');
  await clean(page, watch);
});

test('the catalog changed since the log was opened: nothing written, said, read again', async ({ page }) => {
  const watch = await openLog(page);
  await page.evaluate(async () => {
    const [h] = await (window as unknown as { showOpenFilePicker(): Promise<FileSystemFileHandle[]> }).showOpenFilePicker();
    const w = await h.createWritable();
    await w.write('# changed elsewhere\n');
    await w.close();
  });
  await markKnown(page, { title: 'Mobile command not known', text: 'Unknown mobile command' });
  await expect(page.getByText(/hat sich geändert, seit das Log geöffnet wurde/)).toBeVisible();
  expect(await catalogText(page)).toBe('# changed elsewhere\n');
  await clean(page, watch);
});

test('a pattern the core refuses is said at the field; a write that fails leaves the catalog as it was', async ({ page }) => {
  const watch = await openLog(page);
  await markKnown(page, { title: 'Broken', kind: 'pattern', text: '(a' });
  await expect(page.locator('dialog')).toBeVisible();
  await expect(page.locator('dialog')).toContainText(/pattern|Muster|capture|unfinished|malformed/i);
  expect(await catalogText(page)).toBe(CATALOG);
  await page.locator('#known-kind').selectOption('literal');
  await page.locator('#known-text').fill('Unknown mobile command');
  await page.evaluate(() => {
    (window as unknown as { __writeGate?: () => Promise<void> }).__writeGate = async () => {
      throw Object.assign(new Error('disk full'), { name: 'QuotaExceededError' });
    };
  });
  await page.locator('#known-save').click();
  await expect(page.getByText(/disk full/)).toBeVisible();
  expect(await catalogText(page)).toBe(CATALOG);
  expect(watch.requests).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

// Katalog -> Eintrag ändern …, or Ändern … at an entry of the side bar: the entry's block replaced (door
// `catalog_change`), the rest of the file as it was.

const IDLE_START = CATALOG.indexOf('[example-idle]');
const IDLE_END = CATALOG.indexOf('[example-webdriver]');

async function changeIdle(page: Page, fields: { title?: string; kind?: 'literal' | 'pattern'; text?: string; severity?: string }) {
  await page.getByRole('button', { name: 'Eintrag example-idle ändern' }).click();
  await expect(page.locator('dialog')).toContainText('Eintrag ändern');
  if (fields.title !== undefined) await page.locator('#known-title').fill(fields.title);
  if (fields.kind) await page.locator('#known-kind').selectOption(fields.kind);
  if (fields.text !== undefined) await page.locator('#known-text').fill(fields.text);
  if (fields.severity) await page.locator('#known-severity').selectOption(fields.severity);
  await page.locator('#known-save').click();
}

test('an entry changed from the side bar: its block replaced, the file around it as it was, read again', async ({ page }) => {
  const watch = await openLog(page);
  await page.getByRole('button', { name: 'Eintrag example-idle ändern' }).click();
  // the dialog shows the entry as it is
  await expect(page.locator('#known-title')).toHaveValue('Invented idle timeout');
  await expect(page.locator('#known-kind')).toHaveValue('literal');
  await expect(page.locator('#known-text')).toHaveValue('EXAMPLE_IDLE_TIMEOUT');
  await expect(page.locator('#known-explain')).toHaveValue(/^An invented explanation: the session sat idle for too long\.\nNothing to look up/);
  await expect(page.locator('#known-severity')).toHaveValue('warn');
  await expect(page.locator('#known-links')).toHaveValue('KB0000001, https://example.invalid/kb/0000001, case:4711');
  await page.locator('#known-title').fill('Invented idle timeout, changed');
  await page.locator('#known-severity').selectOption('error');
  await page.locator('#known-save').click();
  await expect(page.getByText('Eintrag [example-idle] in log-patterns.conf geändert')).toBeVisible();
  await expect(page.locator('dialog')).not.toBeVisible();

  const text = await catalogText(page);
  expect(text.slice(0, IDLE_START), 'what stands before the block').toBe(CATALOG.slice(0, IDLE_START));
  expect(text.endsWith(CATALOG.slice(IDLE_END)), 'what stands after the block, the broken block included').toBe(true);
  const block = text.slice(IDLE_START, text.length - (CATALOG.length - IDLE_END));
  expect(block).toMatch(/^title {4}= "Invented idle timeout, changed"$/m);
  expect(block).toMatch(/^severity = "error"$/m);
  // what the dialog does not show stays: the day it was added, the task, the ticket
  expect(block).toMatch(/^added {4}= "2026-11-17"$/m);
  expect(block).toMatch(/^task {5}= "casedesk\.nvim\/example-idle-fix"$/m);
  expect(block).toMatch(/^ticket {3}= "https:\/\/example\.invalid\/ticket\/EX-0001"$/m);
  // read again: the side bar names the entry with its new title
  await expect(page.locator('#sidebar [data-known="example-idle"] .known-title')).toContainText('Invented idle timeout, changed');
  await clean(page, watch);
});

test('Eintrag ändern … at the cursor: the entry of the known message under it', async ({ page }) => {
  const watch = await openLog(page);
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Nächste bekannte Meldung' }).click();
  const cursor = (await page.locator('#rows .row.cursor .known').textContent()) ?? '';
  const title = /known: (.+?)( \+\d+)?$/.exec(cursor.trim())?.[1];
  expect(title, cursor).toBeTruthy();
  await page.locator('#menubutton-catalog').click();
  await page.getByRole('menuitem', { name: 'Eintrag ändern …' }).click();
  await expect(page.locator('dialog')).toContainText('Eintrag ändern');
  await expect(page.locator('#known-title')).toHaveValue(title!);
  // closed without a change: nothing to ask, nothing written
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog')).not.toBeVisible();
  expect(await catalogText(page)).toBe(CATALOG);
  await clean(page, watch);
});

test('changing an entry: the catalog changed meanwhile, or a pattern the core refuses: nothing written', async ({ page }) => {
  const watch = await openLog(page);
  await changeIdle(page, { kind: 'pattern', text: '(a' });
  await expect(page.locator('dialog')).toBeVisible();
  await expect(page.locator('dialog')).toContainText(/pattern|Muster|capture|unfinished|malformed/i);
  expect(await catalogText(page)).toBe(CATALOG);
  await page.locator('#known-kind').selectOption('literal');
  await page.locator('#known-text').fill('EXAMPLE_IDLE_TIMEOUT');
  // another program wrote the catalog after the log was opened
  await page.evaluate(async () => {
    const [h] = await (window as unknown as { showOpenFilePicker(): Promise<FileSystemFileHandle[]> }).showOpenFilePicker();
    const w = await h.createWritable();
    await w.write('# changed elsewhere\n');
    await w.close();
  });
  await page.locator('#known-save').click();
  await expect(page.getByText(/hat sich geändert, seit das Log geöffnet wurde/)).toBeVisible();
  expect(await catalogText(page)).toBe('# changed elsewhere\n');
  await clean(page, watch);
});
