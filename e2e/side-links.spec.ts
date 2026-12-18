// casedesk.html and the side bar: it folds to a strip with its button and stays so across files and a reload (the
// setting `sidebar`); while a file is on show it lists the file's links, a link of the document doing there what it
// does in the document. Every name and text is invented.

import { expect, test } from '@playwright/test';
import { caseRead, fakeCase, pageUrl, violations, watchPage } from './page';

const CASE = {
  'Notes.md': '# Notizen\n\n- [KB](https://e.invalid/kb/1)\n- [Zusammenfassung](Summary.md#ende)\n- [KB nochmal](https://e.invalid/kb/1)\n',
  'Summary.md': ['# Summary', '', ...Array.from({ length: 60 }, (_, i) => `Absatz ${i + 1}\n`), '## Ende', '', 'letzte Zeile'].join('\n'),
  'assets/00_a/notes.txt': 'Ticket: https://e.invalid/ticket/7, siehe auch (https://e.invalid/x).\nohne Link',
  'assets/00_a/shot.png': 'not really a picture',
};

test('the side bar: the links of the file on show, a link of the document followed from there; folded and kept so', async ({ page }) => {
  await fakeCase(page, { name: '300001-folder', tree: CASE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  const tree = page.locator('#tree');
  const links = page.locator('#doc-links');

  // a text: its addresses
  await tree.getByRole('button', { name: 'notes.txt', exact: true }).click();
  await expect(links.getByRole('heading')).toHaveText('Links (2)');
  await expect(links.getByRole('link')).toHaveText(['https://e.invalid/ticket/7', 'https://e.invalid/x']);
  await expect(links.getByRole('link').first()).toHaveAttribute('target', '_blank');

  // a Markdown file: its links once each; the link to a file of the case opens it as in the document
  await page.locator('#tab-all').click();
  await tree.getByRole('button', { name: 'Notes.md', exact: true }).click();
  await expect(links.getByRole('heading')).toHaveText('Links (2)');
  await expect(links.getByRole('link', { name: 'KB' })).toHaveAttribute('href', 'https://e.invalid/kb/1');
  await links.getByRole('button', { name: 'Zusammenfassung' }).click();
  await expect(tree.getByRole('button', { name: 'Summary.md', exact: true })).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('#doc-body [data-anchor="ende"]')).toBeFocused();
  await expect(links.getByRole('heading')).toHaveText('Links (0)');
  await expect(links).toContainText('keine Links');

  // folded: a strip with its button; another file and a reload keep it folded
  const toggle = page.locator('#side-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#side-body')).toBeHidden();
  await expect(page.locator('#splitter')).toBeHidden();
  expect((await page.locator('#sidebar').boundingBox())!.width).toBeLessThan(60);
  await tree.getByRole('button', { name: 'Notes.md', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page.locator('#side-toggle')).toHaveAttribute('aria-expanded', 'false');
  await page.locator('#side-toggle').click();
  await expect(page.locator('#side-body')).toBeVisible();
  await expect(page.locator('#splitter')).toBeVisible();

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});
