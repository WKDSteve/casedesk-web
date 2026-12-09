// casedesk.html and the format of a copy: a Markdown or text file of the case (in the file view and in a window over
// it), a file of the work repo in its window, and a template of the knowledge go to the clipboard as rich text (HTML
// with the Markdown as text beside it), with the links written out as "text (url)", or as they are. The choice sits
// beside each copy button and is kept in the settings of the view. Every name and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { fakeCase, pageUrl, violations, watchPage } from './page';

const SAP = 'Cases/SAP_Support/Cases';
const UP = '../../../../../';
const SUMMARY = [
  '# Summary',
  '',
  'See [the docs](https://docs.example.com/a.htm#X) and <https://e.example.org>.',
  '',
  '```',
  '[kept](https://f.example.org)',
  '```',
  '',
  `- [Terminologie](${UP}Terminologie/Terminologie.md)`,
].join('\n');
const WORK = {
  [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Anmeldung schlägt fehl', company: 'Invented AG' }),
  [`${SAP}/Open/1268054/Summary.md`]: SUMMARY,
  'Terminologie/Terminologie.md': '# Terminologie\n\nThe [TBox](https://tbox.example.com) runs the tests.',
};

/** What the clipboard holds: its plain text (line ends as LF: Windows gives back CRLF) and its HTML, if any. */
async function clip(page: Page): Promise<{ text: string; html: string | null }> {
  return page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const read = async (type: string) => (item.types.includes(type) ? (await item.getType(type)).text() : null);
    return { text: ((await read('text/plain')) ?? '').replaceAll('\r\n', '\n'), html: await read('text/html') };
  });
}

async function emptyClipboard(page: Page) {
  await page.evaluate(() => navigator.clipboard.writeText(''));
}

test('copy formats: rich text, links written out, as it is -- in the file view, its window, the work repo; the choice kept', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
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
  await page.locator('#tree').getByRole('button', { name: 'Summary.md', exact: true }).click();
  await expect(page.locator('#doc-body')).toContainText('See the docs');

  // the choice beside the button, named; rich text unless chosen otherwise
  const format = page.getByLabel('als', { exact: true });
  await expect(format).toHaveValue('html');
  await expect(format.locator('option')).toHaveText(['Rich Text', 'Links ausgeschrieben', 'Normal']);

  // rich text: HTML with the link as a link, the Markdown as the plain text beside it
  await page.locator('#as-copy-text').click();
  await expect(page.locator('#message')).toHaveText('Summary.md: kopiert als Rich Text');
  let got = await clip(page);
  expect(got.text).toBe(SUMMARY);
  expect(got.html).toContain('<a href="https://docs.example.com/a.htm#X">the docs</a>');
  expect(got.html).toContain('<h1>Summary</h1>');

  // links written out: text (url), the autolink without brackets, the code block as it is; no HTML
  await format.selectOption('plain');
  await page.locator('#as-copy-text').click();
  await expect(page.locator('#message')).toHaveText('Summary.md: kopiert mit ausgeschriebenen Links');
  got = await clip(page);
  expect(got.html).toBeNull();
  expect(got.text).toBe(
    [
      '# Summary',
      '',
      'See the docs (https://docs.example.com/a.htm#X) and https://e.example.org.',
      '',
      '```',
      '[kept](https://f.example.org)',
      '```',
      '',
      `- Terminologie (${UP}Terminologie/Terminologie.md)`,
    ].join('\n'),
  );

  // as it is
  await format.selectOption('raw');
  await emptyClipboard(page);
  await page.locator('#as-copy-text').click();
  await expect(page.locator('#message')).toHaveText('Summary.md: kopiert wie er ist');
  got = await clip(page);
  expect(got).toEqual({ text: SUMMARY, html: null });

  // the window over the view offers the same, the choice already there
  await page.locator('#as-window').click();
  const dialog = page.locator('#dialog');
  await expect(dialog.locator('#win-copy-format')).toHaveValue('raw');
  await dialog.locator('#win-copy-format').selectOption('plain');
  await dialog.locator('#win-copy').click();
  await expect(page.locator('#message')).toHaveText('Summary.md: kopiert mit ausgeschriebenen Links');
  expect((await clip(page)).text).toContain('See the docs (https://docs.example.com/a.htm#X)');
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();

  // a file of the work repo in its window: rich text
  await page.locator('#doc-body').getByRole('link', { name: 'Terminologie' }).click();
  await expect(dialog).toContainText('Terminologie/Terminologie.md');
  await expect(dialog.locator('#work-copy-format')).toHaveValue('plain');
  await dialog.locator('#work-copy-format').selectOption('html');
  await dialog.locator('#work-copy').click();
  await expect(page.locator('#message')).toHaveText('Terminologie.md: kopiert als Rich Text');
  got = await clip(page);
  expect(got.text).toBe('# Terminologie\n\nThe [TBox](https://tbox.example.com) runs the tests.');
  // Chrome writes the address of a link as it reads it, a bare host with its slash
  expect(got.html).toMatch(/<a href="https:\/\/tbox\.example\.com\/?">TBox<\/a>/);
  await page.keyboard.press('Escape');

  // the choice outlives a reload: it is a setting of the view
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  expect(await page.evaluate(() => Object.values(localStorage).some((v) => v.includes('"copyFormat":"html"')))).toBe(true);

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});
