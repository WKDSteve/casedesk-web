// TESTS/sheets/fixtures/make-office-case.mjs -- writes the case folder the sheet casedesk-office-preview picks
// (TESTS/sheets/fixtures/200001-office-case): a Word, an Excel and a PowerPoint file and a Markdown note with a picture, made
// by the same helpers as e2e/app.spec.ts (test/office-fixtures.mjs). Every text is invented. Run it again after a change
// of the helpers: node TESTS/sheets/fixtures/make-office-case.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { docx, PNG, pptx, xlsx } from '../../../test/office-fixtures.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '200001-office-case');
const files = {
  '.case.json': JSON.stringify({ case: '200001', title: 'Invented report does not open', company: 'Invented Ltd' }) + '\n',
  'assets/Bericht.docx': docx(PNG),
  'assets/Tabelle.xlsx': xlsx(),
  'assets/Folien.pptx': pptx(),
  'assets/notes.md': '# Invented notes\n\nSee **this** and [the docs](https://example.invalid/docs).\n\n![a shot](img/shot.png)\n',
  'assets/img/shot.png': PNG,
};
for (const [path, body] of Object.entries(files)) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}
console.log(`written: ${Object.keys(files).length} files under ${root}`);
