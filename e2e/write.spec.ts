// casedesk.html writing into a case folder (in memory, `fakeCase` with `writable`): a picture zoomed, a new file,
// files added and dropped (never written over), a file removed to the case's trash and back, a picture marked and saved
// as a copy, a whiteboard in the format of tasks-desktop. Throughout: no request, no violation of the policy, nothing
// of a file in the browser's storage. Every name and text is invented.

import { expect, test, type Page } from '@playwright/test';
import { caseRead, fakeCase, idbWrites, OWN_DB, pageUrl, spyOnIndexedDb, violations, watchPage } from './page';
// @ts-expect-error a plain JavaScript module of this repository
import { asTree, pngOf } from '../test/office-fixtures.mjs';

/** A white picture of 40 x 30, large enough to draw on. */
const SHOT = pngOf(40, 30);

const CASE = {
  '.case.json': JSON.stringify({ case: '300001' }),
  'assets/a.txt': 'the first text',
  'assets/sub/b.txt': 'in a subfolder',
  'assets/shot.png': asTree(SHOT),
};

const SECRETS = ['the first text', 'in a subfolder', 'Hallo', 'dropped text', 'added'];

async function openAssets(page: Page, opts: { noMove?: boolean; moveFails?: boolean; delayMs?: number; extra?: Record<string, unknown> } = {}) {
  await spyOnIndexedDb(page);
  const { extra, ...rest } = opts;
  await fakeCase(page, { name: '300001-folder', tree: { ...CASE, ...extra }, writable: true, ...rest });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  // the menu is built when it opens: the case must be open by then
  await expect(page.locator('#where')).not.toBeEmpty();
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  return watch;
}

async function clean(page: Page, watch: Awaited<ReturnType<typeof watchPage>>) {
  expect(watch.requests, 'requests that left the page').toEqual([]);
  expect(watch.errors, 'errors of the page').toEqual([]);
  expect(await violations(page), 'violations of the policy').toEqual([]);
  for (const w of await idbWrites(page)) {
    expect(w.db).toBe(OWN_DB);
    for (const s of SECRETS) expect(w.json).not.toContain(s);
  }
}

const preview = (page: Page, name: string) => page.locator('#tree').getByRole('button', { name, exact: true }).click();
const caseFiles = (page: Page) => page.evaluate(() => (window as unknown as { __caseFiles(): Record<string, string> }).__caseFiles());
const caseBytes = (page: Page, path: string) => page.evaluate((p) => (window as unknown as { __caseBytes(p: string): number[] }).__caseBytes(p), path);

test('a file opened while the case is read again after a write stays the one shown', async ({ page }) => {
  const watch = await openAssets(page, { delayMs: 150 });
  await expect(page.locator('#tree').getByRole('button', { name: 'a.txt', exact: true })).toBeVisible({ timeout: 15_000 });
  await page.locator('#new-file').click();
  await page.locator('#new-name').fill('Notiz');
  await page.locator('#new-save').click();
  await expect(page.locator('#message')).toContainText('angelegt');
  await preview(page, 'a.txt');
  // the new file is listed once the case is read; the file chosen meanwhile is still the one shown
  await expect(page.locator('#tree').getByRole('button', { name: 'Notiz.md', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#tree .link[aria-current]')).toHaveText('a.txt');
  await expect(page.locator('#asset-preview h2')).toHaveText('a.txt');
  await clean(page, watch);
});

test('a picture zooms: buttons, keys, fit', async ({ page }) => {
  const watch = await openAssets(page);
  await preview(page, 'shot.png');
  await expect(page.locator('.zoom-level')).toHaveText('100 %');
  await page.locator('#zoom-in').click();
  await expect(page.locator('.zoom-level')).toHaveText('125 %');
  await page.locator('.zoom-box').focus();
  await page.keyboard.press('+');
  await expect(page.locator('.zoom-level')).toHaveText('156 %');
  await page.keyboard.press('-');
  await page.keyboard.press('-');
  await expect(page.locator('.zoom-level')).toHaveText('100 %');
  await page.locator('#zoom-in').click();
  await page.locator('.zoom-box').focus();
  await page.keyboard.press('0');
  await expect(page.locator('.zoom-level')).toHaveText('100 %');
  await clean(page, watch);
});

test('a new file, files added and dropped, never written over; removed to the trash and back', async ({ page }) => {
  const watch = await openAssets(page);
  const steps = await page.evaluate(() => history.length);

  // a new Markdown file, written and shown
  await page.locator('#new-file').click();
  await page.locator('#new-name').fill('Notiz');
  await page.locator('#new-text').fill('# Hallo\n\n- [ ] eins\n- [x] zwei');
  await page.locator('#new-save').click();
  await expect.poll(async () => (await caseFiles(page))['assets/Notiz.md']).toBe('# Hallo\n\n- [ ] eins\n- [x] zwei');
  await expect(page.locator('#doc-body h3')).toHaveText('Hallo');
  // the assets read again after the write are no step of the history, and still the case's: Back goes to the case
  expect(await page.evaluate(() => history.length)).toBe(steps);
  expect(await page.evaluate(() => [history.state?.view, history.state?.file, Boolean(history.state?.token)])).toEqual(['assets', 'Notiz.md', true]);
  await page.goBack();
  await expect(page.locator('#logs')).toBeVisible();
  await page.goForward();
  await expect(page.locator('#tab-assets')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tree [aria-current="true"]')).toHaveText('Notiz.md');

  // the same name again: a new file beside it, the first one unchanged
  await page.locator('#new-file').click();
  await page.locator('#new-name').fill('Notiz');
  await page.locator('#new-text').fill('second');
  await page.locator('#new-save').click();
  await expect.poll(async () => (await caseFiles(page))['assets/Notiz-2.md']).toBe('second');
  expect((await caseFiles(page))['assets/Notiz.md']).toBe('# Hallo\n\n- [ ] eins\n- [x] zwei');

  // JSON is checked, and saved all the same; into a subfolder
  await page.locator('#new-file').click();
  await page.locator('#new-name').fill('data');
  await page.locator('#new-kind').selectOption('json');
  await page.locator('#new-where').selectOption('assets/sub');
  await page.locator('#new-text').fill('{"a": }');
  await expect(page.locator('#new-problem')).toContainText('Kein gültiges JSON');
  await page.locator('#new-save').click();
  await expect.poll(async () => (await caseFiles(page))['assets/sub/data.json']).toBe('{"a": }');

  // a dialog with typing asks before it drops it
  await page.locator('#new-file').click();
  await page.locator('#new-text').fill('draft');
  await page.keyboard.press('Escape');
  await expect(page.locator('.discard')).toBeVisible();
  await page.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(page.locator('#dialog')).not.toBeVisible();

  // files from the picker: a taken name gets a number
  await page.locator('#add-input').setInputFiles([{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('added') }]);
  await expect.poll(async () => (await caseFiles(page))['assets/a-2.txt']).toBe('added');
  expect((await caseFiles(page))['assets/a.txt']).toBe('the first text');

  // a drop
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['dropped text'], 'dropped.txt', { type: 'text/plain' }));
    const target = document.querySelector('.assets')!;
    target.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect.poll(async () => (await caseFiles(page))['assets/dropped.txt']).toBe('dropped text');

  // removed: asked first, then in the trash with its path
  await preview(page, 'a.txt');
  await page.locator('#as-remove').click();
  await expect(page.locator('#dialog')).toContainText('Papierkorb');
  await page.locator('#remove-go').click();
  await expect.poll(async () => Object.keys(await caseFiles(page)).filter((p) => p.endsWith('/a.txt'))).toEqual(['_Papierkorb/assets/a.txt']);
  await page.locator('#tab-trash').click();
  await preview(page, 'a.txt');
  await page.locator('#as-restore').click();
  await expect.poll(async () => (await caseFiles(page))['assets/a.txt']).toBe('the first text');
  expect(Object.keys(await caseFiles(page)).some((p) => p.startsWith('_Papierkorb/assets/a.txt'))).toBe(false);

  await clean(page, watch);
});

test('without move a file is copied to the trash first and then removed', async ({ page }) => {
  const watch = await openAssets(page, { noMove: true });
  await preview(page, 'b.txt');
  await page.locator('#as-remove').click();
  await page.locator('#remove-go').click();
  await expect.poll(async () => Object.keys(await caseFiles(page)).filter((p) => p.endsWith('b.txt'))).toEqual(['_Papierkorb/assets/sub/b.txt']);
  expect((await caseFiles(page))['_Papierkorb/assets/sub/b.txt']).toBe('in a subfolder');
  await clean(page, watch);
});

test('a picture is marked and saved as a copy beside it; what is blacked out is gone in the copy', async ({ page }) => {
  const watch = await openAssets(page);
  await preview(page, 'shot.png');
  await page.locator('#as-mark').click();
  await page.getByLabel('Schwärzen').check();
  const canvas = page.locator('.mark-canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 0.1, box.y + 0.1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 0.1, box.y + box.height - 0.1);
  await page.mouse.up();
  await page.locator('#mark-save').click();
  await expect.poll(async () => Object.keys(await caseFiles(page))).toContain('assets/shot.markiert.png');
  expect(await caseBytes(page, 'assets/shot.png')).toEqual(Array.from(SHOT));
  const pixel = await page.evaluate(async () => {
    const bytes = (window as unknown as { __caseBytes(p: string): number[] }).__caseBytes('assets/shot.markiert.png');
    const bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    return Array.from(ctx.getImageData(20, 15, 1, 1).data);
  });
  expect(pixel).toEqual([0, 0, 0, 255]);
  await clean(page, watch);
});

test('marking a picture as on the board of tasks-desktop: its tool names, the eraser takes whole marks, Ctrl+Z and Ctrl+Y', async ({ page }) => {
  // a picture of 400 x 300: the eraser reaches 10 pixels of the screen, on 40 x 30 that would be nearly all of it
  const watch = await openAssets(page, { extra: { 'assets/wide.png': asTree(pngOf(400, 300)) } });
  await preview(page, 'wide.png');
  await page.locator('#as-mark').click();
  const tools = page.getByRole('group', { name: 'Werkzeug' }).getByRole('radio');
  const names = await tools.evaluateAll((els) => els.map((el) => el.parentElement!.textContent!.trim()));
  expect(names).toEqual(['Stift', 'Textmarker', 'Rechteck', 'Pfeil', 'Text', 'Schwärzen', 'Radierer']);
  await expect(page.locator('#mark-undo')).toHaveAttribute('aria-keyshortcuts', 'Control+Z');
  const canvas = page.locator('.mark-canvas');
  const box = (await canvas.boundingBox())!;
  // fx, fy are fractions of the picture; (200, 150) is on the bar, (40, 150) on the frame's left edge
  const pt = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
  const drag = async (a: readonly [number, number], b: readonly [number, number]) => {
    await page.mouse.move(...a);
    await page.mouse.down();
    await page.mouse.move(...b, { steps: 4 });
    await page.mouse.up();
  };
  const pixel = (x: number, y: number) =>
    canvas.evaluate((c: HTMLCanvasElement, [px, py]) => Array.from(c.getContext('2d')!.getImageData(px, py, 1, 1).data), [x, y]);
  const plain = await pixel(200, 150);
  const black = [0, 0, 0, 255];
  const bar = () => pixel(200, 150);
  const edge = () => pixel(40, 150);

  // a black bar over the middle, a frame around it
  await page.getByLabel('Schwärzen').check();
  await drag(pt(0.4, 0.4), pt(0.6, 0.6));
  await page.getByLabel('Rechteck').check();
  await drag(pt(0.1, 0.1), pt(0.9, 0.9));
  expect(await bar()).toEqual(black);
  expect(await edge()).not.toEqual(plain);

  // the eraser inside the frame but off the bar takes nothing; on the bar it takes the bar, the frame stays
  await page.getByLabel('Radierer').check();
  await page.mouse.click(...pt(0.25, 0.3));
  expect(await bar()).toEqual(black);
  expect(await edge()).not.toEqual(plain);
  await page.mouse.click(...pt(0.5, 0.5));
  expect(await bar()).toEqual(plain);
  expect(await edge()).not.toEqual(plain);

  // Ctrl+Z brings the bar back, Ctrl+Y and Ctrl+Shift+Z take it away again
  await page.keyboard.press('Control+z');
  expect(await bar()).toEqual(black);
  await page.keyboard.press('Control+y');
  expect(await bar()).toEqual(plain);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+Shift+z');
  expect(await bar()).toEqual(plain);

  // on the frame's edge the eraser takes the frame; undone twice, both are back
  await page.mouse.click(...pt(0.1, 0.5));
  expect(await edge()).toEqual(plain);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect(await bar()).toEqual(black);
  expect(await edge()).not.toEqual(plain);

  // in the text field Ctrl+Z is the field's own: the frame (the last mark) stays
  await page.locator('#mark-text').fill('abc');
  await page.locator('#mark-text').press('Control+z');
  expect(await edge()).not.toEqual(plain);

  await page.locator('#mark-save').click();
  await expect.poll(async () => Object.keys(await caseFiles(page))).toContain('assets/wide.markiert.png');
  await clean(page, watch);
});

/** The next call `ink` with the op the page names in `__slowInk` reaches the core 0.8 s late (once). */
async function slowInk(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __slowInk?: string };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, msg: unknown, transfer?: unknown) {
      const m = msg as { type?: string; method?: string; request?: string };
      if (w.__slowInk && m?.type === 'call' && m.method === 'ink' && m.request?.includes(`"op":"${w.__slowInk}"`)) {
        w.__slowInk = undefined;
        setTimeout(() => post.call(this, msg, transfer as Transferable[]), 800);
        return;
      }
      return post.call(this, msg, transfer as Transferable[]);
    } as typeof Worker.prototype.postMessage;
  });
}

test('a whiteboard stroke still in the core: it stays on its page, and closing asks first', async ({ page }) => {
  await slowInk(page);
  const watch = await openAssets(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Whiteboard …' }).click();
  await page.locator('#board-new').click();
  const canvas = page.locator('.ink-canvas');
  const stroke = async () => {
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
    await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(box.x + box.width * (0.2 + i * 0.05), box.y + box.height * 0.3);
    await page.mouse.up();
  };
  // a new page right after lifting the pen, while the stroke before is still in the core (the second one waits its
  // turn): both stay on page 1
  await page.evaluate(() => ((window as unknown as { __slowInk?: string }).__slowInk = 'path'));
  await stroke();
  await stroke();
  await page.locator('#ink-page').click();
  await page.locator('#ink-save').click();
  const boardFile = async () => Object.keys(await caseFiles(page)).find((p) => /^Research\/Whiteboard\/board-[\d-]+\.ink\.json$/.test(p));
  await expect.poll(boardFile).toBeTruthy();
  const pages = JSON.parse((await caseFiles(page))[(await boardFile())!]).pages;
  expect(pages.map((p: { strokes: unknown[] }) => p.strokes.length)).toEqual([2, 0]);
  // closing while a stroke is still in the core asks, as with any change not saved
  await page.evaluate(() => ((window as unknown as { __slowInk?: string }).__slowInk = 'path'));
  await stroke();
  await page.keyboard.press('Escape');
  await expect(page.locator('.discard')).toBeVisible();
  await page.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  await clean(page, watch);
});

test('a whiteboard: drawn, saved in the format of tasks-desktop with its preview, opened again, erased', async ({ page }) => {
  // the eraser's call reaches the core 0.8 s late (once, when the test says so): Ctrl+Z and Save right after
  // lifting the pen wait for it (a race the CI once lost)
  await slowInk(page);
  const watch = await openAssets(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Whiteboard …' }).click();
  await page.locator('#board-new').click();
  const canvas = page.locator('.ink-canvas');
  let box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width * (0.2 + i * 0.04), box.y + box.height * (0.3 + i * 0.02));
  await page.mouse.up();
  await page.locator('#ink-save').click();
  const boardFile = async () => Object.keys(await caseFiles(page)).find((p) => /^Research\/Whiteboard\/board-[\d-]+\.ink\.json$/.test(p));
  await expect.poll(boardFile).toBeTruthy();
  const name = (await boardFile())!;
  const files = await caseFiles(page);
  const board = JSON.parse(files[name]);
  expect(board.schema).toBe('tasks-ink/1');
  expect(board.pages[0].strokes).toHaveLength(1);
  expect(board.pages[0].strokes[0]).toMatchObject({ tool: 'pen', color: 'text', width: 6 });
  expect(files[name.replace('.ink.json', '.svg')]).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[\s\S]*<path d="M/);
  await page.locator('#dialog .close').click();
  await expect(page.locator('.board-card')).toHaveCount(1);
  await expect(page.locator('.board-card img')).toHaveAttribute('src', /^blob:/);

  // opened again: the eraser takes the stroke away
  await page.locator('.board-card .link').click();
  await page.getByLabel('Radierer').check();
  await page.evaluate(() => ((window as unknown as { __slowInk?: string }).__slowInk = 'erase'));
  box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
  await page.mouse.up();
  const strokes = async () => JSON.parse((await caseFiles(page))[name]).pages[0].strokes.length;
  // Ctrl+Z brings the stroke back, Ctrl+Y takes it away again (the keys of tasks-desktop's board)
  await page.keyboard.press('Control+z');
  await page.locator('#ink-save').click();
  await expect.poll(strokes).toBe(1);
  await page.keyboard.press('Control+y');
  await page.locator('#ink-save').click();
  await expect.poll(strokes).toBe(0);
  await clean(page, watch);
});

test('a whiteboard zooms and moves; a rectangle and an arrow are drawn as strokes where the board was', async ({ page }) => {
  const watch = await openAssets(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: 'Whiteboard …' }).click();
  await page.locator('#board-new').click();
  const canvas = page.locator('.ink-canvas');
  const box = (await canvas.boundingBox())!;
  const drag = async (fx0: number, fy0: number, fx1: number, fy1: number) => {
    await page.mouse.move(box.x + box.width * fx0, box.y + box.height * fy0);
    await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(box.x + box.width * (fx0 + ((fx1 - fx0) * i) / 5), box.y + box.height * (fy0 + ((fy1 - fy0) * i) / 5));
    await page.mouse.up();
  };
  // zoomed in around the middle: the canvas shows the board from (160, 100) at 125 %
  await page.locator('#ink-zoom-in').click();
  await expect(page.locator('#ink-zoom')).toHaveText('125 %');
  await page.getByLabel('Rechteck').check();
  await drag(0.25, 0.25, 0.75, 0.75);
  // moved by a tenth of the canvas to the left: the view starts 128 units further right, at x 288
  await page.getByLabel('Verschieben').check();
  await drag(0.55, 0.5, 0.45, 0.5);
  await page.getByLabel('Pfeil').check();
  await drag(0.25, 0.5, 0.5, 0.5);
  await page.locator('#ink-save').click();
  const boardFile = async () => Object.keys(await caseFiles(page)).find((p) => /^Research\/Whiteboard\/board-[\d-]+\.ink\.json$/.test(p));
  await expect.poll(boardFile).toBeTruthy();
  const strokes = JSON.parse((await caseFiles(page))[(await boardFile())!]).pages[0].strokes;
  expect(strokes).toHaveLength(3);
  for (const s of strokes) expect(s.tool).toBe('pen');
  const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(4);
  const [rect, shaft, head] = strokes.map((s: { points: number[] }) => s.points);
  near(rect[0], 480), near(rect[1], 300);
  near(rect.at(-3), 480), near(rect.at(-2), 300);
  near(Math.max(...rect.filter((_: number, i: number) => i % 3 === 0)), 1120);
  near(shaft[0], 288 + 320), near(shaft[1], 500);
  near(shaft.at(-3), 288 + 640);
  expect(head.length).toBeGreaterThan(6);
  // the whole board again
  await page.locator('#ink-fit').click();
  await expect(page.locator('#ink-zoom')).toHaveText('100 %');
  await clean(page, watch);
});

test('writing is allowed by a click: a drop asks first, then the file lands', async ({ page }) => {
  await spyOnIndexedDb(page);
  await fakeCase(page, { name: '300001-folder', tree: CASE, writable: true, askWrite: true });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['dropped text'], 'dropped.txt', { type: 'text/plain' }));
    document.querySelector('.assets')!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('#allow-write')).toBeVisible();
  expect(Object.keys(await caseFiles(page))).not.toContain('assets/dropped.txt');
  await page.locator('#allow-write').click();
  await expect.poll(async () => (await caseFiles(page))['assets/dropped.txt']).toBe('dropped text');
  await clean(page, watch);
});

test('a browser whose move fails: the file is copied to the trash and the original removed', async ({ page }) => {
  const watch = await openAssets(page, { moveFails: true });
  await preview(page, 'b.txt');
  await page.locator('#as-remove').click();
  await page.locator('#remove-go').click();
  await expect.poll(async () => Object.keys(await caseFiles(page)).filter((p) => p.endsWith('b.txt'))).toEqual(['_Papierkorb/assets/sub/b.txt']);
  await clean(page, watch);
});

test.describe('a zip of the case', () => {
  // @ts-expect-error a plain JavaScript module of this repository
  const fixtures = import('../test/office-fixtures.mjs');

  test('its members listed, each in its preview, a zip in the zip, refusals; unpacked into the case', async ({ page }) => {
    const { zipOf, asTree } = await fixtures;
    const DATE = (2026 - 1980) * 512 + 12 * 32 + 1;
    const inner = zipOf([['deep.txt', 'an invented line deep inside', true]]);
    const outer = zipOf([
      ['notes/hello.md', '# Hallo aus der ZIP\n\n- eins', true, { date: DATE, time: 9 * 2048 + 30 * 32 }],
      ['trace.txt', 'an invented trace line\n', true],
      ['inner.zip', inner, false],
      ['../evil.txt', 'never', false],
      ['secret.txt', 'xxxx', false, { flags: 1 }],
      // declares 10 bytes, holds 200: stopped while it is unpacked
      ['liar.txt', 'L'.repeat(200), true, { size: 10 }],
    ]);
    await spyOnIndexedDb(page);
    await fakeCase(page, { name: '300002-folder', tree: { ...CASE, 'assets/bundle.zip': asTree(outer) }, writable: true });
    const watch = await watchPage(page, 'casedesk.html');
    await page.goto(pageUrl('casedesk.html'));
    await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
    await page.locator('#pick').click();
    await expect(page.locator('#where')).not.toBeEmpty();
    await page.locator('#menubutton-case').click();
    await page.getByRole('menuitem', { name: /Assets/ }).click();
    await preview(page, 'bundle.zip');

    // the listing: folders, sizes, dates, the refused ones without a button, the unsafe name left out
    const tree = page.locator('#zip-tree');
    await expect(tree.locator('li.dir')).toHaveText(['notes/']);
    await expect(tree.locator('li.file button')).toHaveText(['inner.zip', 'liar.txt', 'hello.md', 'trace.txt']);
    await expect(tree.locator('li.file[data-path="notes/hello.md"]')).toContainText('2026-12-01 09:30');
    await expect(tree.locator('li.file[data-path="secret.txt"]')).toContainText('encrypted');
    await expect(page.locator('#zip-unsafe')).toContainText('1 Einträge ausgelassen');
    await expect(page.locator('#zip-unsafe')).toContainText('../evil.txt');

    // a member in its preview: Markdown drawn, a trail back to the zip
    await tree.getByRole('button', { name: 'hello.md' }).click();
    await expect(page.locator('#doc-body h3')).toHaveText('Hallo aus der ZIP');
    await expect(page.locator('#zip-crumbs li')).toHaveText(['bundle.zip', 'hello.md']);
    await expect(page.locator('#as-remove')).toHaveCount(0);
    await page.locator('#zip-crumbs').getByRole('button', { name: 'bundle.zip' }).click();
    // a text opens in the log viewer too
    await tree.getByRole('button', { name: 'trace.txt' }).click();
    await expect(page.locator('#asset-preview pre')).toHaveText('an invented trace line\n');
    await expect(page.locator('#as-log')).toHaveText('Im Log-Viewer öffnen');
    // one file unpacked: beside the zip
    await page.locator('#zip-unpack-one').click();
    await expect(page.locator('#message')).toContainText('1 von 1 Datei(en) entpackt nach assets/');
    expect((await caseFiles(page))['assets/trace.txt']).toBe('an invented trace line\n');
    await preview(page, 'bundle.zip');

    // a zip in the zip, a step deeper; back by the trail
    await tree.getByRole('button', { name: 'inner.zip' }).click();
    await expect(page.locator('#zip-crumbs li')).toHaveText(['bundle.zip', 'inner.zip']);
    await page.locator('#zip-tree').getByRole('button', { name: 'deep.txt' }).click();
    await expect(page.locator('#asset-preview pre')).toHaveText('an invented line deep inside');
    await page.locator('#zip-crumbs').getByRole('button', { name: 'bundle.zip' }).click();

    // a member that lies about its size is stopped while unpacked
    await page.locator('#zip-tree').getByRole('button', { name: 'liar.txt' }).click();
    await expect(page.locator('#message')).toContainText('liar.txt: nicht entpackt');
    await expect(page.locator('#message')).toContainText('ZIP-Bombe');

    // unpacked into the case: a folder beside the zip, the members' folders kept, never over a file
    await page.locator('#zip-unpack').click();
    await expect(page.locator('#message')).toContainText('nach assets/bundle/');
    const files = await caseFiles(page);
    expect(files['assets/bundle/notes/hello.md']).toBe('# Hallo aus der ZIP\n\n- eins');
    expect(files['assets/bundle/trace.txt']).toBe('an invented trace line\n');
    expect(files['assets/bundle/inner.zip']).toMatch(/^bytes:/);
    expect(Object.keys(files).some((p) => p.includes('evil') || p.includes('secret'))).toBe(false);
    // liar.txt was refused while unpacked, and named
    await expect(page.locator('#message')).toContainText('nicht entpackt: liar.txt');
    // a second time: a new folder, the first untouched
    await preview(page, 'bundle.zip');
    await page.locator('#zip-unpack').click();
    await expect(page.locator('#message')).toContainText('nach assets/bundle-2/');
    expect((await caseFiles(page))['assets/bundle/trace.txt']).toBe('an invented trace line\n');

    await clean(page, watch);
    for (const w of await idbWrites(page)) for (const s of ['Hallo aus der ZIP', 'invented trace', 'deep inside']) expect(w.json).not.toContain(s);
  });

  test('unpacking is stopped by its button: the file being written is kept, no further one is written', async ({ page }) => {
    const { zipOf, asTree } = await fixtures;
    const zip = zipOf([
      ['one.txt', 'the first invented line', true],
      ['two.txt', 'the second invented line', true],
      ['three.txt', 'the third invented line', true],
    ]);
    await spyOnIndexedDb(page);
    await fakeCase(page, { name: '300003-folder', tree: { ...CASE, 'assets/many.zip': asTree(zip) }, writable: true });
    const watch = await watchPage(page, 'casedesk.html');
    await page.goto(pageUrl('casedesk.html'));
    await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
    await page.locator('#pick').click();
    await expect(page.locator('#where')).not.toBeEmpty();
    await page.locator('#menubutton-case').click();
    await page.getByRole('menuitem', { name: /Assets/ }).click();
    await preview(page, 'many.zip');
    await expect(page.locator('#zip-tree li.file button')).toHaveCount(3);

    // the first write waits until the test lets it go
    await page.evaluate(() => {
      const w = window as unknown as { __writeGate?: () => Promise<void>; __release?: () => void };
      const held = new Promise<void>((resolve) => (w.__release = resolve));
      w.__writeGate = () => held;
    });
    await page.locator('#zip-unpack').click();
    await expect(page.locator('#zip-progress-text')).toHaveText('0 von 3');
    await page.locator('#zip-stop').click();
    await page.evaluate(() => (window as unknown as { __release(): void }).__release());

    await expect(page.locator('#message')).toContainText('Abgebrochen: 1 von 3 Datei(en) entpackt nach assets/many/');
    await expect(page.locator('dialog')).not.toHaveAttribute('open', '');
    const written = Object.keys(await caseFiles(page)).filter((p) => p.startsWith('assets/many/'));
    expect(written).toHaveLength(1);
    await clean(page, watch);
  });
});
