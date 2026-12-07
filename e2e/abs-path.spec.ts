// casedesk.html and the absolute path of a file: a right click on a log of the case (the list of logs, the asset
// view) offers "Absoluten Pfad kopieren". The browser does not tell where the work repo lies; the page asks once, keeps
// it in the settings of the view, and writes the path in the form of that place (`\` for a Windows place). A case
// chosen by hand has no known place in the repo: the item is there, but disabled. Every name and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';

const SAP = 'Cases/SAP_Support/Cases';
const WORK = {
  [`${SAP}/Open/1268054/.case.json`]: JSON.stringify({ title: 'Anmeldung schlägt fehl', company: 'Invented AG' }),
  [`${SAP}/Open/1268054/assets/00_a/agent.log`]: '2026-11-30 08:00:00 INFO start',
};

async function clipboard(page: Page) {
  return page.evaluate(() => navigator.clipboard.readText());
}

test('the absolute path of a log: the place of the work repo asked once, Windows form with \\, kept in the settings', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree: WORK });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await page.locator('#cases-SAP').click();
  await page.locator('.caselist').getByRole('button', { name: '1268054', exact: true }).click();
  await expect(page.locator('#logs')).toContainText('00_a/agent.log');

  // a right click on the row of the log; no place yet: the page asks for it, then copies
  await page.locator('#logs tbody tr').first().click({ button: 'right' });
  const menu = page.locator('#context-menu');
  await menu.getByRole('menuitem', { name: 'Absoluten Pfad kopieren' }).click();
  const d = page.locator('#dialog');
  await expect(d.locator('#set-repo-dir')).toBeFocused();
  await d.locator('#set-repo-dir').fill('repos/Work');
  await d.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(d).toContainText('Einen absoluten Pfad eintragen');
  await d.locator('#set-repo-dir').fill('E:/repos/WKDBook-Tricentis/');
  await d.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(d).not.toBeVisible();
  const win = 'E:\\repos\\WKDBook-Tricentis\\Cases\\SAP_Support\\Cases\\Open\\1268054\\assets\\00_a\\agent.log';
  await expect.poll(() => clipboard(page)).toBe(win);
  await expect(page.locator('#status')).toContainText('Pfad kopiert');

  // from the keyboard, in the asset view; the place is known now, nothing is asked
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.locator('#tree').getByRole('button', { name: 'agent.log', exact: true }).focus();
  await page.keyboard.press('Shift+F10');
  await menu.getByRole('menuitem', { name: 'Absoluten Pfad kopieren' }).click();
  await expect.poll(() => clipboard(page)).toBe(win);

  // a place with / gives the path with /; the setting survives a reload
  await page.locator('#menubutton-settings').click();
  await page.getByRole('menuitem', { name: 'Ort des Arbeits-Repos auf diesem Rechner …' }).click();
  await expect(d.locator('#set-repo-dir')).toHaveValue('E:/repos/WKDBook-Tricentis/');
  await d.locator('#set-repo-dir').fill('/home/ich/Work');
  await d.getByRole('button', { name: 'Übernehmen' }).click();
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#recent-cases').getByRole('button', { name: '1268054', exact: true }).click();
  await page.locator('#logs tbody tr').first().click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Absoluten Pfad kopieren' }).click();
  await expect.poll(() => clipboard(page)).toBe('/home/ich/Work/Cases/SAP_Support/Cases/Open/1268054/assets/00_a/agent.log');

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db).toBe(OWN_DB);
    for (const s of ['Anmeldung', 'Invented AG', 'agent.log']) expect(w.json).not.toContain(s);
  }
});

test('a case chosen by hand: its place in the work repo is unknown, the item is disabled and says why', async ({ page }) => {
  await fakeCase(page, { name: '300001-folder', tree: { 'assets/00_a/log.txt': 'the first text' } });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await page.locator('#logs tbody tr').first().click({ button: 'right' });
  const copy = page.locator('#context-menu').getByRole('menuitem', { name: 'Absoluten Pfad kopieren' });
  await expect(copy).toBeDisabled();
  await expect(copy).toHaveAttribute('title', /über die Startseite/);
  expect(watch.errors, 'errors of the page').toEqual([]);
});
