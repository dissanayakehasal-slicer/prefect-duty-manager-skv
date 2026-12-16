// Minimal .xlsx reader and writer. Formulas are never calculated. Untrusted files are size-capped
// before inflate so a compressed archive cannot expand without limit.

const MAX_BYTES = 1_000_000;
const MAX_ENTRIES = 64;
const MAX_ENTRY = 2_000_000;
const MAX_TOTAL = 4_000_000;
const MAX_COLS = 40;

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: false });

export class XlsxError extends Error {}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
const crc32 = (data: Uint8Array) => {
  let c = ~0;
  for (const b of data) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return ~c >>> 0;
};

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u16 = (n: number) => Uint8Array.of(n & 255, (n >> 8) & 255);
const u32 = (n: number) => Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255);
const r16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const r32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

const copyBytes = (b: Uint8Array) => new Uint8Array(b); // stream APIs ignore views and read the whole buffer

async function pump(kind: 'deflate-raw' | 'inflate', input: Uint8Array, maxOut = Infinity) {
  const stream = kind === 'deflate-raw' ? new CompressionStream('deflate-raw') : new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const writing = (async () => {
    const src = copyBytes(input);
    const step = 8192;
    for (let i = 0; i < src.length; i += step) await writer.write(copyBytes(src.subarray(i, Math.min(src.length, i + step))));
    await writer.close();
  })();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxOut) {
        await reader.cancel().catch(() => {});
        await writer.abort().catch(() => {});
        throw new XlsxError('Excel file is too large');
      }
      chunks.push(value);
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    await writer.abort().catch(() => {});
    if (e instanceof XlsxError) throw e;
    throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
  } finally {
    await writing.catch(() => {});
  }
  return concat(chunks);
}

/** Zip archive. method 8 is deflate (what Excel writes); method 0 is stored. */
export async function zipParts(files: Record<string, Uint8Array>, method: 0 | 8 = 8) {
  const names = Object.keys(files);
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const name of names) {
    if (name.includes('\\') || name.split('/').includes('..')) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
    const raw = files[name];
    const data = method === 8 ? await pump('deflate-raw', raw) : raw;
    const nameB = enc.encode(name);
    const crc = crc32(raw);
    const local = concat([
      Uint8Array.of(0x50, 0x4b, 0x03, 0x04), u16(20), u16(0x800), u16(method), u16(0), u16(0),
      u32(crc), u32(data.length), u32(raw.length), u16(nameB.length), u16(0), nameB, data
    ]);
    const cd = concat([
      Uint8Array.of(0x50, 0x4b, 0x01, 0x02), u16(20), u16(20), u16(0x800), u16(method), u16(0), u16(0),
      u32(crc), u32(data.length), u32(raw.length), u16(nameB.length), u16(0), u16(0), u16(0), u16(0), u32(0),
      u32(offset), nameB
    ]);
    locals.push(local);
    central.push(cd);
    offset += local.length;
  }
  const cdBytes = concat(central);
  const eocd = concat([
    Uint8Array.of(0x50, 0x4b, 0x05, 0x06), u16(0), u16(0), u16(names.length), u16(names.length),
    u32(cdBytes.length), u32(offset), u16(0)
  ]);
  return concat([...locals, cdBytes, eocd]);
}

function safeName(name: string) {
  const norm = name.replace(/\\/g, '/').replace(/^\/+/, '');
  const bits = norm.split('/');
  if (!norm || bits.some(p => p === '..' || p === '')) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
  return norm;
}

async function unzip(bytes: Uint8Array) {
  if (bytes.length > MAX_BYTES) throw new XlsxError('Excel file is too large');
  if (bytes.length < 22) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
  let eocd = -1;
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06 && i + 22 + r16(bytes, i + 20) === bytes.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
  const count = r16(bytes, eocd + 8);
  const cdSize = r32(bytes, eocd + 12);
  const cdOff = r32(bytes, eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff || count > MAX_ENTRIES || cdOff + cdSize > bytes.length)
    throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
  const files = new Map<string, Uint8Array>();
  let o = cdOff, produced = 0;
  for (let n = 0; n < count; n++) {
    if (r32(bytes, o) !== 0x02014b50) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
    const method = r16(bytes, o + 10);
    const flags = r16(bytes, o + 8);
    const crc = r32(bytes, o + 16);
    const compSize = r32(bytes, o + 20);
    const uncompSize = r32(bytes, o + 24);
    const nameLen = r16(bytes, o + 28);
    const extra = r16(bytes, o + 30);
    const comment = r16(bytes, o + 32);
    const localOff = r32(bytes, o + 42);
    const rawName = dec.decode(bytes.subarray(o + 46, o + 46 + nameLen));
    o += 46 + nameLen + extra + comment;
    if (rawName.endsWith('/')) continue; // directory entries are not files
    const name = safeName(rawName);
    if (flags & 1 || (method !== 0 && method !== 8) || uncompSize > MAX_ENTRY)
      throw new XlsxError(uncompSize > MAX_ENTRY ? 'Excel file is too large' : 'Excel file could not be read. Use .xlsx (not the older .xls).');
    if (r32(bytes, localOff) !== 0x04034b50) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
    const localName = r16(bytes, localOff + 26);
    const localExtra = r16(bytes, localOff + 28);
    const dataOff = localOff + 30 + localName + localExtra;
    if (dataOff + compSize > bytes.length) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
    const slice = bytes.subarray(dataOff, dataOff + compSize);
    const raw = method === 0 ? copyBytes(slice) : await pump('inflate', slice, uncompSize || MAX_ENTRY);
    if (method === 0 && raw.length !== uncompSize) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
    if (crc32(raw) !== crc) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
    produced += raw.length;
    if (produced > MAX_TOTAL) throw new XlsxError('Excel file is too large');
    files.set(name, raw);
  }
  return files;
}

const escapeXml = (s: string) => [...s].filter(ch => {
  const c = ch.codePointAt(0)!;
  return c === 9 || c === 10 || c === 13 || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || c >= 0x10000;
}).join('').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const colName = (i: number) => {
  let s = '', n = i + 1;
  while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
};

const cellXml = (col: number, row: number, value: string | number | null, bold: boolean) => {
  if (value === null || value === undefined || value === '') return '';
  const ref = `${colName(col)}${row}`, style = bold ? ' s="1"' : '';
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"${style}><v>${value}</v></c>`;
  // inlineStr is text even when the value starts with =, +, - or @.
  return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
};

export async function buildXlsx(sheetName: string, rows: (string | number | null)[][], method: 0 | 8 = 8) {
  const safeSheet = sheetName.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31) || 'Sheet1';
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${
    rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cellXml(c, r + 1, v, r === 0)).join('')}</row>`).join('')
  }</sheetData></worksheet>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`),
    '_rels/.rels': enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`),
    'xl/workbook.xml': enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${escapeXml(safeSheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`),
    'xl/styles.xml': enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>
</styleSheet>`),
    'xl/worksheets/sheet1.xml': enc.encode(sheet)
  };
  return zipParts(files, method);
}

const decodeXml = (s: string) => s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, e) => {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  if (named[e]) return named[e];
  if (e[0] !== '#') return all;
  const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
});

const stripNs = (xml: string) => xml.replace(/<(\/?)[\w-]+:/g, '<$1');

function textsOf(inner: string) {
  const cleaned = inner.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').replace(/<phoneticPr\b[^>]*\/>/g, '');
  return [...cleaned.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => decodeXml(m[1])).join('');
}

function sharedStrings(xml: string) {
  const out: string[] = [];
  const re = /<si\b[^>]*\/>|<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(m[1] ? textsOf(m[1]) : '');
  return out;
}

function resolveTarget(sourcePart: string, target: string) {
  if (target.startsWith('/')) return safeName(target.slice(1));
  const dir = sourcePart.split('/').slice(0, -1);
  for (const bit of target.split('/')) {
    if (bit === '..') dir.pop();
    else if (bit !== '.' && bit !== '') dir.push(bit);
  }
  return safeName(dir.join('/'));
}

function findFile(files: Map<string, Uint8Array>, name: string) {
  if (files.has(name)) return files.get(name)!;
  const lower = name.toLowerCase();
  for (const [k, v] of files) if (k.toLowerCase() === lower) return v;
  return undefined;
}

const colIndex = (ref: string) => {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

export type XlsxGrid = { header: string[]; lines: { line: number; cells: string[] }[] };

export async function parseXlsx(bytes: Uint8Array): Promise<XlsxGrid> {
  const files = await unzip(bytes);
  const book = findFile(files, 'xl/workbook.xml');
  const rels = findFile(files, 'xl/_rels/workbook.xml.rels');
  if (!book || !rels) throw new XlsxError('Excel file has no worksheet');
  const bookXml = dec.decode(book);
  const sheetTag = /<sheet\b[^>]*>/.exec(bookXml)?.[0];
  const rid = sheetTag?.match(/\b(?:[\w-]+:)?id="([^"]+)"/)?.[1];
  if (!rid) throw new XlsxError('Excel file has no worksheet');
  const relTags = [...dec.decode(rels).matchAll(/<Relationship\b[^>]*>/g)].map(m => m[0]);
  const sheetRel = relTags.find(t => new RegExp(`\\bId="${rid}"`).test(t));
  const target = sheetRel && /Target="([^"]+)"/.exec(sheetRel)?.[1];
  if (!target) throw new XlsxError('Excel file has no worksheet');
  const sheet = findFile(files, resolveTarget('xl/workbook.xml', target));
  if (!sheet) throw new XlsxError('Excel file has no worksheet');
  const ssRel = relTags.find(t => /sharedStrings/.test(t));
  const ssTarget = ssRel && /Target="([^"]+)"/.exec(ssRel)?.[1];
  const ssFile = ssTarget ? findFile(files, resolveTarget('xl/workbook.xml', ssTarget)) : undefined;
  const strings = ssFile ? sharedStrings(stripNs(dec.decode(ssFile))) : [];
  return gridFromSheet(stripNs(dec.decode(sheet)), strings);
}

function gridFromSheet(xml: string, strings: string[]): XlsxGrid {
  const lines: { line: number; cells: string[] }[] = [];
  let header: string[] | null = null;
  let fallback = 0;
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let row: RegExpExecArray | null;
  while ((row = rowRe.exec(xml))) {
    if (row[2] == null) continue;
    const stated = /(?:^|\s)r="(\d+)"/.exec(row[1])?.[1];
    const line = stated ? Number(stated) : ++fallback;
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cell: RegExpExecArray | null, seen = false;
    while ((cell = cellRe.exec(row[2]))) {
      const ref = /(?:^|\s)r="([^"]+)"/.exec(cell[1])?.[1] ?? '';
      const col = ref ? colIndex(ref) : cells.length;
      if (col < 0 || col >= MAX_COLS) continue;
      const type = /(?:^|\s)t="([^"]+)"/.exec(cell[1])?.[1] ?? '';
      const inner = cell[2] ?? '';
      let value = '';
      if (type === 'inlineStr') value = textsOf(inner);
      else if (type === 's') {
        const i = Number(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '');
        if (!Number.isInteger(i) || i < 0 || i >= strings.length) throw new XlsxError('Excel file could not be read. Use .xlsx (not the older .xls).');
        value = strings[i];
      } else if (type !== 'e') {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        value = v == null ? '' : decodeXml(v);
      }
      while (cells.length <= col) cells.push('');
      const text = value.trim();
      cells[col] = text;
      if (text) seen = true;
    }
    if (!seen) continue;
    if (!header) header = cells.map(c => c.replace(/^\uFEFF/, ''));
    else {
      lines.push({ line, cells });
      if (lines.length > 1000) break;
    }
  }
  return { header: header ?? [], lines };
}
