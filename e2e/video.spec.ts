// casedesk.html and the recordings of a case: a time mark in a document plays the place in a player over the page, the
// file list shows a card on hover and on keyboard focus, a click shows the recording with its chapters and the places
// the documents name, and the chapters go along to the trash and back. The recording (e2e/fixtures/recording.webm, 20 s
// of one colour, made with ffmpeg), every name and text are invented.

import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { caseRead, fakeCase, pageUrl, violations, watchPage } from './page';

const WEBM = `base64:${readFileSync(new URL('fixtures/recording.webm', import.meta.url)).toString('base64')}`;
const VTT = 'WEBVTT\n\n00:00.000 --> 00:08.000\nBegrüßung\n\n00:08.000 --> 00:20.000\nDer Fehler\n';
const TREE = {
  'Notes.md': [
    '# Analyse',
    '',
    'Bei [00:12](assets/videos/meeting.webm#t=12) bricht der Lauf ab, [Neustart](assets/videos/meeting.webm#t=15).',
    '',
    '[kaputt](assets/videos/meeting.webm#t=bald)',
  ].join('\n'),
  'assets/videos/meeting.webm': WEBM,
  'assets/videos/meeting.chapters.vtt': VTT,
  'assets/videos/other.webm': WEBM,
  'assets/note.txt': 'x',
};

async function openCase(page: Page, opts: { tree?: Record<string, string>; writable?: boolean } = {}) {
  await fakeCase(page, { name: '1268054_ABC', tree: opts.tree ?? TREE, writable: opts.writable });
  const watch = await watchPage(page, 'casedesk.html');
  await page.goto(pageUrl('casedesk.html'));
  await expect(page.locator('body')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.locator('#pick').click();
  await caseRead(page);
  await page.locator('#menubutton-case').click();
  await page.getByRole('menuitem', { name: /Assets/ }).click();
  return watch;
}

const file = (page: Page, name: string) => page.locator('#tree').getByRole('button', { name, exact: true });
const at = (page: Page, sel: string) => page.locator(`${sel} video`).evaluate((v: HTMLVideoElement) => v.currentTime);

async function axeBothSchemes(page: Page, sel: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const { violations: found } = await new AxeBuilder({ page }).include(sel).analyze();
    expect(found.map((v) => `${scheme} ${v.id}: ${v.nodes.map((n) => n.html).join(' ')}`)).toEqual([]);
  }
}

test('a time mark in a document plays the place in a player over the page; Escape gives the focus back', async ({ page }) => {
  const watch = await openCase(page);
  await page.locator('#tab-all').click();
  await file(page, 'Notes.md').click();
  const doc = page.locator('#doc-body');
  const mark = doc.getByRole('link', { name: '00:12' });
  await mark.focus();
  await page.keyboard.press('Enter');
  const player = page.locator('#video-float');
  await expect(player).toBeVisible();
  await expect.poll(() => at(page, '#video-float')).toBeGreaterThanOrEqual(12);
  // the document stays, with the place
  await expect(doc).toContainText('bricht der Lauf ab');
  await expect(player.getByRole('button', { name: /Der Fehler/ })).toHaveAttribute('aria-current', 'true');
  await expect(player.getByRole('button', { name: /Neustart/ })).toContainText('00:15');
  await axeBothSchemes(page, '#video-float');

  // a chapter plays its place, a second mark leads the same player on
  await player.getByRole('button', { name: /Begrüßung/ }).click();
  await expect.poll(() => at(page, '#video-float')).toBeLessThan(8);
  await expect(player.getByRole('button', { name: /Begrüßung/ })).toHaveAttribute('aria-current', 'true');
  await doc.getByRole('link', { name: 'Neustart' }).click();
  await expect.poll(() => at(page, '#video-float')).toBeGreaterThanOrEqual(15);
  await expect(page.locator('#video-float')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(player).toHaveCount(0);
  await expect(doc.getByRole('link', { name: 'Neustart' })).toBeFocused();

  // a time that cannot be read is named, nothing opens
  await doc.getByRole('link', { name: 'kaputt' }).click();
  await expect(page.locator('#status')).toContainText('die Zeit ist nicht lesbar');
  await expect(player).toHaveCount(0);
  expect(await violations(page, watch)).toEqual([]);
});

test('the file list: a card on hover and on keyboard focus, a click shows the recording to play from any entry', async ({ page }) => {
  const watch = await openCase(page);
  const name = file(page, 'meeting.webm');
  const card = page.locator('#video-card');

  await name.hover();
  await expect(card).toBeVisible();
  await expect(card).toContainText('00:20');
  for (const text of ['Begrüßung', '00:08 Der Fehler', '00:12 Zeitmarke · Notes.md', '00:15 Neustart · Notes.md']) await expect(card).toContainText(text);
  await expect(name).toHaveAttribute('aria-describedby', 'video-card');
  await axeBothSchemes(page, '#video-card');
  // the pointer may go onto the card; Escape closes it, wherever the focus is
  await card.hover();
  await page.waitForTimeout(400);
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await page.mouse.move(0, 0);

  // the keyboard: the focus opens the card and stays on the name, leaving closes it
  await file(page, 'meeting.chapters.vtt').focus();
  await page.keyboard.press('Tab');
  await expect(name).toBeFocused();
  await expect(card).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(card).toContainText('other.webm');
  await expect(card).not.toContainText('Kapitel');
  await page.keyboard.press('Shift+Tab');
  await expect(card).toContainText('meeting.webm');
  await page.keyboard.press('Enter');
  await expect(card).toHaveCount(0);

  const pane = page.locator('#asset-preview');
  await expect(pane.getByRole('button', { name: /Der Fehler/ })).toBeVisible();
  await axeBothSchemes(page, '#asset-preview');
  await pane.getByRole('button', { name: /Neustart/ }).click();
  await expect.poll(() => at(page, '#asset-preview')).toBeGreaterThanOrEqual(15);
  // the keys of the player are its own: the page takes the arrow down for the log, here it is the volume
  const video = pane.locator('video');
  await video.focus();
  const taken = await video.evaluate((v) => new Promise<boolean>((done) => {
    window.addEventListener('keydown', (ev) => done(ev.defaultPrevented), { once: true });
    v.addEventListener('keydown', (ev) => setTimeout(() => done(ev.defaultPrevented)), { once: true });
    v.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  }));
  expect(taken).toBe(false);
  expect(await violations(page, watch)).toEqual([]);
});

test('a narrow window: the player keeps to the lower half, the document above it stays in reach', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openCase(page);
  await page.locator('#tab-all').click();
  await file(page, 'Notes.md').click();
  const doc = page.locator('#doc-body');
  await doc.getByRole('link', { name: '00:12' }).click();
  await expect.poll(() => at(page, '#video-float')).toBeGreaterThanOrEqual(12);
  const box = (await page.locator('#video-float').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y).toBeGreaterThanOrEqual(390);
  await page.locator('#tab-assets').click();
  await expect(page.locator('#video-float')).toBeVisible();
});

test('a touch opens no card but the recording itself', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true });
  const page = await context.newPage();
  await openCase(page);
  await file(page, 'meeting.webm').tap();
  await expect(page.locator('#asset-preview').getByRole('button', { name: /Der Fehler/ })).toBeVisible();
  await page.waitForTimeout(600);
  await expect(page.locator('#video-card')).toHaveCount(0);
  await context.close();
});

test('the chapters go along to the trash and back; they stay when another recording of the name does', async ({ page }) => {
  const files = () => page.evaluate(() => Object.keys((window as unknown as { __caseFiles(): Record<string, string> }).__caseFiles()).filter((p) => p.includes('videos/')).sort());
  await openCase(page, { writable: true, tree: { ...TREE, 'assets/videos/twice.webm': WEBM, 'assets/videos/twice.mp4': WEBM, 'assets/videos/twice.chapters.vtt': VTT } });
  const before = await files();
  const remove = async (name: string) => {
    await file(page, name).click();
    await page.locator('#as-remove').click();
    await page.locator('#remove-go').click();
    await expect(page.locator('#status')).toContainText(`${name} liegt jetzt in`);
  };
  await remove('meeting.webm');
  await expect(page.locator('#status')).toContainText('mit den Kapiteln');
  const gone = await files();
  expect(gone.filter((p) => p.includes('meeting') && p.startsWith('assets/'))).toEqual([]);
  expect(gone.filter((p) => /meeting\.(webm|chapters\.vtt)$/.test(p))).toHaveLength(2);

  await page.locator('#tab-trash').click();
  await file(page, 'meeting.webm').click();
  await page.locator('#as-restore').click();
  // the status of the removal names the chapters too: wait for the one of the way back
  await expect(page.locator('#status')).toContainText(/meeting\.webm ist zurück: .*mit den Kapiteln/);
  expect(await files()).toEqual(before);

  await remove('twice.webm');
  await expect(page.locator('#status')).not.toContainText('Kapitel');
  expect(await files()).toContain('assets/videos/twice.chapters.vtt');
});
