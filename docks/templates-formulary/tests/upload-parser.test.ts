import { describe, expect, it } from 'vitest';
import {
  makeSampleXlsx,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_ROWS,
  normalizeBrandKey,
  parseMedicineUpload,
  parseOptionalIngredients,
  SAMPLE_CSV,
} from '../api/upload-parser';

const enc = new TextEncoder();

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const doneWrite = writer.write(copy).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    total += value.byteLength;
  }
  await doneWrite;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function zipDeflated(entries: Record<string, string>): Promise<Uint8Array> {
  const locals: Uint8Array[] = [];
  const cds: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = enc.encode(name);
    const raw = enc.encode(content);
    const comp = await deflateRaw(raw);

    const local = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 8, true); // deflate-raw
    lv.setUint32(18, comp.byteLength, true);
    lv.setUint32(22, raw.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    local.set(nameBytes, 30);
    locals.push(local, comp);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(20, comp.byteLength, true);
    cv.setUint32(24, raw.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cds.push(cd);

    offset += local.byteLength + comp.byteLength;
  }
  const cdSize = cds.reduce((a, b) => a + b.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, cds.length, true);
  ev.setUint16(10, cds.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const p of [...locals, ...cds, eocd]) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

async function buildSharedStringXlsx(rows: string[][]): Promise<Uint8Array> {
  const strings: string[] = [];
  const indexOf = (s: string) => {
    const i = strings.indexOf(s);
    if (i >= 0) return i;
    strings.push(s);
    return strings.length - 1;
  };
  const colLetter = (idx: number) => String.fromCharCode(65 + idx);
  const sheetRows = rows
    .map((cells, rIdx) => {
      const cellsXml = cells
        .map((v, cIdx) => {
          if (v === '') return '';
          const ref = `${colLetter(cIdx)}${String(rIdx + 1)}`;
          return `<c r="${ref}" t="s"><v>${String(indexOf(v))}</v></c>`;
        })
        .join('');
      return `<row r="${String(rIdx + 1)}">${cellsXml}</row>`;
    })
    .join('');

  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  return zipDeflated({
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    'xl/workbook.xml': `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `${head}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`,
    'xl/worksheets/sheet1.xml': `${head}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
  });
}

describe('parseMedicineUpload (CSV & XLSX)', () => {
  it('round-trips the built-in sample CSV cleanly', async () => {
    const res = await parseMedicineUpload(enc.encode(SAMPLE_CSV), 'soma-medicines-sample.csv');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rows).toEqual([
      {
        line: 2,
        name: 'Dolo 650',
        salt: 'paracetamol',
        strength: '650 mg',
        form: 'tablet',
        brand_key: 'dolo650',
      },
      {
        line: 3,
        name: 'Clinic Local Syrup',
        salt: null,
        strength: null,
        form: 'syrup',
        brand_key: 'cliniclocalsyrup',
      },
      {
        line: 4,
        name: 'Amoxyclav Local 625',
        salt: 'amoxicillin 500 mg + clavulanic acid 125 mg',
        strength: '625 mg',
        form: 'tablet',
        brand_key: 'amoxyclavlocal625',
      },
    ]);
  });

  it('round-trips the built-in sample XLSX (stored zip) cleanly', async () => {
    const xlsx = makeSampleXlsx();
    const res = await parseMedicineUpload(xlsx, 'soma-medicines-sample.xlsx');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rows).toHaveLength(3);
    expect(res.rows[0]?.name).toBe('Dolo 650');
    expect(res.rows[1]?.salt).toBeNull();
    expect(res.rows[1]?.form).toBe('syrup');
    expect(res.rows[2]?.salt).toBe('amoxicillin 500 mg + clavulanic acid 125 mg');
  });

  it('reads deflated XLSX workbooks using sharedStrings and sparse cell references', async () => {
    const xlsx = await buildSharedStringXlsx([
      ['Name', 'Salt', 'Strength', 'Form'],
      ['Local Tab A', '', '500 mg', 'tablet'],
      ['Local Drop B', '', '', 'drops'],
    ]);
    const res = await parseMedicineUpload(xlsx, 'clinic.xlsx');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rows).toEqual([
      {
        line: 2,
        name: 'Local Tab A',
        salt: null,
        strength: '500 mg',
        form: 'tablet',
        brand_key: 'localtaba',
      },
      {
        line: 3,
        name: 'Local Drop B',
        salt: null,
        strength: null,
        form: 'drops',
        brand_key: 'localdropb',
      },
    ]);
  });

  it('handles UTF-8 BOM, CRLF, comments, quoted commas, and name-only CSV', async () => {
    const csv = '\uFEFF# clinic list\r\nbrand_name\r\n"Alpha, Plus 10"\r\n\r\n"Beta ""Extra"""\r\n';
    const res = await parseMedicineUpload(enc.encode(csv), 'list.csv');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rows.map((r) => r.name)).toEqual(['Alpha, Plus 10', 'Beta "Extra"']);
  });

  it('accepts exactly 1,000 rows and rejects 1,001 rows', async () => {
    const okLines = [
      'name',
      ...Array.from({ length: MAX_UPLOAD_ROWS }, (_, i) => `Med ${String(i + 1)}`),
    ].join('\n');
    const okRes = await parseMedicineUpload(enc.encode(okLines), 'ok.csv');
    expect(okRes.ok).toBe(true);
    if (okRes.ok) expect(okRes.rows).toHaveLength(MAX_UPLOAD_ROWS);

    const tooMany = [
      'name',
      ...Array.from({ length: MAX_UPLOAD_ROWS + 1 }, (_, i) => `Med ${String(i + 1)}`),
    ].join('\n');
    const badRes = await parseMedicineUpload(enc.encode(tooMany), 'too-many.csv');
    expect(badRes).toMatchObject({ ok: false, error: 'too_many_rows' });
  });

  it('rejects files over 1 MB, empty files, bad extensions, corrupt XLSX, missing name column, and blank names', async () => {
    expect(
      await parseMedicineUpload(new Uint8Array(MAX_UPLOAD_BYTES + 1), 'big.csv'),
    ).toMatchObject({ ok: false, error: 'file_too_large' });
    expect(await parseMedicineUpload(new Uint8Array(0), 'empty.csv')).toMatchObject({
      ok: false,
      error: 'file_empty',
    });
    expect(await parseMedicineUpload(enc.encode('name\nA'), 'bad.txt')).toMatchObject({
      ok: false,
      error: 'file_type_not_allowed',
    });
    expect(await parseMedicineUpload(enc.encode('not a zip'), 'fake.xlsx')).toMatchObject({
      ok: false,
      error: 'invalid_file',
    });
    expect(
      await parseMedicineUpload(enc.encode('salt,form\nparacetamol,tablet'), 'nosalt.csv'),
    ).toEqual({
      ok: false,
      error: 'invalid_file',
      problems: ['Missing required column: name.'],
    });
    // Zero-PII error messages: reports line number, never echoes text.
    const blank = await parseMedicineUpload(enc.encode('name,salt\nValidMed,x\n,secret'), 'b.csv');
    expect(blank.ok).toBe(false);
    if (!blank.ok) {
      expect(blank.problems).toEqual(['Line 3: name is required.']);
      expect(JSON.stringify(blank.problems)).not.toContain('secret');
    }

    // Rejects more than 8 salts instead of silently truncating.
    const nineSalts = 's1 + s2 + s3 + s4 + s5 + s6 + s7 + s8 + s9';
    const tooManySalts = await parseMedicineUpload(
      enc.encode(`name,salt\nComboMed,${nineSalts}`),
      'combo.csv',
    );
    expect(tooManySalts).toEqual({
      ok: false,
      error: 'invalid_file',
      problems: ['Line 2: at most 8 salts are allowed per medicine.'],
    });
  });

  it('handles malformed unclosed XML tags in linear time without throwing', async () => {
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const badSheet = `${head}<worksheet><sheetData>` + '<row><c t="inlineStr"><is><t>x'.repeat(200);
    const xlsx = await zipDeflated({
      '[Content_Types].xml': `${head}<Types/>`,
      'xl/worksheets/sheet1.xml': badSheet,
    });
    const res = await parseMedicineUpload(xlsx, 'unclosed.xlsx');
    expect(res).toMatchObject({ ok: false, error: 'file_empty' });
  });
});

describe('parseOptionalIngredients & normalizeBrandKey', () => {
  it('returns empty ingredients when salt is blank while preserving strength (D-057)', () => {
    expect(parseOptionalIngredients(null, '500 mg')).toEqual({
      ingredients: [],
      strength: '500 mg',
    });
    expect(parseOptionalIngredients('   ', '')).toEqual({
      ingredients: [],
      strength: null,
    });
  });

  it('parses single and combination salts with strengths', () => {
    expect(parseOptionalIngredients('Paracetamol', '650 mg')).toEqual({
      ingredients: [{ salt: 'paracetamol', strength_mg: 650 }],
      strength: '650 mg',
    });
    expect(
      parseOptionalIngredients('Amoxicillin 500 mg + Clavulanic Acid 125 mg', '625 mg'),
    ).toEqual({
      ingredients: [
        { salt: 'amoxicillin', strength_mg: 500 },
        { salt: 'clavulanic acid', strength_mg: 125 },
      ],
      strength: '625 mg',
    });
    expect(parseOptionalIngredients('Novel Extract', null)).toEqual({
      ingredients: [{ salt: 'novel extract', strength_mg: null }],
      strength: null,
    });
    expect(() =>
      parseOptionalIngredients('s1 + s2 + s3 + s4 + s5 + s6 + s7 + s8 + s9', null),
    ).toThrow(RangeError);
  });

  it('normalizes brand keys to match app.drug_key', () => {
    expect(normalizeBrandKey('Pan-D 40 mg')).toBe('pand40mg');
    expect(normalizeBrandKey('  Dolo-650  ')).toBe('dolo650');
  });
});
