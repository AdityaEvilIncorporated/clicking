import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cdciFileOf, CdciFormatError, readCdci, type CdciInput } from './cdci';

/*
 * The CDCI reader on a MADE-UP package (sample/cdci): invented substances, brands and companies.
 * The headings, the empty cell at the end of each line and the wording are as in the real release
 * of 15 December 2026.
 */
const DIR = fileURLToPath(new URL('../sample/cdci/', import.meta.url));
const sample: CdciInput[] = readdirSync(DIR).map((name) => ({
  name,
  text: readFileSync(DIR + name, 'utf8'),
}));
const change = (part: string, edit: (text: string) => string): CdciInput[] =>
  sample.map((f) => (f.name.includes(part) ? { ...f, text: edit(f.text) } : f));

const HEADINGS = {
  substance: ['Identifier', 'Substance Name'],
  generic: ['Identifier', 'Generic Name', 'Substance Identifier', 'Dose Form'],
  brand: [
    'Identifier',
    'Brand Name',
    'Product Identifier',
    'Supplier Identifier',
    'Generic Identifier',
  ],
  product: ['Identifier', 'Product Name'],
  supplier: ['Identifier', 'Supplier Name'],
  form: ['Identifier', 'Dose Form'],
};
const pack = (rows: Record<keyof typeof HEADINGS, string[][]>) =>
  readCdci(
    (Object.keys(HEADINGS) as (keyof typeof HEADINGS)[]).map((k) => ({
      name: `${k}.txt`,
      text: [HEADINGS[k], ...rows[k]].map((row) => row.join('\t')).join('\r\n'),
    })),
  );

/** One brand of one generic with this name and form, built from the given substances. */
function one(genericName: string, form = 'oral tablet', subs = ['Alphamol', 'Betacillin']) {
  const used = subs.filter((s) => genericName.toLowerCase().includes(s.toLowerCase()));
  const r = pack({
    substance: subs.map((s, i) => [`s${i}`, s]),
    generic: [['g', genericName, used.map((s) => `s${subs.indexOf(s)}`).join('+'), 'f']],
    brand: [['b', 'Testbrand', 'p', 'c', 'g']],
    product: [['p', 'Testbrand']],
    supplier: [['c', 'Test Labs']],
    form: [['f', form]],
  });
  return r.brands[0]
    ? { strength: r.brands[0].strength, mg: r.brands[0].ingredients.map((i) => i.strength_mg) }
    : (r.leftOut[0]?.reason ?? 'nothing');
}

/** Brands called "Testbrand" of Test Labs, one for each generic name. */
const sameName = (...generics: string[]) =>
  pack({
    substance: [
      ['s0', 'Alphamol'],
      ['s1', 'Betacillin'],
    ],
    generic: generics.map((g, i) => [`g${i}`, g, g.startsWith('Alpha') ? 's0' : 's1', 'f']),
    brand: generics.map((_, i) => [`b${i}`, 'Testbrand', 'p', `c${i % 2}`, `g${i}`]),
    product: [['p', 'Testbrand']],
    supplier: [
      ['c0', 'Test Labs Limited'],
      ['c1', 'Test  Labs. Limited'],
    ],
    form: [['f', 'oral tablet']],
  });

describe('the made-up package', () => {
  const r = readCdci(sample);
  const by = (name: string) => r.brands.find((b) => b.brand_name === name);

  it('joins brand, generic, substance, strength, form and company', () => {
    expect(by('Samplic Duo')).toEqual({
      brand_name: 'Samplic Duo',
      product_name: null,
      cdci_code: '500004',
      generic_salt: 'samplicillin + examplavulanic acid',
      strength: '500 mg + 125 mg',
      dosage_form: 'oral tablet',
      manufacturer: 'Sample Labs',
      ingredients: [
        { salt: 'samplicillin', strength_mg: 500 },
        { salt: 'examplavulanic acid', strength_mg: 125 },
      ],
    });
  });

  it('gives the strengths of one brand their own names, and keeps the name on the pack', () => {
    expect(r.brands.filter((b) => b.product_name === 'Madol').map((b) => b.brand_name)).toEqual([
      'Madol 500 mg',
      'Madol 650 mg',
      'Madol 250 mg/5 ml',
    ]);
  });

  it('stores a liquid per ml', () => {
    expect(by('Madol 250 mg/5 ml')?.ingredients).toEqual([{ salt: 'madeupamol', strength_mg: 50 }]);
  });

  it('keeps a strength it cannot turn into mg as text only', () => {
    expect(by('Fakederm')).toMatchObject({
      strength: '0.1 % w/w',
      ingredients: [{ salt: 'fakesteroid', strength_mg: null }],
    });
  });

  it('reads a number in a substance name as part of the name', () => {
    expect(by('Mockvit')?.ingredients).toEqual([{ salt: 'mocktamin b12', strength_mg: 1.5 }]);
  });

  it('lists every line it leaves out, with the reason, and guesses nothing', () => {
    expect(r.leftOut.map((l) => [l.line, l.reason])).toEqual([
      [9, expect.stringContaining('no strength for "testoprazole"')],
      [10, 'its generic has a substance that is not in the Substance Master'],
      [11, 'listed more than once'],
      [12, 'its name and its generic give different strengths'],
      [13, 'its generic is not in the Generic Master'],
      [15, 'the line has missing or extra columns'],
    ]);
    expect(r.brands.length + r.leftOut.length).toBe(14);
  });
});

describe('strengths', () => {
  it.each([
    ['Alphamol 500 mg oral tablet', '500 mg', [500]],
    ['Alphamol 1,000 mg oral tablet', '1,000 mg', [1000]],
    ['Alphamol 0.5 g oral tablet', '0.5 g', [500]],
    ['Alphamol 500 milligram/1 each oral tablet', '500 milligram', [500]],
    ['Alphamol 400 IU oral tablet', '400 IU', [null]],
    ['Alphamol 3 mIU oral tablet', '3 mIU', [null]],
    ['Alphamol 250 nanogram oral tablet', '250 nanogram', [0.00025]],
    ['Alphamol 10 mg/1 g cutaneous gel', '10 mg/g', [null]],
    ['Alphamol anhydrous (as alphamol) 1 g oral tablet', '1 g', [1000]],
    ['Alphamol 250 mg + Betacillin 1 g oral tablet', '250 mg + 1 g', [250, 1000]],
    ['Alphamol oral tablet', null, [null]],
  ])('%s', (name, strength, mg) => {
    expect(one(name)).toEqual({ strength, mg });
  });

  it('a liquid without "per ml" has no mg, so its dose is not checked', () => {
    expect(one('Alphamol 125 mg oral suspension', 'oral suspension')).toEqual({
      strength: '125 mg',
      mg: [null],
    });
    expect(one('Alphamol 125 mg per 5 ml syrup', 'syrup')).toEqual({
      strength: '125 mg per 5 ml',
      mg: [25],
    });
  });

  it.each([
    ['Alphamol and Betacillin 500 mg/125 mg oral tablet', 'no strength for "alphamol"'],
    ['Alphamol 500 mg 650 mg oral tablet', 'more than one strength'],
    ['500 mg Alphamol oral tablet', 'no strength for "alphamol"'],
    ['Alphamol 500 blobs oral tablet', 'a number that is not a known strength'],
    ['Alphamol 500 mg 24 blobs oral tablet', 'a number that is not a known strength'],
    ['Alphamol 500 mg and alphamol 650 mg oral tablet', 'named twice'],
  ])('leaves out %s', (name, reason) => {
    expect(one(name)).toContain(reason);
  });
});

describe('brands with one name', () => {
  it('one medicine listed twice is kept once, also when the company is spelled differently', () => {
    const r = sameName('Alphamol 5 mg oral tablet', 'Alphamol 5 mg oral tablet');
    expect(r.brands).toHaveLength(1);
    expect(r.leftOut.map((l) => l.reason)).toEqual(['listed more than once']);
  });

  it('two compositions under one name both stay, and say what is in them', () => {
    const r = sameName('Alphamol 5 mg oral tablet', 'Betacillin 5 mg oral tablet');
    expect(r.leftOut).toEqual([]);
    expect(r.brands.map((b) => b.brand_name)).toEqual([
      'Testbrand 5 mg (oral tablet) (Test Labs Limited) (alphamol)',
      'Testbrand 5 mg (oral tablet) (Test Labs. Limited) (betacillin)',
    ]);
  });

  it('12.5 mcg and 125 mcg never share a name, though the search drops the point', () => {
    const r = sameName('Alphamol 12.5 mcg oral tablet', 'Alphamol 125 mcg oral tablet');
    expect(r.brands.map((b) => [b.brand_name, b.ingredients[0]?.strength_mg])).toEqual([
      ['Testbrand 12.5 mcg (0.0125 mg)', 0.0125],
      ['Testbrand 125 mcg', 0.125],
    ]);
  });
});

it('uses the names Indian doctors use, not the American ones of the list', () => {
  const r = pack({
    substance: [['s', 'Acetaminophen']],
    generic: [['g', 'Acetaminophen 650 mg oral tablet', 's', 'f']],
    brand: [['b', 'Testbrand 650 mg oral tablet', 'p', 'c', 'g']],
    product: [['p', 'Testbrand']],
    supplier: [['c', 'Test Labs']],
    form: [['f', 'oral tablet']],
  });
  expect(r.brands[0]?.generic_salt).toBe('paracetamol');
});

describe('a package it does not know', () => {
  it('stops and shows the headings when a column has another name', () => {
    expect(() =>
      readCdci(change('Generic_', (t) => t.replace('Substance Identifier', 'Ingredient Ref'))),
    ).toThrow(
      'Generic Master: no column "Substance Identifier". The headings are: Identifier, Generic Name, Ingredient Ref',
    );
  });

  it('accepts headings that differ only in case, spaces and underscores', () => {
    const r = readCdci(change('Generic_', (t) => t.replace('Generic Name', 'GENERIC_NAME')));
    expect(r.brands).toHaveLength(8);
  });

  it('stops when a file is missing or there are two', () => {
    expect(() => readCdci(sample.filter((f) => !f.name.includes('Supplier')))).toThrow(
      'Missing: Supplier Master',
    );
    expect(() => readCdci([...sample, ...sample])).toThrow(CdciFormatError);
  });

  it.each([
    ['Substance_Master.txt', 'substance'],
    ['ProductName_Master.txt', 'product'],
    ['BrandMaster.txt', 'brand'],
    ['ProductMaster.txt', 'product'],
    ['DrugForm_Master.tsv', 'form'],
    ['RouteOfAdministration_Master.txt', null],
    ['License.txt', null],
    ['Brand_Master.pdf', null],
  ])('%s is read as %s', (name, kind) => {
    expect(cdciFileOf(name)).toBe(kind);
  });
});
