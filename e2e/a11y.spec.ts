// The views of casedesk.html under axe, in the light and in the dark colour scheme: no violation of the impact
// serious or critical. Every case, number and text is invented.

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
// @ts-expect-error a plain JavaScript module of this repository
import { fixtures, reportFixtures } from '../build/bundle.mjs';
import { caseRead, fakeCase, pageUrl } from './page';

const fx = fixtures() as Record<string, string>;
const rf = reportFixtures() as Record<string, string>;

/** What axe finds of the impact serious or critical on the page as it is, in both colour schemes. */
async function scan(page: Page, view: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const { violations } = await new AxeBuilder({ page }).analyze();
    const bad = violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.help} [${v.nodes.length}] ${v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} (${n.any[0]?.message ?? ''})`).join(' | ')}`);
    expect.soft(bad, `${view}, ${scheme}`).toEqual([]);
  }
}

async function open(page: Page) {
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
}

test.use({ timezoneId: 'Europe/Vienna' });

test('the time reports: without a folder, the year and a month', async ({ page }) => {
  await fakeCase(page, { name: 'REPORTS', tree: { '2026/jahr.json': rf['jahr.json'], '2026/2026-12.json': rf['2026-12.json'] } });
  await open(page);
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Berichte …' }).click();
  await expect(page.locator('#reports-pick')).toBeVisible();
  await scan(page, 'reports without a folder');
  await page.locator('#reports-pick').click();
  await expect(page.locator('#report-title')).toHaveText('Jahr 2026');
  await scan(page, 'the year');
  await page.locator('#report-year tbody tr').filter({ hasText: 'Dezember' }).getByRole('button').click();
  await expect(page.locator('#report-days')).toBeVisible();
  await scan(page, 'a month');
});

const CASE = {
  '.case.json': JSON.stringify({ case: '4711-TEST', title: 'An invented case' }),
  'assets/browserstack-device.log': fx['browserstack-device.log'],
  'Research/01_Notes.md': '# Notes\n\n[Docs](https://example.com/docs) of an invented setting.\n',
  'Research/Diagrams/trace.txt': '2026-11-25 10:00:01 INFO invented trace line\n',
};

test('a case: the start, the case, a log, the assets and the references', async ({ page }) => {
  await fakeCase(page, { name: '4711-folder', tree: CASE });
  await open(page);
  await scan(page, 'the start');
  await page.locator('#pick').click();
  await caseRead(page);
  await scan(page, 'the case');
  await page.locator('#logs').getByRole('button', { name: 'browserstack-device.log', exact: true }).click();
  await expect(page.locator('.loghead')).toBeVisible();
  await scan(page, 'a log');
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await expect(page.locator('#tree')).toBeVisible();
  await scan(page, 'the assets');
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Referenzen …' }).click();
  await expect(page.locator('#refs-view')).toBeVisible();
  await scan(page, 'the references of the case');
});

const SAP = 'Cases/SAP_Support/Cases';
const WORK = {
  [`${SAP}/Open/2000001/.case.json`]: JSON.stringify({ created: '2026-12-01T10:00:00+01:00', title: 'Erfundener Fall eins' }),
  [`${SAP}/Open/2000001/Links.md`]: '# Links\n\n- [Docs](https://example.com/docs/setting) what an invented setting does\n',
  [`${SAP}/Closed/2000002/.case.json`]: JSON.stringify({ created: '2026-12-02', title: 'Erfundener Fall zwei' }),
  '2026-12_host.jsonl': [
    '{"v":1,"kind":"span","t":"2026-12-03T09:00:00+01:00","to":"2026-12-03T11:30:00+01:00","case":"SAP/2000001"}',
    '{"v":1,"kind":"break","t":"2026-12-03T12:00:00+01:00","to":"2026-12-03T12:30:00+01:00","note":"Mittag"}',
    '',
  ].join('\n'),
};

test('the work repo: the tiles of the start, the numbers, the work time and the references', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-10T10:00:00+01:00'));
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: WORK });
  await open(page);
  await page.locator('#pick-work').click();
  await expect(page.locator('#goal-tile')).toBeVisible();
  await page.locator('#menubutton-settings').click();
  await page.getByRole('menuitem', { name: 'Worklog-Ordner wählen …' }).click();
  await expect(page.locator('#message')).toContainText('Worklog-Ordner');
  await scan(page, 'the start with a work repo');
  await page.locator('#to-numbers').click();
  await expect(page.locator('#nr-summary')).toBeVisible();
  await scan(page, 'the numbers');
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Arbeitszeit …' }).click();
  await expect(page.locator('#worktime')).toBeVisible();
  await scan(page, 'the work time');
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Referenzen …' }).click();
  await expect(page.locator('#refs-view')).toBeVisible();
  await expect(page.locator('#refs-count')).toContainText('Ziel');
  await scan(page, 'the references across the cases');
});
