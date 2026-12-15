'use strict';

// 最小限の XLSX (Excel) リーダ/ライタ。依存ライブラリなし (zip.js + 文字列パース)。
// 対応範囲: 単一ワークシートのセル値 (数値/文字列/共有文字列)。

const { createZip, readZip } = require('./zip');

function colToName(c) {
  let s = '';
  c += 1;
  while (c > 0) {
    const r = (c - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    c = Math.floor((c - 1) / 26);
  }
  return s;
}

function nameToCol(name) {
  let c = 0;
  for (const ch of name) c = c * 26 + (ch.charCodeAt(0) - 64);
  return c - 1;
}

// rows: string[][] → xlsx Buffer
function writeXlsx(rows) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const nRows = rows.length;
  const nCols = Math.max(1, ...rows.map((r) => r.length));
  let sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  sheet += `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`;
  for (let r = 0; r < nRows; r++) {
    sheet += `<row r="${r + 1}">`;
    for (let c = 0; c < nCols; c++) {
      const v = rows[r][c];
      if (v === null || v === undefined || v === '') continue;
      const ref = `${colToName(c)}${r + 1}`;
      const num = Number(v);
      if (v !== '' && Number.isFinite(num)) {
        sheet += `<c r="${ref}"><v>${num}</v></c>`;
      } else {
        sheet += `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
      }
    }
    sheet += `</row>`;
  }
  sheet += `</sheetData></worksheet>`;

  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets>
</workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ];
  return createZip(files);
}

// xlsx Buffer → rows: string[][]
function readXlsx(buf) {
  const files = readZip(buf);
  const sheetName = Object.keys(files).find((n) => /xl\/worksheets\/sheet\d+\.xml$/.test(n));
  if (!sheetName) throw new Error('XLSXにワークシートが含まれていません');
  const sheet = files[sheetName].toString('utf8');
  const shared = [];
  const sstFile = files['xl/sharedStrings.xml'];
  if (sstFile) {
    const sst = sstFile.toString('utf8');
    const re = /<si>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = re.exec(sst))) {
      const ts = [];
      const tre = /<t[^>]*>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tre.exec(m[1]))) ts.push(decodeXml(tm[1]));
      shared.push(ts.join(''));
    }
  }
  const rows = [];
  const rowRe = /<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(sheet))) {
    const rowIndex = parseInt(rm[1], 10) - 1;
    const cells = [];
    const cellRe = /<c\s([^>]*)\/>|<c\s([^>]*)>([\s\S]*?)<\/c>/g;
    let cm;
    while ((cm = cellRe.exec(rm[2]))) {
      const attrs = cm[1] || cm[2] || '';
      const inner = cm[3] || '';
      const refMatch = attrs.match(/r="([A-Z]+)(\d+)"/);
      const col = refMatch ? nameToCol(refMatch[1]) : cells.length;
      const typeMatch = attrs.match(/t="([^"]+)"/);
      const type = typeMatch ? typeMatch[1] : 'n';
      let value = '';
      if (type === 'inlineStr') {
        const tm = inner.match(/<t[^>]*>([\s\S]*?)<\/t>/);
        value = tm ? decodeXml(tm[1]) : '';
      } else if (type === 's') {
        const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
        const idx = vm ? parseInt(vm[1], 10) : -1;
        value = idx >= 0 && shared[idx] !== undefined ? shared[idx] : '';
      } else {
        const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
        value = vm ? vm[1] : '';
      }
      cells[col] = value;
    }
    while (rows.length < rowIndex) rows.push([]);
    rows[rowIndex] = cells;
  }
  return rows;
}

function decodeXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

module.exports = { writeXlsx, readXlsx, colToName, nameToCol };
