// casedesk.html keeping up an invented case in memory (Fall → State.md, SWAT-Stand, Tags, Route, SLA-Aktion): what
// casedesk.nvim writes, shown first, written on the button, and never over a file that changed meanwhile.

import { expect, test, type Page } from '@playwright/test';
import { caseRead, fakeCase, pageUrl, violations, watchPage } from './page';

const SIDECAR = JSON.stringify({ case: '7', title: 'Invented', links: [] });
const TECH = '# 7 - Technicals\n\n## Stand\n\n- SWAT-1 | open | 2026-01-01\n';

async function open(page: Page, tree: Record<string, string>, item: string) {
  await fakeCase(page, { name: '7', tree, writable: true, times: { 'assets/img/shot.png': Date.UTC(2026, 0, 5, 12) } });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: item }).click();
  return watch;
}

const files = (page: Page) => page.evaluate(() => (window as unknown as { __caseFiles(): Record<string, string> }).__caseFiles());

/** Someone else saves `path` while the preview is open. */
const overwrite = (page: Page, path: string) =>
  page.evaluate(async (p) => {
    let dir = await (window as unknown as { showDirectoryPicker(): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker();
    const parts = p.split('/');
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    const w = await (await dir.getFileHandle(parts.at(-1)!)).createWritable();
    await w.write('changed elsewhere\n');
    await w.close();
  }, path);

async function clean(page: Page, watch: Awaited<ReturnType<typeof watchPage>>) {
  expect(watch.requests).toEqual([]);
  expect(watch.errors).toEqual([]);
  expect(await violations(page)).toEqual([]);
}

test('State.md is shown, then written with the files under assets/', async ({ page }) => {
  const watch = await open(page, { '.case.json': SIDECAR, 'assets/img/shot.png': 'x' }, 'State.md aktualisieren …');
  await expect(page.locator('#state-plan')).toContainText('Neu angelegt wird');
  await expect(page.locator('#state-plan pre')).toContainText('| `img/shot.png` | 2026-01-05 |');
  expect((await files(page))['State.md']).toBeUndefined();
  await page.locator('#state-write').click();
  await expect(page.locator('#status')).toContainText('State.md geschrieben');
  expect((await files(page))['State.md']).toContain('## Angehängt');
  await clean(page, watch);
});

test('a State.md that changed since it was read is not overwritten', async ({ page }) => {
  await open(page, { '.case.json': SIDECAR, 'State.md': '# 7 - State\n' }, 'State.md aktualisieren …');
  await expect(page.locator('#state-write')).toBeEnabled();
  await overwrite(page, 'State.md');
  await page.locator('#state-write').click();
  await expect(page.locator('#status')).toContainText('hat sich geändert');
  expect((await files(page))['State.md']).toBe('changed elsewhere\n');
});

test('SWAT stand: a ticket of the case gets a new stand, a wrong number is said at the field', async ({ page }) => {
  const watch = await open(page, { '.case.json': SIDECAR, 'SWAT/Technicals.md': TECH }, 'SWAT-Stand setzen …');
  await page.locator('#swat-pick').selectOption('');
  await page.locator('#swat-ticket').fill('abc');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#swat-ticket-error')).toContainText('SWAT-1234');
  await page.locator('#swat-pick').selectOption('SWAT-1');
  await page.locator('#swat-state').selectOption('waiting_t2');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#swat-plan pre')).toContainText('- SWAT-1 | waiting_t2 | ');
  expect((await files(page))['SWAT/Technicals.md']).toBe(TECH);
  await page.locator('#swat-write').click();
  await expect(page.locator('#status')).toContainText('SWAT-1: Stand');
  expect((await files(page))['SWAT/Technicals.md']).toContain('SWAT-1 | waiting_t2');
  await clean(page, watch);
});

test('SWAT stand of a case without the file makes SWAT/Technicals.md', async ({ page }) => {
  await open(page, { '.case.json': SIDECAR }, 'SWAT-Stand setzen …');
  await page.locator('#swat-ticket').fill('swat-9');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#swat-plan')).toContainText('Neu angelegt wird');
  await page.locator('#swat-write').click();
  await expect(page.locator('#status')).toContainText('SWAT-9: Stand');
  expect((await files(page))['SWAT/Technicals.md']).toContain('- SWAT-9 | open | ');
});

test('tags: an unknown word is refused, then .case.json gets the tags and keeps the rest', async ({ page }) => {
  const watch = await open(page, { '.case.json': SIDECAR }, 'Tags setzen …');
  await page.locator('#tags-input').fill('nonsense');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#tags-plan')).toContainText('unbekannt: nonsense');
  await expect(page.locator('#tags-write')).toBeDisabled();
  await page.locator('#tags-back').click();
  await page.locator('#tags-input').fill('licensing');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#tags-plan pre')).toContainText('"licensing"');
  expect((await files(page))['.case.json']).toBe(SIDECAR);
  await page.locator('#tags-write').click();
  await expect(page.locator('#status')).toContainText('Tags: licensing');
  await expect(page.locator('#overview dd[data-key="cause"]')).toHaveText('licensing');
  const doc = JSON.parse((await files(page))['.case.json']!);
  expect(doc.tags).toEqual(['licensing']);
  expect(doc.title).toBe('Invented');
  await clean(page, watch);
});

test('route: the department goes into .case.json, a changed sidecar is not overwritten', async ({ page }) => {
  const watch = await open(page, { '.case.json': SIDECAR }, 'Route setzen …');
  await page.locator('#route-target').selectOption('PSO');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#route-plan pre')).toContainText('"routed_to":"PSO"');
  await overwrite(page, '.case.json');
  await page.locator('#route-write').click();
  await expect(page.locator('#status')).toContainText('hat sich geändert');
  expect((await files(page))['.case.json']).toBe('changed elsewhere\n');
  await clean(page, watch);
});

test('product: set, changed and taken away again, on the card as soon as it is there', async ({ page }) => {
  const watch = await open(page, { '.case.json': SIDECAR }, 'Produkt setzen …');
  await expect(page.locator('#overview dd[data-key="product"]')).toHaveCount(0);
  await page.locator('#product-input').fill('Invented Suite');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#product-plan pre')).toContainText('"product":"Invented Suite"');
  await page.locator('#product-write').click();
  await expect(page.locator('#status')).toContainText('Produkt: Invented Suite.');
  expect(JSON.parse((await files(page))['.case.json']!).product).toBe('Invented Suite');
  // the card shows what was written, without opening the case again
  await expect(page.locator('#overview dd[data-key="product"]')).toHaveText('Invented Suite');

  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Produkt setzen …' }).click();
  await expect(page.locator('#product-input')).toHaveValue('Invented Suite');
  await page.locator('#product-input').fill('');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#product-plan pre')).not.toContainText('"product"');
  await page.locator('#product-write').click();
  await expect(page.locator('#status')).toContainText('Produkt entfernt.');
  const doc = JSON.parse((await files(page))['.case.json']!);
  expect(doc).not.toHaveProperty('product');
  await expect(page.locator('#overview dd[data-key="product"]')).toHaveCount(0);
  expect(doc.title).toBe('Invented');
  await clean(page, watch);
});

test('product: the card shows it when the case has one', async ({ page }) => {
  await open(page, { '.case.json': JSON.stringify({ case: '7', title: 'Invented', links: [], product: 'Invented Suite' }) }, 'Produkt setzen …');
  await expect(page.locator('#overview dd[data-key="product"]')).toHaveText('Invented Suite');
  await expect(page.locator('#overview dt', { hasText: 'Produkt' })).toHaveCount(1);
});

test('SLA action: a pending needs its date, the entry is shown, then written', async ({ page }) => {
  const watch = await open(page, { '.case.json': SIDECAR }, 'SLA-Aktion eintragen …');
  await page.locator('#sla-action').selectOption('pending');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#sla-when-error')).toContainText('Bis wann');
  await page.locator('#sla-action').selectOption('reply');
  await page.locator('#sla-when').fill('nonsense');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#sla-when-error')).toContainText('keine Zeit');
  await page.locator('#sla-when').fill('-20m');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#sla-plan pre')).toContainText('"action":"reply"');
  await page.locator('#sla-write').click();
  await expect(page.locator('#status')).toContainText('eingetragen');
  const doc = JSON.parse((await files(page))['.case.json']!);
  expect(doc.sla_log).toHaveLength(1);
  expect(doc.last_reply_sent).toBe(doc.sla_log[0].at);
  await clean(page, watch);
});
