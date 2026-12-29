// casedesk.html editing a Markdown file of an invented case in memory (`fakeCase` with `writable`): the whole file in
// a field, the view of what was typed on a switch, saved on a click and never over a file that changed on the disk
// meanwhile. The byte order mark and the ends of the lines go back as they came. Every name and text is invented.

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fakeCase, pageUrl, violations, watchPage } from './page';
// @ts-expect-error a plain JavaScript module of this repository
import { asTree } from '../test/office-fixtures.mjs';

const BOM = String.fromCharCode(0xfeff);
const CASE = {
  '.case.json': JSON.stringify({ case: '300002', title: 'Invented' }),
  'Summary.md': '# Invented\n\nthe old line\n',
  // a file as Windows tools leave it: a byte order mark and CRLF
  'Notes.md': `${BOM}# Notes\r\n\r\nfirst\r\n`,
  // line ends of two kinds, and a file that is no UTF-8: the page writes neither
  'Mixed.md': 'one\r\ntwo\nthree\n',
  'Latin.md': asTree(new Uint8Array([0x23, 0x20, 0xe4, 0x0a])),
  'assets/readme.txt': 'a text file',
};

async function open(page: Page, extra: Record<string, unknown> = {}) {
  await fakeCase(page, { name: '300002-folder', tree: { ...CASE, ...extra }, writable: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await expect(page.locator('#where')).not.toBeEmpty();
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.locator('#tab-all').click();
  return watch;
}

const preview = (page: Page, name: string) => page.locator('#tree').getByRole('button', { name, exact: true }).click();
const caseFiles = (page: Page) => page.evaluate(() => (window as unknown as { __caseFiles(): Record<string, string> }).__caseFiles());

/** Someone else (Neovim) saves `path` while the editor is open. */
const overwrite = (page: Page, path: string, text: string) =>
  page.evaluate(
    async ([p, t]) => {
      const dir = await (window as unknown as { showDirectoryPicker(): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker();
      const w = await (await dir.getFileHandle(p)).createWritable();
      await w.write(t);
      await w.close();
    },
    [path, text],
  );

async function clean(page: Page, watch: Awaited<ReturnType<typeof watchPage>>) {
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
}

test('a Markdown file is edited in a field, seen drawn on the switch, and saved on the click; the preview shows the new text', async ({ page }) => {
  const watch = await open(page);
  await preview(page, 'Summary.md');
  await expect(page.locator('#doc-body')).toContainText('the old line');
  await page.locator('#as-edit').click();
  await expect(page.locator('#dialog')).toContainText('Bearbeiten: Summary.md');
  await expect(page.locator('#edit-text')).toHaveValue('# Invented\n\nthe old line\n');
  await expect(page.locator('#edit-text')).toHaveAccessibleName('Text der Datei');
  await expect(page.locator('#edit-reload')).toBeHidden();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const { violations: found } = await new AxeBuilder({ page }).include('#dialog').analyze();
    expect(found.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`), `axe on the editor, ${scheme}`).toEqual([]);
  }

  await page.locator('#edit-text').fill('# Invented\n\nthe new line\n\n- [link](https://example.invalid/x)\n');
  // the view of what was typed takes the place of the field, and back; a link in it leads nowhere
  await page.locator('#edit-rendered').check();
  await expect(page.locator('#edit-preview')).toContainText('the new line');
  await expect(page.locator('#edit-preview').getByRole('heading', { name: 'Invented' })).toBeVisible();
  await expect(page.locator('#edit-text')).toHaveCount(0);
  await page.locator('#edit-preview a').first().click();
  await expect(page.locator('#edit-preview')).toBeVisible();
  await page.locator('#edit-rendered').uncheck();
  await expect(page.locator('#edit-text')).toHaveValue('# Invented\n\nthe new line\n\n- [link](https://example.invalid/x)\n');
  expect((await caseFiles(page))['Summary.md']).toBe('# Invented\n\nthe old line\n');

  await page.locator('#edit-save').click();
  await expect(page.locator('#message')).toContainText('Summary.md gespeichert');
  await expect(page.locator('#dialog')).not.toBeVisible();
  expect((await caseFiles(page))['Summary.md']).toBe('# Invented\n\nthe new line\n\n- [link](https://example.invalid/x)\n');
  // the case is read again: the file view shows what was saved
  await expect(page.locator('#doc-body')).toContainText('the new line');
  await clean(page, watch);
});

test('a file that changed on the disk while it was edited is not written over; what was typed stays, the disk can be loaded', async ({ page }) => {
  const watch = await open(page);
  await preview(page, 'Summary.md');
  await page.locator('#as-edit').click();
  await page.locator('#edit-text').fill('typed in the page\n');
  await overwrite(page, 'Summary.md', '# Invented\n\nsaved in Neovim\n');
  await page.locator('#edit-save').click();
  await expect(page.locator('#edit-problem')).toContainText('hat sich auf der Platte geändert');
  await expect(page.locator('#edit-problem')).toContainText('nichts gespeichert');
  expect((await caseFiles(page))['Summary.md']).toBe('# Invented\n\nsaved in Neovim\n');
  await expect(page.locator('#edit-text')).toHaveValue('typed in the page\n');
  // a second click changes nothing either
  await page.locator('#edit-save').click();
  expect((await caseFiles(page))['Summary.md']).toBe('# Invented\n\nsaved in Neovim\n');

  await page.locator('#edit-reload').click();
  await expect(page.locator('#edit-text')).toHaveValue('# Invented\n\nsaved in Neovim\n');
  await expect(page.locator('#edit-problem')).toBeEmpty();
  await expect(page.locator('#edit-reload')).toBeHidden();
  // from the stand of the disk the save goes through
  await page.locator('#edit-text').fill('# Invented\n\nsaved in Neovim\n\nand in the page\n');
  await page.locator('#edit-save').click();
  await expect(page.locator('#message')).toContainText('Summary.md gespeichert');
  expect((await caseFiles(page))['Summary.md']).toBe('# Invented\n\nsaved in Neovim\n\nand in the page\n');
  await clean(page, watch);
});

test('the byte order mark and CRLF of a file go back as they came; nothing changed writes nothing; closing with text typed asks', async ({ page }) => {
  const watch = await open(page);
  await preview(page, 'Notes.md');
  await page.locator('#as-edit').click();
  // the field holds the text only
  await expect(page.locator('#edit-text')).toHaveValue('# Notes\n\nfirst\n');
  await expect(page.locator('#edit-form')).toContainText('Zeilenenden CRLF bleiben. BOM bleibt.');
  await page.locator('#edit-save').click();
  await expect(page.locator('#message')).toContainText('Notes.md: nichts geändert');
  expect((await caseFiles(page))['Notes.md']).toBe(`${BOM}# Notes\r\n\r\nfirst\r\n`);

  await page.locator('#as-edit').click();
  await page.locator('#edit-text').fill('# Notes\n\nfirst\nsecond\n');
  // Abbrechen with text typed asks before it lets go
  page.once('dialog', (d) => d.dismiss());
  await page.locator('#edit-cancel').click();
  await expect(page.locator('#edit-text')).toHaveValue('# Notes\n\nfirst\nsecond\n');
  await page.locator('#edit-save').click();
  await expect(page.locator('#message')).toContainText('Notes.md gespeichert');
  // the bytes of the file: the mark first, then the text with CRLF (the list of the test reads a written file without its mark)
  const bytes = await page.evaluate(() => (window as unknown as { __caseBytes(p: string): number[] }).__caseBytes('Notes.md'));
  expect(bytes.slice(0, 3)).toEqual([0xef, 0xbb, 0xbf]);
  expect(new TextDecoder().decode(new Uint8Array(bytes.slice(3)))).toBe('# Notes\r\n\r\nfirst\r\nsecond\r\n');
  await clean(page, watch);
});

test('a file the page could not write back as it is, is not opened for editing; a text file and the trash have no editor', async ({ page }) => {
  const watch = await open(page);
  await preview(page, 'Mixed.md');
  await page.locator('#as-edit').click();
  await expect(page.locator('#message')).toContainText('Mixed.md: Zeilenenden verschiedener Art');
  await expect(page.locator('#edit-form')).toHaveCount(0);
  expect((await caseFiles(page))['Mixed.md']).toBe('one\r\ntwo\nthree\n');

  await preview(page, 'Latin.md');
  await page.locator('#as-edit').click();
  await expect(page.locator('#message')).toContainText('Latin.md: kein UTF-8');
  await expect(page.locator('#edit-form')).toHaveCount(0);

  await preview(page, 'readme.txt');
  await expect(page.locator('#as-remove')).toBeVisible();
  await expect(page.locator('#as-edit')).toHaveCount(0);
  await clean(page, watch);
});
