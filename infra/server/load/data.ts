/*
 * Adds the made-up clinics that run.ts works with (T-063). Run it through migrate.sh, which opens
 * the private tunnel and the migration role:
 *
 *   infra/server/migrate.sh --load-clinics        writes infra/server/load/clinics.json
 *
 * Refuses when the database holds a clinic that is not made up. Nothing here removes the data:
 * empty both databases before real patients (infra/server/README.md).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  applyMirrorSnapshot,
  createDb,
  importClinicDbKeys,
  takeMirrorSnapshot,
} from '../../../packages/db/src/index';
import { SEED_IDS } from '../../../packages/db/src/seed';

export interface LoadClinic {
  id: string;
  marker: string;
  doctorId: string;
  /** Session tokens of made-up users. Useless without BETTER_AUTH_SECRET. */
  doctorToken: string;
  receptionToken: string;
}

export const STATE_FILE = new URL('clinics.json', import.meta.url);
const CLINICS = 12;

const { CONTROL_OWNER_DATABASE_URL, PATIENT_OWNER_DATABASE_URL, CLINIC_DB_ENCRYPTION_KEY } =
  process.env;
if (!CONTROL_OWNER_DATABASE_URL || !PATIENT_OWNER_DATABASE_URL || !CLINIC_DB_ENCRYPTION_KEY) {
  throw new Error('run this through infra/server/migrate.sh --load-clinics');
}
const control = createDb(CONTROL_OWNER_DATABASE_URL, { max: 1 });
const patient = createDb(PATIENT_OWNER_DATABASE_URL, { max: 1 });

try {
  // createDb changes the client's JSON handling, so JSON goes in as text here (L-043).
  const sql = control.sql;
  const real = await sql`
    SELECT 1 FROM clinics WHERE slug NOT LIKE 'load-%' AND slug NOT LIKE 'test-clinic-%' LIMIT 1`;
  if (real.length > 0) {
    throw new Error(
      'this database holds a clinic that is not made up. The load test never runs there',
    );
  }
  const plan = await sql`SELECT 1 FROM plans WHERE id = ${SEED_IDS.planMvp}`;
  if (plan.length === 0) throw new Error('run infra/server/migrate.sh --seed first');

  const known: LoadClinic[] = existsSync(STATE_FILE)
    ? (JSON.parse(readFileSync(STATE_FILE, 'utf8')) as LoadClinic[])
    : [];
  const present = new Set(
    (await sql`SELECT id FROM clinics WHERE slug LIKE 'load-%'`).map((r) => r.id as string),
  );
  const clinics = known.filter((c) => present.has(c.id));
  const keys = await importClinicDbKeys(CLINIC_DB_ENCRYPTION_KEY);
  while (clinics.length < CLINICS) {
    const n = randomBytes(4).toString('hex');
    const c: LoadClinic = {
      id: randomUUID(),
      // In every patient's name, so that a row in the wrong clinic's reply can't be missed.
      marker: `Madeup${n}`,
      doctorId: randomUUID(),
      doctorToken: randomBytes(24).toString('hex'),
      receptionToken: randomBytes(24).toString('hex'),
    };
    const profile = JSON.stringify({
      registration_number: `TEST-${n}`,
      council: 'Test Medical Council',
      qualifications: ['MBBS'],
      specialty: 'General Medicine',
      signature_url: null,
    });
    await sql.begin(async (tx) => {
      await tx`INSERT INTO clinics (id, name, slug, city, state, data_region)
               VALUES (${c.id}, ${`Load Clinic ${n}`}, ${`load-${n}`}, 'Testpur', 'Test State', 'ap-mumbai-1')`;
      await tx`INSERT INTO clinic_subscriptions (clinic_id, plan_id, status)
               VALUES (${c.id}, ${SEED_IDS.planMvp}, 'active')`;
      for (const [id, role, token] of [
        [c.doctorId, 'doctor', c.doctorToken],
        [randomUUID(), 'receptionist', c.receptionToken],
      ] as const) {
        await tx`INSERT INTO users (id, email, full_name, email_verified)
                 VALUES (${id}, ${`${role}.${n}@example.test`}, ${`Test ${role} ${n}`}, true)`;
        await tx`INSERT INTO clinic_memberships (clinic_id, user_id, role, doctor_profile)
                 VALUES (${c.id}, ${id}, ${role}, ${role === 'doctor' ? profile : null}::text::jsonb)`;
        await tx`INSERT INTO sessions (user_id, token, expires_at)
                 VALUES (${id}, ${token}, now() + interval '2 days')`;
      }
      // Opens the recording gate for this made-up clinic, with a made-up test result.
      const [run] = await tx`
        INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
                                      predicted_rows, hallucinated_rows, pipeline_version, report_sha256)
        VALUES (${c.id}, 'owner_clips', 'vertex', 'vertex_mumbai', 30, 60, 1, 2, 61, 0, 'load-test',
                ${'0'.repeat(64)}) RETURNING id`;
      await tx`INSERT INTO clinic_scribe_settings (clinic_id, live, eval_run_id)
               VALUES (${c.id}, true, ${run?.id as string})
               ON CONFLICT (clinic_id) DO UPDATE SET live = true, eval_run_id = excluded.eval_run_id`;
    });
    const snapshot = await takeMirrorSnapshot(control.db, c.id);
    if (snapshot) await applyMirrorSnapshot(patient.db, keys, snapshot);
    clinics.push(c);
  }
  writeFileSync(STATE_FILE, JSON.stringify(clinics, null, 2), { mode: 0o600 });
  process.stdout.write(`${clinics.length} made-up clinics are ready\n`);
} finally {
  await Promise.all([control.sql.end(), patient.sql.end()]);
}
