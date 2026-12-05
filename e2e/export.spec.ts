// casedesk.html files the reading copy into the case as `:Case log export` does: Datei -> Export nach Research/ writes
// the next `Research/NN_LogView.md` (text, name and H1 from the core, door `export`), what is unfolded with its rows.
// Nothing is written over: when `Research/` changes while the export is made, nothing is written and the case is read
// again; a write that fails leaves no half file. The log is an invented fixture of casedesk.nvim's tests.

import { expect, test, type Page } from '@playwright/test';
// @ts-expect-error a plain JavaScript module of this repository
import { fixtures } from '../build/bundle.mjs';
import { fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';

const fx: Record<string, string> = fixtures();
const LOG = 'browserstack-device.log';
const TREE = {
  '.case.json': JSON.stringify({ case: '4711', title: 'An invented case' }),
  [`assets/${LOG}`]: fx[LOG],
  'Research/03_Notes.md': '# notes',
};

const caseFiles = (page: Page) => page.evaluate(() => (window as unknown as { __caseFiles(): Record<string, string> }).__caseFiles());
const logViews = async (page: Page) => Object.keys(await caseFiles(page)).filter((p) => /^Research\/\d+_LogView\.md$/.test(p)).sort();

async function openLog(page: Page) {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '4711', tree: TREE, writable: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await page.locator('#logs').getByRole('button', { name: LOG, exact: true }).click();
  await expect(page.locator('.loghead')).toBeVisible();
  return watch;
}

async function exportNow(page: Page) {
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Export nach Research/' }).click();
}

async function clean(page: Page, watch: Awaited<ReturnType<typeof watchPage>>) {
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db).toBe(OWN_DB);
    expect(w.json).not.toContain('SESSION_SETUP_TIME');
  }
}

test('the reading copy as the next Research/NN_LogView.md, an unfolded entry with its rows, a second one beside it', async ({ page }) => {
  const watch = await openLog(page);
  // the first entry that unfolds, unfolded by Enter
  const row = page.locator('#rows .row[aria-expanded]').first();
  await row.click();
  await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'true');

  await exportNow(page);
  await expect.poll(() => logViews(page)).toEqual(['Research/04_LogView.md']);
  const text = (await caseFiles(page))['Research/04_LogView.md'];
  const lines = text.split('\n');
  expect(lines[0]).toBe('# 4711 - `An invented case` - 04_LogView');
  expect(lines[2]).toBe(`Lesekopie von \`${LOG}\``);
  expect(text).toContain('## Einträge');
  expect(text, 'the unfolded entry has its rows as a block').toMatch(/^ {2}`{3,}text$/m);
  await expect(page.getByText('Lesekopie als Research/04_LogView.md gespeichert')).toBeVisible();

  // again: the next number, the first file unchanged
  await exportNow(page);
  await expect.poll(() => logViews(page)).toEqual(['Research/04_LogView.md', 'Research/05_LogView.md']);
  expect((await caseFiles(page))['Research/04_LogView.md']).toBe(text);
  expect((await caseFiles(page))['Research/03_Notes.md']).toBe('# notes');
  await clean(page, watch);
});

test('Research/ changed while the export was made: nothing written, said, the next try writes', async ({ page }) => {
  const watch = await openLog(page);
  // another writer: right after the page has listed Research/ the first time, a file lands there
  await page.evaluate(async () => {
    const root = await (window as unknown as { showDirectoryPicker(): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker();
    const proto = Object.getPrototypeOf(root) as { values(this: FileSystemDirectoryHandle): AsyncIterable<FileSystemHandle> };
    const values = proto.values;
    let done = false;
    proto.values = async function* (this: FileSystemDirectoryHandle) {
      for await (const h of values.call(this)) yield h;
      if (this.name === 'Research' && !done) {
        done = true;
        const fh = await this.getFileHandle('04_Other.md', { create: true });
        const w = await fh.createWritable();
        await w.write('other');
        await w.close();
      }
    };
  });
  await exportNow(page);
  await expect(page.getByText('Research/ hat sich geändert')).toBeVisible();
  expect(await logViews(page)).toEqual([]);
  expect((await caseFiles(page))['Research/04_Other.md']).toBe('other');
  // read again: the next export takes the number after the new file
  await exportNow(page);
  await expect.poll(() => logViews(page)).toEqual(['Research/05_LogView.md']);
  await clean(page, watch);
});

test('a write that fails leaves no half file', async ({ page }) => {
  const watch = await openLog(page);
  await page.evaluate(() => {
    (window as unknown as { __writeGate?: () => Promise<void> }).__writeGate = async () => {
      throw Object.assign(new Error('disk full'), { name: 'QuotaExceededError' });
    };
  });
  await exportNow(page);
  await expect(page.getByText(/disk full/)).toBeVisible();
  expect(await logViews(page)).toEqual([]);
  expect(Object.keys(await caseFiles(page)).filter((p) => p.startsWith('Research/')).sort()).toEqual(['Research/03_Notes.md']);
  // the error is said by the page, not thrown past it
  expect(watch.errors.filter((e) => !/disk full/.test(e))).toEqual([]);
  expect(watch.requests).toEqual([]);
  expect(await violations(page)).toEqual([]);
});
