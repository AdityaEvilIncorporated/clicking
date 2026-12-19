// Synthetic data only. Strengths and limits are test fixtures, not clinical guidance.
import { describe, expect, it } from 'vitest';
import {
  ImportError,
  parseAllergyGroups,
  parseBrands,
  parseComposition,
  parseCsv,
  parseSalts,
  readDrugMaster,
} from './index';

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, CRLF, comments, BOM and blank lines', () => {
    const text =
      '\uFEFF# comment line\r\na,b\r\n"x, y","say ""hi"""\r\n\r\n# another\n1,"multi\nline"';
    expect(parseCsv(text, ['a'])).toEqual([
      { line: 3, fields: { a: 'x, y', b: 'say "hi"' } },
      { line: 6, fields: { a: '1', b: 'multi\nline' } },
    ]);
  });
  it.each([
    ['', 'CSV is empty'],
    ['# only a comment', 'CSV is empty'],
    ['a,b\n1,2', 'missing: c'],
    ['a,c\n1', 'line 2: expected 2 fields, got 1'],
    ['a,c\n"1,2', 'unterminated'],
  ])('rejects %j', (text, msg) => {
    expect(() => parseCsv(text, ['a', 'c'])).toThrow(msg);
  });
  it('keeps a header-only file empty and trims cells', () => {
    expect(parseCsv('a , c\n', ['a', 'c'])).toEqual([]);
    expect(parseCsv('a,c\n  1 ,2  ', ['a', 'c'])[0]?.fields).toEqual({ a: '1', c: '2' });
  });
});

describe('parseComposition', () => {
  it.each([
    ['Paracetamol 650 mg', [{ salt: 'paracetamol', strength_mg: 650 }], '650 mg'],
    [
      'Amoxicillin 500 mg + Clavulanic  Acid 125mg',
      [
        { salt: 'amoxicillin', strength_mg: 500 },
        { salt: 'clavulanic acid', strength_mg: 125 },
      ],
      '500 mg + 125 mg',
    ],
    ['Paracetamol 250 mg/5 ml', [{ salt: 'paracetamol', strength_mg: 50 }], '250 mg/5 ml'],
    ['Testamol 500 mcg', [{ salt: 'testamol', strength_mg: 0.5 }], '500 mcg'],
    ['Testamol 1 g', [{ salt: 'testamol', strength_mg: 1000 }], '1 g'],
    ['Vitamin B12 500 mcg', [{ salt: 'vitamin b12', strength_mg: 0.5 }], '500 mcg'],
    ['Clavulanic acid', [{ salt: 'clavulanic acid', strength_mg: null }], null],
  ])('%j', (text, ingredients, strength) => {
    expect(parseComposition(text)).toEqual({ ingredients, strength });
  });
  it.each(['', '500 mg', 'Testamol 0 mg', 'Testamol 5 mg/0 ml'])('rejects %j', (text) => {
    expect(typeof parseComposition(text)).toBe('string');
  });
});

describe('parseSalts', () => {
  it('normalises names and classes, empty limit = null', () => {
    const rows = parseSalts(
      'cdci_code,salt_name,drug_classes,max_daily_mg\nX1, Clavulanic  Acid ,Penicillins; beta-lactamase inhibitors;penicillins,\n,Paracetamol,analgesics,4000',
    );
    expect(rows).toEqual([
      {
        name: 'clavulanic acid',
        cdci_code: 'X1',
        drug_classes: ['penicillins', 'beta-lactamase inhibitors'],
        max_daily_mg: null,
      },
      { name: 'paracetamol', cdci_code: null, drug_classes: ['analgesics'], max_daily_mg: 4000 },
    ]);
  });
  it('lists every bad line', () => {
    const run = () =>
      parseSalts('salt_name,drug_classes,max_daily_mg\n,a,\nx,a,-1\nX,a,abc\ny,a,0');
    expect(run).toThrow(ImportError);
    try {
      run();
    } catch (e) {
      expect((e as ImportError).problems).toEqual([
        'salts line 2: salt_name is empty',
        'salts line 3: max_daily_mg must be a positive number',
        'salts line 4: duplicate salt "x"',
        'salts line 4: max_daily_mg must be a positive number',
        'salts line 5: max_daily_mg must be a positive number',
      ]);
    }
  });
});

describe('parseAllergyGroups', () => {
  it('reads groups', () => {
    expect(parseAllergyGroups('allergen,covers\nNSAIDs,nsaids;Aspirin')).toEqual([
      { allergen: 'nsaids', covers: ['nsaids', 'aspirin'] },
    ]);
  });
  it('rejects empty and duplicate rows', () => {
    expect(() => parseAllergyGroups('allergen,covers\n,x\na,\nA,y')).toThrow(
      /line 2: allergen is empty[\s\S]*line 3: covers is empty[\s\S]*line 4: duplicate "a"/,
    );
  });
});

describe('parseBrands', () => {
  const known = new Set(['paracetamol', 'ibuprofen']);
  const header = 'brand_name,composition,dosage_form,schedule,manufacturer,aliases\n';
  it('reads a brand with aliases', () => {
    expect(
      parseBrands(
        `${header}Combiflam,Ibuprofen 400 mg + Paracetamol 325 mg, Tablet ,h,Testpharma,combi flam| Combi Flam |--`,
        known,
      ),
    ).toEqual([
      {
        brand_name: 'Combiflam',
        ingredients: [
          { salt: 'ibuprofen', strength_mg: 400 },
          { salt: 'paracetamol', strength_mg: 325 },
        ],
        strength: '400 mg + 325 mg',
        dosage_form: 'tablet',
        schedule: 'H',
        manufacturer: 'Testpharma',
        aliases: ['combi flam'],
      },
    ]);
  });
  it('works without the optional columns', () => {
    expect(
      parseBrands('brand_name,composition,schedule\nDolo 650,Paracetamol 650 mg,OTC', known)[0],
    ).toMatchObject({
      dosage_form: null,
      manufacturer: null,
      aliases: [],
    });
  });
  it('lists every bad line', () => {
    expect(() =>
      parseBrands(
        `${header},Paracetamol 1 mg,,H,,\nDolo,Paracetamol 1 mg,,Q,,\nDOLO,Testamol 1 mg,,H,,\nX,500 mg,,H,,`,
        known,
      ),
    ).toThrow(
      /line 2: brand_name is empty[\s\S]*line 3: schedule must be[\s\S]*line 4: duplicate brand "DOLO"[\s\S]*line 4: salt "testamol" is not in the salt master[\s\S]*line 5: composition cannot read/,
    );
  });
});

describe('committed sample files', () => {
  it('parse cleanly and are labelled as samples', async () => {
    const data = await readDrugMaster();
    expect(data.saltSource).toBe('sample');
    expect(data.allergySource).toBe('sample');
    expect(data.salts.length).toBeGreaterThanOrEqual(10);
    expect(data.brands.map((b) => b.brand_name)).toContain('Augmentin 625 Duo');
  });
});
