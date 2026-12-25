// casedesk.html putting a link into the Links.md of an invented case in memory (Fall → Link hinzufügen …): the file
// casedesk.nvim's `:Case links add` would write, shown first, and never over a file that changed meanwhile.

import { expect, test, type Page } from '@playwright/test';
import { caseRead, fakeCase, pageUrl, violations, watchPage } from './page';

const LINKS = '# 7 - Links\n\n## Docs & references\n\n- [Old](https://example.invalid/old) — the old one\n';

async function open(page: Page, tree: Record<string, string>) {
  await fakeCase(page, { name: '7', tree, writable: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Link hinzufügen …' }).click();
  await expect(page.locator('#link-form')).toBeVisible();
  return watch;
}

const files = (page: Page) => page.evaluate(() => (window as unknown as { __caseFiles(): Record<string, string> }).__caseFiles());

async function fill(page: Page, url: string) {
  await page.locator('#link-url').fill(url);
  await page.locator('#link-purpose').fill('why it is there');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
}

test('the link is shown in its place, then written; a link that is listed is refused', async ({ page }) => {
  const watch = await open(page, { '.case.json': JSON.stringify({ case: '7' }), 'Links.md': LINKS });
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#link-url-error')).toHaveText('Link eingeben');
  await fill(page, 'https://example.invalid/old');
  await expect(page.locator('#link-plan')).toContainText('already listed');
  await expect(page.locator('#link-write')).toBeDisabled();
  await page.locator('#link-back').click();
  await page.locator('#link-url').fill('https://example.invalid/new');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#link-plan pre')).toContainText('https://example.invalid/new');
  expect((await files(page))['Links.md']).toBe(LINKS);
  await page.locator('#link-write').click();
  await expect(page.locator('#status')).toContainText('eingetragen');
  const text = (await files(page))['Links.md']!;
  expect(text).toContain('[Old](https://example.invalid/old)');
  expect(text).toContain('(https://example.invalid/new) — why it is there');
  expect(watch.requests).toEqual([]);
  expect(watch.errors).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('a case without Links.md gets the scaffold of casedesk.nvim with the link', async ({ page }) => {
  await open(page, { '.case.json': JSON.stringify({ case: '7', title: 'Invented', links: ['https://resolve.sap.com/site#resolve-Display?Incident=All&/Incident/1_7_2026'] }), 'Summary.md': '# 7\n' });
  await fill(page, 'https://example.invalid/new');
  await expect(page.locator('#link-plan')).toContainText('Neu angelegt wird');
  await page.locator('#link-write').click();
  await expect(page.locator('#status')).toContainText('eingetragen');
  const text = (await files(page))['Links.md']!;
  expect(text).toContain('# 7 - `Invented` - Links');
  expect(text).toContain('https://resolve.sap.com/site#resolve-Display?Incident=All&/Incident/1_7_2026');
  expect(text).toContain('https://example.invalid/new');
});

test('a Links.md that changed since it was read is not overwritten', async ({ page }) => {
  await open(page, { '.case.json': JSON.stringify({ case: '7' }), 'Links.md': LINKS });
  await fill(page, 'https://example.invalid/new');
  await expect(page.locator('#link-write')).toBeEnabled();
  // someone else saves the file while the preview is open
  await page.evaluate(async () => {
    const dir = await (window as unknown as { showDirectoryPicker(): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker();
    const w = await (await dir.getFileHandle('Links.md')).createWritable();
    await w.write('changed elsewhere\n');
    await w.close();
  });
  await page.locator('#link-write').click();
  await expect(page.locator('#status')).toContainText('hat sich geändert');
  expect((await files(page))['Links.md']).toBe('changed elsewhere\n');
});

test('a Links.md that is not UTF-8 is refused: writing it back would lose its letters', async ({ page }) => {
  // "Gr(u-umlaut)n" in Windows-1252
  const ansi = `base64:${Buffer.from([0x23, 0x20, 0x47, 0x72, 0xfc, 0x6e, 0x0a]).toString('base64')}`;
  await open(page, { '.case.json': JSON.stringify({ case: '7' }), 'Links.md': ansi });
  await fill(page, 'https://example.invalid/new');
  await expect(page.locator('#status')).toContainText('kein UTF-8');
  await expect(page.locator('#link-write')).toHaveCount(0);
});
