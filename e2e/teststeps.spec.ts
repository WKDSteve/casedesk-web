// A log that is one JSON document: a Tosca TestSteps file (one line) reads as one entry per step, a failed step an
// error; any other `.json` reads indented, a row per line. The texts are the invented fixture of casedesk.nvim at the
// pinned commit (TESTS/fixtures/logview/tosca-teststeps.txt).

import { expect, test, type Page } from '@playwright/test';
// @ts-expect-error a plain JavaScript module of this repository
import { fixtures } from '../build/bundle.mjs';
import { fakeCase, pageUrl, watchPage } from './page';

const fx: Record<string, string> = fixtures();

const TREE = {
  '.case.json': JSON.stringify({ case: '4711-TEST', title: 'An invented case' }),
  'assets/TestSteps (1).txt': fx['tosca-teststeps.txt'],
  'assets/config.json': '{"b":1,"a":[1,2]}',
};

/** The page with the invented case picked and the log `path` (below assets/) open. */
async function openLog(page: Page, path: string) {
  await fakeCase(page, { name: '4711-folder', tree: TREE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await expect(page.locator('#where')).toHaveText('4711-TEST');
  await page.locator('#logs').getByRole('button', { name: path, exact: true }).click();
  await expect(page.locator('.loghead')).toBeVisible();
  return watch;
}

async function clean(watch: Awaited<ReturnType<typeof watchPage>>) {
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
}

test('a TestSteps file: one entry per step, the failed ones errors, the header counts them', async ({ page }) => {
  const watch = await openLog(page, 'TestSteps (1).txt');
  await expect(page.locator('.loghead')).toContainText('Tosca TestSteps');
  await expect(page.locator('.loghead')).toContainText('Schritte 6');
  await expect(page.locator('.loghead')).toContainText('Fehlgeschlagen 4');
  await expect(page.locator('#rows .row.entry')).toHaveCount(6);
  await expect(page.locator('#rows .row.lvl-error')).toHaveCount(4);
  await expect(page.locator('#rows')).toContainText('Recovery: Dialog schließen');
  await clean(watch);
});

test('a .json: indented, a row per line', async ({ page }) => {
  const watch = await openLog(page, 'config.json');
  await expect(page.locator('#rows .row.entry')).toHaveCount(7);
  await expect(page.locator('#rows')).toContainText('"a": [');
  await clean(watch);
});
