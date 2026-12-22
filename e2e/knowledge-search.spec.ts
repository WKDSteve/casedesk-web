// casedesk.html, the view Wissen: the search follows the typing (names at once, the full text after a pause, from the
// files as read before), finds folders too, and the folders and the left column fold. Every name and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { fakeCase, pageUrl, violations, watchPage, type FakeCaseOpts } from './page';

const CASE = { 'Cases/SAP_Support/Cases/Open/300001/Summary.md': 'summary' };
const SMALL = {
  ...CASE,
  'MyDomains/Tosca/Cheatsheets/keys.md': 'alpha',
  'MyDomains/Tosca/Cheatsheets/deep/more.md': 'beta',
  'MyDomains/Tosca/other.md': 'alpha beta',
  'MyDomains/cheatsheet-list.md': 'gamma',
  'Notes/Team/list.md': 'alpha',
  'Notes/Credentials/keys.md': 'alpha hidden-value',
  'Notes/credentials.old/keys.md': 'alpha hidden-value',
};
/** As many files as an area of a work repo holds: 720 in 24 folders, `alpha` in each, `needle` in one of ten. */
const MANY: Record<string, string> = { ...CASE };
for (let i = 0; i < 720; i++) MANY[`MyDomains/Topic ${i % 24}/note-${i}.md`] = `# Note ${i}\n\nalpha ${i}\n${i % 10 === 0 ? 'needle' : 'hay'}\n${'some words of an invented text.\n'.repeat(60)}`;

async function open(page: Page, tree: Record<string, string>, area: string, opts: Partial<FakeCaseOpts> = {}) {
  await fakeCase(page, { name: 'Work', tree, ...opts });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await page.locator('#knowledge-open').click();
  await page.locator(`#know-tab-${area}`).click();
  return watch;
}
const opened = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __opened: () => string[] }).__opened());
const reads = async (page: Page) => (await opened(page)).filter((p) => p.startsWith('MyDomains/') && !p.endsWith('/')).length;
const shown = (page: Page) => page.locator('#know-tree li:visible');

test('the name filters while it is typed, finds folders with what is in them, and the cursor stays', async ({ page }) => {
  const watch = await open(page, SMALL, 'MyDomains');
  const name = page.locator('#know-name');
  await name.pressSequentially('cheat');
  await expect(page.locator('#know-status')).toHaveText('1 Ordner, 1 Datei passen.');
  await expect(shown(page)).toHaveText(['MyDomains/Tosca/Cheatsheets/', 'deep/', 'more.md', 'keys.md', 'MyDomains/cheatsheet-list.md']);
  await expect(name).toBeFocused();
  // a letter in the middle: the cursor is where it was
  await name.press('Home');
  await name.press('ArrowRight');
  await name.press('Delete');
  await expect(page.locator('#know-list')).toHaveText('Keine Datei und kein Ordner passt.');
  await name.press('h');
  await expect(shown(page)).toHaveCount(5);
  expect(await name.evaluate((i: HTMLInputElement) => i.selectionStart)).toBe(2);

  // the folder found folds, and a file in it opens
  await page.locator('#know-tree').getByRole('button', { name: 'MyDomains/Tosca/Cheatsheets/' }).click();
  await expect(shown(page)).toHaveText(['MyDomains/Tosca/Cheatsheets/', 'MyDomains/cheatsheet-list.md']);
  await page.locator('#know-tree').getByRole('button', { name: 'MyDomains/Tosca/Cheatsheets/' }).click();
  await page.locator('#know-tree').getByRole('button', { name: 'keys.md' }).click();
  await expect(page.locator('#asset-preview h2')).toHaveText('MyDomains/Tosca/Cheatsheets/keys.md');

  // half a pattern is no error, and the whole one finds
  await page.locator('#know-mode').selectOption('re');
  await name.fill('');
  await name.pressSequentially('^[ko');
  await expect(page.locator('#know-list')).toHaveText('Keine Datei und kein Ordner passt.');
  await expect(page.locator('#know-status')).not.toContainText('Nicht gesucht');
  await name.pressSequentially(']');
  await expect(shown(page)).toHaveText(['MyDomains/Tosca/Cheatsheets/keys.md', 'MyDomains/Tosca/other.md']);

  // the full text of a folder found by its name
  await page.locator('#know-mode').selectOption('sub');
  await name.fill('cheat');
  await page.locator('#know-text').fill('beta');
  await expect(page.locator('#know-hits .link')).toHaveText(['MyDomains/Tosca/Cheatsheets/deep/more.md:1']);

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});

test('Notes/: what the core hides is no hit, neither as a folder nor in the full text', async ({ page }) => {
  await open(page, SMALL, 'Notes');
  await expect(shown(page)).toHaveText(['Team/', 'list.md']);
  await page.locator('#know-name').pressSequentially('cred');
  await expect(page.locator('#know-list')).toHaveText('Keine Datei und kein Ordner passt.');
  await page.locator('#know-name').fill('');
  await page.locator('#know-text').pressSequentially('alpha');
  await expect(page.locator('#know-hits .link')).toHaveText(['Notes/Team/list.md:1']);
  expect((await opened(page)).filter((p) => /^Notes\/credentials/i.test(p))).toEqual([]);
});

test('folders fold by mouse and keyboard, and stay so while the page is open; the left column folds with the focus kept', async ({ page }) => {
  await open(page, SMALL, 'MyDomains');
  const folder = (name: string) => page.locator('#know-tree').getByRole('button', { name, exact: true });
  await folder('Cheatsheets/').click();
  await expect(folder('Cheatsheets/')).toHaveAttribute('aria-expanded', 'false');
  await expect(shown(page)).toHaveText(['cheatsheet-list.md', 'Tosca/', 'Cheatsheets/', 'other.md']);
  await folder('Tosca/').focus();
  await page.keyboard.press('Enter');
  await expect(shown(page)).toHaveText(['cheatsheet-list.md', 'Tosca/']);
  await expect(folder('Tosca/')).toBeFocused();
  // open again: the folder in it is folded as it was left
  await page.keyboard.press('Space');
  await expect(shown(page)).toHaveText(['cheatsheet-list.md', 'Tosca/', 'Cheatsheets/', 'other.md']);
  await page.locator('#know-tab-Notes').click();
  await page.locator('#know-tab-MyDomains').click();
  await expect(shown(page)).toHaveText(['cheatsheet-list.md', 'Tosca/', 'Cheatsheets/', 'other.md']);

  await folder('Tosca/').click();
  await page.locator('#know-tree').getByRole('button', { name: 'cheatsheet-list.md' }).click();
  const width = async () => (await page.locator('#asset-preview').boundingBox())!.width;
  const before = await width();
  const fold = page.locator('#know-fold');
  await fold.focus();
  await page.keyboard.press('Enter');
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(fold).toBeFocused();
  await expect(page.locator('#know-form')).not.toBeVisible();
  await expect(page.locator('#asset-preview h2')).toBeVisible();
  expect(await width()).toBeGreaterThan(before * 1.2);
  // kept over the areas and a reload, as the side bar is
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page.locator('#asset-preview h2')).toHaveText('MyDomains/cheatsheet-list.md');
  await expect(page.locator('#know-form')).not.toBeVisible();
  await fold.click();
  await expect(page.locator('#know-form')).toBeVisible();
});

test('hundreds of files: folded at first; the full text starts after a pause and reads each file once', async ({ page }) => {
  await open(page, MANY, 'MyDomains');
  await expect(shown(page)).toHaveCount(24);
  expect(await reads(page)).toBe(0);
  const text = page.locator('#know-text');
  await text.pressSequentially('needle', { delay: 40 });
  await expect(page.locator('#know-status')).toHaveText('720 von 720 Dateien durchsucht: 72 Treffer in 72 Dateien');
  await expect(text).toBeFocused();
  expect(await reads(page)).toBe(720);
  // the next letters: no file is read again
  await text.press('Backspace');
  await text.pressSequentially('e', { delay: 40 });
  await text.press('Backspace');
  await expect(page.locator('#know-status')).toHaveText('720 von 720 Dateien durchsucht: 72 Treffer in 72 Dateien');
  await page.waitForTimeout(500);
  expect(await reads(page)).toBe(720);
  // Enter looks at the disk again
  await text.press('Enter');
  await expect.poll(() => reads(page)).toBe(1440);
});

test('a newer input stops the search before it, whose hits never come over the newer ones', async ({ page }) => {
  await open(page, MANY, 'MyDomains', { delayMs: 400 });
  const text = page.locator('#know-text');
  const status = page.locator('#know-status');
  await text.pressSequentially('alpha');
  await expect(status).toContainText(/^[1-9]\d* von 720/);
  await expect(page.locator('#know-cancel')).toBeVisible();
  await text.fill('');
  await page.locator('#know-name').fill('note-71');
  await expect(status).toHaveText('11 Dateien passen.');
  await expect(page.locator('#know-cancel')).not.toBeVisible();
  const after = await reads(page);
  await page.waitForTimeout(1200);
  await expect(status).toHaveText('11 Dateien passen.');
  await expect(page.locator('#know-hits')).toHaveCount(0);
  // the batch under way at that moment was the last one
  expect((await reads(page)) - after).toBeLessThanOrEqual(40);

  // Enter while a search runs starts the new one at once; Abbrechen stops it and says so
  await page.locator('#know-name').fill('');
  await text.fill('alpha');
  await expect(status).toContainText(/ von 720 Dateien/);
  await text.press('Enter');
  await expect(status).toContainText(/^\d+ von 720 Dateien/);
  await page.locator('#know-cancel').click();
  await expect(status).toContainText('(abgebrochen)');
  await expect(page.locator('#know-run')).toBeFocused();
});
