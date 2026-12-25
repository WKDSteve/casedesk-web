// casedesk.html creating a case in an invented work repo in memory (Datei → Neuer Fall …): the area a number names by
// itself, the required fields, what would be written shown first, the files casedesk.nvim's core builds, and never
// over a case that is there. Every name and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { fakeCase, pageUrl, violations, watchPage } from './page';

const SAP = 'Cases/SAP_Support/Cases';
const REPO = {
  [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ case: '1268054', title: 'Schon da' }),
  [`${SAP}/Closed/1100000/.case.json`]: JSON.stringify({ case: '1100000' }),
  'Cases/CS/Solved/42/.case.json': JSON.stringify({ case: '42' }),
  'Workflow/Templates/WorkNote.md': '# <CASENUMBER> - <Kurzname> - Work note\n\n> Stand: <JJJJ-MM-TT>\n\nERFUNDENE VORLAGE DES ARBEITS-REPOS\n',
};

async function openForm(page: Page) {
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: REPO, writable: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#menubutton-file')).toBeVisible();
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Neuer Fall …' }).click();
  await expect(page.locator('#new-case-form')).toBeVisible();
  return watch;
}

const files = (page: Page) => page.evaluate(() => (window as unknown as { __caseFiles(): Record<string, string> }).__caseFiles());

async function clean(page: Page, watch: Awaited<ReturnType<typeof watchPage>>) {
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
}

test('the area follows the number only when the number names one, and it must be chosen otherwise', async ({ page }) => {
  const watch = await openForm(page);
  const number = page.locator('#new-number');
  const area = page.locator('#new-area');
  await number.fill('CS0498816');
  await expect(area).toHaveValue('CS');
  await expect(page.locator('#new-resolve_link')).toHaveValue('');
  await number.fill('sap-1268111');
  await expect(area).toHaveValue('SAP');
  await expect(page.locator('#new-resolve_link')).toHaveValue(/1268111/);
  await number.fill('1268111');
  await expect(area).toHaveValue('');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#new-area-error')).toHaveText('Area wählen');
  // a number that is none is refused at the field
  await number.fill('12');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#new-number-error')).toContainText('not a case number');
  // chosen by hand it stays, whatever the number says next
  await area.selectOption('CS');
  await number.fill('sap-1268111');
  await expect(area).toHaveValue('CS');
  expect(Object.keys(await files(page)).sort()).toEqual(Object.keys(REPO).sort());
  await clean(page, watch);
});

test('a CS case: only number and area asked for, shown before, then written and opened', async ({ page }) => {
  const watch = await openForm(page);
  await page.locator('#new-number').fill('cs0498816');
  await expect(page.locator('#new-area')).toHaveValue('CS');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  const plan = page.locator('#new-plan');
  await expect(plan).toContainText('Cases/CS/Open/498816/');
  await expect(plan.locator('summary', { hasText: 'WorkNote.md' })).toBeVisible();
  // nothing is written before the button
  expect(Object.keys(await files(page)).sort()).toEqual(Object.keys(REPO).sort());
  await page.locator('#new-create').click();
  await expect.poll(async () => Object.keys(await files(page)).filter((p) => p.startsWith('Cases/CS/Open/498816/')).length).toBeGreaterThan(8);
  const all = await files(page);
  const at = 'Cases/CS/Open/498816';
  expect(all[`${at}/WorkNote.md`]).toContain('ERFUNDENE VORLAGE');
  expect(all[`${at}/WorkNote.md`]).toContain('# 498816 - ');
  expect(all[`${at}/Summary.md`]).toContain('Summary Details');
  expect(all[`${at}/Notes.md`]).toContain('Erstantwort-Checkliste');
  expect(all[`${at}/Research/00_Research.md`]).toBeDefined();
  const sidecar = JSON.parse(all[`${at}/.case.json`]!);
  expect(sidecar.case).toBe('498816');
  expect(sidecar.title).toBeUndefined();
  expect(sidecar.links).toEqual([]);
  await expect(page.locator('#where')).toContainText('498816');
  await clean(page, watch);
});

test('asked for while the cases are still being read, the form opens once they are', async ({ page }) => {
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: REPO, writable: true, delayMs: 400 });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await page.locator('#menubutton-file').click();
  await expect(page.locator('body')).toHaveAttribute('data-busy', 'true');
  await page.getByRole('menuitem', { name: 'Neuer Fall …' }).click();
  await expect(page.locator('#new-case-form')).toBeVisible({ timeout: 15_000 });
  await clean(page, watch);
});

test('a SAP case with every field; a number that is taken in any state is not written over', async ({ page }) => {
  const watch = await openForm(page);
  await page.locator('#new-number').fill('sap-1100000');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#new-plan')).toContainText('gibt es in SAP schon');
  await expect(page.locator('#new-create')).toBeDisabled();
  await page.locator('#new-back').click();
  await expect(page.locator('#new-number')).toHaveValue('sap-1100000');
  await page.locator('#new-number').fill('sap-1268111');
  // the proposed Resolve link follows the number, also after going back
  await expect(page.locator('#new-resolve_link')).toHaveValue(/1268111/);
  await page.locator('#new-title').fill('  Scan findet nichts  ');
  await page.locator('#new-company').fill('Invented AG');
  await page.locator('#new-name').fill('Erika');
  await page.locator('#new-snow_link').fill('https://example.invalid/snow');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await page.locator('#new-create').click();
  const at = `${SAP}/Open/1268111`;
  await expect.poll(async () => (await files(page))[`${at}/.case.json`] ?? '').toContain('Scan findet nichts');
  const all = await files(page);
  const sidecar = JSON.parse(all[`${at}/.case.json`]!);
  expect(sidecar).toMatchObject({ case: '1268111', title: 'Scan findet nichts', company: 'Invented AG', name: 'Erika' });
  expect(sidecar.links.length).toBe(2);
  expect(sidecar.links[0]).toBe('https://example.invalid/snow');
  expect(all[`${at}/Links.md`]).toContain('_1268111_');
  expect(all[`${at}/WorkNote.md`]).toContain('Scan findet nichts');
  // the case that was there is as it was
  expect(all[`${SAP}/Open/1268054/.case.json`]).toBe(REPO[`${SAP}/Open/1268054/.case.json`]);
  await clean(page, watch);
});

test('without the WorkNote template of the work repo the copy of casedesk.nvim is used, and the page says so', async ({ page }) => {
  const { 'Workflow/Templates/WorkNote.md': _gone, ...without } = REPO;
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: without, writable: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Neuer Fall …' }).click();
  await page.locator('#new-number').fill('cs0498816');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#new-plan')).toContainText('work repo template Workflow/Templates/WorkNote.md not found');
  await expect(page.locator('#new-plan')).not.toContainText('C:/');
  await clean(page, watch);
});

test('a write that stops midway says which folder stays', async ({ page }) => {
  const watch = await openForm(page);
  await page.locator('#new-number').fill('cs0498816');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  // the disk takes two files and refuses the third
  await page.evaluate(() => {
    let writes = 0;
    (window as unknown as { __writeGate: () => Promise<void> }).__writeGate = async () => {
      if (++writes === 3) throw new Error('disk full');
    };
  });
  await page.locator('#new-create').click();
  await expect(page.locator('#status')).toContainText('disk full');
  await expect(page.locator('#status')).toContainText('bleibt in Cases/CS/Open/498816/');
  expect((await files(page))['Cases/CS/Open/498816/.case.json']).toBeUndefined();
  expect(watch.requests).toEqual([]);
  expect(await violations(page)).toEqual([]);
});
