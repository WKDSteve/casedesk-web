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
