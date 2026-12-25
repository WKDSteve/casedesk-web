// casedesk.html, the view Wissen: a file of it in a window over the view (Markdown drawn, its links and pictures lead to
// files of the work repo, never to a hidden one) and in a tab of its own. Every name and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { fakeCase, pageUrl, violations, watchPage } from './page';

const PNG = 'base64:iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const CASE = 'Cases/SAP_Support/Cases/Open/300001';
const TREE = {
  [`${CASE}/.case.json`]: JSON.stringify({ title: 'x', name: 'Ann Example' }),
  [`${CASE}/Summary.md`]: 'summary',
  'Notes/Team/guide.md': '# Leitfaden\n\nHello <<customer>>.\n\n![Bild](img/dot.png)\n\n[Weiter](more.md) [Datei](../Credentials.md) [Ordner](../Credentials/vpn.md)',
  'Notes/Team/more.md': '# Mehr\n\nweiter unten\n\nHi <<customer>>.\n\n![Punkt](img/dot.png)\n\n![Geheim](../Credentials/shot.png)',
  'Notes/Team/plain.txt': 'only text',
  'Notes/Team/data.json': '{"a":1}',
  'Notes/Team/img/dot.png': PNG,
  'Notes/Credentials.md': 'secret-one',
  'Notes/Credentials/vpn.md': 'secret-two',
  'Notes/Credentials/shot.png': PNG,
};

async function open(page: Page) {
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await page.locator('#recent-cases .link').first().click();
  await expect(page.locator('#where')).toHaveText('300001');
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Wissen …' }).click();
  await page.locator('#know-tab-Notes').click();
}
const file = (page: Page, name: string) => page.locator('#know-tree').getByRole('button', { name, exact: true });

test('a file of the knowledge in a window: drawn and as its source, its picture, its links, its copy', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await fakeCase(page, { name: 'Work', tree: TREE });
  const watch = await watchPage(page, 'casedesk.html');
  await open(page);
  const dialog = page.locator('#dialog');
  const win = dialog.locator('#file-window');

  await file(page, 'guide.md').click();
  await page.locator('#as-window').click();
  await expect(dialog.getByRole('heading', { level: 2 })).toHaveText('Notes/Team/guide.md');
  await expect(win.locator('h3')).toHaveText('Leitfaden');
  await expect.poll(() => win.locator('img.doc-image').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1);

  // the copy is that of the preview: the contact of the case open in place of the placeholder
  await expect(win).toContainText('wird zum Kontakt von Fall 300001');
  await win.locator('#win-copy-format').selectOption('raw');
  await win.locator('#win-copy').click();
  await expect(page.locator('#message')).toHaveText('guide.md: kopiert wie er ist, mit dem Kontakt von Fall 300001');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Hello Ann Example.');

  // the source and back
  await win.locator('#win-md-rendered').uncheck();
  await expect(win.locator('pre.asset-text')).toContainText('# Leitfaden');
  await win.locator('#win-md-rendered').check();

  // what the core hides is named and never opened, as a file and as a folder
  await win.getByRole('link', { name: 'Datei' }).click();
  await expect(page.locator('#message')).toHaveText('Link: Notes/Credentials.md liest die Seite nie');
  await win.getByRole('link', { name: 'Ordner' }).click();
  await expect(page.locator('#message')).toHaveText('Link: Notes/Credentials/vpn.md liest die Seite nie');
  const opened: string[] = await page.evaluate(() => (window as unknown as { __opened: () => string[] }).__opened());
  expect(opened.filter((p) => /^Notes\/credentials/i.test(p))).toEqual([]);

  // a link to a file beside it leads on, in the window
  await win.getByRole('link', { name: 'Weiter' }).click();
  await expect(dialog.getByRole('heading', { level: 2 })).toHaveText('Notes/Team/more.md');
  await expect(dialog).toContainText('weiter unten');
  await page.keyboard.press('Escape');

  // a text and a picture; a file the preview offers no copy of has none in its window
  // (the button belongs to the preview on show: the one of the file before stays until the next is read)
  await file(page, 'plain.txt').click();
  await expect(page.locator('#asset-preview h2')).toHaveText('Notes/Team/plain.txt');
  await page.locator('#as-window').click();
  await expect(win.locator('pre.asset-text')).toHaveText('only text');
  await page.keyboard.press('Escape');
  await file(page, 'data.json').click();
  await expect(page.locator('#asset-preview h2')).toHaveText('Notes/Team/data.json');
  await page.locator('#as-window').click();
  await expect(win.locator('pre.asset-text')).toHaveText('{"a":1}');
  await expect(win.locator('#win-copy')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await file(page, 'dot.png').click();
  await expect(page.locator('#asset-preview h2')).toHaveText('Notes/Team/img/dot.png');
  await page.locator('#as-window').click();
  await expect(win.locator('img.asset-image')).toBeVisible();

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});

test('a file of the knowledge opened over a link: its pictures, never a hidden one, and the copy of the view', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await fakeCase(page, { name: 'Work', tree: TREE });
  const watch = await watchPage(page, 'casedesk.html');
  await open(page);
  const dialog = page.locator('#dialog');
  await file(page, 'guide.md').click();
  await page.locator('#as-window').click();
  await dialog.locator('#file-window').getByRole('link', { name: 'Weiter' }).click();
  await expect(dialog.getByRole('heading', { level: 2 })).toHaveText('Notes/Team/more.md');
  const win = dialog.locator('#work-doc');

  // the picture beside the document is shown; the one in the hidden folder is named and never opened
  // (each picture is an empty one until it is read: the hidden one goes first, then there is one to ask)
  await expect(win.locator('.img-missing')).toHaveText('[Bild: Geheim]');
  await expect(win.locator('img.doc-image')).toHaveCount(1);
  await expect.poll(() => win.locator('img.doc-image').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1);
  const opened: string[] = await page.evaluate(() => (window as unknown as { __opened: () => string[] }).__opened());
  expect(opened.filter((p) => /^Notes\/credentials/i.test(p))).toEqual([]);

  // the copy is that of the view Wissen: the contact of the case open in place of the placeholder
  await expect(win).toContainText('wird zum Kontakt von Fall 300001');
  await win.locator('#work-copy-format').selectOption('raw');
  await win.locator('#work-copy').click();
  await expect(page.locator('#message')).toHaveText('more.md: kopiert wie er ist, mit dem Kontakt von Fall 300001');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Hi Ann Example.');

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});

test('a file of the knowledge in a tab of its own: the address names the view only, a reload keeps the file', async ({ page, context }) => {
  await fakeCase(context as unknown as Page, { name: 'Work', tree: TREE });
  await open(page);
  const steps = await page.evaluate(() => history.length);
  await file(page, 'guide.md').click();
  await expect(page.locator('#doc-body h3')).toHaveText('Leitfaden');
  await page.locator('#know-tab-Workflow').click();
  await page.locator('#know-tab-Notes').click();
  await file(page, 'more.md').click();
  await expect(page.locator('#doc-body h3')).toHaveText('Mehr');
  // the file on show and the area are no steps of their own
  expect(await page.evaluate(() => history.length)).toBe(steps);

  const [tab] = await Promise.all([context.waitForEvent('page'), page.locator('#as-own-tab').click()]);
  await expect(tab.locator('#asset-preview h2')).toHaveText('Notes/Team/more.md', { timeout: 30_000 });
  await expect(tab.locator('#know-tab-Notes')).toHaveAttribute('aria-selected', 'true');
  await expect(tab.locator('#know-tree').getByRole('button', { name: 'more.md', exact: true })).toHaveAttribute('aria-current', 'true');
  expect(new URL(tab.url()).hash).toBe('#view=knowledge');
  await tab.reload();
  await expect(tab.locator('#asset-preview h2')).toHaveText('Notes/Team/more.md', { timeout: 30_000 });
});
