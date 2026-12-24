import { randomUUID } from 'node:crypto';
import {
  createDb,
  drugListChanges,
  drugReviewSheet,
  importClinicDbKeys,
  installMirrorKey,
  listDrugLists,
  loadSafetyRules,
  matchDrug,
  migratePatient,
  sendDrugCommand,
  toSafetyMed,
  withClinic,
  withUser,
  type DrugCommand,
  type SaltSignature,
} from '@clinic-os/db';
import { runSafetyChecks } from '@clinic-os/safety';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  enableDevLogins,
  PATIENT_LOGIN_ROLES,
} from '../../../packages/db/src/dev';
import { ADMIN_URLS, PATIENT_APP_URL, PATIENT_OWNER_URL } from '../../../packages/db/test/env';
import type { CdciBrand } from './cdci';
import { importDrugMaster, readDrugMaster } from './index';

/*
 * Whole medicine lists (T-057) in a database of their own, because a list replaces every global
 * brand. Made-up brands, substances, limits and signatures: not clinical guidance.
 */
const NAME = 'clinic_os_test_lists';
const at = (url: string): string =>
  Object.assign(new URL(url), { pathname: `/${NAME}` }).toString();
const quiet = { max: 1, onnotice: () => undefined } as const;

const admin = postgres(ADMIN_URLS[1] ?? '', quiet);
const owner = postgres(at(PATIENT_OWNER_URL), quiet);
const handle = createDb(at(PATIENT_APP_URL), { max: 1 });
const keys = await importClinicDbKeys(DEV_CLINIC_DB_ENCRYPTION_KEY);
const clinicId = randomUUID();
const doctorId = randomUUID();
const superAdmin = randomUUID();

const asDoctor = <T>(fn: Parameters<typeof withClinic<T>>[2]) =>
  withClinic(handle.db, { userId: doctorId, clinicId }, fn);
const asAdmin = <T>(fn: Parameters<typeof withUser<T>>[2]) =>
  withUser(handle.db, { userId: superAdmin }, fn);
const send = async (command: DrugCommand) => {
  await new Promise((r) => setTimeout(r, 2)); // commands carry a time in ms and must be in order
  return asAdmin((tx) => sendDrugCommand(tx, keys, superAdmin, command));
};
const match = (text: string, limit = 3) =>
  asDoctor((tx) => matchDrug(tx, { text, doctorId, limit }));

const brand = (
  code: string,
  brand_name: string,
  salts: [string, number | null][],
  over: Partial<CdciBrand> = {},
): CdciBrand => ({
  brand_name,
  product_name: null,
  cdci_code: code,
  generic_salt: salts.map(([s]) => s).join(' + '),
  strength: salts.every(([, mg]) => mg === null)
    ? null
    : salts.map(([, mg]) => `${mg} mg`).join(' + '),
  dosage_form: 'oral tablet',
  manufacturer: 'Test Labs',
  ingredients: salts.map(([salt, strength_mg]) => ({ salt, strength_mg })),
  ...over,
});

async function upload(release: string, rows: CdciBrand[]): Promise<string> {
  const list_id = randomUUID();
  const counts = { brand_count: rows.length, left_out_count: 0 };
  expect(await send({ action: 'start', list_id, release, ...counts })).toEqual({ ok: true });
  expect(await send({ action: 'rows', list_id, rows })).toEqual({ ok: true });
  expect(await send({ action: 'ready', list_id })).toEqual({ ok: true });
  return list_id;
}
const activeId = async () =>
  (await asAdmin(listDrugLists)).find((l) => l.status === 'active')?.id ?? null;
const activate = async (list_id: string) =>
  send({ action: 'activate', list_id, expected_active: await activeId() });
const totals = async (id: string) =>
  Object.fromEntries(
    (await asAdmin((tx) => drugListChanges(tx, id))).map((c) => [c.kind, c.total]),
  );
const listed = async () =>
  (
    await owner<{ brand_name: string }[]>`
      SELECT brand_name FROM drugs_master WHERE clinic_id IS NULL AND listed ORDER BY brand_name`
  ).map((r) => r.brand_name);

const FIRST = [
  brand('1', 'Madol 500 mg', [['madeupamol', 500]], { product_name: 'Madol' }),
  brand('2', 'Madol 650 mg', [['madeupamol', 650]], { product_name: 'Madol' }),
  brand('3', 'Samplic Duo', [
    ['samplicillin', 500],
    ['examplavulanic acid', 125],
  ]),
  brand('4', 'Testop', [['testoprazole', 40]]),
  brand('5', 'Zorvex (oral tablet)', [['madeupamol', 325]], { product_name: 'Zorvex' }),
  brand('6', 'Zorvex (oral syrup)', [['testoprazole', null]], {
    product_name: 'Zorvex',
    dosage_form: 'oral syrup',
  }),
];
let first: string;

beforeAll(async () => {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${NAME} OWNER clinic_migrator`);
  // As infra/server/setup.sh does: no role has a right on the database unless it is given one.
  await admin.unsafe(`REVOKE ALL ON DATABASE ${NAME} FROM PUBLIC`);
  await admin.unsafe(`GRANT CONNECT ON DATABASE ${NAME} TO clinic_app`);
  await migratePatient(owner);
  await installMirrorKey(owner, DEV_CLINIC_DB_ENCRYPTION_KEY);
  await enableDevLogins(owner, at(PATIENT_OWNER_URL), PATIENT_LOGIN_ROLES);
  await owner`INSERT INTO clinic_mirror (clinic_id, version, snapshot_at) VALUES (${clinicId}, 1, now())`;
  await owner`INSERT INTO clinic_members_cache (clinic_id, user_id, role) VALUES (${clinicId}, ${doctorId}, 'doctor')`;
  await importDrugMaster(owner, await readDrugMaster());
});
afterAll(async () => {
  await Promise.all([owner.end(), handle.sql.end()]);
  await admin.unsafe(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.end();
});

describe('who may change the list', () => {
  const payload = JSON.stringify({
    action: 'discard',
    list_id: randomUUID(),
    issued_at: '2026-01-01T00:00:00Z',
  });

  it('the app role alone can not: no signature, no direct call, no direct write', async () => {
    const app = handle.sql;
    const refused = { code: '42501' };
    await expect(
      app`SELECT app.apply_drug_command(${payload}, ${'0'.repeat(64)})`,
    ).rejects.toMatchObject(refused);
    await expect(app`SELECT app.run_drug_command('{}'::jsonb)`).rejects.toMatchObject(refused);
    await expect(app`SELECT app.apply_salt_facts(NULL)`).rejects.toMatchObject(refused);
    await expect(app`SELECT app.sign_salts('{}'::jsonb)`).rejects.toMatchObject(refused);
    await expect(app`SELECT app.run_drug_list_command('{}'::jsonb)`).rejects.toMatchObject(refused);
    for (const table of ['drug_lists', 'drug_list_rows', 'salt_reviews']) {
      await expect(app.unsafe(`DELETE FROM ${table}`)).rejects.toMatchObject(refused);
    }
  });

  it('a signed command works once: a copy of it is refused', async () => {
    const { signMirrorPayload } = await import('../../../packages/db/src/crypto');
    const signature = await signMirrorPayload(keys, `drug-command:${payload}`);
    const run = async () =>
      (await handle.sql`SELECT app.apply_drug_command(${payload}, ${signature}) AS r`)[0]
        ?.r as unknown;
    expect(await run()).toMatchObject({ code: 'NOT_FOUND' });
    expect(await run()).toMatchObject({ code: 'CHANGED_MEANWHILE' });
  });
});

describe('uploading, switching and going back', () => {
  let before: string[];
  let rxBefore: unknown;
  let formularyDrug: string;
  const rx = () => owner`SELECT to_jsonb(p) AS p FROM prescriptions p`;

  it('an upload changes nothing until it is activated, and shows what would change', async () => {
    before = await listed();
    const [dolo] = await owner<
      { id: string }[]
    >`SELECT id FROM drugs_master WHERE brand_key = 'dolo650'`;
    formularyDrug = dolo?.id ?? '';
    await owner`INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id, use_count)
                VALUES (${clinicId}, ${doctorId}, ${formularyDrug}, 9)`;
    const [p] = await owner<{ id: string }[]>`
      INSERT INTO patients (clinic_id, phone, full_name, sex) VALUES (${clinicId}, '+919000000000', 'Test', 'female') RETURNING id`;
    const [e] = await owner<{ id: string }[]>`
      INSERT INTO encounters (clinic_id, patient_id, doctor_id, token_number, status)
      VALUES (${clinicId}, ${p?.id ?? ''}, ${doctorId}, 1, 'completed') RETURNING id`;
    await owner`
      INSERT INTO prescriptions (clinic_id, encounter_id, version, status, structured_rx)
      VALUES (${clinicId}, ${e?.id ?? ''}, 1, 'draft', ${owner.json({ medications: [{ brand: 'Dolo 650' }] })})`;
    rxBefore = await rx();

    first = await upload('Made-up 1', FIRST);
    expect(await listed()).toEqual(before);
    expect(await totals(first)).toEqual({
      added: FIRST.length,
      changed: 0,
      removed: before.length,
    });
    expect(await owner`SELECT 1 FROM drug_lists WHERE status = 'active'`).toHaveLength(0);
  });

  it('refuses an incomplete upload and a second person activating at the same time', async () => {
    expect(
      await send({ action: 'activate', list_id: first, expected_active: randomUUID() }),
    ).toMatchObject({
      code: 'CHANGED_MEANWHILE',
    });
    expect(await send({ action: 'rows', list_id: first, rows: FIRST })).toMatchObject({
      code: 'WRONG_STATE',
    });
  });

  it('activates: the new brands are listed, the old ones keep their id and the prescription is untouched', async () => {
    expect(await activate(first)).toEqual({ ok: true });
    expect(await listed()).toEqual(FIRST.map((b) => b.brand_name).sort());
    expect(await totals(first)).toEqual({ added: 0, changed: 0, removed: 0 });
    expect(await rx()).toEqual(rxBefore);
    const [f] = await owner`SELECT drug_id, use_count FROM doctor_formulary`;
    expect(f).toEqual({ drug_id: formularyDrug, use_count: 9 });
    // A brand that left the list is still found by its own name, for the checks.
    const [dolo] = await match('Dolo 650');
    expect(dolo?.drug.id).toBe(formularyDrug);
  });

  it('goes back to what was there before the first list, and forward again', async () => {
    const lists = await asAdmin(listDrugLists);
    const old = lists.find((l) => l.status === 'previous');
    expect(old).toMatchObject({ kind: 'before', brand_count: before.length });
    expect(await activate(old?.id ?? '')).toEqual({ ok: true });
    expect(await listed()).toEqual(before);
    const [dolo] = await owner`SELECT id FROM drugs_master WHERE brand_key = 'dolo650' AND listed`;
    expect(dolo?.id).toBe(formularyDrug);
    expect(await activate(first)).toEqual({ ok: true });
    expect(await listed()).toEqual(FIRST.map((b) => b.brand_name).sort());
  });

  it('a new release keeps ids by code, through a rename, a swap and a freed name', async () => {
    const idOf = async (code: string) =>
      (await owner`SELECT id FROM drugs_master WHERE cdci_code = ${code}`)[0]?.id as string;
    const ids = { one: await idOf('1'), two: await idOf('2'), four: await idOf('4') };
    const second = await upload('Made-up 2', [
      { ...(FIRST[0] as CdciBrand), brand_name: 'Madol 650 mg' }, // 1 and 2 swap names
      { ...(FIRST[1] as CdciBrand), brand_name: 'Madol 500 mg' },
      { ...(FIRST[3] as CdciBrand), brand_name: 'Samplic Duo' }, // 4 takes the name of 3, which left
      brand('9', 'Newbrand', [['samplicillin', 250]]),
    ]);
    expect(await totals(second)).toEqual({ added: 1, changed: 3, removed: 3 });
    expect(await activate(second)).toEqual({ ok: true });
    expect({ one: await idOf('1'), two: await idOf('2'), four: await idOf('4') }).toEqual(ids);
    expect(await listed()).toEqual(['Madol 500 mg', 'Madol 650 mg', 'Newbrand', 'Samplic Duo']);
    // Only the list before it can be gone back to; older ones give up their rows.
    const status = Object.fromEntries(
      (await asAdmin(listDrugLists)).map((l) => [l.release, l.status]),
    );
    expect(status).toEqual({
      'Made-up 2': 'active',
      'Made-up 1': 'previous',
      'Before the first list': 'retired',
    });
    expect(await activate(first)).toEqual({ ok: true });
    expect(await listed()).toEqual(FIRST.map((b) => b.brand_name).sort());
  });
});

describe('what a pharmacist signed', () => {
  const med = async (text: string) => {
    const [top] = await match(text, 1);
    if (!top) throw new Error(`no match for ${text}`);
    return toSafetyMed(top.drug, { units_per_admin: 1, admins_per_day: 6 });
  };
  const check = async (text: string, allergies: string[] = []) =>
    runSafetyChecks({
      patient: { age_years: 40, weight_kg: 60, allergies },
      medications: [await med(text)],
      rules: await asDoctor(loadSafetyRules),
    });
  const sign = (rows: Partial<SaltSignature>[]) =>
    send({
      action: 'sign',
      pharmacist_name: 'Test Pharmacist',
      pharmacist_reg_no: 'TEST-1',
      signed_on: '2026-12-24',
      rows: rows.map((r) => ({
        salt: '',
        schedule: null,
        schedule_source: 'Test rules',
        allergy_groups: null,
        allergy_words: [],
        allergy_source: 'Test book',
        dose_reviewed: false,
        max_daily_mg: null,
        dose_source: 'Test book',
        same_as: null,
        same_as_source: null,
        same_strength: null,
        ...r,
      })),
    });

  it('before any signature the doctor is told that nothing was checked', async () => {
    expect(await check('Samplic Duo', ['testicillin'])).toEqual([
      {
        code: 'NOT_CHECKED',
        severity: 'warn',
        indexes: [0],
        not_checked: ['allergy', 'dose', 'schedule'],
      },
    ]);
    // An allergy recorded as the substance itself needs no signature.
    expect((await check('Samplic Duo', ['samplicillin']))[0]?.code).toBe('ALLERGY');
  });

  it('the database refuses a fact without a signature', async () => {
    await expect(
      owner`UPDATE salts SET max_daily_mg = 100 WHERE name = 'madeupamol'`,
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('signed facts are used, open ones stay "not checked", and one unsigned salt is enough for that', async () => {
    expect(
      await sign([
        {
          salt: 'samplicillin',
          schedule: 'H1',
          allergy_groups: ['testicillins'],
          allergy_words: ['testicillin'],
        },
        {
          salt: 'madeupamol',
          schedule: 'OTC',
          allergy_groups: [],
          dose_reviewed: true,
          max_daily_mg: 2000,
        },
      ]),
    ).toEqual({ ok: true, signed: 2 });
    const duo = await check('Samplic Duo', ['Testicillin']);
    expect(duo.map((a) => a.code)).toEqual(['ALLERGY', 'NOT_CHECKED', 'SCHEDULE_H1']);
    expect(duo[1]?.not_checked).toEqual(['allergy', 'dose', 'schedule']);
    const madol = await check('Madol 500 mg');
    expect(madol).toMatchObject([{ code: 'MAX_DAILY_DOSE', total_mg: 3000, limit_mg: 2000 }]);
  });

  it('a combination takes the strictest schedule, and "no daily limit" is an answer', async () => {
    await sign([
      { salt: 'examplavulanic acid', schedule: 'X', allergy_groups: [], dose_reviewed: true },
    ]);
    const [duo] = await match('Samplic Duo', 1);
    expect(duo?.drug.schedule).toBe('X');
    expect(duo?.drug.unchecked).toEqual(['dose']);
  });

  it('keeps every signature with who and when, and a later one replaces it', async () => {
    await sign([{ salt: 'samplicillin', schedule: 'H' }]);
    const rows = await owner`
      SELECT schedule, pharmacist_name, pharmacist_reg_no, signed_on::text, recorded_by
        FROM salt_reviews WHERE salt = 'samplicillin' ORDER BY created_at`;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      schedule: 'H1',
      pharmacist_name: 'Test Pharmacist',
      pharmacist_reg_no: 'TEST-1',
      signed_on: '2026-12-24',
      recorded_by: superAdmin,
    });
    // The allergy group was left open this time, so its words no longer count.
    expect((await asDoctor(loadSafetyRules)).allergy_map).toEqual({});
  });

  it('refuses a substance that is not in the list, and signs nothing', async () => {
    expect(await sign([{ salt: 'madeupamol' }, { salt: 'nosuchsalt' }])).toMatchObject({
      code: 'UNKNOWN_SUBSTANCE',
      names: ['nosuchsalt'],
    });
    expect(await owner`SELECT 1 FROM salt_reviews WHERE salt = 'madeupamol'`).toHaveLength(1);
  });

  it('two names signed as one medicine share allergy, duplicate and dose checks (T-128)', async () => {
    const hydrate = 'samplicillin trihydrate';
    await activate(
      await upload('Made-up equal', [
        ...FIRST,
        brand('20', 'Hydrocil 500', [[hydrate, 500]]),
        brand('21', 'Plainocil 500', [['samplicillin', 500]]),
      ]),
    );
    const checkBoth = async (allergies: string[] = []) =>
      runSafetyChecks({
        patient: { age_years: 40, weight_kg: 60, allergies },
        medications: [await med('Hydrocil 500'), await med('Plainocil 500')],
        rules: await asDoctor(loadSafetyRules),
      });
    const signed: Partial<SaltSignature> = {
      schedule: 'H',
      allergy_groups: ['testicillins'],
      allergy_words: ['testicillin'],
      dose_reviewed: true,
      max_daily_mg: 4000,
    };
    await sign([{ salt: 'samplicillin', ...signed }]);
    // Nothing is guessed from the names: the doctor is only told that they look alike (T-140).
    expect((await checkBoth(['testicillin'])).map((a) => [a.code, a.indexes])).toEqual([
      ['ALLERGY', [1]],
      ['NOT_CHECKED', [0]],
      ['NOT_CHECKED', [0, 1]],
    ]);

    const equal = { salt: hydrate, same_as: 'samplicillin', same_as_source: 'Test book' };
    await sign([{ ...equal, same_strength: false }]);
    const apart = await checkBoth(['testicillin']);
    expect(apart.map((a) => [a.code, a.indexes, a.not_checked])).toEqual([
      ['ALLERGY', [0, 1], undefined],
      ['DUPLICATE_SALT', [0, 1], undefined],
      ['NOT_CHECKED', [0], ['dose', 'schedule']],
      ['NOT_CHECKED', [1], ['dose']],
    ]);

    await sign([{ ...equal, same_strength: true }]);
    const together = await checkBoth();
    expect(together).toMatchObject([
      { code: 'MAX_DAILY_DOSE', indexes: [0, 1], total_mg: 6000, limit_mg: 4000 },
      { code: 'DUPLICATE_SALT', salt: 'samplicillin' },
      { code: 'NOT_CHECKED', indexes: [0], not_checked: ['schedule'] },
    ]);
    const sheet = await asAdmin((tx) => drugReviewSheet(tx, 500));
    expect(sheet.find((r) => r.salt === hydrate)).toMatchObject({
      same_as: 'samplicillin',
      same_as_source: 'Test book',
      same_strength: true,
    });
  });

  it('refuses an unknown or a chained main name, an unsigned one, and saves nothing (T-128)', async () => {
    const same = (salt: string, same_as: string) => ({
      salt,
      same_as,
      same_as_source: 'Test book',
      same_strength: true,
    });
    const count = async () => (await owner`SELECT count(*)::int AS n FROM salt_reviews`)[0]?.n;
    const before = await count();
    expect(await sign([same('madeupamol', 'nosuchsalt')])).toMatchObject({
      code: 'UNKNOWN_SUBSTANCE',
      names: ['nosuchsalt'],
    });
    const chained = { code: 'NOT_A_MAIN_SUBSTANCE' };
    // To a name that points on, from a name others point to, and in a circle within one sheet.
    for (const rows of [
      [same('madeupamol', 'samplicillin trihydrate')],
      [same('samplicillin', 'madeupamol')],
      [same('madeupamol', 'testoprazole'), same('testoprazole', 'madeupamol')],
    ]) {
      expect(await sign(rows)).toMatchObject(chained);
    }
    expect(await count()).toBe(before);
    await expect(
      owner`UPDATE salts SET same_as = 'samplicillin', same_strength = true WHERE name = 'testoprazole'`,
    ).rejects.toMatchObject({ code: '23514' });
    // A later signature that leaves it open ends it, like every other fact.
    await sign([{ salt: 'samplicillin trihydrate' }]);
    expect((await asDoctor(loadSafetyRules)).same_medicine).toEqual({});
  });

  it('signatures survive a new list; the sheet starts with what doctors use', async () => {
    const third = await upload('Made-up 3', FIRST);
    await activate(third);
    expect((await match('Madol 500 mg', 1))[0]?.drug.unchecked).toEqual([]);
    const [d] = await owner`SELECT id FROM drugs_master WHERE cdci_code = '4'`;
    await owner`INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id, use_count)
                VALUES (${clinicId}, ${doctorId}, ${d?.id ?? ''}, 3)`;
    const sheet = await asAdmin((tx) => drugReviewSheet(tx, 500));
    expect(sheet[0]).toMatchObject({
      salt: 'testoprazole',
      examples: ['Testop', 'Zorvex (oral syrup)'],
      schedule: null,
    });
    expect(sheet.find((r) => r.salt === 'madeupamol')).toMatchObject({
      max_daily_mg: 2000,
      pharmacist_name: 'Test Pharmacist',
    });
  });
});

describe('a brand heard wrongly', () => {
  it('is offered, never filled in, however often the doctor uses the similar one', async () => {
    const [top] = await match('Testap');
    expect(top?.drug.brand_name).toBe('Testop');
    expect(top?.stages).toContain('formulary');
    expect(top?.band).not.toBe('GREEN');
    // What was written was not checked, even though the similar brand is signed.
    expect(top?.drug.unchecked).toEqual(['allergy', 'dose', 'schedule']);
    expect((await match('Testop'))[0]?.band).toBe('GREEN');
  });

  it('two medicines with one name are never told apart by guessing', async () => {
    const both = await match('Zorvex');
    expect(both.map((m) => m.band)).toEqual(['AMBER', 'AMBER']);
    expect(both[0]?.drug.unchecked).toEqual(['allergy', 'dose', 'schedule']);
    const [syrup] = await match('Zorvex (oral syrup)');
    expect(syrup).toMatchObject({ band: 'GREEN', drug: { brand_name: 'Zorvex (oral syrup)' } });
  });

  it('the strength decides between "Madol 500 mg" and "Madol 650 mg"', async () => {
    expect((await match('madol 650'))[0]).toMatchObject({
      band: 'GREEN',
      drug: { strength: '650 mg' },
    });
    expect((await match('madol'))[0]?.band).not.toBe('GREEN');
    expect((await match('madol 400')).some((m) => m.band === 'GREEN')).toBe(false);
  });
});

describe('medicines the way doctors say them (T-140)', () => {
  const two = (a: number, b: number): [string, number][] => [
    ['samplicillin', a],
    ['examplavulanic acid', b],
  ];
  const inTwo = (code: string, product_name: string, a: number, b: number) =>
    brand(code, `${product_name} ${a} mg + ${b} mg`, two(a, b), { product_name });
  const gram = (code: string, name: string, strength: string, form: string) =>
    // An injection has no mg per ml in the list, so only the text says how much it is.
    brand(code, `${name} ${strength}`, [['testoprazole sodium', null]], {
      product_name: name,
      strength,
      dosage_form: form,
    });
  const LIST = [
    inTwo('t1', 'Clavofake', 250, 125),
    inTwo('t2', 'Clavofake', 500, 125),
    inTwo('t3', 'Doublefit', 500, 125),
    inTwo('t4', 'Doublefit', 425, 200),
    inTwo('t5', 'Longfake', 250, 125),
    inTwo('t6', 'Longfake DUO', 500, 125),
    // Another medicine whose name starts the same and whose sum fits.
    brand('t7', 'Longfake X', [
      ['madeupamol', 600],
      ['testoprazole', 25],
    ]),
    brand('t8', 'Halfknown', two(500, 125), {
      strength: '500 mg + 125 IU',
      ingredients: [
        { salt: 'samplicillin', strength_mg: 500 },
        { salt: 'examplavulanic acid', strength_mg: null },
      ],
    }),
    gram('t9', 'Injecto', '1 g', 'injection'),
    gram('t10', 'Injecto', '250 mg', 'injection'),
    brand('t11', 'Tinydose', [['testoprazole', 1]], { product_name: 'Tinydose' }),
    brand('t12', 'Alpha One', [['madeupamol hydrochloride', 500]]),
    brand('t13', 'Beta Two', [['madeupamol', 500]]),
    brand('t14', 'Gamma Three', [['madeupamol', 650]]),
    brand('t15', 'Delta Four', [
      ['madeupamol', 500],
      ['testoprazole', 20],
    ]),
    brand('t17', 'Testoprazole 40', [['testoprazole', 40]]),
    brand('t16', 'Epsilon Five', [['madeupamol relative', 500]]),
  ];
  beforeAll(async () => {
    expect(await activate(await upload('2026-12-15', LIST))).toEqual({ ok: true });
  });
  const names = async (text: string) =>
    (await match(text, 8)).map((m) => `${m.band} ${m.drug.brand_name}`);

  it('the sum of a combination finds its one strength', async () => {
    expect((await match('Clavofake 625'))[0]).toMatchObject({
      band: 'GREEN',
      drug: { strength: '500 mg + 125 mg' },
    });
    expect((await match('Clavofake 375'))[0]).toMatchObject({
      band: 'GREEN',
      drug: { strength: '250 mg + 125 mg' },
    });
    expect((await names('Clavofake 700')).join()).not.toMatch(/GREEN|AMBER/);
  });

  it('two strengths with the same sum are a choice', async () => {
    expect((await names('Doublefit 625')).slice(0, 2)).toEqual([
      'AMBER Doublefit 425 mg + 200 mg',
      'AMBER Doublefit 500 mg + 125 mg',
    ]);
  });

  it('a sum never counts when one substance has no amount in mg', async () => {
    const [top] = await match('Halfknown 625');
    expect(top).toMatchObject({ band: 'RED', drug: { brand_name: 'Halfknown' } });
  });

  it('a longer name with the said sum goes first, but the doctor picks', async () => {
    const found = await names('Longfake 625');
    expect(found.slice(0, 2)).toEqual([
      'RED Longfake DUO 500 mg + 125 mg',
      'RED Longfake 250 mg + 125 mg',
    ]);
    expect((await match('Longfake 625'))[0]?.drug.unchecked).toHaveLength(3);
  });

  it('1g, 1 g and 1000 are one strength, and 1 g is never 1 mg', async () => {
    for (const text of ['Injecto 1g', 'Injecto 1 g', 'Injecto 1 gm', 'Injecto 1000']) {
      expect((await names(text))[0]).toBe('GREEN Injecto 1 g');
    }
    expect((await names('Tinydose 1 g'))[0]).toBe('RED Tinydose');
    expect((await names('Tinydose 1 mg'))[0]).toBe('GREEN Tinydose');
  });

  it('a substance with a strength offers brands of only that substance, never as certain', async () => {
    const found = await match('Tab madeupamol 500', 8);
    const offered = found.filter((m) => m.score >= 0.6);
    expect(offered.map((m) => `${m.band} ${m.drug.brand_name}`)).toEqual([
      'RED Alpha One',
      'RED Beta Two',
    ]);
    // Under the score at which the consultation takes a match as the medicine that was meant.
    expect(offered.every((m) => m.score < 0.65)).toBe(true);
    // A brand that is called like its substance is a choice too.
    expect((await names('Testoprazole 40'))[0]).toBe('AMBER Testoprazole 40');
    // Nothing without a number, and nothing for a name that is not in the list.
    expect(await match('madeupamol')).toEqual([]);
    expect(await match('Nosuchmedicine 500')).toEqual([]);
  });

  it('says which release is in use, to someone who is not signed in, and nothing else', async () => {
    const release = async () =>
      (await handle.sql`SELECT app.medicine_list_release() AS r`)[0]?.r as string | null;
    expect(await release()).toBe('2026-12-15');
    expect(await handle.sql`SELECT * FROM drug_lists`).toHaveLength(0);
    expect(
      await handle.sql`SELECT * FROM app.drug_offers('madeupamol', 'madeupamol', '{}', '{500 mg}', NULL)`,
    ).toHaveLength(0);
  });
});
