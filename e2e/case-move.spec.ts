// casedesk.html moving a case of an invented work repo in memory to another state and into the trash of its area
// (Datei → Fall verschieben …, Datei → Papierkorb und Umzüge …): off by default, then only shown; switched on, the
// folder is copied, compared and only then removed, and a move that died on the way is settled. Every name and text
// is invented.

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { caseRead, fakeCase, pageUrl, violations, watchPage } from './page';

const CS = 'Cases/CS';
const CASE = {
  '.case.json': JSON.stringify({ case: '77', title: 'Ein erfundener Fall' }),
  'Notes.md': '# Notes of an invented case\n',
  'assets/trace.log': 'line one\nline two\n',
};
const under = (dir: string, files: Record<string, string> = CASE) => Object.fromEntries(Object.entries(files).map(([p, text]) => [`${dir}/${p}`, text]));
const REPO = { ...under(`${CS}/Open/77`), [`${CS}/Solved/42/.case.json`]: JSON.stringify({ case: '42' }) };

type Files = Record<string, string>;
const files = (page: Page) => page.evaluate(() => (window as unknown as { __caseFiles(): Files }).__caseFiles());
/** The files below `dir`, by their path inside it. */
const inside = (all: Files, dir: string) => Object.keys(all).filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)).sort();

async function start(page: Page, tree: Files, { on = true } = {}) {
  await fakeCase(page, { name: 'WKDBook-Tricentis', tree, writable: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick-work').click();
  await expect(page.locator('#menubutton-file')).toBeVisible();
  if (on) {
    await page.locator('#menubutton-settings').click();
    await page.getByRole('menuitemcheckbox', { name: 'Fälle verschieben (Erprobung)' }).click();
  }
  return watch;
}

async function fileMenu(page: Page, name: string) {
  await page.locator('#menubutton-file').click();
  await page.getByRole('menuitem', { name }).click();
}

async function clean(page: Page, watch: Awaited<ReturnType<typeof watchPage>>) {
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
}

const names = Object.keys(CASE).sort();

test('switched off, the page moves nothing: no menu entry, and the trash is only shown', async ({ page }) => {
  const tree = { ...REPO, ...under(`${CS}/_Papierkorb/Open/78`) };
  const watch = await start(page, tree, { on: false });
  await page.locator('#recent-cases .link', { hasText: '77' }).click();
  await page.locator('#menubutton-file').click();
  await expect(page.getByRole('menuitem', { name: 'Fall verschieben …' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Papierkorb und Umzüge …' }).click();
  await expect(page.locator('#moves-readonly')).toBeVisible();
  await expect(page.locator('#moves-trashed > li')).toHaveCount(1);
  await expect(page.locator('#moves-trashed > li')).toContainText('CS 78');
  await expect(page.locator('#moves-restore-0')).toBeDisabled();
  expect(Object.keys(await files(page)).sort()).toEqual(Object.keys(tree).sort());
  await clean(page, watch);
});

test('a case is closed, put into the trash of its area and taken back: whole at each place, nothing left behind', async ({ page }) => {
  const watch = await start(page, REPO);
  await page.locator('#recent-cases .link', { hasText: '77' }).click();
  await caseRead(page);
  await fileMenu(page, 'Fall verschieben …');
  const box = page.locator('#move-case');
  await expect(box).toContainText(`${CS}/Open/77/`);
  // the states of the area but the one it is in, and the trash
  await expect(box.locator('input[name="move-to"]')).toHaveCount(3);
  await expect(page.locator('#move-cancel')).toBeFocused();
  await page.locator('#move-go').click();
  await expect(page.locator('#move-error')).toHaveText('Bitte ein Ziel wählen.');
  await box.getByLabel('Solved').check();
  await page.locator('#move-go').click();
  // Solved without a solution: the page asks, and later is an answer
  await page.locator('#outcome-later').click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#status')).toContainText(`Fall 77 liegt jetzt unter ${CS}/Solved/77/`);
  let all = await files(page);
  expect(inside(all, `${CS}/Solved/77`)).toEqual(names);
  expect(inside(all, `${CS}/Open`)).toEqual([]);
  expect(all[`${CS}/Solved/77/assets/trace.log`]).toBe(CASE['assets/trace.log']);

  // the case is open again at its new place: from there into the trash
  await fileMenu(page, 'Fall verschieben …');
  await expect(box).toContainText(`${CS}/Solved/77/`);
  await box.getByLabel(/Papierkorb/).check();
  await page.locator('#move-go').click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  all = await files(page);
  expect(inside(all, `${CS}/_Papierkorb/Solved/77`)).toEqual(names);
  expect(inside(all, `${CS}/Solved/77`)).toEqual([]);
  await expect(page.locator('#recent-cases .link', { hasText: '77' })).toHaveCount(0);

  await fileMenu(page, 'Papierkorb und Umzüge …');
  await expect(page.locator('#moves-trashed > li')).toContainText('CS 77');
  await page.locator('#moves-restore-0').click();
  await expect(page.locator('#moves-trashed')).toHaveCount(0);
  all = await files(page);
  expect(inside(all, `${CS}/Solved/77`)).toEqual(names);
  expect(inside(all, `${CS}/_Papierkorb`)).toEqual([]);
  await page.locator('#moves-close').click();
  await expect(page.locator('#recent-cases .link', { hasText: '77' })).toHaveCount(1);
  await clean(page, watch);
});

test('a move that dies while it copies leaves the case where it was; the rest is shown and settled', async ({ page }) => {
  const watch = await start(page, REPO);
  await page.locator('#recent-cases .link', { hasText: '77' }).click();
  await caseRead(page);
  await fileMenu(page, 'Fall verschieben …');
  // the mark and one file are written, the next write fails (a disk that is full, a stick pulled out)
  await page.evaluate(() => {
    let n = 0;
    (window as unknown as { __writeGate?: () => Promise<void> }).__writeGate = async () => {
      if (++n === 3) throw Object.assign(new Error('the disk is full'), { name: 'QuotaExceededError' });
    };
  });
  await page.locator('#move-case').getByLabel('Solved').check();
  await page.locator('#move-go').click();
  await expect(page.locator('#move-error')).toContainText('Nicht verschoben.');
  await expect(page.locator('#move-go')).toBeEnabled();
  let all = await files(page);
  expect(inside(all, `${CS}/Open/77`)).toEqual(names);
  expect(inside(all, `${CS}/Solved/77`)).toContain('.casedesk-incoming.json');
  await page.evaluate(() => delete (window as unknown as { __writeGate?: unknown }).__writeGate);
  await page.locator('#move-cancel').click();

  await fileMenu(page, 'Papierkorb und Umzüge …');
  await expect(page.locator('#moves-stopped > li')).toHaveCount(1);
  await expect(page.locator('#moves-stopped > li')).toContainText(`${CS}/Solved/77/`);
  await page.locator('#moves-settle-0').click();
  await expect(page.locator('#moves-stopped')).toHaveCount(0);
  all = await files(page);
  expect(inside(all, `${CS}/Open/77`)).toEqual(names);
  expect(inside(all, `${CS}/Solved/77`)).toEqual([]);
  await page.locator('#moves-close').click();
  await clean(page, watch);
});

test('a file Chrome refuses to make: the case is not moved, the file is named, nothing is left of the copy', async ({ page }) => {
  const watch = await start(page, { ...REPO, [`${CS}/Open/77/Research/Portal.url`]: '[InternetShortcut]' });
  await page.locator('#recent-cases .link', { hasText: '77' }).click();
  await caseRead(page);
  await fileMenu(page, 'Fall verschieben …');
  await page.evaluate(async () => {
    const root = await (window as unknown as { showDirectoryPicker(): Promise<object> }).showDirectoryPicker();
    const proto = Object.getPrototypeOf(root) as { getFileHandle(name: string, o?: { create?: boolean }): Promise<unknown> };
    const make = proto.getFileHandle;
    proto.getFileHandle = async function (name: string, o?: { create?: boolean }) {
      if (o?.create && name.endsWith('.url')) throw new TypeError('Name is not allowed.');
      return make.call(this, name, o);
    };
  });
  await page.locator('#move-case').getByLabel('Solved').check();
  await page.locator('#move-go').click();
  await expect(page.locator('#move-error')).toContainText('Research/Portal.url');
  await expect(page.locator('#move-error')).toContainText('liegt unverändert am alten Ort');
  const all = await files(page);
  expect(inside(all, `${CS}/Open/77`)).toEqual([...names, 'Research/Portal.url'].sort());
  expect(inside(all, `${CS}/Solved/77`)).toEqual([]);
  await page.locator('#move-cancel').click();
  await clean(page, watch);
});

test('a move that was decided but not cleaned up is named on the start page and finished from there', async ({ page }) => {
  const mark = JSON.stringify({ kind: 'casedesk-web.case_move', role: 'outgoing', from: ['Cases', 'CS', 'Open'], to: ['Cases', 'CS', 'Solved'], at: '2026-01-05T12:00:00Z' });
  const tree = { ...under(`${CS}/Solved/77`), ...under(`${CS}/Open/77`, { 'Notes.md': CASE['Notes.md'], 'late.md': 'written after the copy\n', '.casedesk-outgoing.json': mark }) };
  const watch = await start(page, tree);
  // Chrome answers the question for the write permission in a task of its own, not within the click
  await page.evaluate(async () => {
    const root = await (window as unknown as { showDirectoryPicker(): Promise<object> }).showDirectoryPicker();
    const proto = Object.getPrototypeOf(root) as Record<string, unknown>;
    let asked = false;
    proto.queryPermission = async (o?: { mode?: string }) => (o?.mode === 'readwrite' && !asked ? 'prompt' : 'granted');
    proto.requestPermission = async () => {
      await new Promise((r) => setTimeout(r, 30));
      asked = true;
      return 'granted';
    };
  });
  // one case, at its new place; the rest at the old one is no case
  await expect(page.locator('#recent-cases .link', { hasText: '77' })).toHaveCount(1);
  await expect(page.locator('#moving-notice')).toBeVisible();
  await page.locator('#moving-show').click();
  await expect(page.locator('#moves-stopped > li')).toContainText(`${CS}/Open/77/`);
  await page.locator('#moves-settle-0').click();
  // what the copy does not hold stays, with the mark, and is named
  await expect(page.locator('#status')).toContainText('late.md');
  const all = await files(page);
  expect(inside(all, `${CS}/Solved/77`)).toEqual(names);
  expect(inside(all, `${CS}/Open/77`)).toEqual(['.casedesk-outgoing.json', 'late.md']);
  await page.locator('#moves-close').click();
  await clean(page, watch);
});

test('after a move the page asks what :Case close asks: the solution or the outcome, and the department of a case handed on', async ({ page }) => {
  const SAP = 'Cases/SAP_Support/Cases';
  const tree = { ...REPO, ...under(`${SAP}/Open/88`, { ...CASE, '.case.json': JSON.stringify({ case: '88', title: 'Ein zweiter erfundener Fall' }) }) };
  const watch = await start(page, tree);
  await page.locator('#recent-cases .link', { hasText: '77' }).click();
  await caseRead(page);
  await fileMenu(page, 'Fall verschieben …');
  await page.locator('#move-case').getByLabel('Solved').check();
  await page.locator('#move-go').click();

  // filed away without a solution: write it now, or say why there is none
  const ask = page.locator('#outcome-ask');
  await expect(ask).toBeVisible();
  await expect(page.locator('#dialog h2')).toHaveText('Fall 77 ist Solved');
  await expect(page.locator('#outcome-solution')).toBeVisible();
  await expect(page.locator('#outcome-route')).toHaveCount(0);
  await expect(page.locator('#outcome-later')).toBeFocused();
  expect(await new AxeBuilder({ page }).include('#dialog').analyze().then((r) => r.violations)).toEqual([]);
  const outcome = (await page.locator('#outcome-0').textContent())!;
  await page.locator('#outcome-0').click();
  await expect(page.locator('#outcome-plan pre')).toContainText('"outcome":');
  // nothing is written before the button
  expect(JSON.parse((await files(page))[`${CS}/Solved/77/.case.json`]!).outcome).toBeUndefined();
  await page.locator('#outcome-write').click();
  await expect(page.locator('#status')).toContainText(`77: ${outcome} festgehalten.`);
  expect(JSON.parse((await files(page))[`${CS}/Solved/77/.case.json`]!)).toEqual({ case: '77', title: 'Ein erfundener Fall', outcome });

  // a case whose outcome is recorded is not asked again: back to Open (nothing to ask there), then to Closed
  for (const to of [/Open/, 'Closed']) {
    await fileMenu(page, 'Fall verschieben …');
    await page.locator('#move-case').getByLabel(to).check();
    await page.locator('#move-go').click();
    await expect(page.locator('#status')).toContainText('Fall 77 liegt jetzt unter');
    await expect(page.locator('#dialog')).not.toBeVisible();
  }

  // a case handed on: the department, through the form of Route setzen
  await fileMenu(page, 'Startseite');
  await page.locator('#recent-cases .link', { hasText: '88' }).click();
  await caseRead(page);
  await fileMenu(page, 'Fall verschieben …');
  await page.locator('#move-case').getByLabel('Reassigned').check();
  await page.locator('#move-go').click();
  await expect(page.locator('#dialog h2')).toHaveText('Fall 88 ist Reassigned');
  await expect(page.locator('#outcome-solution')).toHaveCount(0);
  await page.locator('#outcome-route').click();
  await page.locator('#route-target').selectOption('PSO');
  await page.getByRole('button', { name: 'Prüfen …' }).click();
  await page.locator('#route-write').click();
  await expect(page.locator('#status')).toContainText('Weitergegeben an PSO.');
  expect(JSON.parse((await files(page))[`${SAP}/Reassigned/88/.case.json`]!).routed_to).toBe('PSO');
  await clean(page, watch);
});

test('later is an answer: the case stays as it is, and the trash asks nothing', async ({ page }) => {
  const watch = await start(page, REPO);
  await page.locator('#recent-cases .link', { hasText: '77' }).click();
  await caseRead(page);
  await fileMenu(page, 'Fall verschieben …');
  await page.locator('#move-case').getByLabel('Solved').check();
  await page.locator('#move-go').click();
  // the question comes once the move is over: only then is there a state to compare with
  await expect(page.locator('#outcome-later')).toBeVisible();
  const before = (await files(page))[`${CS}/Solved/77/.case.json`];
  expect(before).toBeDefined();
  await page.locator('#outcome-later').click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  expect((await files(page))[`${CS}/Solved/77/.case.json`]).toBe(before);
  // the move itself is still what the status says
  await expect(page.locator('#status')).toContainText(`Fall 77 liegt jetzt unter ${CS}/Solved/77/`);
  await fileMenu(page, 'Fall verschieben …');
  await page.locator('#move-case').getByLabel(/Papierkorb/).check();
  await page.locator('#move-go').click();
  await expect(page.locator('#recent-cases .link', { hasText: '77' })).toHaveCount(0);
  await expect(page.locator('#dialog')).not.toBeVisible();
  await clean(page, watch);
});

test('a move that runs in another tab holds this one off; nothing is written', async ({ page, context }) => {
  const watch = await start(page, REPO);
  await page.locator('#recent-cases .link', { hasText: '77' }).click();
  await caseRead(page);
  // the lock a second tab of the page holds while it moves a case: tabs of a file:// page share it
  const other = await context.newPage();
  await other.goto(pageUrl('casedesk.html'));
  await other.evaluate(() => new Promise<void>((held) => void navigator.locks.request('casedesk-case-move', () => (held(), new Promise(() => {})))));
  await fileMenu(page, 'Fall verschieben …');
  await page.locator('#move-case').getByLabel('Solved').check();
  await page.locator('#move-go').click();
  await expect(page.locator('#move-error')).toContainText('Ein anderer Umzug läuft gerade');
  expect(Object.keys(await files(page)).sort()).toEqual(Object.keys(REPO).sort());
  await page.locator('#move-cancel').click();
  await clean(page, watch);
});

test('a file held open after the decision: the page says the case has moved, not that it has not', async ({ page }) => {
  const watch = await start(page, REPO);
  await page.locator('#recent-cases .link', { hasText: '77' }).click();
  await caseRead(page);
  await fileMenu(page, 'Fall verschieben …');
  await page.evaluate(async () => {
    const root = await (window as unknown as { showDirectoryPicker(): Promise<object> }).showDirectoryPicker();
    const proto = Object.getPrototypeOf(root) as { removeEntry(name: string, o?: { recursive?: boolean }): Promise<void> };
    const remove = proto.removeEntry;
    proto.removeEntry = async function (name: string, o?: { recursive?: boolean }) {
      if (name === 'trace.log') throw new DOMException('held open', 'NoModificationAllowedError');
      return remove.call(this, name, o);
    };
  });
  await page.locator('#move-case').getByLabel(/Papierkorb/).check();
  await page.locator('#move-go').click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#status')).toContainText(`Fall 77 liegt jetzt unter ${CS}/_Papierkorb/Open/77/`);
  await expect(page.locator('#status')).toContainText('ließ sich nicht ganz entfernen');
  expect(inside(await files(page), `${CS}/_Papierkorb/Open/77`)).toEqual(names);
  // the rest under Open is not the case any more: it is in no list, and the start page names the move
  await expect(page.locator('#recent-cases .link', { hasText: '77' })).toHaveCount(0);
  await expect(page.locator('#moving-notice')).toBeVisible();
  await clean(page, watch);
});
