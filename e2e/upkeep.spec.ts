// casedesk.html keeping up an invented case in memory (Fall → State.md, SWAT-Stand, Tags, Route, SLA-Aktion, Lösung): what
// casedesk.nvim writes, shown first, written on the button, and never over a file that changed meanwhile.

import AxeBuilder from '@axe-core/playwright';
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

test('outcome: why the case has no solution goes into .case.json; a case with a solution is not asked', async ({ page }) => {
  const watch = await open(page, { '.case.json': SIDECAR }, 'Ausgang festhalten …');
  await expect(page.locator('#dialog h2')).toHaveText('Ausgang festhalten');
  await expect(page.locator('#outcome-route')).toHaveCount(0);
  const outcome = (await page.locator('#outcome-0').textContent())!;
  await page.locator('#outcome-0').click();
  await expect(page.locator('#outcome-plan pre')).toContainText('"outcome":');
  // back leads to the question again, nothing written
  await page.locator('#outcome-back').click();
  await expect(page.locator('#outcome-ask')).toBeVisible();
  expect((await files(page))['.case.json']).toBe(SIDECAR);
  await page.locator('#outcome-0').click();
  await overwrite(page, '.case.json');
  await page.locator('#outcome-write').click();
  await expect(page.locator('#status')).toContainText('hat sich geändert');
  expect((await files(page))['.case.json']).toBe('changed elsewhere\n');
  expect(outcome.length).toBeGreaterThan(3);
  await clean(page, watch);
});

test('outcome: a case that has a solution is told so and asked nothing', async ({ page }) => {
  await open(page, { '.case.json': SIDECAR, 'Solution/Solution.md': '# 7 - Solution\n' }, 'Ausgang festhalten …');
  await expect(page.locator('#status')).toContainText('Der Fall hat eine Lösung (Solution/Solution.md)');
  await expect(page.locator('#dialog')).not.toBeVisible();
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

const SOLVED = [
  '# 7 - `Invented` - Solution',
  '',
  '<!-- casedesk:solution — Abschnitte bitte behalten: `:Cases solutions` sucht feldweise darüber. -->',
  '',
  '## Status',
  '',
  'Gelöst',
  '',
  '## Problem',
  '',
  'The agent does not start.',
  '',
  '## Ursache',
  '',
  'A policy blocks the logon.',
  '# not a heading any more',
  '',
  '## Lösung',
  '',
  '## Verifikation',
  '',
  '## Schlagworte',
  '',
  'gpo, autologon',
  '',
  '## Referenzen',
  '',
].join('\n');

const solutionAgain = async (page: Page) => {
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Lösung festhalten …' }).click();
};

test('the solution: the sections of the core as a form, a line that would end a section said at its field, the file shown, then written once', async ({ page }) => {
  const watch = await open(page, { '.case.json': SIDECAR }, 'Lösung festhalten …');
  // the form is the core's: its statuses, the one the template starts with, its sections in the order of the file
  await expect(page.locator('#solution-status option')).toHaveText(['Gelöst', 'Workaround', 'Offen']);
  await expect(page.locator('#solution-status')).toHaveValue('Offen');
  await expect(page.locator('#solution-form textarea')).toHaveCount(6);
  for (const [id, label] of [['status', 'Status'], ['problem', 'Problem'], ['cause', 'Ursache'], ['solution', 'Lösung'], ['verification', 'Verifikation'], ['keywords', 'Schlagworte'], ['references', 'Referenzen']]) {
    await expect(page.locator(`#solution-${id}`)).toHaveAccessibleName(label);
  }
  await expect(page.locator('#solution-keywords')).toHaveAccessibleDescription(/Komma/);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const { violations: found } = await new AxeBuilder({ page }).include('#dialog').analyze();
    expect(found.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`), `axe on the form, ${scheme}`).toEqual([]);
  }

  await page.locator('#solution-status').selectOption('Gelöst');
  await page.locator('#solution-problem').fill('The agent does not start.');
  await page.locator('#solution-cause').fill('A policy blocks the logon.\n# not a heading any more');
  await page.locator('#solution-keywords').fill('gpo, autologon');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  // the search would read the line as a heading: said at the field, nothing planned, what was typed stays
  await expect(page.locator('#solution-cause-error')).toContainText('Überschrift');
  await expect(page.locator('#solution-cause')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#solution-plan')).toHaveCount(0);
  await expect(page.locator('#solution-problem')).toHaveValue('The agent does not start.');

  await page.locator('#solution-cause').fill('A policy blocks the logon.\n  # not a heading any more');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#solution-plan')).toContainText('Neu angelegt wird Solution/Solution.md');
  expect(await page.locator('#solution-plan pre').textContent()).toBe(SOLVED.replace('\n# not', '\n  # not'));
  expect((await files(page))['Solution/Solution.md']).toBeUndefined();

  // back to the form: what was typed is there again
  await page.locator('#solution-back').click();
  await expect(page.locator('#solution-status')).toHaveValue('Gelöst');
  await expect(page.locator('#solution-keywords')).toHaveValue('gpo, autologon');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await page.locator('#solution-write').click();
  await expect(page.locator('#status')).toContainText('Solution/Solution.md geschrieben, Status Gelöst; noch leer: Lösung, Verifikation, Referenzen.');
  expect((await files(page))['Solution/Solution.md']).toBe(SOLVED.replace('\n# not', '\n  # not'));

  // the case has its solution now: the form does not come again, the file is not touched
  await solutionAgain(page);
  await expect(page.locator('#status')).toContainText('Der Fall hat schon eine Lösung: Solution/Solution.md. Die Seite ändert sie nicht.');
  await expect(page.locator('#solution-form')).toHaveCount(0);
  expect((await files(page))['Solution/Solution.md']).toBe(SOLVED.replace('\n# not', '\n  # not'));
  await clean(page, watch);
});

test('the solution: one in an older place counts, an unconfirmed one is named so, and nothing is written beside it', async ({ page }) => {
  const watch = await open(page, { '.case.json': SIDECAR, 'solutions/UNCONFIRMED-Reply.md': '# 7\n\n## Lösung\n\nthe old fix\n' }, 'Lösung festhalten …');
  await expect(page.locator('#status')).toContainText('Der Fall hat schon eine Lösung: solutions/UNCONFIRMED-Reply.md (unbestätigt), nicht unter Solution/Solution.md.');
  await expect(page.locator('#solution-form')).toHaveCount(0);
  expect(Object.keys(await files(page)).sort()).toEqual(['.case.json', 'solutions/UNCONFIRMED-Reply.md']);
  await clean(page, watch);
});

test('a solution that appeared while the preview was open is not written over', async ({ page }) => {
  await open(page, { '.case.json': SIDECAR }, 'Lösung festhalten …');
  await page.locator('#solution-problem').fill('typed here');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await expect(page.locator('#solution-write')).toBeEnabled();
  await page.evaluate(async () => {
    const root = await (window as unknown as { showDirectoryPicker(): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker();
    const dir = await root.getDirectoryHandle('Solution', { create: true });
    const w = await (await dir.getFileHandle('Solution.md', { create: true })).createWritable();
    await w.write('written in Neovim\n');
    await w.close();
  });
  await page.locator('#solution-write').click();
  await expect(page.locator('#status')).toContainText('hat sich geändert');
  expect((await files(page))['Solution/Solution.md']).toBe('written in Neovim\n');
});
