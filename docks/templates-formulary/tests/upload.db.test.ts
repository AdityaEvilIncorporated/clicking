import { createDb, type Db } from '@clinic-os/db/client';
import { toSafetyMed, UNKNOWN_SALT } from '@clinic-os/db/drugs';
import {
  asRole,
  buildWorld,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import {
  createDockRouter,
  createStaticEntitlements,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { runSafetyChecks } from '@clinic-os/safety';
import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api } from '../api';
import type { UploadConfirmResponse, UploadPreviewResponse } from '../api/schemas';
import { makeSampleXlsx, MAX_UPLOAD_BYTES, MAX_UPLOAD_ROWS } from '../api/upload-parser';

/*
 * End-to-end DB + API tests for T-146 clinic medicine upload.
 * Proves: dry-run preview (no DB writes, no auto-joining similar names), multi-doctor save,
 * cross-clinic isolation for custom brands, D-057 "Not checked" without salt, idempotency,
 * atomic rollback on bad input, limits (1,000 lines / 1 MB), zero-PII audit_logs, and
 * reachability via the ambient-scribe doctor_formulary query. Synthetic data only.
 */

const s = openStack();
const owner = s.patient;
const handle = createDb(PATIENT_APP_URL, { max: 2 });
let w: World;
let receptionistId: string;
let nurseId: string;
let sharedDrugId: string;
let similarDrugId: string;
const tag = randomUUID().slice(0, 8);
const SHARED_BRAND = `Sharedmed ${tag} 500`;
const SIMILAR_BRAND = `Zetamox ${tag} 250`;
const SALT = `testsalt ${tag}`;
const CLASS = `testclass ${tag}`;

beforeAll(async () => {
  w = await buildWorld(s);
  receptionistId = randomUUID();
  nurseId = randomUUID();
  await s.control`INSERT INTO users (id, email, full_name) VALUES
    (${receptionistId}, ${`rec-${receptionistId}@example.test`}, 'Test Reception'),
    (${nurseId}, ${`nurse-${nurseId}@example.test`}, 'Test Nurse')`;
  await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role) VALUES
    (${w.a.clinicId}, ${receptionistId}, 'receptionist'),
    (${w.a.clinicId}, ${nurseId}, 'nurse')`;
  await refreshMirror(s, w.a.clinicId);
  await refreshMirror(s, w.b.clinicId);

  await owner`INSERT INTO salts (name, drug_classes, max_daily_mg, source)
    VALUES (${SALT}, ${[CLASS]}::text[], 2000, 'sample')`;
  const [shared] = await owner<{ id: string }[]>`
    INSERT INTO drugs_master (brand_name, generic_salt, strength, dosage_form, schedule, source, ingredients, drug_classes)
    VALUES (${SHARED_BRAND}, ${SALT}, '500 mg', 'tablet', 'H', 'brand_csv',
            ${owner.json([{ salt: SALT, strength_mg: 500 }])}, ${[CLASS]}::text[])
    RETURNING id`;
  sharedDrugId = shared?.id ?? '';

  const [similar] = await owner<{ id: string }[]>`
    INSERT INTO drugs_master (brand_name, generic_salt, strength, dosage_form, schedule, source, ingredients, drug_classes)
    VALUES (${SIMILAR_BRAND}, ${SALT}, '250 mg', 'capsule', 'H', 'brand_csv',
            ${owner.json([{ salt: SALT, strength_mg: 250 }])}, ${[CLASS]}::text[])
    RETURNING id`;
  similarDrugId = similar?.id ?? '';
});

afterAll(async () => {
  await Promise.all([s.end(), handle.sql.end()]);
});

function makeApp(
  db: Db,
  userId: string,
  clinicId: string,
  role: 'owner' | 'doctor' | 'nurse' | 'receptionist',
) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId, userId });
    c.set('role', role);
    c.set('db', db);
    c.set('clinicPeople', async () => [
      { id: w.a.ownerId, name: 'Dr Owner A' },
      { id: w.a.doctorId, name: 'Dr Doctor A' },
    ]);
    await next();
  });
  app.route(
    '/api/d/templates-formulary',
    createDockRouter(api, createStaticEntitlements({ enabled: ['templates-formulary'] })),
  );
  return app;
}

function csvForm(csv: string, filename = 'meds.csv'): FormData {
  const form = new FormData();
  form.append('file', new File([csv], filename, { type: 'text/csv' }));
  return form;
}

describe('T-146 clinic medicine upload (DB + API)', () => {
  it('allows only owner and doctor to use upload endpoints', async () => {
    for (const [uid, role] of [
      [receptionistId, 'receptionist'],
      [nurseId, 'nurse'],
    ] as const) {
      const app = makeApp(handle.db, uid, w.a.clinicId, role);
      expect(
        (await app.request('/api/d/templates-formulary/formulary/upload/doctors')).status,
      ).toBe(403);
      expect(
        (
          await app.request('/api/d/templates-formulary/formulary/upload/preview', {
            method: 'POST',
            body: csvForm('name\nSomeMed'),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request('/api/d/templates-formulary/formulary/upload/confirm', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              doctor_ids: [w.a.doctorId],
              items: [{ line: 2, action: 'skip' }],
            }),
          })
        ).status,
      ).toBe(403);
    }
  });

  it('asks when the file names another salt than the listed medicine of that name', async () => {
    const app = makeApp(handle.db, w.a.ownerId, w.a.clinicId, 'owner');
    const preview = async (salt: string) => {
      const res = await app.request('/api/d/templates-formulary/formulary/upload/preview', {
        method: 'POST',
        body: csvForm(`name,salt\n${SHARED_BRAND},${salt}`),
      });
      const body = (await res.json()) as {
        rows: { status: string; match: unknown; candidates: { id: string }[] }[];
      };
      return body.rows[0];
    };
    expect((await preview(SALT))?.status).toBe('found');
    const other = await preview('someothersalt');
    expect(other).toMatchObject({ status: 'unclear', match: null });
    expect(other?.candidates.map((c) => c.id)).toEqual([sharedDrugId]);
  });

  it('refuses a file with too many names that are not in the list', async () => {
    const app = makeApp(handle.db, w.a.ownerId, w.a.clinicId, 'owner');
    const names = Array.from({ length: 301 }, (_, i) => `Unlisted ${tag} ${String(i)}`);
    const res = await app.request('/api/d/templates-formulary/formulary/upload/preview', {
      method: 'POST',
      body: csvForm(['name', ...names].join('\n')),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'too_many_not_listed' });
  });

  it('serves sample CSV and XLSX downloads', async () => {
    const app = makeApp(handle.db, w.a.ownerId, w.a.clinicId, 'owner');
    const csvRes = await app.request(
      '/api/d/templates-formulary/formulary/upload/sample?format=csv',
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-disposition')).toContain('soma-medicines-sample.csv');
    expect(await csvRes.text()).toContain('name,salt,strength,form');

    const xlsxRes = await app.request(
      '/api/d/templates-formulary/formulary/upload/sample?format=xlsx',
    );
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers.get('content-disposition')).toContain('soma-medicines-sample.xlsx');
    expect((await xlsxRes.arrayBuffer()).byteLength).toBe(makeSampleXlsx().byteLength);
  });

  it('enforces 1,000-line and 1 MB limits and leaves DB unchanged on bad files', async () => {
    const app = makeApp(handle.db, w.a.ownerId, w.a.clinicId, 'owner');
    const beforeDrugs =
      await owner`SELECT count(*)::int AS n FROM drugs_master WHERE clinic_id = ${w.a.clinicId}`;
    const beforeForm =
      await owner`SELECT count(*)::int AS n FROM doctor_formulary WHERE clinic_id = ${w.a.clinicId}`;

    const overLines = [
      'name',
      ...Array.from({ length: MAX_UPLOAD_ROWS + 1 }, (_, i) => `LimitMed ${tag} ${String(i)}`),
    ].join('\n');
    expect(
      (
        await app.request('/api/d/templates-formulary/formulary/upload/preview', {
          method: 'POST',
          body: csvForm(overLines),
        })
      ).status,
    ).toBe(400);

    const bigFile = new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], 'huge.csv', {
      type: 'text/csv',
    });
    const bigForm = new FormData();
    bigForm.append('file', bigFile);
    expect(
      (
        await app.request('/api/d/templates-formulary/formulary/upload/preview', {
          method: 'POST',
          body: bigForm,
        })
      ).status,
    ).toBe(413);

    const badCsv = 'name,salt\nGoodRow,x\n,missingname';
    expect(
      (
        await app.request('/api/d/templates-formulary/formulary/upload/preview', {
          method: 'POST',
          body: csvForm(badCsv),
        })
      ).status,
    ).toBe(400);

    const afterDrugs =
      await owner`SELECT count(*)::int AS n FROM drugs_master WHERE clinic_id = ${w.a.clinicId}`;
    const afterForm =
      await owner`SELECT count(*)::int AS n FROM doctor_formulary WHERE clinic_id = ${w.a.clinicId}`;
    expect(afterDrugs[0]?.n).toBe(beforeDrugs[0]?.n);
    expect(afterForm[0]?.n).toBe(beforeForm[0]?.n);
  });

  it('previews dry-run classifications without writing, saves atomically & idempotently, isolates clinics, marks saltless entries Not checked, and writes zero-PII audit_logs', async () => {
    const appA = makeApp(handle.db, w.a.ownerId, w.a.clinicId, 'owner');
    const newBrand = `Clinicown ${tag}`;
    const newBrandSaltless = `Localherb ${tag}`;
    // Similar to SIMILAR_BRAND (`Zetamox ${tag} 250`) — must be classified as 'unclear', never auto-joined.
    const unclearBrand = `Zetamox ${tag} 500`;

    const csv = [
      'name,salt,strength,form',
      `${SHARED_BRAND},,,`,
      `${unclearBrand},,,tablet`,
      `${newBrand},${SALT},100 mg,tablet`,
      `${newBrandSaltless},,10 ml,syrup`,
      `${newBrandSaltless},,10 ml,syrup`,
    ].join('\n');

    // 1. Dry-run preview writes NOTHING.
    const beforeAudits = await owner<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_logs WHERE clinic_id = ${w.a.clinicId} AND action = 'formulary.uploaded'`;
    const previewRes = await appA.request('/api/d/templates-formulary/formulary/upload/preview', {
      method: 'POST',
      body: csvForm(csv),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as UploadPreviewResponse;

    expect(preview.rows[0]).toMatchObject({ status: 'found', match: { id: sharedDrugId } });
    expect(preview.rows[1]).toMatchObject({ status: 'unclear', match: null });
    expect(preview.rows[1]?.candidates.map((c) => c.id)).toContain(similarDrugId);
    expect(preview.rows[2]).toMatchObject({ status: 'new', not_checked: false });
    expect(preview.rows[3]).toMatchObject({
      status: 'new',
      not_checked: true,
      duplicate_of_line: null,
    });
    expect(preview.rows[4]).toMatchObject({ status: 'new', duplicate_of_line: 5 });

    const midAudits = await owner<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_logs WHERE clinic_id = ${w.a.clinicId} AND action = 'formulary.uploaded'`;
    expect(midAudits[0]?.n).toBe(beforeAudits[0]?.n);

    // 2. Atomic rollback: trying to pass Clinic B's custom brand or doctor changes NOTHING.
    const badDrugRes = await appA.request('/api/d/templates-formulary/formulary/upload/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        doctor_ids: [w.a.doctorId],
        items: [
          {
            line: 4,
            action: 'add_new',
            name: `ShouldRollback ${tag}`,
            salt: null,
            strength: null,
            form: null,
          },
          { line: 2, action: 'use_existing', drug_id: w.b.drugId },
        ],
      }),
    });
    expect(badDrugRes.status).toBe(400);
    const rolledBack =
      await owner`SELECT 1 FROM drugs_master WHERE clinic_id = ${w.a.clinicId} AND brand_name = ${`ShouldRollback ${tag}`}`;
    expect(rolledBack).toHaveLength(0);

    const badDocRes = await appA.request('/api/d/templates-formulary/formulary/upload/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        doctor_ids: [w.b.doctorId],
        items: [{ line: 2, action: 'use_existing', drug_id: sharedDrugId }],
      }),
    });
    expect(badDocRes.status).toBe(400);

    // 3. Confirm for BOTH owner and doctor in Clinic A.
    const confirmBody = {
      doctor_ids: [w.a.ownerId, w.a.doctorId],
      items: [
        { line: 2, action: 'use_existing', drug_id: sharedDrugId },
        { line: 3, action: 'use_existing', drug_id: similarDrugId },
        {
          line: 4,
          action: 'add_new',
          name: newBrand,
          salt: SALT,
          strength: '100 mg',
          form: 'tablet',
        },
        {
          line: 5,
          action: 'add_new',
          name: newBrandSaltless,
          salt: null,
          strength: '10 ml',
          form: 'syrup',
        },
        {
          line: 6,
          action: 'add_new',
          name: newBrandSaltless,
          salt: null,
          strength: '10 ml',
          form: 'syrup',
        },
      ],
    };
    const confirmRes = await appA.request('/api/d/templates-formulary/formulary/upload/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(confirmBody),
    });
    expect(confirmRes.status).toBe(200);
    const saved = (await confirmRes.json()) as UploadConfirmResponse;
    expect(saved).toEqual({
      ok: true,
      added_custom: 2,
      added_formulary: 8,
      already_present: 2,
      skipped: 0,
      not_checked_count: 1,
      doctor_count: 2,
    });

    // 4. Shared medicine was NOT modified.
    const [sharedAfter] = await owner`
      SELECT generic_salt, schedule, drug_classes, clinic_id FROM drugs_master WHERE id = ${sharedDrugId}`;
    expect(sharedAfter).toMatchObject({
      clinic_id: null,
      generic_salt: SALT,
      schedule: 'H',
      drug_classes: [CLASS],
    });

    // 5. Saltless custom brand reports "Not checked" with empty salts (D-057).
    const [saltlessRow] = await owner<
      {
        id: string;
        clinic_id: string;
        brand_name: string;
        generic_salt: string;
        strength: string | null;
        dosage_form: string | null;
        schedule: 'H' | 'H1' | 'X' | null;
        source: string;
        ingredients: { salt: string; strength_mg: number | null }[];
        drug_classes: string[];
      }[]
    >`SELECT id, clinic_id, brand_name, generic_salt, strength, dosage_form, schedule, source, ingredients, drug_classes
          FROM drugs_master WHERE clinic_id = ${w.a.clinicId} AND brand_name = ${newBrandSaltless}`;
    expect(saltlessRow).toMatchObject({
      clinic_id: w.a.clinicId,
      generic_salt: UNKNOWN_SALT,
      strength: '10 ml',
      dosage_form: 'syrup',
      ingredients: [],
      source: 'custom',
    });
    if (saltlessRow) {
      const safetyAlerts = runSafetyChecks({
        patient: { age_years: null, weight_kg: null, allergies: [] },
        medications: [toSafetyMed(saltlessRow, { units_per_admin: 1, admins_per_day: 2 })],
        rules: { max_daily_mg: {}, allergy_map: {} },
      });
      expect(safetyAlerts.some((a) => a.code === 'NOT_CHECKED')).toBe(true);
    }

    // 6. Cross-clinic isolation: Clinic B cannot see Clinic A's custom brands.
    const seenByB = await asRole(
      s.patientApp,
      { userId: w.b.doctorId, clinicId: w.b.clinicId },
      (q) =>
        q.unsafe(`SELECT id FROM drugs_master WHERE brand_name IN ($1, $2)`, [
          newBrand,
          newBrandSaltless,
        ]),
    );
    expect(seenByB).toHaveLength(0);

    // 7. Re-uploading the exact same confirm adds NOTHING (idempotent).
    const secondRes = await appA.request('/api/d/templates-formulary/formulary/upload/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(confirmBody),
    });
    expect(secondRes.status).toBe(200);
    const second = (await secondRes.json()) as UploadConfirmResponse;
    expect(second).toMatchObject({
      ok: true,
      added_custom: 0,
      added_formulary: 0,
      already_present: 10,
      skipped: 0,
    });

    // 8. Saved names reach ambient-scribe via existing doctor_formulary query.
    const scribeRows = await asRole(
      s.patientApp,
      { userId: w.a.doctorId, clinicId: w.a.clinicId },
      (q) =>
        q.unsafe<{ brand_name: string }[]>(
          `SELECT d.brand_name
             FROM doctor_formulary f
             JOIN drugs_master d ON d.id = f.drug_id
            WHERE f.doctor_id = $1::uuid
            ORDER BY f.use_count DESC, d.brand_name ASC
            LIMIT 300`,
          [w.a.doctorId],
        ),
    );
    const names = scribeRows.map((r) => r.brand_name);
    expect(names).toContain(SHARED_BRAND);
    expect(names).toContain(newBrand);
    expect(names).toContain(newBrandSaltless);

    // 9. Zero-PII audit_logs entry written.
    const [audit] = await owner<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_logs
       WHERE clinic_id = ${w.a.clinicId} AND action = 'formulary.uploaded'
       ORDER BY occurred_at DESC LIMIT 1`;
    expect(audit).toBeTruthy();
    const metaJson = JSON.stringify(audit?.metadata ?? {});
    expect(metaJson).not.toContain(newBrand);
    expect(metaJson).not.toContain(newBrandSaltless);
    expect(metaJson).not.toContain(SHARED_BRAND);
  });
});
