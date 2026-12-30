// casedesk.html, the view Nachschlagen: commands, cheat sheets and notes read from picked folders at run time, found by
// words, a command copied with one click. Every name and text is invented.

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fakeCase, pageUrl, violations, watchPage } from './page';

const TREE = {
  'docs/commands.md': [
    '# User commands',
    '',
    '## :Demo',
    '',
    '| Invocation | Description |',
    '| --- | --- |',
    '| `:Demo open [{n}] [--all\\|-a]` | Open the invented thing |',
    '| `:Demo close` | Close it again |',
  ].join('\n'),
  'CHEATSHEET.md': '# Sheet\n\n## Morning\n\nStart with **coffee**.\n\n```\n## not a heading\n```\n',
  'docs/workflows/01_one.md': '## Answering\n\nWrite a reply.\n',
  'casedesk.nvim/Backlog/CHEATSHEETS/demo.md': '## Demo sheet\n\nUse case: open the thing.\n',
  'docs/NOTES/Casedesk/note.md': '## Note\n\nremember the milk\n',
};

test('the folders picked are read, searched and copied from, without a request', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await fakeCase(page, { name: 'Sources', tree: TREE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Nachschlagen …' }).click();

  // without a folder the page says which one is missing
  await expect(page.locator('.lookup-sources')).toContainText('fehlt: der Checkout von casedesk.nvim');
  await expect(page.locator('.lookup-command')).toHaveCount(0);

  for (const id of ['casedesk', 'vault', 'nvim']) await page.locator(`#lookup-pick-${id}`).click();
  await expect(page.locator('#lookup-status')).toHaveText('2 Befehle, 4 Abschnitte');
  await expect(page.locator('.lookup-command code').first()).toHaveText(':Demo open [{n}] [--all|-a]');

  await page.locator('#lookup-text').fill('open thing');
  await expect(page.locator('#lookup-status')).toHaveText('1 Befehle, 1 Abschnitte');
  await page.locator('.lookup-copy').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(':Demo open [{n}] [--all|-a]');

  // a section is drawn when opened, and as its source with the switch off
  await page.locator('#lookup-text').fill('coffee');
  await page.locator('.lookup-piece summary').click();
  await expect(page.locator('.lookup-piece strong')).toHaveText('coffee');
  await page.locator('#lookup-rendered').click();
  await page.locator('.lookup-piece summary').click();
  await page.locator('.lookup-piece summary').click();
  await expect(page.locator('.lookup-piece pre')).toContainText('## not a heading');

  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('coffee');
  await violations(page, watch);
});

test('no serious axe finding, light and dark', async ({ page }) => {
  await fakeCase(page, { name: 'Sources', tree: TREE });
  await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name: 'Nachschlagen …' }).click();
  for (const id of ['casedesk', 'vault', 'nvim']) await page.locator(`#lookup-pick-${id}`).click();
  await expect(page.locator('.lookup-command')).toHaveCount(2);
  await page.locator('.lookup-piece summary').first().click();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  }
});
