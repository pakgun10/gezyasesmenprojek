// Penulis XLSX minimal tanpa dependensi — dipakai untuk ekspor Excel per
// jenjang di hasil-asesmen.ts.
//
// Format .xlsx adalah ZIP berisi XML. Entri ZIP ditulis TANPA kompresi
// (metode "stored"), jadi yang dibutuhkan hanya CRC32 + struktur ZIP;
// tidak ada pustaka spreadsheet yang diinstal. Diverifikasi dengan
// membuka berkas hasil di openpyxl dan LibreOffice (bukan cuma memeriksa
// ukurannya), dan tes otomatis memeriksa magic bytes + isi stringnya.

export type XlsxCell = string | number | null | undefined;
export interface XlsxSheet {
  name: string;
  headers: string[];
  rows: XlsxCell[][];
  /** Lebar kolom (satuan lebar karakter Excel); kosong = lebar baku. */
  widths?: number[];
}

// ---------------------------------------------------------------- CRC32
const CRC_TABLE: number[] = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- ZIP (stored)
function zipStored(files: { name: string; data: Buffer }[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const crc = crc32(f.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); // local file header
    lh.writeUInt16LE(20, 4); // versi
    lh.writeUInt16LE(0x0800, 6); // flag: nama berkas UTF-8
    lh.writeUInt16LE(0, 8); // metode: stored
    lh.writeUInt16LE(0, 10); // waktu
    lh.writeUInt16LE(0, 12); // tanggal
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(f.data.length, 18);
    lh.writeUInt32LE(f.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    local.push(lh, name, f.data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); // central file header
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(f.data.length, 20);
    ch.writeUInt32LE(f.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30); // komentar
    ch.writeUInt16LE(0, 32); // disk
    ch.writeUInt16LE(0, 34); // atribut internal
    ch.writeUInt32LE(0, 36); // atribut eksternal (32-bit di offset 38)
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + f.data.length;
  }
  const centralSize = central.reduce((a, b) => a + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...local, ...central, eocd]);
}

// ---------------------------------------------------------------- XML
const xmlEsc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function colLetter(n: number): string {
  // 0 -> A, 25 -> Z, 26 -> AA
  let s = "";
  let v = n;
  do {
    s = String.fromCharCode(65 + (v % 26)) + s;
    v = Math.floor(v / 26) - 1;
  } while (v >= 0);
  return s;
}

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export function buildXlsx(sheets: XlsxSheet[]): Buffer {
  // String bersama (shared strings): semua teks dikumpulkan sekali.
  // `count` = jumlah seluruh sel teks (termasuk yang berulang); dihitung
  // di putaran pengumpulan saja, karena cellXml memanggil strId lagi.
  const strIndex = new Map<string, number>();
  const strings: string[] = [];
  let strRefs = 0;
  const strId = (s: string) => {
    let i = strIndex.get(s);
    if (i === undefined) {
      i = strings.length;
      strIndex.set(s, i);
      strings.push(s);
    }
    return i;
  };
  for (const sh of sheets) {
    for (const h of sh.headers) {
      strId(h);
      strRefs += 1;
    }
    for (const row of sh.rows) {
      for (const c of row) {
        if (typeof c === "string" && c !== "") {
          strId(c);
          strRefs += 1;
        }
      }
    }
  }

  const cellXml = (r: number, cIdx: number, v: XlsxCell, header: boolean): string => {
    const ref = colLetter(cIdx) + (r + 1);
    if (v == null || v === "") return `<c r="${ref}"/>`;
    if (typeof v === "number" && Number.isFinite(v)) {
      return `<c r="${ref}"${header ? ' s="1"' : ""}><v>${v}</v></c>`;
    }
    return `<c r="${ref}" t="s"${header ? ' s="1"' : ""}><v>${strId(String(v))}</v></c>`;
  };

  const sheetXml = (sh: XlsxSheet): string => {
    const cols =
      sh.widths && sh.widths.length
        ? `<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`
        : "";
    const allRows: XlsxCell[][] = [sh.headers, ...sh.rows];
    const rowsXml = allRows
      .map(
        (row, r) =>
          `<row r="${r + 1}">${row.map((v, c) => cellXml(r, c, v, r === 0)).join("")}</row>`
      )
      .join("");
    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<worksheet xmlns="${NS}">${cols}<sheetData>${rowsXml}</sheetData></worksheet>`
    );
  };

  const files: { name: string; data: Buffer }[] = [];
  const put = (name: string, text: string) => files.push({ name, data: Buffer.from(text, "utf8") });

  put(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      sheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join("") +
      `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      `</Types>`
  );
  put(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`
  );
  put(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<workbook xmlns="${NS}" xmlns:r="${REL_NS}">` +
      `<sheets>${sheets
        .map(
          (sh, i) =>
            `<sheet name="${xmlEsc(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
        )
        .join("")}</sheets></workbook>`
  );
  put(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join("") +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
      `<Relationship Id="rId${sheets.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`
  );
  sheets.forEach((sh, i) => put(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sh)));
  put(
    "xl/sharedStrings.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<sst xmlns="${NS}" count="${strRefs}" uniqueCount="${strings.length}">` +
      strings.map((s) => `<si><t xml:space="preserve">${xmlEsc(s)}</t></si>`).join("") +
      `</sst>`
  );
  put(
    "xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<styleSheet xmlns="${NS}">` +
      `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>` +
      `<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
      `<fills count="2"><fill><patternFill patternType="none"/></fill>` +
      `<fill><patternFill patternType="gray125"/></fill></fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `</styleSheet>`
  );

  return zipStored(files);
}
