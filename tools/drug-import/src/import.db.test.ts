import { createDb, withClinic } from '@clinic-os/db';
import { matchDrug } from '@clinic-os/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PATIENT_APP_URL } from '../../../packages/db/test/env';
import { buildWorld, openStack, type World } from '../../../packages/db/test/world';
import { importDrugMaster, readDrugMaster } from './index';

/*
 * Imports the committed SYNTHETIC sample master into the test database, then checks the
 * 4-stage matcher on misheard Hinglish brand names (docs/05 §2), as Clinic A's doctor through
 * RLS. Strengths are test fixtures, not clinical guidance.
 */

// The drug master lives in the patient DB (D-024); imported by its migration owner.
const s = openStack();
const owner = s.patient;
const handle = createDb(PATIENT_APP_URL, { max: 1 });
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await Promise.all([s.end(), handle.sql.end()]);
});

const match = (text: string, doctorId?: string) =>
  withClinic(handle.db, { userId: w.a.doctorId, clinicId: w.a.clinicId }, (tx) =>
    matchDrug(tx, { text, doctorId: doctorId ?? w.a.doctorId }),
  );

describe('import', () => {
  it('loads the sample files and is idempotent', async () => {
    const data = await readDrugMaster();
    const first = await importDrugMaster(owner, data);
    expect(first).toMatchObject({ salts: data.salts.length, brands: data.brands.length });
    const again = await importDrugMaster(owner, data);
    expect(again.aliases).toBe(0);
    // Other DB test files add their own global rows, so count only the sample's brands.
    const names = data.brands.map((b) => b.brand_name);
    const [n] = await owner`
      SELECT count(*)::int AS n FROM drugs_master
      WHERE clinic_id IS NULL AND source = 'brand_csv' AND brand_name IN ${owner(names)}`;
    expect(n?.n).toBe(data.brands.length);
    const [aug] = await owner`
      SELECT generic_salt, strength, schedule, drug_classes, jsonb_typeof(ingredients) AS t
      FROM drugs_master WHERE clinic_id IS NULL AND brand_key = 'augmentin625duo'`;
    expect(aug).toEqual({
      generic_salt: 'amoxicillin + clavulanic acid',
      strength: '500 mg + 125 mg',
      schedule: 'H',
      drug_classes: ['beta-lactamase inhibitors', 'penicillins'],
      t: 'array',
    });
    const [salt] = await owner`SELECT source FROM salts WHERE name = 'paracetamol'`;
    expect(salt?.source).toBe('sample');
  });

  it('a bad file fails the whole import with line numbers, writing nothing', async () => {
    const data = await readDrugMaster();
    const before = await owner`SELECT count(*)::int AS n FROM salts`;
    await expect(
      importDrugMaster(owner, {
        ...data,
        salts: [...data.salts, { name: '', cdci_code: null, drug_classes: [], max_daily_mg: null }],
      }),
    ).rejects.toThrow();
    const after = await owner`SELECT count(*)::int AS n FROM salts`;
    expect(after[0]?.n).toBe(before[0]?.n);
  });
});

describe('matcher on misheard brands (sample master)', () => {
  it.each([
    ['Dolo 650', 'Dolo 650', 'GREEN', 'exact'],
    ['tab dolo 650 mg', 'Dolo 650', 'GREEN', 'exact'],
    ['dholo 650', 'Dolo 650', 'GREEN', 'exact'],
    ['Pan D', 'Pan-D', 'GREEN', 'exact'],
    ['pandi', 'Pan-D', 'GREEN', 'exact'],
    ['pan dee', 'Pan-D', 'GREEN', 'exact'],
    ['Augmentin 625', 'Augmentin 625 Duo', null, 'trigram'],
    ['og men tin 625', 'Augmentin 625 Duo', null, 'phonetic'],
    ['argument in 625', 'Augmentin 625 Duo', null, null],
    ['ajit ral 500', 'Azithral 500', null, null],
    ['azitrol', 'Azithral 500', null, null],
    ['Thelma H', 'Telma H', 'GREEN', 'exact'],
    ['Glyco met GP 2', 'Glycomet GP 2', 'GREEN', 'exact'],
    ['crosin', 'Crocin Advance', null, null],
    ['Taxim O 200', 'Taxim-O 200', 'GREEN', 'exact'],
  ])('%j → %s', async (spoken, brand, band, stage) => {
    const [top] = await match(spoken);
    expect(top?.drug.brand_name).toBe(brand);
    if (band !== null) expect(top?.band).toBe(band);
    if (stage !== null) expect(top?.stages).toContain(stage);
  });

  it('nonsense and noise-only input return nothing', async () => {
    expect(await match('xqzvbn')).toEqual([]);
    expect(await match('tablet 500 mg')).toEqual([]);
  });

  it('wrong strength never auto-selects', async () => {
    const [top] = await match('Dolo 500');
    expect(top?.drug.brand_name).toBe('Dolo 650');
    expect(top?.band).not.toBe('GREEN');
  });

  it("the doctor's formulary breaks a tie (Telma 40 vs Telma H) and is per doctor", async () => {
    const before = await match('telma');
    const ids = Object.fromEntries(before.map((m) => [m.drug.brand_name, m.drug.id]));
    expect(Object.keys(ids)).toEqual(expect.arrayContaining(['Telma 40', 'Telma H']));
    await owner`INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id, use_count)
                VALUES (${w.a.clinicId}, ${w.a.doctorId}, ${ids['Telma H'] ?? null}, 40)`;
    const [mine] = await match('telma');
    expect(mine?.drug.brand_name).toBe('Telma H');
    expect(mine?.stages[0]).toBe('formulary');
    const [owners] = await match('telma', w.a.ownerId);
    expect(owners?.stages).not.toContain('formulary');
  });

  it('is deterministic and returns at most 3, best first', async () => {
    const a = await match('pan');
    const b = await match('pan');
    expect(a).toEqual(b);
    expect(a.length).toBeLessThanOrEqual(3);
    const scores = a.map((m) => m.score);
    expect([...scores].sort((x, y) => y - x)).toEqual(scores);
  });
});
