// Fails when a tracked text file holds a control or invisible character.
//
//   node build/check-control-chars.mjs
//
// A tab or a backspace in a path of the README goes by unseen; a bidirectional override in source hides what the code
// does (the "Trojan Source" trick); a zero width space in a regex changes it unseen. This reads every file
// `git ls-files` lists, skips binary files (a NUL byte, or not UTF-8) and refuses:
//
//   - C0 controls except line feed and carriage return, and DEL; a TAB too, except in the files whose format needs it
//     (Makefile, *.mk, *.tsv, .gitmodules);
//   - the C1 range (U+0080 to U+009F) and the soft hyphen (U+00AD);
//   - the line and paragraph separators (U+2028, U+2029);
//   - the invisible format characters: zero width (U+200B to U+200F, U+2060 to U+2064), the bidirectional controls
//     (U+202A to U+202E, U+2066 to U+2069) and the byte order mark (U+FEFF; one at the very start of a file passes).
//
// The built pages (casedesk.html, probe.html, engine-check.html) are checked like every other file: the build inlines
// the sources and wasmoon, so a character that slips into one of them shows up there as well.
//
// A file that holds such a character on purpose is named in ALLOWED with its reason; write the character as an escape
// in the source instead where the language allows it. Ported from tasks-desktop (tools/check-control-chars.py).
//
// Exit 0: clean. Exit 1: the places are listed (file, line, code point). Exit 2: git could not be asked.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Code point ranges (inclusive) that are refused; numbers, so that this file holds none of the characters. */
export const RANGES = [
  [0x00, 0x09],
  [0x0b, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x200b, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];

/** Files that carry such characters on purpose: path -> reason. */
export const ALLOWED = {};

const TAB_FILE_NAMES = new Set(['Makefile', 'GNUmakefile', '.gitmodules']);
const TAB_FILE_SUFFIXES = ['.mk', '.tsv'];

const hex = (n) => n.toString(16).toUpperCase().padStart(4, '0');
const BAD = new RegExp(`[${RANGES.map(([a, b]) => `\\u{${hex(a)}}-\\u{${hex(b)}}`).join('')}]`, 'gu');

/** The code points of the bad characters in a file name. */
export function nameProblems(path) {
  return [...path.matchAll(BAD)].map((m) => m[0].codePointAt(0));
}

/** The [line, code point] pairs of the bad characters of one file's bytes; [] for a binary file. */
export function problems(path, bytes) {
  if (bytes.includes(0)) return [];
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return [];
  }
  // A byte order mark at the start of a file is the way some editors say UTF-8.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const name = basename(path);
  const tabOk = TAB_FILE_NAMES.has(name) || TAB_FILE_SUFFIXES.some((s) => name.endsWith(s));
  const found = [];
  // Split on \n only: a lone \r or a CRLF is a line ending, not a finding.
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(BAD)) {
      const code = m[0].codePointAt(0);
      if (code === 0x09 && tabOk) continue;
      found.push([i + 1, code]);
    }
  });
  return found;
}

function trackedFiles(cwd) {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd, maxBuffer: 64 * 1024 * 1024 });
  return out.toString('utf8').split('\0').filter(Boolean);
}

/** Checks the tracked files under `cwd`; returns the report lines (empty when clean). */
export function check(cwd = process.cwd(), allowed = ALLOWED) {
  const lines = [];
  for (const path of trackedFiles(cwd)) {
    if (Object.hasOwn(allowed, path)) continue;
    // JSON.stringify: the name itself must not act on the terminal
    for (const code of nameProblems(path)) lines.push(`${JSON.stringify(path)}: the name holds U+${hex(code)}`);
    let bytes;
    try {
      bytes = readFileSync(`${cwd}/${path}`);
    } catch {
      continue; // a submodule, a symlink to nowhere, a file deleted but not yet staged
    }
    for (const [line, code] of problems(path, bytes)) lines.push(`${path}:${line}: U+${hex(code)}`);
  }
  return lines;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let report;
  try {
    report = check();
  } catch (error) {
    console.error(`cannot list the tracked files: ${error.message}`);
    process.exit(2);
  }
  for (const line of report) console.log(line);
  if (report.length) {
    console.error(`${report.length} control character(s) in tracked text files`);
    process.exit(1);
  }
}
