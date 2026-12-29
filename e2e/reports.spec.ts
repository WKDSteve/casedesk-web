// casedesk.html and the time reports of casedesk.nvim (docs/zeit-report.md): Datei → Berichte …, the report folder
// picked once, the year as the course of its months (jahr.json), a month by day and by case with the three times side
// by side, a running month as such, an invalid report refused with the core's reasons and not shown in part, Back
// through the views. The reports are the invented ones of casedesk.nvim's tests at the pin; one is made invalid here.

import AxeBuilder from '@axe-core/playwright';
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
  await expect(rows.nth(0).locator('th, td')).toHaveText(['November 2026', '130:00', '151:40', '140:00', 'Abweichung !+11:40', '28', '31', '26', '4:54']);
  await expect(rows.nth(1).locator('th')).toHaveText('Dezember 2026 läuft bis 17.12.2026');
  await expect(rows.nth(1).locator('td')).toHaveText(['9:52', '10:30', '9:55', 'Abweichung !+0:35', '21', '24', '19', '0:26']);
  await expect(page.locator('#reports-view')).toContainText('nur eine Annäherung');
  await expect(page.locator('.report-over-hint')).toHaveText('! Abweichung: mehr als 30 min Differenz (zu wenig oder zu viel gebucht).');
  // the table scrolls in a region the keyboard reaches, named by its caption
  await expect(page.getByRole('region', { name: 'Monate 2026' })).toHaveAttribute('tabindex', '0');

  // a month: the days, under each its cases, the three times side by side and the difference; `null` is a dash
  await rows.nth(1).getByRole('button').click();
  await expect(page.locator('#report-title')).toHaveText('Dezember 2026 läuft bis 17.12.2026');
  await expect(page.locator('#report-summary')).toHaveText('Worklog 9:52 · Kalender 10:30 · Gebucht 9:55 · Differenz +0:35 Abweichung !');
  const days = page.locator('#report-days tbody tr');
  await expect(days).toHaveCount(5);
  await expect(days.nth(0).locator('th, td')).toHaveText(['14.12.2026', '5:12', '5:30', '4:45', 'Abweichung !+0:45']);
  await expect(days.nth(1).locator('th, td')).toHaveText(['CS/592041', '1:35', '1:50', '1:20', '+0:30']);
  await expect(days.nth(2).locator('th, td')).toHaveText(['SAP/1705737', '0:40', '–', '–', '–']);
  await expect(days.nth(3).locator('td').last()).toHaveText('−0:10');
  // the marks are the core's `over`: the day over the threshold, its case on the threshold and the others are not marked
  await expect(page.locator('#report-days .report-over')).toHaveCount(1);
  await expect(days.nth(0).locator('td.over .report-over')).toHaveAttribute('title', 'Abweichung: mehr als 30 min Differenz');
  await expect(days.nth(1).locator('td.over')).toHaveCount(0);
  await expect(page.locator('.report-over-hint')).toHaveText('! Abweichung: mehr als 30 min Differenz (zu wenig oder zu viel gebucht).');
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

/** A month of the December fixture moved to another month; `over` and `thresholds` set as the test wants them. */
const month = (m: string, change: (doc: any) => void) => {
  const doc = JSON.parse(rf['2026-12.json']);
  doc.month = m;
  delete doc.open;
  delete doc.through;
  for (const d of doc.days) d.date = d.date.replace('2026-12', m);
  doc.sources.booked.through = `${m}-28`;
  change(doc);
  return JSON.stringify(doc, null, 2);
};
const everyOver = (doc: any, f: (x: any) => void) => {
  f(doc.totals);
  for (const d of doc.days) {
    f(d);
    for (const k of d.cases) f(k);
  }
};

test('the time reports: a difference over the threshold is marked with text, one under it and a report without the fields are not', async ({ page }) => {
  await fakeCase(page, {
    name: 'REPORTS',
    tree: {
      '2026/2026-12.json': rf['2026-12.json'],
      '2026/2026-10.json': month('2026-10', (doc) => {
        doc.thresholds.diff_min = 120;
        everyOver(doc, (x) => (x.over = false));
      }),
      '2026/2026-09.json': month('2026-09', (doc) => {
        delete doc.thresholds;
        everyOver(doc, (x) => delete x.over);
      }),
    },
  });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Berichte …' }).click();
  await page.locator('#reports-pick').click();
  const open = async (name: string) => {
    await page.getByRole('button', { name }).click();
    await expect(page.locator('#report-days')).toBeVisible();
  };

  // over: the marked day and the sum say it in words, the note names the threshold
  await open('Dezember 2026');
  await expect(page.locator('#report-days .report-over')).toHaveCount(1);
  await expect(page.locator('#report-days td.over')).toHaveText('Abweichung !+0:45');
  await expect(page.locator('#report-summary-over')).toHaveText('Abweichung !');
  await expect(page.locator('.report-over-hint')).toContainText('mehr als 30 min Differenz');
  expect(await violations(page), 'violations of the policy').toEqual([]);

  // under: a threshold, nothing over it: the note stays, no mark
  await page.goBack();
  await open('Oktober 2026');
  await expect(page.locator('.report-over-hint')).toContainText('mehr als 120 min Differenz');
  await expect(page.locator('.report-over')).toHaveCount(1);
  await expect(page.locator('#report-days td.over')).toHaveCount(0);
  await expect(page.locator('#report-summary-over')).toHaveCount(0);

  // without the fields (a report from before): valid, shown, no note and no mark
  await page.goBack();
  await open('September 2026');
  await expect(page.locator('#report-summary')).toBeVisible();
  await expect(page.locator('.report-over-hint')).toHaveCount(0);
  await expect(page.locator('.report-over')).toHaveCount(0);
  await expect(page.locator('#report-days td.over')).toHaveCount(0);
  expect(watch.errors, 'errors of the page').toEqual([]);
});

test('the time reports: the words of a month stand with the names the report carries, one without a name as "unbekannt", an older report as it was', async ({ page }) => {
  await fakeCase(page, {
    name: 'REPORTS',
    tree: {
      // the names of the report: `work` and its category have one, `customer_call` has none
      '2026/2026-12.json': month('2026-12', (doc) => {
        doc.time_types = [{ type: 'work', category: 'work_time', label: { de: 'Arbeit', en: 'Work' } }];
        doc.time_categories = [{ category: 'work_time', label: { de: 'Arbeitszeit', en: 'Work time' } }];
      }),
      // a type of the vault under a category the report has no name for
      '2026/2026-10.json': month('2026-10', (doc) => {
        doc.totals.by_type = { focus: 630 };
        doc.totals.by_category = { deep: 630 };
        doc.time_types = [{ type: 'focus', category: 'deep', label: { de: 'Fokus', en: 'Focus' } }];
        doc.time_categories = [];
      }),
      // a report from before the names: no list at all
      '2026/2026-09.json': month('2026-09', () => {}),
      // a list that is no list of names: the core refuses the report, the page shows nothing of it
      '2026/2026-08.json': month('2026-08', (doc) => {
        doc.time_types = [{ type: 'work', label: 'Arbeit' }];
      }),
    },
  });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Berichte …' }).click();
  await page.locator('#reports-pick').click();
  const open = async (name: string) => {
    await page.getByRole('button', { name }).click();
    await expect(page.locator('#report-title')).toContainText(name);
  };
  const cells = (id: string, row: number) => page.locator(`#${id} tbody tr`).nth(row).locator('th, td');

  await open('Dezember 2026');
  await expect(page.locator('#report-types thead th')).toHaveText(['Name', 'Wort', 'Kategorie', 'Kalender']);
  await expect(page.locator('#report-types tbody tr')).toHaveCount(2);
  await expect(cells('report-types', 0)).toHaveText(['Arbeit', 'work', 'Arbeitszeit', '8:00']);
  // no name in the report: "unbekannt" in words, the word beside it, never a name the page made up
  await expect(cells('report-types', 1)).toHaveText(['unbekannt', 'customer_call', '–', '2:30']);
  await expect(page.locator('#report-categories thead th')).toHaveText(['Name', 'Wort', 'Kalender']);
  await expect(cells('report-categories', 0)).toHaveText(['Arbeitszeit', 'work_time', '10:30']);
  // the name is the row's header, the word is not translated by the browser
  await expect(page.getByRole('rowheader', { name: 'Arbeit', exact: true })).toBeVisible();
  await expect(page.locator('#report-types td.report-word').first()).toHaveAttribute('translate', 'no');
  // serious and critical findings in both colour schemes, as e2e/a11y.spec.ts scans the other views
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const { violations: found } = await new AxeBuilder({ page }).include('#reports-view').analyze();
    expect(found.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`), `axe on a month with names, ${scheme}`).toEqual([]);
  }

  await page.goBack();
  await open('Oktober 2026');
  // the type has a name, its category has none in the report: the category's word stands for it
  await expect(cells('report-types', 0)).toHaveText(['Fokus', 'focus', 'deep', '10:30']);
  await expect(cells('report-categories', 0)).toHaveText(['unbekannt', 'deep', '10:30']);

  await page.goBack();
  await open('September 2026');
  // before the names: the words as they are, and no "unbekannt" for a report that never had names
  await expect(page.locator('#report-types thead th')).toHaveText(['Wort', 'Kalender']);
  await expect(cells('report-types', 0)).toHaveText(['work', '8:00']);
  await expect(cells('report-categories', 0)).toHaveText(['work_time', '10:30']);
  await expect(page.locator('.report-unknown')).toHaveCount(0);

  await page.goBack();
  await open('August 2026');
  await expect(page.locator('.report-refused')).toContainText('time_types');
  await expect(page.locator('#report-types')).toHaveCount(0);

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});
