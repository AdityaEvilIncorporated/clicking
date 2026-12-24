import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cdciFileOf, CdciFormatError, readCdci, type CdciInput } from './cdci';

/*
 * The CDCI reader on a MADE-UP package (sample/cdci): invented substances, brands and companies.
 * The real headings are not public, so the sample uses the ones cdci-columns.ts expects.
 */
const DIR = fileURLToPath(new URL('../sample/cdci/', import.meta.url));
const sample: CdciInput[] = readdirSync(DIR).map((name) => ({
  name,
  text: readFileSync(DIR + name, 'utf8'),
}));
const change = (part: string, edit: (text: string) => string): CdciInput[] =>
  sample.map((f) => (f.name.includes(part) ? { ...f, text: edit(f.text) } : f));

/** One brand of one generic with this name and form, built from substances a, b, c. */
function one(genericName: string, form = 'oral tablet', subs = ['Alphamol', 'Betacillin']) {
  const tsv = (...rows: string[][]) => rows.map((r) => r.join('\t')).join('\n');
  const used = subs.filter((s) => genericName.toLowerCase().includes(s.toLowerCase()));
  const r = readCdci([
    { name: 'substance.txt', text: tsv(['Id', 'Name'], ...subs.map((s, i) => [`s${i}`, s])) },
    {
      name: 'generic.txt',
      text: tsv(
        ['Id', 'Name', 'Substance Id', 'Form Id'],
        ['g', genericName, used.map((s) => `s${subs.indexOf(s)}`).join(','), 'f'],
      ),
    },
    {
      name: 'brand.txt',
      text: tsv(
        ['Id', 'Name', 'Generic Id', 'Product Id', 'Supplier Id'],
        ['b', 'X', 'g', 'p', 'c'],
      ),
    },
    { name: 'product.txt', text: tsv(['Id', 'Name'], ['p', 'Testbrand']) },
    { name: 'supplier.txt', text: tsv(['Id', 'Name'], ['c', 'Test Labs']) },
    { name: 'form.txt', text: tsv(['Id', 'Name'], ['f', form]) },
  ]);
  return r.brands[0]
    ? { strength: r.brands[0].strength, mg: r.brands[0].ingredients.map((i) => i.strength_mg) }
    : (r.leftOut[0]?.reason ?? 'nothing');
}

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
      [13, 'its generic is not in the Generic Master'],
      [15, 'the line has missing or extra columns'],
    ]);
    expect(r.inactive).toBe(1);
    expect(r.brands.length + r.leftOut.length + r.inactive).toBe(14);
  });
});

describe('strengths', () => {
  it.each([
    ['Alphamol 500 mg oral tablet', '500 mg', [500]],
    ['Alphamol 1,000 mg oral tablet', '1,000 mg', [1000]],
    ['Alphamol 0.5 g oral tablet', '0.5 g', [500]],
    ['Alphamol 500 milligram/1 each oral tablet', '500 milligram/1 each', [500]],
    ['Alphamol 400 IU oral tablet', '400 iu', [null]],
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

describe('a package it does not know', () => {
  it('stops and shows the headings when a column has another name', () => {
    expect(() =>
      readCdci(change('Generic_', (t) => t.replace('Substance Id', 'Ingredient Ref'))),
    ).toThrow(
      'Generic Master: no column for "Substance Id". The headings are: Generic Id, Generic Name, Ingredient Ref',
    );
  });

  it('accepts headings that differ only in case, spaces and underscores', () => {
    const r = readCdci(change('Generic_', (t) => t.replace('Generic Id', 'GENERIC_ID')));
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
    ['DrugForm_Master.tsv', 'form'],
    ['RouteOfAdministration_Master.txt', null],
    ['License.txt', null],
    ['Brand_Master.pdf', null],
  ])('%s is read as %s', (name, kind) => {
    expect(cdciFileOf(name)).toBe(kind);
  });
});
