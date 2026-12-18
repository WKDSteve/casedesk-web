// casedesk.html and a PDF of the case: the preview says how it opens, *In neuem Tab öffnen* hands it to Chrome's viewer
// as a blob: document (it inherits the page's policy and the viewer still shows it), *Kopie speichern* stays. The PDF
// is invented (one empty page).

import { expect, test } from '@playwright/test';
import { caseRead, fakeCase, pageUrl, violations, watchPage } from './page';

const PDF = [
  '%PDF-1.4',
  '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
  '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
  '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj',
  'trailer<</Root 1 0 R>>',
  '%%EOF',
  '',
].join('\n');

test('a PDF of the case opens in a new tab in Chrome\'s viewer; the copy stays', async ({ page, context }) => {
  await fakeCase(page, { name: '4711-folder', tree: { '.case.json': JSON.stringify({ case: '4711-TEST' }), 'assets/00_2026-11-25/report.pdf': PDF } });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.locator('#tree').getByRole('button', { name: 'report.pdf', exact: true }).click();
  await expect(page.locator('#asset-preview')).toContainText('PDF: im neuen Tab');
  await expect(page.getByRole('button', { name: /Kopie speichern/ })).toBeVisible();

  const [tab] = await Promise.all([context.waitForEvent('page'), page.locator('#as-tab').click()]);
  await tab.waitForLoadState();
  expect(tab.url()).toMatch(/^blob:/);
  // Chrome's viewer took the document (an error page or a blocked one would be HTML)
  await expect.poll(() => tab.evaluate(() => document.contentType)).toBe('application/pdf');

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});
