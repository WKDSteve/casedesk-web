// Recordings of a case: the place a link names (src/app/util.js), the chapters of a WebVTT file and the places a
// document names (src/app/video.js). The cases are those of appkit's ui-kit/src/video-time.test.ts, whose form this is.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { chaptersPath, fileKind, recordingPlace, relativePath, stampText } from '../src/app/util.js';
import { chapterAt, placesIn, readChapters } from '../src/app/video.js';

describe('a place in a recording', () => {
  test('as text: minutes and seconds, hours from one hour on; what is no time is the start', () => {
    for (const [s, text] of [[0, '00:00'], [312.9, '05:12'], [3599, '59:59'], [3723, '1:02:03'], [36000, '10:00:00'], [-4, '00:00'], [Number.NaN, '00:00'], [Number.POSITIVE_INFINITY, '00:00']]) {
      assert.equal(stampText(s), text);
    }
  });

  test('of a link: the file and the second, in each form a media fragment has', () => {
    const at = (href) => {
      const p = recordingPlace(href);
      return p && [p.file, p.start, p.timed];
    };
    assert.deepEqual(at('assets/videos/meeting.webm#t=312'), ['assets/videos/meeting.webm', 312, true]);
    assert.deepEqual(at('assets/videos/meeting.webm'), ['assets/videos/meeting.webm', 0, false]);
    assert.deepEqual(at('a.MP4#t=12.5'), ['a.MP4', 12.5, true]);
    assert.deepEqual(at('talk.mp3#t=5:12'), ['talk.mp3', 312, true]);
    assert.deepEqual(at('talk.mp3#t=npt:1:02:03'), ['talk.mp3', 3723, true]);
    assert.deepEqual(at('a.webm#t=10,20'), ['a.webm', 10, true]);
    assert.deepEqual(at('a.webm#t=,20'), ['a.webm', 0, true]);
    assert.deepEqual(at('a.webm#track=audio&t=7'), ['a.webm', 7, true]);
    assert.deepEqual(at('a.webm#chapter-2'), ['a.webm', 0, false]);
    assert.deepEqual(at('a.webm#x=%&t=7'), ['a.webm', 7, true]);
    assert.deepEqual(at('a.webm#t=5%3A12'), ['a.webm', 312, true]);
    assert.deepEqual(at('a.webm?v=2#t=3'), ['a.webm?v=2', 3, true]);
  });

  test('none for another kind of file or a time that cannot be read', () => {
    for (const href of ['assets/shot.png#t=3', 'notes.md', 'webm', 'a.webm#t=soon', 'a.webm#t=-3', 'a.webm#t=', 'a.webm#t=1:60:00', 'a.webm#t=%', 'a.webm#t=%E0%A4%A', 'a.webm#t=5%3']) {
      assert.equal(recordingPlace(href), null, href);
    }
  });

  test('a recording is a kind of file of its own, its chapters lie beside it', () => {
    assert.deepEqual(fileKind('Call.WEBM'), { kind: 'recording', mime: 'video/webm', ext: 'webm' });
    assert.equal(fileKind('talk.mp3').mime, 'audio/mpeg');
    assert.equal(chaptersPath('assets/videos/meeting.v2.webm'), 'assets/videos/meeting.v2.chapters.vtt');
    assert.equal(chaptersPath('assets/shot.png'), null);
    assert.equal(chaptersPath('assets/videos/meeting.chapters.vtt'), null);
  });
});

const VTT = `WEBVTT

NOTE made by hand

intro
00:00.000 --> 01:30.000
Welcome

01:30.000 --> 00:05:00.000 line:0
The plan
with a second line

01:00:00.000 --> 01:10:00.500
Questions
`;

describe('the chapters of a WebVTT file', () => {
  const titles = (vtt) => readChapters(vtt).chapters.map((c) => c.title);

  test('are its cues, the first line of text the title, with any line ending and a byte order mark', () => {
    const chapters = [
      { start: 0, end: 90, title: 'Welcome' },
      { start: 90, end: 300, title: 'The plan' },
      { start: 3600, end: 4200.5, title: 'Questions' },
    ];
    const bom = String.fromCharCode(0xfeff);
    for (const text of [VTT, bom + VTT.replaceAll('\n', '\r\n'), VTT.replaceAll('\n', '\r')]) assert.deepEqual(readChapters(text), { chapters, left: 0 });
  });

  test('come sorted by their start', () => {
    assert.deepEqual(titles('WEBVTT\n\n00:10.000 --> 00:20.000\nB\n\n00:00.000 --> 00:10.000\nA\n'), ['A', 'B']);
  });

  test('what could not be taken is counted, the rest stands', () => {
    const vtt = ['WEBVTT', '00:00.000 --> 00:10.000\nA', '00:05.000 --> 00:20.000\nover A', '00:20 --> 00:30.000\nshort time', '00:30.000 --> 00:40.000', '00:50.000 --> 00:40.000\nbackwards', '00:40.000 --> 00:50.000\nD'].join('\n\n');
    const read = readChapters(vtt);
    assert.deepEqual(read.chapters.map((c) => c.title), ['A', 'D']);
    assert.equal(read.left, 4);
    // one chapter per start, also for chapters without a length
    assert.deepEqual(titles('WEBVTT\n\n00:10.000 --> 00:10.000\nA\n\n00:10.000 --> 00:10.000\nB\n'), ['A']);
  });

  test('a file that is none says so', () => {
    for (const text of ['', '00:00.000 --> 00:10.000\nA\n', 'WEBVTTX\n']) {
      assert.deepEqual(readChapters(text).chapters, []);
      assert.match(readChapters(text).why, /WEBVTT/);
    }
    assert.deepEqual(readChapters('WEBVTT'), { chapters: [], left: 0 });
  });

  test('the running one has begun and not ended', () => {
    const c = [{ start: 0, end: 90 }, { start: 90, end: 300 }, { start: 400, end: 500 }];
    assert.deepEqual([0, 89.9, 90, 350, 499, 500].map((s) => chapterAt(c, s)), [0, 0, 1, -1, 2, -1]);
    assert.equal(chapterAt([], 5), -1);
  });
});

test('the places a document names: links with a time to a recording, seen from the document; no examples in code', () => {
  const md = [
    'Bei [05:12](../assets/videos/meeting.webm#t=312) bricht es ab, [Neustart](<../assets/videos/mit leer.webm#t=20>).',
    '- [00:07](../assets/videos/call%20(1).mp4#t=7 "Anruf") und [ganz](../assets/videos/meeting.webm)',
    '`[01:00](../assets/videos/meeting.webm#t=60)` ``[a`b](../assets/videos/meeting.webm#t=61)``',
    '```md',
    '[02:00](../assets/videos/meeting.webm#t=120)',
    '```',
    '[weg](../../x.webm#t=1) [fremd](https://example.invalid/x.webm#t=1) [Bild](a.png#t=1)',
  ].join('\n');
  assert.deepEqual(placesIn(md, (t) => relativePath('Research/Analyse.md', t), recordingPlace), [
    { path: 'assets/videos/meeting.webm', start: 312, text: '05:12' },
    { path: 'assets/videos/mit leer.webm', start: 20, text: 'Neustart' },
    { path: 'assets/videos/call (1).mp4', start: 7, text: '00:07' },
  ]);
});
