// casedesk.html and "Fallordner wählen …" on a folder that is no case: the work repo, or a folder above it, is named as
// that and offered as the work repo; it is neither opened as a case nor remembered. A case without a sidecar opens as
// ever. Every name and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { caseRead, fakeCase, pageUrl, violations, watchPage } from './page';

const REPO = {
  'Cases/SAP_Support/Cases/Open/300001/Summary.md': 'summary',
  'Workflow/Templates/Close.md': 'Hello',
};

async function start(page: Page, name: string, tree: Record<string, string>) {
  await fakeCase(page, { name, tree });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  return watch;
}

test('the work repo chosen as a case folder: said so, not opened, not remembered, taken as the work repo', async ({ page }) => {
  const watch = await start(page, 'Work', REPO);
  await page.locator('#pick').click();
  const box = page.locator('#work-instead');
  await expect(box).toContainText('Work sieht aus wie das Arbeits-Repo');
  await expect(page.locator('#where')).toBeEmpty();
  await box.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(page.locator('.recent')).toHaveCount(0);

  await page.locator('#pick').click();
  await box.getByRole('button', { name: 'Work als Arbeits-Repo nehmen' }).click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(1);
  await expect(page.locator('#where')).toBeEmpty();
  await expect(page.locator('.recent')).toHaveCount(0);

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});

test('a folder above the work repo: the repo in it is offered', async ({ page }) => {
  await start(page, 'repos', Object.fromEntries(Object.entries(REPO).map(([p, t]) => [`Work/${p}`, t])));
  await page.locator('#pick').click();
  await expect(page.locator('#work-instead')).toContainText('repos enthält das Arbeits-Repo');
  await page.getByRole('button', { name: 'Work als Arbeits-Repo nehmen' }).click();
  await expect(page.locator('#recent-cases > li')).toHaveCount(1);
});

test('the work repo opened as a case all the same is asked about the next time, and leaves the list', async ({ page }) => {
  await start(page, 'Work', REPO);
  await page.locator('#pick').click();
  await page.locator('#work-instead-open').click();
  await caseRead(page);
  await expect(page.locator('#where')).toHaveText('Work');
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Startseite' }).click();
  await page.locator('.recent .link').click();
  await page.locator('#work-instead-forget').click();
  await expect(page.locator('.recent')).toHaveCount(0);
  await expect(page.locator('#where')).toBeEmpty();
});

for (const [what, tree] of [
  ['an empty folder', {}],
  ['a folder with only assets/', { 'assets/a.log': 'text' }],
  ['a folder with a folder Cases of its own', { 'Cases/readme.txt': 'text' }],
] as const) {
  test(`a case folder without a sidecar opens as ever: ${what}`, async ({ page }) => {
    await start(page, '300002', tree);
    await page.locator('#pick').click();
    await caseRead(page);
    await expect(page.locator('#where')).toHaveText('300002');
    await expect(page.locator('#dialog')).not.toBeVisible();
  });
}
