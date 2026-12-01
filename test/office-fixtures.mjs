// Invented Office files for the tests (test/engine.test.mjs in wasmoon, e2e/app.spec.ts in Chrome): ZIP packages as
// Office writes them, deflated parts by zlib, CRCs 0 (the core's reader does not check them). Every name and text is
// invented.

import { crc32, deflateRawSync, deflateSync } from 'node:zlib';

/**
 * A ZIP of `[name, content, deflate?, opts?]`; `opts.flags` (1: encrypted), `opts.size` (the size declared instead of
 * the content's: a zip bomb lies), `opts.date` and `opts.time` (MS-DOS).
 */
export function zipOf(files) {
  const body = [];
  const central = [];
  let offset = 0;
  for (const [name, content, deflate, opts = {}] of files) {
    const data = Buffer.from(content);
    const packed = deflate ? deflateRawSync(data) : data;
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(opts.flags ?? 0, 6);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt16LE(opts.time ?? 0, 10);
    local.writeUInt16LE(opts.date ?? 0, 12);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(opts.size ?? data.length, 22);
    local.writeUInt16LE(n.length, 26);
    body.push(local, n, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(opts.flags ?? 0, 8);
    c.writeUInt16LE(deflate ? 8 : 0, 10);
    c.writeUInt16LE(opts.time ?? 0, 12);
    c.writeUInt16LE(opts.date ?? 0, 14);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(opts.size ?? data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...body, dir, end]));
}

/** The relationships part of `[id, type, target, external?]`. */
export const rels = (list) =>
  '<Relationships>' +
  list.map(([id, type, target, ext]) => `<Relationship Id="${id}" Type="http://x/${type}" Target="${target}"${ext ? ' TargetMode="External"' : ''}/>`).join('') +
  '</Relationships>';

/** A real 1x1 PNG, so that a browser can decode it. */
export const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

/** A Word document: a heading, bold, a kept blank, a link (and one with `javascript:`), a list, a table, a picture. */
export function docx(picture = PNG) {
  return zipOf([
    ['_rels/.rels', rels([['r1', 'officeDocument', 'word/document.xml']]), true],
    [
      'word/document.xml',
      '<w:document xmlns:w="w" xmlns:r="r"><w:body>' +
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Invented title</w:t></w:r></w:p>' +
        '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>' +
        '<w:hyperlink r:id="rL"><w:r><w:t>Grüße</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> </w:t></w:r>' +
        '<w:hyperlink r:id="rJ"><w:r><w:t>harmless</w:t></w:r></w:hyperlink></w:p>' +
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>first point</w:t></w:r></w:p>' +
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell one</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>cell two</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
        '<w:p><w:r><w:drawing><wp:docPr xmlns:wp="wp" descr="An invented screenshot"/><a:blip xmlns:a="a" r:embed="rI"/></w:drawing></w:r></w:p>' +
        '</w:body></w:document>',
      true,
    ],
    [
      'word/_rels/document.xml.rels',
      rels([
        ['rL', 'hyperlink', 'https://example.invalid/x', true],
        ['rJ', 'hyperlink', 'javascript:alert(1)', true],
        ['rI', 'image', 'media/image1.png'],
      ]),
      true,
    ],
    ['word/styles.xml', '<w:styles xmlns:w="w"><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>', true],
    [
      'word/numbering.xml',
      '<w:numbering xmlns:w="w"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
      true,
    ],
    ['word/media/image1.png', picture, true],
  ]);
}

/** A workbook: two sheets, strings, a date, a number. */
export function xlsx() {
  return zipOf([
    ['_rels/.rels', rels([['r1', 'officeDocument', 'xl/workbook.xml']]), true],
    ['xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="Invented" r:id="s1"/><sheet name="Second" r:id="s2"/></sheets></workbook>', true],
    [
      'xl/_rels/workbook.xml.rels',
      rels([
        ['s1', 'worksheet', 'worksheets/sheet1.xml'],
        ['s2', 'worksheet', 'worksheets/sheet2.xml'],
        ['ss', 'sharedStrings', 'sharedStrings.xml'],
        ['st', 'styles', 'styles.xml'],
      ]),
      true,
    ],
    ['xl/sharedStrings.xml', '<sst><si><t>Datum</t></si><si><t>Wert</t></si></sst>', true],
    ['xl/styles.xml', '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>', true],
    [
      'xl/worksheets/sheet1.xml',
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2" s="1"><v>46356</v></c><c r="B2"><v>1.5</v></c></row></sheetData></worksheet>',
      true,
    ],
    ['xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="3"><c r="C3" t="inlineStr"><is><t>on the second sheet</t></is></c></row></sheetData></worksheet>', true],
  ]);
}

/** A presentation of one slide: a title and a bullet. */
export function pptx() {
  return zipOf([
    ['_rels/.rels', rels([['r1', 'officeDocument', 'ppt/presentation.xml']]), true],
    ['ppt/presentation.xml', '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId r:id="s1"/></p:sldIdLst></p:presentation>', true],
    ['ppt/_rels/presentation.xml.rels', rels([['s1', 'slide', 'slides/slide1.xml']]), true],
    [
      'ppt/slides/slide1.xml',
      '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>' +
        '<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Invented slide</a:t></a:r></a:p></p:txBody></p:sp>' +
        '<p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Point</a:t></a:r></a:p></p:txBody></p:sp>' +
        '</p:spTree></p:cSld></p:sld>',
      true,
    ],
  ]);
}

/** A PNG of `w` x `h` pixels of one colour (`[r, g, b]`), so that a browser draws and reads it back. */
export function pngOf(w, h, [r, g, b] = [255, 255, 255]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3);
    for (let x = 0; x < w; x++) raw.set([r, g, b], row + 1 + x * 3);
  }
  return new Uint8Array(
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]),
  );
}

/** Bytes as `fakeCase` takes a binary file. */
export const asTree = (bytes) => 'base64:' + Buffer.from(bytes).toString('base64');
