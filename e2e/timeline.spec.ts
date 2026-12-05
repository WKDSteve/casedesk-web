// casedesk.html and the timeline of a log: above the reading copy, the core's model (door `timeline`) as a graphic:
// bars per column, a lane per log of a merge, errors and warnings in their colours, the events as marks that jump to
// their entry, an axis with the day at midnight; switched off in the menu Ansicht. The logs are the invented fixtures
// of casedesk.nvim's tests (`twoday-import.log` runs over midnight).

import { expect, test } from '@playwright/test';
// @ts-expect-error a plain JavaScript module of this repository
import { fixtures } from '../build/bundle.mjs';
import { fakeCase, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';

const fx: Record<string, string> = fixtures();
const TREE = {
  '.case.json': JSON.stringify({ case: '4711-TEST', title: 'An invented case' }),
  'assets/twoday-import.log': fx['twoday-import.log'],
  'assets/merge-fileservice.log': fx['merge-fileservice.log'],
  'assets/merge-gateway.log': fx['merge-gateway.log'],
};

test('the timeline of a log over midnight, its marks jump to their entries, a lane per log of a merge, off in the menu', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '4711-folder', tree: TREE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await page.locator('#logs').getByRole('button', { name: 'twoday-import.log', exact: true }).click();
  await expect(page.locator('.loghead')).toBeVisible();

  const tl = page.locator('#timeline');
  await expect(tl).toBeVisible();
  await expect(tl.locator('figcaption')).toContainText('Zeitstrahl');
  await expect(tl.locator('.tl-lane')).toHaveCount(1);
  expect(await tl.locator('.tl-bar').count()).toBeGreaterThan(1);
  // the axis names a second day where midnight lies between its labels
  const days = await tl.locator('.tl-tick').evaluateAll((ts) => ts.map((t) => t.textContent).filter((x) => /^\d\d\.\d\d\. /.test(x ?? '')));
  expect(days.length, 'a day at the start and one after midnight').toBeGreaterThanOrEqual(2);
  // the night is a gap; its mark names it and jumps to its entry
  const gap = tl.locator('.tl-mark.kind-gap').first();
  await expect(gap).toHaveAttribute('aria-label', /^Lücke /);
  const pos = Number(await gap.getAttribute('data-pos'));
  await gap.click();
  const at = await page.locator('#rows .row.cursor').getAttribute('data-id');
  expect(Number(/^e(\d+)/.exec(at ?? '')?.[1]), 'the cursor on the entry of the mark (or the one before)').toBeLessThanOrEqual(pos);
  expect(Number(/^e(\d+)/.exec(at ?? '')?.[1])).toBeGreaterThan(0);

  // a click on the first column shows its entries only; the timeline zooms into it; the way back
  const rows = page.locator('#rows .row:not(.gap)');
  const all = await rows.count();
  const lane = tl.locator('.tl-lane');
  const box = (await lane.boundingBox())!;
  await lane.click({ position: { x: 2, y: box.height / 2 } });
  await expect(page.locator('#range-note')).toBeVisible();
  await expect(page.locator('#range-note')).toContainText('Zeitraum');
  await expect.poll(() => rows.count()).toBeLessThan(all);
  await page.locator('#range-clear').click();
  await expect(page.locator('#range-note')).toHaveCount(0);
  await expect(rows).toHaveCount(all);

  // typed as gz reads it: after midnight; a text the core cannot read is said at the field, the dialog stays
  await page.locator('#log').focus();
  await page.keyboard.press('g');
  await page.keyboard.press('z');
  await expect(page.locator('#range-text')).toBeFocused();
  await page.locator('#range-text').fill('gestern');
  await page.keyboard.press('Enter');
  await expect(page.locator('#range-text-error')).toBeVisible();
  await expect(page.locator('#dialog')).toBeVisible();
  await page.locator('#range-text').fill('24:00-25:00');
  await page.keyboard.press('Enter');
  await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#range-note strong')).toContainText('00:00');
  await expect.poll(() => rows.count()).toBeLessThan(all);
  expect(await rows.count()).toBeGreaterThan(0);

  // a merge: a lane per log (and no range: it belonged to the log before)
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Log wählen …' }).click();
  await page.getByRole('checkbox', { name: 'merge-fileservice.log zusammenlegen' }).check();
  await page.getByRole('checkbox', { name: 'merge-gateway.log zusammenlegen' }).check();
  await page.locator('#merge').click();
  await expect(page.locator('.loghead')).toContainText('2 logs merged');
  await expect(tl.locator('.tl-lane')).toHaveCount(2);
  await expect(page.locator('#range-note')).toHaveCount(0);
  await expect(tl.locator('.tl-label').first()).not.toHaveText('Einträge');

  // off in the menu, kept as a setting of the view
  await page.locator('#menubutton-view').click();
  await page.getByRole('menuitemcheckbox', { name: /Zeitstrahl/ }).click();
  await expect(tl).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('casedesk-web.view') ?? '{}').timeline)).toBe(false);
  await page.locator('#menubutton-view').click();
  await page.getByRole('menuitemcheckbox', { name: /Zeitstrahl/ }).click();
  await expect(tl).toBeVisible();

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});
