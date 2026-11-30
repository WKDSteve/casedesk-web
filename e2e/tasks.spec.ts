// casedesk.html and the tasks of a case: the context menu's section Tasks hands a follow-up task, a line naming a file,
// a checklist entry to tasks-web over the browser's channel (`tasks-web.handoff`) and lists the case's tasks. tasks-web is
// played by a second tab of a page from disk (the same origin `file://`), which answers as handoff.ts in tasks-desktop
// does and records what it was handed. Every name and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';

const CASE = {
  '.case.json': JSON.stringify({ case: '300001', title: 'Login fails after update', company: 'Beispielwerk Nord GmbH', name: 'Rick Roe', priority: 'P3' }),
  'Notes.md': 'see TOSCA-12345',
  'assets/00_a/log.txt': 'the first text',
};

/** The other tab, as tasks-web with the vault `tricentis-vault` open; `got` is what it was handed. */
async function fakeTasksWeb(other: Page) {
  await other.goto(pageUrl('probe.html'));
  await other.evaluate(() => {
    const w = window as unknown as { __got: unknown[] };
    w.__got = [];
    const c = new BroadcastChannel('tasks-web.handoff');
    const reply = (id: unknown, body: Record<string, unknown>) =>
      c.postMessage({ schema: 'tasks-handoff/1', to: 'casedesk-web', from: 'tasks-web', id, ...body });
    c.addEventListener('message', (ev) => {
      const d = ev.data as Record<string, unknown>;
      if (d['to'] !== 'tasks-web') return;
      w.__got.push(d);
      if (d['type'] === 'hello') reply(d['id'], { type: 'here', vault: 'tricentis-vault', writable: true });
      if (d['type'] === 'read' && d['what'] === 'case_tasks')
        reply(d['id'], { type: 'answer', ok: true, data: { tasks: [{ id: 'SAP-Support/log-pruefen', title: 'Log prüfen', status: 'open', etag: 'e1', tags: ['sap-300001'] }] } });
      if (d['type'] === 'read' && d['what'] === 'checklists')
        reply(d['id'], { type: 'answer', ok: true, data: { lists: [{ id: '_list-support', title: 'Support', open: 1, total: 2 }] } });
      if (d['type'] === 'ops') reply(d['id'], { type: 'answer', ok: true, data: { id: 'SAP-Support/x' } });
    });
  });
  return () => other.evaluate(() => (window as unknown as { __got: Record<string, unknown>[] }).__got);
}

async function openCase(page: Page) {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '300001-folder', tree: CASE });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  return watch;
}

test('a follow-up task: the area asked once, the case title refused, private words warned, then handed to tasks-web', async ({ page, context }) => {
  const got = await fakeTasksWeb(await context.newPage());
  const watch = await openCase(page);

  // the context menu of a file, from the keyboard (Shift+F10 comes as contextmenu)
  await page.locator('#tree').getByRole('button', { name: 'log.txt', exact: true }).focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.locator('#context-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Datei an eine Task hängen …' })).toBeEnabled();
  await menu.getByRole('menuitem', { name: 'Neue Task zu diesem Fall …' }).click();

  const d = page.locator('#dialog');
  await expect(d.locator('#task-area-case')).toBeVisible();
  await d.locator('#task-title').fill('Login fails after update');
  await d.locator('#task-send').click();
  await expect(d).toContainText('Titel des Falls');

  await d.locator('#task-title').fill('Rückfrage an Rick bei Beispielwerk');
  await d.locator('#task-kind').selectOption('rueckfrage');
  await d.locator('#task-wait').selectOption('wartet-kunde');
  await d.locator('#task-send').click();
  await expect(d.locator('#task-hits')).toContainText('beispielwerk');
  await expect(d.locator('#task-hits')).toContainText('rick');
  await expect(d.locator('#task-send')).toHaveText('Trotzdem senden');
  await d.locator('#task-send').click();
  await expect(d).not.toBeVisible();

  await expect.poll(async () => (await got()).filter((m) => m['type'] === 'ops').length).toBe(1);
  const ops = (await got()).find((m) => m['type'] === 'ops') as { op: Record<string, unknown>; remind: string };
  expect(ops.op).toMatchObject({ op: 'new', area: 'SAP-Support', title: 'Rückfrage an Rick bei Beispielwerk' });
  expect((ops.op['fields'] as { tags: string[] }).tags).toEqual(['sap-300001', 'rueckfrage', 'wartet-kunde', 'p3']);
  expect(ops.op['body']).toContain('- TOSCA-12345');
  expect(ops.op['body']).not.toContain('Login fails');
  expect(ops.remind).toBe('+5d');
  await expect(page.locator('#status')).toContainText('geschrieben (SAP-Support/x)');

  // the line naming the file goes into the notes of a task of the case (the area is known now)
  await page.locator('#tree li.file').first().click({ button: 'right' });
  await page.locator('#context-menu').getByRole('menuitem', { name: 'Datei an eine Task hängen …' }).click();
  await expect(d.locator('.task-line')).toHaveText('Datei im Fall `sap-300001`: `assets/00_a/log.txt`');
  await d.locator('#attach-send').click();
  await expect.poll(async () => (await got()).filter((m) => m['type'] === 'ops').length).toBe(2);
  expect((await got()).filter((m) => m['type'] === 'ops')[1]).toMatchObject({
    op: { op: 'append_note', id: 'SAP-Support/log-pruefen', text: 'Datei im Fall `sap-300001`: `assets/00_a/log.txt`', if_match: 'e1' },
  });

  // a checklist entry with the file named under its text
  await page.locator('#tree li.file').first().click({ button: 'right' });
  await page.locator('#context-menu').getByRole('menuitem', { name: 'An Checkliste senden …' }).click();
  await d.locator('#entry-text').fill('erst lesen');
  await d.locator('#entry-send').click();
  await expect.poll(async () => (await got()).filter((m) => m['type'] === 'ops').length).toBe(3);
  expect((await got()).filter((m) => m['type'] === 'ops')[2]).toMatchObject({
    op: { op: 'entry_add', list: '_list-support', title: 'log.txt', tags: ['sap-300001'], body: 'erst lesen\n\n- Datei im Fall `sap-300001`: `assets/00_a/log.txt`\n' },
  });

  // the tasks of the case, from the menu Fall
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Tasks des Falls zeigen' }).click();
  await expect(d.locator('#case-tasks')).toContainText('SAP-Support/log-pruefen');

  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db).toBe(OWN_DB);
    for (const s of ['Rückfrage', 'Beispielwerk', 'erst lesen', 'TOSCA']) expect(w.json).not.toContain(s);
  }
});

test('without tasks-web the page says so and offers to open it; nothing is sent', async ({ page }) => {
  const watch = await openCase(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Neue Task zu diesem Fall …' }).click();
  const d = page.locator('#dialog');
  await expect(d).toContainText('tasks-web ist nicht offen');
  await expect(d.locator('#tasks-url')).toHaveValue('../tasks-web/tasks.html');
  await d.locator('.close').click();
  await expect(d).not.toBeVisible();
  expect(watch.requests).toEqual([]);
});
