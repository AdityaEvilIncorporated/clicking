// Pure CSV / Excel (.xlsx) parser and sample file builder for clinic medicine uploads (T-146).
// Zero external dependencies and zero Node-only imports (runs on Node 22 and Workers).
// Zero PII in error messages.

export const MAX_UPLOAD_BYTES = 1024 * 1024; // 1 MB
export const MAX_UPLOAD_ROWS = 1000;
export const MAX_SALTS_PER_MEDICINE = 8;
const MAX_ZIP_ENTRIES = 200;
const MAX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024;

export interface ParsedMedicineLine {
  /** 1-based line or row number in the uploaded file. */
  line: number;
  name: string;
  salt: string | null;
  strength: string | null;
  form: string | null;
  brand_key: string;
}

export type ParseUploadResult =
  | { ok: true; rows: ParsedMedicineLine[] }
  | { ok: false; error: UploadParseErrorCode; problems: string[] };

export type UploadParseErrorCode =
  'file_too_large' | 'file_type_not_allowed' | 'file_empty' | 'too_many_rows' | 'invalid_file';

export interface ParsedIngredient {
  salt: string;
  strength_mg: number | null;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const utf8Encoder = new TextEncoder();

/** Matches SQL `app.drug_key(t)`: lower case, ASCII letters and digits only. */
export function normalizeBrandKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

const HEADER_ALIASES: Readonly<Record<string, 'name' | 'salt' | 'strength' | 'form'>> = {
  name: 'name',
  brand: 'name',
  brandname: 'name',
  medicine: 'name',
  medicinename: 'name',
  salt: 'salt',
  genericsalt: 'salt',
  composition: 'salt',
  strength: 'strength',
  form: 'form',
  dosageform: 'form',
};

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;
const HAS_ALNUM = /[a-z0-9]/i;

function cleanCell(raw: string): string {
  return raw.replace(CONTROL_CHARS, '').replace(/\s+/g, ' ').trim();
}

function normalizeHeader(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

// ───────────── CSV (RFC 4180) ─────────────

function splitCsvRows(text: string): { line: number; cells: string[] }[] | string {
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  let atRowStart = true;
  let comment = false;
  const src = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (atRowStart) {
      atRowStart = false;
      start = line;
      comment = ch === '#';
    }
    if (comment) {
      if (ch === '\n') {
        line++;
        atRowStart = true;
        comment = false;
      }
      continue;
    }
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      cells.push(cell);
      if (cells.some((c) => c.trim() !== '')) rows.push({ line: start, cells });
      cells = [];
      cell = '';
      line++;
      atRowStart = true;
    } else {
      cell += ch;
    }
  }

  if (quoted) return `Line ${String(start)}: unclosed quote`;
  if (!comment) {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== '')) rows.push({ line: start, cells });
  }
  return rows;
}

// ───────────── Minimal ZIP reader/writer (zero deps) ─────────────

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c = (CRC32_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function isWantedXlsxEntry(name: string): boolean {
  return (
    name === 'xl/sharedStrings.xml' ||
    name === 'xl/workbook.xml' ||
    name === 'xl/_rels/workbook.xml.rels' ||
    /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)
  );
}

function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

async function inflateRawWithLimit(
  compressed: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const writePromise = writer
    .write(copy)
    .then(() => writer.close())
    .catch(() => undefined);

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    await writePromise;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readXlsxEntries(
  bytes: Uint8Array,
): Promise<{ ok: true; files: Record<string, Uint8Array> } | { ok: false; problem: string }> {
  if (!isZipMagic(bytes)) {
    return { ok: false, problem: 'The file is not a valid Excel (.xlsx) workbook.' };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocd = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    return { ok: false, problem: 'Could not read the Excel (.xlsx) file.' };
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  if (entryCount > MAX_ZIP_ENTRIES) {
    return { ok: false, problem: 'Excel file has too many parts.' };
  }
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset >= bytes.byteLength) {
    return { ok: false, problem: 'Could not read the Excel (.xlsx) file.' };
  }

  const files: Record<string, Uint8Array> = {};
  let pos = cdOffset;
  let declaredBytes = 0;
  let actualBytes = 0;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) {
      return { ok: false, problem: 'Could not read the Excel (.xlsx) file.' };
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > bytes.byteLength) {
      return { ok: false, problem: 'Could not read the Excel (.xlsx) file.' };
    }
    const name = utf8Decoder.decode(bytes.subarray(pos + 46, nameEnd));
    pos = nameEnd + extraLen + commentLen;

    if (!isWantedXlsxEntry(name)) continue;

    declaredBytes += uncompressedSize;
    if (declaredBytes > MAX_UNCOMPRESSED_BYTES || uncompressedSize > MAX_UNCOMPRESSED_BYTES) {
      return { ok: false, problem: 'Excel file is too large when opened.' };
    }

    if (localOffset + 30 > bytes.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) {
      return { ok: false, problem: 'Could not read the Excel (.xlsx) file.' };
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.byteLength) {
      return { ok: false, problem: 'Could not read the Excel (.xlsx) file.' };
    }

    const slice = bytes.subarray(dataStart, dataEnd);
    const remainingLimit = MAX_UNCOMPRESSED_BYTES - actualBytes;
    if (method === 0) {
      if (slice.byteLength > remainingLimit) {
        return { ok: false, problem: 'Excel file is too large when opened.' };
      }
      files[name] = slice;
      actualBytes += slice.byteLength;
    } else if (method === 8) {
      const inflated = await inflateRawWithLimit(slice, remainingLimit);
      if (!inflated) {
        return { ok: false, problem: 'Could not read the Excel (.xlsx) file.' };
      }
      files[name] = inflated;
      actualBytes += inflated.byteLength;
    } else {
      return { ok: false, problem: 'Unsupported compression in Excel (.xlsx) file.' };
    }
  }

  return { ok: true, files };
}

function writeStoredZip(entries: readonly { name: string; data: Uint8Array }[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = utf8Encoder.encode(entry.name);
    const sum = crc32(entry.data);
    const len = entry.data.byteLength;

    const local = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0, true); // flags
    lv.setUint16(8, 0, true); // method: stored
    lv.setUint32(14, sum, true);
    lv.setUint32(18, len, true);
    lv.setUint32(22, len, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    local.set(nameBytes, 30);

    localParts.push(local, entry.data);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, len, true);
    cv.setUint32(24, len, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.byteLength + len;
  }

  const cdSize = cdParts.reduce((acc, p) => acc + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

// ───────────── XLSX XML readers (linear indexOf scanning, no ReDoS) ─────────────

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x')) {
      const code = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    }
    if (ent.startsWith('#')) {
      const code = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    }
    return '';
  });
}

function isNameChar(ch: string): boolean {
  return /[A-Za-z0-9_:-]/.test(ch);
}

/**
 * Linear-time XML element iterator matching `<tag ...>...</tag>` or `<ns:tag ...>...</ns:tag>`
 * (and self-closing `<tag .../>`). Stops safely on unclosed tags with no regex backtracking.
 */
function forEachXmlElement(
  xml: string,
  localName: string,
  cb: (attrs: string, body: string) => void,
): void {
  let cursor = 0;
  const len = xml.length;
  while (cursor < len) {
    const lt = xml.indexOf('<', cursor);
    if (lt < 0) break;
    const next = xml[lt + 1];
    if (next === '/' || next === '?' || next === '!') {
      cursor = lt + 2;
      continue;
    }

    let nameEnd = lt + 1;
    while (nameEnd < len && isNameChar(xml[nameEnd] ?? '')) nameEnd++;
    const fullName = xml.slice(lt + 1, nameEnd);
    const colon = fullName.indexOf(':');
    const shortName = colon >= 0 ? fullName.slice(colon + 1) : fullName;

    const gt = xml.indexOf('>', nameEnd);
    if (gt < 0) break;
    if (shortName !== localName) {
      cursor = gt + 1;
      continue;
    }

    const selfClosing = xml[gt - 1] === '/';
    const attrs = xml.slice(nameEnd, selfClosing ? gt - 1 : gt);
    if (selfClosing) {
      cb(attrs, '');
      cursor = gt + 1;
      continue;
    }

    const closeStart = findClosingTag(xml, fullName, gt + 1);
    if (closeStart < 0) {
      break;
    }
    const closeEnd = xml.indexOf('>', closeStart + 2);
    if (closeEnd < 0) break;
    cb(attrs, xml.slice(gt + 1, closeStart));
    cursor = closeEnd + 1;
  }
}

function findClosingTag(xml: string, fullName: string, from: number): number {
  const closeToken = `</${fullName}`;
  let pos = from;
  while (pos < xml.length) {
    const idx = xml.indexOf(closeToken, pos);
    if (idx < 0) return -1;
    const after = xml[idx + closeToken.length];
    if (after === '>' || after === ' ' || after === '\t' || after === '\n' || after === '\r') {
      return idx;
    }
    pos = idx + closeToken.length;
  }
  return -1;
}

function extractTextTags(xml: string): string {
  const parts: string[] = [];
  forEachXmlElement(xml, 't', (_attrs, body) => {
    parts.push(decodeXmlEntities(body));
  });
  return parts.join('');
}

function extractFirstTagText(xml: string, localName: string): string | null {
  let found: string | null = null;
  forEachXmlElement(xml, localName, (_attrs, body) => {
    if (found === null) found = decodeXmlEntities(body);
  });
  return found;
}

function colRefToIndex(ref: string): number | null {
  const letters = /^([A-Za-z]+)/.exec(ref)?.[1];
  if (!letters) return null;
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.toUpperCase().charCodeAt(i) - 64;
    if (code < 1 || code > 26) return null;
    index = index * 26 + code;
  }
  return index - 1;
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  forEachXmlElement(xml, 'si', (_attrs, body) => {
    out.push(extractTextTags(body));
  });
  return out;
}

function attrValue(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`);
  const m = re.exec(attrs);
  return m ? decodeXmlEntities(m[1] ?? '') : null;
}

function findFirstSheetPath(files: Record<string, Uint8Array>): string | null {
  const wbBytes = files['xl/workbook.xml'];
  const relsBytes = files['xl/_rels/workbook.xml.rels'];
  if (wbBytes && relsBytes) {
    const wbXml = utf8Decoder.decode(wbBytes);
    const relsXml = utf8Decoder.decode(relsBytes);
    let rId: string | null = null;
    forEachXmlElement(wbXml, 'sheet', (attrs) => {
      if (rId === null) rId = attrValue(attrs, 'r:id');
    });
    if (rId) {
      let target: string | null = null;
      forEachXmlElement(relsXml, 'Relationship', (attrs) => {
        if (target === null && attrValue(attrs, 'Id') === rId) {
          target = attrValue(attrs, 'Target');
        }
      });
      if (target) {
        const normalized = String(target).replace(/^\/+/, '').replace(/^xl\//, '');
        const candidate = `xl/${normalized}`;
        if (files[candidate]) return candidate;
      }
    }
  }
  if (files['xl/worksheets/sheet1.xml']) return 'xl/worksheets/sheet1.xml';
  const anySheet = Object.keys(files)
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort()[0];
  return anySheet ?? null;
}

function parseSheetRows(
  sheetXml: string,
  sharedStrings: readonly string[],
): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let fallbackLine = 0;

  forEachXmlElement(sheetXml, 'row', (rowAttrs, inner) => {
    fallbackLine++;
    const rAttr = attrValue(rowAttrs, 'r');
    const parsedLine = rAttr ? Number.parseInt(rAttr, 10) : fallbackLine;
    const line = Number.isInteger(parsedLine) && parsedLine > 0 ? parsedLine : fallbackLine;

    const cells: string[] = [];
    let nextIdx = 0;

    forEachXmlElement(inner, 'c', (attrs, body) => {
      const ref = attrValue(attrs, 'r');
      const idx = ref ? colRefToIndex(ref) : nextIdx;
      const col = idx !== null && idx >= 0 && idx < 64 ? idx : nextIdx;
      nextIdx = col + 1;

      const type = attrValue(attrs, 't');
      let value: string;
      if (type === 'inlineStr') {
        value = extractTextTags(body);
      } else {
        const rawV = extractFirstTagText(body, 'v') ?? '';
        if (type === 's') {
          const sIdx = Number.parseInt(rawV, 10);
          value = Number.isInteger(sIdx) && sIdx >= 0 ? (sharedStrings[sIdx] ?? '') : '';
        } else if (type === 'b') {
          value = rawV === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = rawV;
        }
      }
      cells[col] = value;
    });

    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === undefined) cells[i] = '';
    }
    if (cells.some((c) => c.trim() !== '')) {
      rows.push({ line, cells });
    }
  });
  return rows;
}

async function parseXlsxToRows(
  bytes: Uint8Array,
): Promise<
  { ok: true; rows: { line: number; cells: string[] }[] } | { ok: false; problem: string }
> {
  const extracted = await readXlsxEntries(bytes);
  if (!extracted.ok) return extracted;
  const { files } = extracted;
  const sheetPath = findFirstSheetPath(files);
  if (!sheetPath || !files[sheetPath]) {
    return { ok: false, problem: 'No worksheet found in the Excel file.' };
  }
  const sharedBytes = files['xl/sharedStrings.xml'];
  const sharedStrings = sharedBytes ? parseSharedStrings(utf8Decoder.decode(sharedBytes)) : [];
  const rows = parseSheetRows(utf8Decoder.decode(files[sheetPath]), sharedStrings);
  return { ok: true, rows };
}

// ───────────── Shared row validation ─────────────

function detectFormat(filename: string): 'csv' | 'xlsx' | null {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  return null;
}

function validateTableRows(
  table: { line: number; cells: string[] }[],
  isCsv: boolean,
): ParseUploadResult {
  const [header, ...dataRows] = table;
  if (!header) {
    return { ok: false, error: 'file_empty', problems: ['The file has no rows.'] };
  }

  const colMap = header.cells.map((h) => HEADER_ALIASES[normalizeHeader(h)] ?? null);
  const nameCol = colMap.indexOf('name');
  if (nameCol < 0) {
    return {
      ok: false,
      error: 'invalid_file',
      problems: ['Missing required column: name.'],
    };
  }

  if (dataRows.length === 0) {
    return { ok: false, error: 'file_empty', problems: ['The file has no medicines.'] };
  }

  if (dataRows.length > MAX_UPLOAD_ROWS) {
    return {
      ok: false,
      error: 'too_many_rows',
      problems: [`At most ${String(MAX_UPLOAD_ROWS)} medicines are allowed per upload.`],
    };
  }

  const problems: string[] = [];
  const rows: ParsedMedicineLine[] = [];
  const headerLen = header.cells.length;

  for (const row of dataRows) {
    if (isCsv && row.cells.length !== headerLen) {
      problems.push(
        `Line ${String(row.line)}: expected ${String(headerLen)} columns, got ${String(row.cells.length)}.`,
      );
      if (problems.length >= 20) break;
      continue;
    }

    const pick = (field: 'name' | 'salt' | 'strength' | 'form'): string => {
      const idx = colMap.indexOf(field);
      return idx >= 0 ? cleanCell(row.cells[idx] ?? '') : '';
    };

    const name = pick('name');
    const salt = pick('salt');
    const strength = pick('strength');
    const form = pick('form');

    if (!name) {
      problems.push(`Line ${String(row.line)}: name is required.`);
    } else if (!HAS_ALNUM.test(name)) {
      problems.push(`Line ${String(row.line)}: name must contain a letter or number.`);
    } else if (name.length > 120) {
      problems.push(`Line ${String(row.line)}: name is too long (max 120 characters).`);
    }

    if (salt.length > 240) {
      problems.push(`Line ${String(row.line)}: salt is too long (max 240 characters).`);
    } else if (salt && splitSaltParts(salt).length > MAX_SALTS_PER_MEDICINE) {
      problems.push(
        `Line ${String(row.line)}: at most ${String(MAX_SALTS_PER_MEDICINE)} salts are allowed per medicine.`,
      );
    }
    if (strength.length > 120) {
      problems.push(`Line ${String(row.line)}: strength is too long (max 120 characters).`);
    }
    if (form.length > 60) {
      problems.push(`Line ${String(row.line)}: form is too long (max 60 characters).`);
    }

    if (problems.length >= 20) break;

    rows.push({
      line: row.line,
      name,
      salt: salt || null,
      strength: strength || null,
      form: form || null,
      brand_key: normalizeBrandKey(name),
    });
  }

  if (problems.length > 0) {
    return { ok: false, error: 'invalid_file', problems };
  }

  return { ok: true, rows };
}

/**
 * Parses and validates an uploaded CSV or Excel (.xlsx) file atomically.
 * Never returns partial rows when any error is found.
 */
export async function parseMedicineUpload(
  bytes: Uint8Array,
  filename: string,
): Promise<ParseUploadResult> {
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      error: 'file_too_large',
      problems: ['The file must be 1 MB or smaller.'],
    };
  }
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      error: 'file_empty',
      problems: ['The file is empty.'],
    };
  }

  const format = detectFormat(filename);
  if (!format) {
    return {
      ok: false,
      error: 'file_type_not_allowed',
      problems: ['Upload a .csv or .xlsx file.'],
    };
  }

  if (format === 'csv') {
    const text = utf8Decoder.decode(bytes);
    const table = splitCsvRows(text);
    if (typeof table === 'string') {
      return { ok: false, error: 'invalid_file', problems: [table] };
    }
    return validateTableRows(table, true);
  }

  const sheet = await parseXlsxToRows(bytes);
  if (!sheet.ok) {
    return { ok: false, error: 'invalid_file', problems: [sheet.problem] };
  }
  return validateTableRows(sheet.rows, false);
}

// ───────────── Optional salt parsing for addCustomBrand() ─────────────

const UNIT_MG: Readonly<Record<string, number>> = { mg: 1, mcg: 0.001, g: 1000, gm: 1000 };
const PART =
  /^([a-z(].*?[a-z0-9)]|[a-z])\s*(?:(\d+(?:\.\d+)?)\s*(mg|mcg|gm|g)(?:\s*\/\s*(\d+(?:\.\d+)?)\s*ml)?)?$/;
const SINGLE_STRENGTH = /^(\d+(?:\.\d+)?)\s*(mg|mcg|gm|g)(?:\s*\/\s*(\d+(?:\.\d+)?)\s*ml)?$/i;

function parseStrengthMg(raw: string): number | null {
  const m = SINGLE_STRENGTH.exec(raw.trim());
  if (!m) return null;
  const mg = Number(m[1]) * (UNIT_MG[(m[2] ?? 'mg').toLowerCase()] ?? 1);
  const perMl = m[3] === undefined ? 1 : Number(m[3]);
  if (!(mg > 0) || !(perMl > 0) || !Number.isFinite(mg) || !Number.isFinite(perMl)) return null;
  return Math.round((mg / perMl) * 1e6) / 1e6;
}

function splitSaltParts(saltText: string): string[] {
  return saltText
    .split('+')
    .map((p) => p.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter((p) => p !== '' && HAS_ALNUM.test(p));
}

/**
 * Converts optional `salt` + `strength` columns into `addCustomBrand()` ingredients.
 * Empty salt returns `[]` so the row is saved as "Not checked" per D-057.
 * Never guesses an unspoken salt or strength. Throws if more than 8 salts are given.
 */
export function parseOptionalIngredients(
  saltRaw: string | null | undefined,
  strengthRaw: string | null | undefined,
): { ingredients: ParsedIngredient[]; strength: string | null } {
  const strengthText = strengthRaw ? cleanCell(strengthRaw) : '';
  const saltText = saltRaw ? cleanCell(saltRaw) : '';
  if (!saltText) {
    return { ingredients: [], strength: strengthText || null };
  }

  const parts = splitSaltParts(saltText);
  if (parts.length > MAX_SALTS_PER_MEDICINE) {
    throw new RangeError(
      `At most ${String(MAX_SALTS_PER_MEDICINE)} salts are allowed per medicine.`,
    );
  }

  if (parts.length === 0) {
    return { ingredients: [], strength: strengthText || null };
  }

  const ingredients: ParsedIngredient[] = parts.map((part) => {
    const m = PART.exec(part);
    if (!m || !m[1]) {
      return { salt: part.slice(0, 120), strength_mg: null };
    }
    const name = m[1].replace(/\s+/g, ' ').trim().slice(0, 120);
    if (m[2] === undefined) {
      return { salt: name, strength_mg: null };
    }
    const mg = Number(m[2]) * (UNIT_MG[m[3] ?? 'mg'] ?? 1);
    const perMl = m[4] === undefined ? 1 : Number(m[4]);
    if (!(mg > 0) || !(perMl > 0) || !Number.isFinite(mg) || !Number.isFinite(perMl)) {
      return { salt: name, strength_mg: null };
    }
    return { salt: name, strength_mg: Math.round((mg / perMl) * 1e6) / 1e6 };
  });

  if (ingredients.length === 1 && ingredients[0]?.strength_mg === null && strengthText) {
    const singleMg = parseStrengthMg(strengthText);
    if (singleMg !== null) {
      ingredients[0] = { salt: ingredients[0].salt, strength_mg: singleMg };
    }
  }

  return { ingredients, strength: strengthText || null };
}

// ───────────── Sample file builders ─────────────

export const SAMPLE_MEDICINES_ROWS: readonly (readonly [string, string, string, string])[] = [
  ['Dolo 650', 'paracetamol', '650 mg', 'tablet'],
  ['Clinic Local Syrup', '', '', 'syrup'],
  ['Amoxyclav Local 625', 'amoxicillin 500 mg + clavulanic acid 125 mg', '625 mg', 'tablet'],
];

function csvEscape(cell: string): string {
  if (/[",\r\n]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`;
  return cell;
}

export const SAMPLE_CSV =
  [['name', 'salt', 'strength', 'form'], ...SAMPLE_MEDICINES_ROWS]
    .map((row) => row.map(csvEscape).join(','))
    .join('\n') + '\n';

const XML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};
const escapeXml = (s: string) => s.replace(/[&<>"]/g, (ch) => XML_ENTITIES[ch] ?? ch);

const XLSX_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const XLSX_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const XLSX_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XLSX_PKG = 'http://schemas.openxmlformats.org/package/2006';
const XLSX_TYPES = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

/** Builds a minimal valid .xlsx sample file (opens in Excel and Google Sheets). */
export function makeSampleXlsx(): Uint8Array {
  const cellXml = (value: string) =>
    value === ''
      ? '<c/>'
      : `<c t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
  const rowXml = (cells: readonly string[]) => `<row>${cells.map(cellXml).join('')}</row>`;
  const sheet = [
    `${XLSX_HEAD}<worksheet xmlns="${XLSX_MAIN}"><sheetData>`,
    rowXml(['name', 'salt', 'strength', 'form']),
    ...SAMPLE_MEDICINES_ROWS.map((r) => rowXml(r)),
    '</sheetData></worksheet>',
  ].join('');

  const files: readonly { name: string; data: Uint8Array }[] = [
    {
      name: '[Content_Types].xml',
      data: utf8Encoder.encode(
        `${XLSX_HEAD}<Types xmlns="${XLSX_PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${XLSX_TYPES}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${XLSX_TYPES}.worksheet+xml"/></Types>`,
      ),
    },
    {
      name: '_rels/.rels',
      data: utf8Encoder.encode(
        `${XLSX_HEAD}<Relationships xmlns="${XLSX_PKG}/relationships"><Relationship Id="rId1" Type="${XLSX_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: utf8Encoder.encode(
        `${XLSX_HEAD}<workbook xmlns="${XLSX_MAIN}" xmlns:r="${XLSX_REL}"><sheets><sheet name="Medicines" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: utf8Encoder.encode(
        `${XLSX_HEAD}<Relationships xmlns="${XLSX_PKG}/relationships"><Relationship Id="rId1" Type="${XLSX_REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: utf8Encoder.encode(sheet),
    },
  ];

  return writeStoredZip(files);
}
