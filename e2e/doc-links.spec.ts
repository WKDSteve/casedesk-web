// casedesk.html and the links of a Markdown file: a relative link opens its target in the page, an anchor jumps to the
// heading. A file of the case opens in the file view of the case; a file elsewhere in the work repo (the terminology)
// in a window over the view; a target out of the work repo, a file that is not there and `Notes/Credentials` are named
// in the status line and never opened. Every name and text is invented.

import { expect, test } from '@playwright/test';
import { caseRead, fakeCase, pageUrl, violations, watchPage } from './page';

const SAP = 'Cases/SAP_Support/Cases';
const UP = '../../../../../';
const WORK = {
  [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Anmeldung schlägt fehl', company: 'Invented AG' }),
  [`${SAP}/Open/1268054/Notes.md`]: [
    '# Notizen',
    '',
    `- [Terminologie.md](${UP}Terminologie/Terminologie.md#heap-corruption-exception-0xc0000374)`,
    '- [Zusammenfassung](Summary.md#ende)',
    `- [weg](${UP}../x.md)`,
    `- [fehlt](${UP}Terminologie/Fehlt.md)`,
    `- [geheim](${UP}Notes/Credentials/pw.md)`,
    '- [nach oben](#notizen)',
    '',
    ...Array.from({ length: 80 }, (_, i) => `Zeile ${i + 1}`),
  ].join('\n'),
  [`${SAP}/Open/1268054/Summary.md`]: ['# Summary', '', ...Array.from({ length: 80 }, (_, i) => `Absatz ${i + 1}\n`), '## Ende', '', 'letzte Zeile'].join('\n'),
  'Terminologie/Terminologie.md': [
    '# Terminologie',
    '',
    ...Array.from({ length: 60 }, (_, i) => `Begriff ${i + 1}\n`),
    '## Heap Corruption (Exception 0xC0000374)',
    '',
    'Der Heap ist beschädigt.',
  ].join('\n'),
  'Notes/Credentials/pw.md': 'never read',
};

test('links of a Markdown file: a file of the case, the terminology with its anchor, an anchor in the file; refusals named', async ({ page }) => {
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: WORK });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await page.locator('#cases-SAP').click();
  await page.locator('.caselist').getByRole('button', { name: '1268054', exact: true }).click();
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.locator('#tab-all').click();
  const tree = page.locator('#tree');
  const openNotes = async () => {
    await tree.getByRole('button', { name: 'Notes.md', exact: true }).click();
    await expect(page.locator('#doc-body')).toContainText('Zeile 80');
  };
  await openNotes();
  const doc = page.locator('#doc-body');

  // the terminology, out of the case: in a window over the view, at the heading the anchor names
  await doc.getByRole('link', { name: 'Terminologie.md' }).click();
  const win = page.locator('#work-doc');
  await expect(page.locator('#dialog')).toContainText('Terminologie/Terminologie.md');
  await expect(win.locator('[data-anchor="heap-corruption-exception-0xc0000374"]')).toBeFocused();
  await expect(win.locator('[data-anchor="heap-corruption-exception-0xc0000374"]')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(page.locator('#dialog')).not.toBeVisible();

  // a file of the case: the file view shows it, at its heading
  await doc.getByRole('link', { name: 'Zusammenfassung' }).click();
  await expect(tree.getByRole('button', { name: 'Summary.md', exact: true })).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('#doc-body [data-anchor="ende"]')).toBeFocused();

  // refusals: out of the work repo, a file that is not there, the credentials; an anchor of the file itself
  await openNotes();
  await doc.getByRole('link', { name: 'weg' }).click();
  await expect(page.locator('#status')).toContainText('außerhalb des Arbeits-Repos');
  await doc.getByRole('link', { name: 'fehlt' }).click();
  await expect(page.locator('#status')).toContainText('Terminologie/Fehlt.md gibt es im Arbeits-Repo nicht');
  await doc.getByRole('link', { name: 'geheim' }).click();
  await expect(page.locator('#status')).toContainText('liest die Seite nie');
  await page.locator('#log').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await doc.getByRole('link', { name: 'nach oben' }).click();
  await expect(doc.locator('[data-anchor="notizen"]')).toBeFocused();

  const opened = await page.evaluate(() => (window as unknown as { __opened: () => string[] }).__opened());
  expect(opened.filter((p) => /Credentials/i.test(p))).toEqual([]);
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});

test('a case picked by hand: a link within the case opens, one out of it says the start page is needed', async ({ page }) => {
  await fakeCase(page, {
    name: '1268054',
    tree: {
      'Notes.md': '# Notizen\n\n[Zusammenfassung](Summary.md) [Begriffe](../Terminologie/T.md)',
      'Summary.md': '# Summary\n\nkurz',
      'assets/00_a/log.txt': 'the first text',
    },
  });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.locator('#tab-all').click();
  await page.locator('#tree').getByRole('button', { name: 'Notes.md', exact: true }).click();
  const doc = page.locator('#doc-body');
  await doc.getByRole('link', { name: 'Begriffe' }).click();
  await expect(page.locator('#status')).toContainText('Fall über die Startseite öffnen');
  await doc.getByRole('link', { name: 'Zusammenfassung' }).click();
  await expect(page.locator('#doc-body')).toContainText('kurz');
  expect(watch.errors, 'errors of the page').toEqual([]);
});
