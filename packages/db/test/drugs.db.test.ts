import { runSafetyChecks } from '@clinic-os/safety';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, withClinic } from '../src/client';
import {
  addCustomBrand,
  CustomBrandError,
  loadSafetyRules,
  matchDrug,
  recordFormularyUse,
  toSafetyMed,
  UNKNOWN_SALT,
} from '../src/drugs';
import { PATIENT_APP_URL } from './env';
import {
  asRole,
  attempt,
  buildWorld,
  deniedOrNoop,
  openStack,
  refreshMirror,
  type World,
} from './world';

/*
 * Drug master (T-008): RLS on the new tables, "Add custom brand to my clinic", the formulary,
 * the CHECKs that keep matcher keys and ingredients honest, and safety rules loaded from the DB.
 * Synthetic data only: strengths and limits are test fixtures, not clinical guidance.
 * Misheard-brand matching on the committed sample master is in tools/drug-import.
 */

// Drug master tables live in the patient DB (D-024); people and memberships in the control plane.
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
const handle = createDb(PATIENT_APP_URL, { max: 1 });
let w: World;
let receptionistId: string;
let globalDrugId: string;
const tag = randomUUID().slice(0, 8);
const SALT = `testamol ${tag}`;
const CLASS = `testclass ${tag}`;

afterAll(async () => {
  await Promise.all([s.end(), handle.sql.end()]);
});

beforeAll(async () => {
  w = await buildWorld(s);
  receptionistId = randomUUID();
  await s.control`INSERT INTO users (id, email, full_name) VALUES (${receptionistId}, ${`rec-${receptionistId}@example.test`}, 'Test Reception')`;
  await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role) VALUES (${w.a.clinicId}, ${receptionistId}, 'receptionist')`;
  await refreshMirror(s, w.a.clinicId);
  await owner`INSERT INTO salts (name, drug_classes, max_daily_mg, source) VALUES (${SALT}, ${[CLASS]}::text[], 1000, 'sample')`;
  await owner`INSERT INTO allergy_groups (allergen, covers, source) VALUES (${`allergen ${tag}`}, ${[CLASS]}::text[], 'sample')`;
  const [g] = await owner<{ id: string }[]>`
    INSERT INTO drugs_master (brand_name, generic_salt, source, ingredients, drug_classes)
    VALUES (${`Testglobal ${tag} 500`}, ${SALT}, 'brand_csv',
            ${owner.json([{ salt: SALT, strength_mg: 500 }])}, ${[CLASS]}::text[])
    RETURNING id`;
  globalDrugId = g?.id ?? '';
});

const asA = { userId: () => w.a.doctorId, clinicId: () => w.a.clinicId };
const ctxA = () => ({ userId: asA.userId(), clinicId: asA.clinicId() });

describe('doctor_formulary: beyond clinic_id, writes must point at visible drugs and own doctors', () => {
  it('A can add its own doctor with a global drug', async () => {
    const r = await asRole(app, ctxA(), (q) =>
      attempt(
        q,
        'INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id) VALUES ($1, $2, $3)',
        [w.a.clinicId, w.a.ownerId, globalDrugId],
      ),
    );
    expect(r).toMatchObject({ ok: true, count: 1 });
  });

  it("A cannot reference Clinic B's custom brand, even with its own clinic_id", async () => {
    const r = await asRole(app, ctxA(), (q) =>
      attempt(
        q,
        'INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id) VALUES ($1, $2, $3)',
        [w.a.clinicId, w.a.doctorId, w.b.drugId],
      ),
    );
    expect(r.code).toBe('42501');
  });

  it("A cannot add Clinic B's doctor to its formulary", async () => {
    const r = await asRole(app, ctxA(), (q) =>
      attempt(
        q,
        'INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id) VALUES ($1, $2, $3)',
        [w.a.clinicId, w.b.doctorId, globalDrugId],
      ),
    );
    expect(r.code).toBe('42501');
  });

  it("A cannot repoint its own row at B's brand", async () => {
    const r = await asRole(app, ctxA(), (q) =>
      attempt(q, 'UPDATE doctor_formulary SET drug_id = $1 WHERE clinic_id = $2', [
        w.b.drugId,
        w.a.clinicId,
      ]),
    );
    expect(r.code).toBe('42501');
  });
});

describe('salts and allergy_groups: global, read-only for clinics', () => {
  for (const table of ['salts', 'allergy_groups']) {
    it(`${table}: a clinic user reads but cannot write; no user reads nothing`, async () => {
      const res = await asRole(app, ctxA(), async (q) => ({
        read: await q.unsafe(`SELECT count(*)::int AS n FROM public.${table}`),
        ins:
          table === 'salts'
            ? await attempt(
                q,
                `INSERT INTO salts (name, source) VALUES ('intruder salt', 'sample')`,
              )
            : await attempt(
                q,
                `INSERT INTO allergy_groups (allergen, covers, source) VALUES ('intruder', '{x}', 'sample')`,
              ),
        upd: await attempt(q, `UPDATE public.${table} SET source = source`),
        del: await attempt(q, `DELETE FROM public.${table}`),
      }));
      expect(res.read[0]?.n).toBeGreaterThan(0);
      expect(res.ins.code).toBe('42501');
      expect(deniedOrNoop(res.upd)).toBe(true);
      expect(deniedOrNoop(res.del)).toBe(true);
      const anon = await asRole(app, { userId: null, clinicId: null }, (q) =>
        q.unsafe(`SELECT count(*)::int AS n FROM public.${table}`),
      );
      expect(anon[0]?.n).toBe(0);
    });
  }

  it('the importer (migration owner, not a superuser) curates the salt master; a super admin has no power in a patient DB', async () => {
    const r = await asRole(app, { userId: w.superAdminId, clinicId: null }, (q) =>
      attempt(q, `UPDATE salts SET max_daily_mg = 900 WHERE name = $1`, [SALT]),
    );
    expect(deniedOrNoop(r)).toBe(true);
    const done = await owner`UPDATE salts SET max_daily_mg = 900 WHERE name = ${SALT}`;
    expect(done.count).toBe(1);
    await owner`UPDATE salts SET max_daily_mg = 1000 WHERE name = ${SALT}`;
  });
});

describe('Add custom brand to my clinic', () => {
  it('creates a custom row for the current clinic, with classes from the salt master', async () => {
    const drug = await withClinic(handle.db, ctxA(), (tx) =>
      addCustomBrand(
        tx,
        {
          brand_name: `  Localbrand ${tag}  `,
          ingredients: [{ salt: `  ${SALT.toUpperCase()} `, strength_mg: 250 }],
          dosage_form: 'syrup',
          schedule: 'OTC',
          drug_classes: ['Extra Class'],
        },
        { addToFormularyOf: w.a.doctorId },
      ),
    );
    expect(drug).toMatchObject({
      clinic_id: w.a.clinicId,
      brand_name: `Localbrand ${tag}`,
      generic_salt: SALT,
      strength: '250 mg',
      schedule: null,
      source: 'custom',
      ingredients: [{ salt: SALT, strength_mg: 250 }],
      drug_classes: ['extra class', CLASS].sort(),
    });
    // L-024: stored as a real jsonb array, not a JSON string.
    const [row] = await owner`
      SELECT jsonb_typeof(ingredients) AS t, brand_key, brand_phonetic FROM drugs_master WHERE id = ${drug.id}`;
    expect(row).toMatchObject({ t: 'array', brand_key: `localbrand${tag}` });
    const [f] = await owner`
      SELECT use_count, last_used_at FROM doctor_formulary WHERE drug_id = ${drug.id} AND doctor_id = ${w.a.doctorId}`;
    expect(f).toMatchObject({ use_count: 0, last_used_at: null });

    const fromB = await withClinic(
      handle.db,
      { userId: w.b.doctorId, clinicId: w.b.clinicId },
      (tx) => matchDrug(tx, { text: `Localbrand ${tag}`, doctorId: w.b.doctorId }),
    );
    expect(fromB.map((m) => m.drug.id)).not.toContain(drug.id);
  });

  it('refuses a second brand with the same key in the clinic (another clinic may have it)', async () => {
    const input = {
      brand_name: `Dupbrand-${tag}`,
      ingredients: [{ salt: SALT, strength_mg: null }],
    };
    await withClinic(handle.db, ctxA(), (tx) => addCustomBrand(tx, input));
    await expect(
      withClinic(handle.db, ctxA(), (tx) =>
        addCustomBrand(tx, { ...input, brand_name: `dupbrand ${tag}` }),
      ),
    ).rejects.toMatchObject({ reason: 'exists' });
    const inB = await withClinic(
      handle.db,
      { userId: w.b.doctorId, clinicId: w.b.clinicId },
      (tx) => addCustomBrand(tx, input),
    );
    expect(inB.clinic_id).toBe(w.b.clinicId);
  });

  it('only owners and doctors can add a brand', async () => {
    await expect(
      withClinic(handle.db, { userId: receptionistId, clinicId: w.a.clinicId }, (tx) =>
        addCustomBrand(tx, {
          brand_name: `Recbrand ${tag}`,
          ingredients: [{ salt: SALT, strength_mg: 1 }],
        }),
      ),
    ).rejects.toBeInstanceOf(CustomBrandError);
    await expect(
      withClinic(handle.db, { userId: w.a.doctorId, clinicId: w.b.clinicId }, (tx) =>
        addCustomBrand(tx, {
          brand_name: `Nomember ${tag}`,
          ingredients: [{ salt: SALT, strength_mg: 1 }],
        }),
      ),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });

  it('allows a clinic custom brand without a salt (D-057), isolated per clinic and marked Not checked', async () => {
    const drug = await withClinic(handle.db, ctxA(), (tx) =>
      addCustomBrand(tx, {
        brand_name: `Saltless ${tag}`,
        strength: '500 mg',
        dosage_form: 'tablet',
        schedule: 'OTC',
      }),
    );
    expect(drug).toMatchObject({
      clinic_id: w.a.clinicId,
      brand_name: `Saltless ${tag}`,
      generic_salt: UNKNOWN_SALT,
      strength: '500 mg',
      dosage_form: 'tablet',
      schedule: null,
      source: 'custom',
      ingredients: [],
      drug_classes: [],
    });

    const other = await withClinic(handle.db, ctxA(), (tx) =>
      addCustomBrand(tx, {
        brand_name: `Saltless Two ${tag}`,
        schedule: 'OTC',
      }),
    );
    const rules = await withClinic(handle.db, ctxA(), (tx) => loadSafetyRules(tx));
    const alerts = runSafetyChecks({
      patient: { age_years: null, weight_kg: null, allergies: [] },
      medications: [
        toSafetyMed(drug, { units_per_admin: 1, admins_per_day: 2 }),
        toSafetyMed(other, { units_per_admin: 1, admins_per_day: 2 }),
      ],
      rules,
    });
    // Both rows warn NOT_CHECKED, and neither triggers a false DUPLICATE_SALT with the other.
    expect(alerts.filter((a) => a.code === 'DUPLICATE_SALT')).toHaveLength(0);
    expect(alerts.filter((a) => a.code === 'NOT_CHECKED')).toHaveLength(2);

    // Clinic B cannot see Clinic A's saltless custom brand.
    const fromB = await withClinic(
      handle.db,
      { userId: w.b.doctorId, clinicId: w.b.clinicId },
      (tx) => matchDrug(tx, { text: `Saltless ${tag}`, doctorId: w.b.doctorId }),
    );
    expect(fromB.map((m) => m.drug.id)).not.toContain(drug.id);
  });

  it.each([
    [{ brand_name: '---', ingredients: [{ salt: 'x', strength_mg: 1 }] }],
    [{ brand_name: 'Okbrand', ingredients: [{ salt: ' ', strength_mg: 1 }] }],
    [{ brand_name: 'Okbrand', ingredients: [{ salt: 'x', strength_mg: 0 }] }],
  ])('rejects invalid input %j before touching the database', async (input) => {
    await expect(
      withClinic(handle.db, ctxA(), (tx) => addCustomBrand(tx, input)),
    ).rejects.toThrow();
  });

  it('a clinic cannot write a global (clinic_id NULL) row or a non-custom clinic row directly', async () => {
    const res = await asRole(app, ctxA(), async (q) => ({
      global: await attempt(
        q,
        `INSERT INTO drugs_master (clinic_id, brand_name, generic_salt, source) VALUES (NULL, 'Fakeglobal', 'x', 'brand_csv')`,
      ),
      csv: await attempt(
        q,
        `INSERT INTO drugs_master (clinic_id, brand_name, generic_salt, source) VALUES ($1, 'Fakecsv', 'x', 'brand_csv')`,
        [w.a.clinicId],
      ),
      editGlobal: await attempt(q, `UPDATE drugs_master SET schedule = NULL WHERE id = $1`, [
        globalDrugId,
      ]),
    }));
    expect(res.global.code).toBe('42501');
    expect(res.csv.code).toBe('42501');
    expect(deniedOrNoop(res.editGlobal)).toBe(true);
  });
});

/*
 * T-057 changed how the two rules on drugs_master are worked out (once per query), not what they
 * say. Every kind of session is checked against rows of every kind.
 */
describe('who sees and changes which medicines', () => {
  const nobodysClinic = { userId: null, clinicId: null };
  const seen = (who: { userId: string | null; clinicId: string | null }) =>
    asRole(app, who, async (q) => {
      const rows = await q<{ id: string }[]>`SELECT id FROM drugs_master
        WHERE id IN ${q([globalDrugId, w.a.drugId, w.b.drugId])}`;
      const has = (id: string) => rows.some((r) => r.id === id);
      return { shared: has(globalDrugId), a: has(w.a.drugId), b: has(w.b.drugId) };
    });

  it('a clinic sees the shared medicines and its own, never those of another clinic', async () => {
    expect(await seen(ctxA())).toEqual({ shared: true, a: true, b: false });
    const ctxB = { userId: w.b.doctorId, clinicId: w.b.clinicId };
    expect(await seen(ctxB)).toEqual({ shared: true, a: false, b: true });
  });

  it('without a user nothing is seen, not even with a clinic named', async () => {
    const nothing = { shared: false, a: false, b: false };
    expect(await seen(nobodysClinic)).toEqual(nothing);
    expect(await seen({ userId: null, clinicId: w.a.clinicId })).toEqual(nothing);
  });

  it('a user with no clinic, or in a clinic they do not belong to, sees only shared ones', async () => {
    const sharedOnly = { shared: true, a: false, b: false };
    expect(await seen({ userId: w.a.doctorId, clinicId: null })).toEqual(sharedOnly);
    expect(await seen({ userId: w.a.doctorId, clinicId: w.b.clinicId })).toEqual(sharedOnly);
  });

  it('a removed member no longer sees the medicines of the clinic', async () => {
    const id = randomUUID();
    await s.control`INSERT INTO users (id, email, full_name)
      VALUES (${id}, ${`gone-${id}@example.test`}, 'Test Leaver')`;
    await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role)
      VALUES (${w.a.clinicId}, ${id}, 'receptionist')`;
    await refreshMirror(s, w.a.clinicId);
    const who = { userId: id, clinicId: w.a.clinicId };
    expect(await seen(who)).toEqual({ shared: true, a: true, b: false });
    await s.control`UPDATE clinic_memberships SET active = false WHERE user_id = ${id}`;
    await refreshMirror(s, w.a.clinicId);
    expect(await seen(who)).toEqual({ shared: true, a: false, b: false });
  });

  it('a clinic changes only its own medicines, and only as its own', async () => {
    const insert = `INSERT INTO drugs_master (clinic_id, brand_name, generic_salt, source)
      VALUES ($1, $2, 'x', $3)`;
    const res = await asRole(app, ctxA(), async (q) => ({
      own: await attempt(q, insert, [w.a.clinicId, `Tmine ${tag}`, 'custom']),
      editOwn: await attempt(q, `UPDATE drugs_master SET strength = '1 mg' WHERE id = $1`, [
        w.a.drugId,
      ]),
      refused: [
        await attempt(q, insert, [null, `Tshared ${tag}`, 'custom']),
        await attempt(q, insert, [w.b.clinicId, `Ttheirs ${tag}`, 'custom']),
        await attempt(q, insert, [w.a.clinicId, `Tcdci ${tag}`, 'cdci']),
        await attempt(q, `UPDATE drugs_master SET source = 'cdci' WHERE id = $1`, [w.a.drugId]),
        await attempt(q, `UPDATE drugs_master SET clinic_id = NULL WHERE id = $1`, [w.a.drugId]),
        await attempt(q, `UPDATE drugs_master SET clinic_id = $2 WHERE id = $1`, [
          w.a.drugId,
          w.b.clinicId,
        ]),
        await attempt(q, `UPDATE drugs_master SET strength = '1 mg' WHERE id = $1`, [globalDrugId]),
        await attempt(q, `UPDATE drugs_master SET strength = '1 mg' WHERE id = $1`, [w.b.drugId]),
        await attempt(q, `DELETE FROM drugs_master WHERE id = $1`, [globalDrugId]),
        await attempt(q, `DELETE FROM drugs_master WHERE id = $1`, [w.b.drugId]),
      ],
    }));
    expect(res.own).toMatchObject({ ok: true, count: 1 });
    expect(res.editOwn).toMatchObject({ ok: true, count: 1 });
    expect(res.refused.map(deniedOrNoop)).toEqual(res.refused.map(() => true));
    const [left] = await owner`SELECT count(*)::int AS n FROM drugs_master
      WHERE id IN ${owner([globalDrugId, w.b.drugId])}`;
    expect(left?.n).toBe(2);
  });

  it('the two rules still have the names, roles and commands they had', async () => {
    const rows = await owner`SELECT policyname, cmd, roles::text AS roles, permissive
      FROM pg_policies WHERE tablename = 'drugs_master' AND policyname LIKE 'app\\_%' ORDER BY 1`;
    expect(rows).toEqual([
      { policyname: 'app_read', cmd: 'SELECT', roles: '{clinic_app}', permissive: 'PERMISSIVE' },
      { policyname: 'app_write', cmd: 'ALL', roles: '{clinic_app}', permissive: 'PERMISSIVE' },
    ]);
  });
});

describe('recordFormularyUse', () => {
  it('adds, then counts uses', async () => {
    const run = (by?: number) =>
      withClinic(handle.db, ctxA(), (tx) =>
        recordFormularyUse(tx, {
          doctorId: w.a.doctorId,
          drugId: globalDrugId,
          ...(by === undefined ? {} : { by }),
        }),
      );
    await run();
    await run(2);
    const [f] = await owner`
      SELECT use_count, last_used_at FROM doctor_formulary
      WHERE clinic_id = ${w.a.clinicId} AND doctor_id = ${w.a.doctorId} AND drug_id = ${globalDrugId}`;
    expect(f?.use_count).toBe(3);
    expect(f?.last_used_at).not.toBeNull();
    await expect(run(-1)).rejects.toThrow(RangeError);
  });
});

describe('CHECK constraints', () => {
  const insertDrug = (ingredients: unknown) =>
    owner
      .begin(async (q) => {
        await q`INSERT INTO drugs_master (brand_name, generic_salt, source, ingredients)
                VALUES (${`Checkbrand ${randomUUID()}`}, 'x', 'brand_csv', ${q.json(ingredients as never)})`;
        throw new Error('rollback');
      })
      .catch((e: { message: string }) => {
        if (e.message === 'rollback') return 'ok';
        return e.message;
      });

  it('accepts well-formed ingredients', async () => {
    expect(
      await insertDrug([
        { salt: 'paracetamol', strength_mg: 325 },
        { salt: 'x y', strength_mg: null },
      ]),
    ).toBe('ok');
    expect(await insertDrug([])).toBe('ok');
  });

  it.each([
    [{ salt: 'x' }],
    [[{ salt: 'Paracetamol', strength_mg: 1 }]],
    [[{ salt: ' x', strength_mg: 1 }]],
    [[{ salt: '', strength_mg: 1 }]],
    [[{ salt: 'x', strength_mg: 0 }]],
    [[{ salt: 'x', strength_mg: '5' }]],
    [[{ salt: 'x', strength_mg: 1, dose: 'guess' }]],
    [['x']],
  ])('rejects ingredients %j by the named constraint', async (bad) => {
    expect(await insertDrug(bad)).toContain('drugs_master_ingredients_valid');
  });

  it('alias dmetaphone must be the phonetic key of the alias', async () => {
    const ok = await owner.begin(async (q) => {
      const r = await q`INSERT INTO alias_phonetics (drug_id, alias, dmetaphone)
                        VALUES (${globalDrugId}, 'testamoll', app.drug_phonetic('testamoll')) RETURNING alias_key`;
      await q`DELETE FROM alias_phonetics WHERE drug_id = ${globalDrugId}`;
      return r[0]?.alias_key as string;
    });
    expect(ok).toBe('testamoll');
    await expect(
      owner`INSERT INTO alias_phonetics (drug_id, alias, dmetaphone) VALUES (${globalDrugId}, 'testamoll', 'XXXX')`,
    ).rejects.toThrow('alias_phonetics_dmetaphone_matches');
  });

  it('two global brands with the same key are refused', async () => {
    await expect(
      owner`INSERT INTO drugs_master (brand_name, generic_salt, source) VALUES (${`TESTGLOBAL-${tag}-500`}, 'x', 'brand_csv')`,
    ).rejects.toThrow('drugs_master_clinic_brand_key');
  });

  it('matcher keys are generated by the database', async () => {
    const [r] =
      await owner`SELECT app.drug_key('Pan-D 40') AS k, app.drug_phonetic('Og men tin 625') AS p`;
    expect(r).toEqual({ k: 'pand40', p: 'AKMN' });
  });
});

describe('safety rules from the database feed the deterministic checks', () => {
  it('loads limits and allergy groups and blocks an overdose / allergy on a matched brand', async () => {
    const { rules, matches } = await withClinic(handle.db, ctxA(), async (tx) => ({
      rules: await loadSafetyRules(tx),
      matches: await matchDrug(tx, { text: `Testglobal ${tag} 500`, doctorId: w.a.doctorId }),
    }));
    expect(rules.max_daily_mg[SALT]).toBe(1000);
    expect(rules.allergy_map[`allergen ${tag}`]).toEqual([CLASS]);
    const top = matches[0];
    expect(top?.drug.id).toBe(globalDrugId);
    expect(top?.band).toBe('GREEN');
    if (top === undefined) return;
    const alerts = runSafetyChecks({
      patient: { age_years: 40, weight_kg: 70, allergies: [`Allergen ${tag}`] },
      medications: [toSafetyMed(top.drug, { units_per_admin: 1, admins_per_day: 3 })],
      rules,
    });
    expect(alerts.map((a) => a.code)).toEqual(['ALLERGY', 'MAX_DAILY_DOSE']);
  });
});
