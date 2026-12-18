// casedesk.html and the time reports of casedesk.nvim (docs/zeit-report.md): Datei → Berichte …, the report folder
// picked once, the year as the course of its months (jahr.json), a month by day and by case with the three times side
// by side, a running month as such, an invalid report refused with the core's reasons and not shown in part, Back
// through the views. The reports are the invented ones of casedesk.nvim's tests at the pin; one is made invalid here.

import { expect, test } from '@playwright/test';
import { reportFixtures } from '../build/bundle.mjs';
import { fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';

const rf = reportFixtures() as Record<string, string>;
/** November with a title in a case: a field a report must never carry. */
const titled = (() => {
  const doc = JSON.parse(rf['2026-12.json']);
  doc.month = '2026-11';
  delete doc.open;
  delete doc.through;
  for (const d of doc.days) d.date = d.date.replace('2026-12', '2026-11');
  doc.sources.booked.through = '2026-11-30';
  doc.days[0].cases[0].title = 'Erfundener Titel';
  return JSON.stringify(doc, null, 2);
})();

const TREE = {
  '2026/jahr.json': rf['jahr.json'],
  '2026/2026-12.json': rf['2026-12.json'],
  '2026/2026-12.md': '# Dezember 2026\n',
  '2026/2026-11.json': titled,
};

/** What never reaches the browser's storage: a case, a figure of a report, the title. */
const SECRETS = ['CS/592041', 'zeit-report/1', 'Erfundener Titel'];

test.use({ timezoneId: 'Europe/Vienna' });

test('the time reports: the folder picked once, the year by month, a month by day and case, an invalid one refused, Back', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'REPORTS', tree: TREE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });

  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Berichte …' }).click();
  await expect(page).toHaveURL(/#view=reports$/);
  await expect(page).toHaveTitle('casedesk · Berichte');
  await expect(page.locator('#reports-view')).toContainText('Den Ordner einmal wählen');
  await page.locator('#reports-pick').click();
  await expect(page.locator('#message')).toHaveText('Berichte-Ordner REPORTS gewählt');

  // the year: its months as jahr.json has them, unknown never zero, the running month marked
  await expect(page.locator('#report-title')).toHaveText('Jahr 2026');
  const rows = page.locator('#report-year tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('th, td')).toHaveText(['November 2026', '130:00', '151:40', '140:00', '+11:40', '28', '31', '26', '4:54']);
  await expect(rows.nth(1).locator('th')).toHaveText('Dezember 2026 läuft bis 17.12.2026');
  await expect(rows.nth(1).locator('td')).toHaveText(['9:52', '10:30', '9:55', '+0:35', '21', '24', '19', '0:26']);
  await expect(page.locator('#reports-view')).toContainText('nur eine Annäherung');
  // the table scrolls in a region the keyboard reaches, named by its caption
  await expect(page.getByRole('region', { name: 'Monate 2026' })).toHaveAttribute('tabindex', '0');

  // a month: the days, under each its cases, the three times side by side and the difference; `null` is a dash
  await rows.nth(1).getByRole('button').click();
  await expect(page.locator('#report-title')).toHaveText('Dezember 2026 läuft bis 17.12.2026');
  await expect(page.locator('#report-summary')).toHaveText('Worklog 9:52 · Kalender 10:30 · Gebucht 9:55 · Differenz +0:35');
  const days = page.locator('#report-days tbody tr');
  await expect(days).toHaveCount(5);
  await expect(days.nth(0).locator('th, td')).toHaveText(['14.12.2026', '5:12', '5:30', '4:45', '+0:45']);
  await expect(days.nth(1).locator('th, td')).toHaveText(['CS/592041', '1:35', '1:50', '1:20', '+0:30']);
  await expect(days.nth(2).locator('th, td')).toHaveText(['SAP/1705737', '0:40', '–', '–', '–']);
  await expect(days.nth(3).locator('td').last()).toHaveText('−0:10');
  await expect(page.locator('#reports-view')).toContainText('Gebucht: nur zum Teil (bis 17.12.2026)');
  await expect(page.locator('#report-types tbody tr')).toHaveCount(2);

  // Back: the year again
  await page.goBack();
  await expect(page.locator('#report-title')).toHaveText('Jahr 2026');

  // November is no whole report: refused with the core's reasons, nothing of it shown
  await rows.nth(0).getByRole('button').click();
  const refused = page.locator('.report-refused');
  await expect(refused).toContainText('2026-11.json abgelehnt');
  await expect(refused.locator('li').first()).toBeVisible();
  await expect(refused).toContainText('title');
  await expect(page.locator('#report-summary')).toHaveCount(0);
  await expect(page.locator('#report-days')).toHaveCount(0);

  // a reload: the folder is kept (its handle only), the view comes back
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Berichte …' }).click();
  await expect(page.locator('#reports-view')).toContainText('REPORTS');
  await expect(page.locator('#report-title')).toHaveText('Jahr 2026');

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db, 'only the own database').toBe(OWN_DB);
    for (const s of SECRETS) expect(w.json, `no "${s}" in IndexedDB`).not.toContain(s);
  }
  for (const [k, v] of await page.evaluate(() => Object.entries(localStorage))) {
    expect(k).toBe('casedesk-web.view');
    for (const s of SECRETS) expect(v).not.toContain(s);
  }
});
