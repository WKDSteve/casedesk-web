// casedesk.html and a file in a window or a tab of its own: from the file view, "Im Fenster öffnen" shows the file over
// the view (a link in it leads on, the window goes); "In eigenem Tab öffnen" opens the page again with only a random id
// in its address, and the new tab gets the view from this one over a channel of the browser. Every name and text is
// invented.

import { expect, test, type Page } from '@playwright/test';
import { caseRead, fakeCase, pageUrl, violations, watchPage } from './page';

const CASE = {
  'Notes.md': '# Notizen\n\nErster Absatz.\n\n[Zusammenfassung](Summary.md)',
  'Summary.md': '# Summary\n\nkurz',
  'assets/00_a/log.txt': 'the first text',
};

test('a file in a window over the view and in a tab of its own; the address of the tab names nothing of the case', async ({ page, context }) => {
  // the fake folder in every page of the context: the new tab reads the same folder
  await fakeCase(context as unknown as Page, { name: '300001-folder', tree: CASE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.locator('#tab-all').click();
  const tree = page.locator('#tree');
  await tree.getByRole('button', { name: 'Notes.md', exact: true }).click();

  // the window: the document drawn; its link to a file of the case closes it and shows that file
  await page.locator('#as-window').click();
  const win = page.locator('#dialog #file-window');
  await expect(win).toContainText('Erster Absatz.');
  await expect(page.locator('#dialog')).toContainText('Notes.md');
  await win.getByRole('link', { name: 'Zusammenfassung' }).click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(tree.getByRole('button', { name: 'Summary.md', exact: true })).toHaveAttribute('aria-current', 'true');

  // a tab of its own: the file view with the file, the address only names the view
  await tree.getByRole('button', { name: 'Notes.md', exact: true }).click();
  // the address the new tab is opened with, as this page hands it over: the tab itself rewrites its address at once
  // (to the start page until the view arrives), so what it shows right after opening depends on the machine's speed
  await page.evaluate(() => {
    const open = window.open.bind(window);
    const w = window as unknown as { openedWith: string[] };
    w.openedWith = [];
    window.open = (url?: string | URL, ...rest: string[]) => {
      w.openedWith.push(String(url));
      return open(url, ...rest);
    };
  });
  const [tab] = await Promise.all([context.waitForEvent('page'), page.locator('#as-own-tab').click()]);
  const tabErrors: string[] = [];
  tab.on('pageerror', (e) => tabErrors.push(String(e)));
  const opened = await page.evaluate(() => (window as unknown as { openedWith: string[] }).openedWith);
  expect(opened).toHaveLength(1);
  expect(opened[0]).toMatch(/#view=assets&tab=[0-9a-f-]{36}$/);
  expect(opened[0]).not.toContain('300001');
  await expect(tab.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(tab.locator('#tree').getByRole('button', { name: 'Notes.md', exact: true })).toHaveAttribute('aria-current', 'true');
  await expect(tab.locator('#doc-body')).toContainText('Erster Absatz.');
  expect(new URL(tab.url()).hash).toBe('#view=assets&section=all');
  expect(tab.url()).not.toContain('300001');
  // the id was good once: a reload draws the view from the tab's own history entry
  await tab.reload();
  await expect(tab.locator('#tree').getByRole('button', { name: 'Notes.md', exact: true })).toHaveAttribute('aria-current', 'true');
  expect(tabErrors).toEqual([]);

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});

test('Markdown drawn or as its source: one choice for the preview and the window, kept with the settings', async ({ page }) => {
  await fakeCase(page, { name: '300001-folder', tree: CASE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.locator('#tab-all').click();
  await page.locator('#tree').getByRole('button', { name: 'Notes.md', exact: true }).click();
  await expect(page.locator('#md-rendered')).toBeChecked();
  await expect(page.locator('#doc-body h3')).toHaveText('Notizen');

  // the source in the preview: the window opens with it too
  await page.locator('#md-rendered').uncheck();
  await expect(page.locator('#doc-body pre.asset-text')).toContainText('# Notizen');
  await page.locator('#as-window').click();
  const win = page.locator('#dialog #file-window');
  await expect(win.locator('#win-md-rendered')).not.toBeChecked();
  await expect(win.locator('pre.asset-text')).toContainText('[Zusammenfassung](Summary.md)');
  // drawn again in the window: its link leads on
  await win.locator('#win-md-rendered').check();
  await expect(win.getByRole('link', { name: 'Zusammenfassung' })).toBeVisible();
  // the preview under the window follows
  await expect(page.locator('#md-rendered')).toBeChecked();
  await expect(page.locator('#doc-body h3')).toHaveText('Notizen');
  await win.locator('#win-md-rendered').uncheck();
  await expect(page.locator('#md-rendered')).not.toBeChecked();
  await expect(page.locator('#doc-body pre.asset-text')).toContainText('# Notizen');
  await page.keyboard.press('Escape');
  await expect(page.locator('#dialog')).not.toBeVisible();

  // the next Markdown file shows its source too; the storage holds the setting, nothing of the files
  await page.locator('#tree').getByRole('button', { name: 'Summary.md', exact: true }).click();
  await expect(page.locator('#md-rendered')).not.toBeChecked();
  await expect(page.locator('#doc-body pre.asset-text')).toContainText('# Summary');
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  const settings = await page.evaluate(() => Object.values({ ...localStorage }).map((v) => (v.startsWith('{') ? JSON.parse(v) : null)).find((v) => v && 'mdRendered' in v));
  expect(settings?.mdRendered).toBe(false);
  for (const s of ['Notizen', 'Erster Absatz', 'Zusammenfassung', 'kurz']) expect(stored).not.toContain(s);

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
});

test('a tab whose id no page offers stays on the start page and says so', async ({ page }) => {
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html') + '#view=assets&tab=00000000-0000-4000-8000-000000000000');
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(page.locator('#status')).toContainText('kam nicht an', { timeout: 10_000 });
  expect(new URL(page.url()).hash).toBe('#view=start');
  expect(watch.errors, 'errors of the page').toEqual([]);
});
