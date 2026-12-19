import { randomUUID } from 'node:crypto';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import { seed, SEED_IDS } from '../src/seed';
import { APP_URL, AUTH_URL, OUTBOX_URL, OWNER_URL } from './env';

/*
 * Synthetic two-clinic world for the DB tests. Each test file builds its own clinics with fresh
 * ids, so files never depend on each other. Rows are inserted as the owner role (RLS bypassed);
 * all assertions run as clinic_app / clinic_auth.
 */

export type Conn = Sql;
export type Q = TransactionSql;

export const ownerSql = (): Sql => postgres(OWNER_URL, { max: 2, onnotice: () => undefined });
export const appSql = (): Sql => postgres(APP_URL, { max: 2, onnotice: () => undefined });
export const authSql = (): Sql => postgres(AUTH_URL, { max: 1, onnotice: () => undefined });
export const outboxSql = (): Sql => postgres(OUTBOX_URL, { max: 2, onnotice: () => undefined });
export { APP_URL, OUTBOX_URL, OWNER_URL };

export interface ClinicWorld {
  clinicId: string;
  ownerId: string;
  doctorId: string;
  patientId: string;
  encounterId: string;
  prescriptionId: string;
  approvedPrescriptionId: string;
  /** The clinic's own custom brand (drugs_master), also in its doctor's formulary. */
  drugId: string;
}

export interface World {
  a: ClinicWorld;
  b: ClinicWorld;
  superAdminId: string;
  /** A user with no membership anywhere. */
  outsiderId: string;
  planId: string;
}

const doctorProfile = {
  registration_number: 'TEST-99999',
  council: 'Test Medical Council',
  qualifications: ['MBBS'],
  specialty: null,
  signature_url: null,
};

async function makeClinic(o: Sql, tag: string, n: number): Promise<ClinicWorld> {
  const c: ClinicWorld = {
    clinicId: randomUUID(),
    ownerId: randomUUID(),
    doctorId: randomUUID(),
    patientId: randomUUID(),
    encounterId: randomUUID(),
    prescriptionId: randomUUID(),
    approvedPrescriptionId: randomUUID(),
    drugId: randomUUID(),
  };
  const slug = `test-${tag.toLowerCase()}-${c.clinicId.slice(0, 8)}`;
  await o`INSERT INTO clinics (id, name, slug, data_region)
          VALUES (${c.clinicId}, ${`Test Clinic ${tag}`}, ${slug}, 'ap-mumbai-1')`;
  await o`INSERT INTO users (id, email, full_name) VALUES
          (${c.ownerId}, ${`owner-${c.ownerId}@example.test`}, 'Test Owner'),
          (${c.doctorId}, ${`doctor-${c.doctorId}@example.test`}, 'Test Doctor')`;
  await o`INSERT INTO clinic_memberships (clinic_id, user_id, role, doctor_profile) VALUES
          (${c.clinicId}, ${c.ownerId}, 'owner', NULL),
          (${c.clinicId}, ${c.doctorId}, 'doctor', ${o.json(doctorProfile)})`;
  await o`INSERT INTO clinic_subscriptions (clinic_id, plan_id, status)
          VALUES (${c.clinicId}, ${SEED_IDS.planMvp}, 'active')`;
  await o`INSERT INTO patients (id, clinic_id, phone, full_name, age_years, sex)
          VALUES (${c.patientId}, ${c.clinicId}, ${`+9190000${String(90000 + n).slice(-5)}`},
                  ${`Test Patient ${tag}`}, 30, 'other')`;
  await o`INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
          VALUES (${c.clinicId}, ${c.patientId}, 'ambient_recording', true, '2026-12-v1', 'en', ${c.ownerId})`;
  await o`INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status)
          VALUES (${c.encounterId}, ${c.clinicId}, ${c.patientId}, ${c.doctorId}, 1, 'in_consult')`;
  await o`INSERT INTO prescriptions (id, clinic_id, encounter_id, version, status, structured_rx)
          VALUES (${c.prescriptionId}, ${c.clinicId}, ${c.encounterId}, 2, 'draft', ${o.json({ medications: [] })})`;
  await o`INSERT INTO prescriptions (id, clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
          VALUES (${c.approvedPrescriptionId}, ${c.clinicId}, ${c.encounterId}, 1, 'approved',
                  ${o.json({ medications: [] })}, now(), ${c.doctorId})`;
  await o`INSERT INTO event_outbox (clinic_id, type, idempotency_key, payload)
          VALUES (${c.clinicId}, 'encounter.created', ${`test-${c.encounterId}`},
                  ${o.json({ encounter_id: c.encounterId })})`;
  await o`INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id)
          VALUES (${c.clinicId}, ${c.ownerId}, 'patient.created', 'patient', ${c.patientId})`;
  await o`INSERT INTO usage_meters (clinic_id, dock_id, meter_key, period_start, used)
          VALUES (${c.clinicId}, 'ambient-scribe', 'consults', '2026-12-01', 3)`;
  await o`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, reason)
          VALUES (${c.clinicId}, 'tv-board', true, 'override', 'test')`;
  await o`INSERT INTO dock_requests (clinic_id, dock_id, requested_by)
          VALUES (${c.clinicId}, 'billing', ${c.ownerId})`;
  await o`INSERT INTO drugs_master (id, clinic_id, brand_name, generic_salt, source)
          VALUES (${c.drugId}, ${c.clinicId}, ${`Testbrand ${tag}`}, 'testamol', 'custom')`;
  await o`INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id, use_count)
          VALUES (${c.clinicId}, ${c.doctorId}, ${c.drugId}, 3)`;
  await o`INSERT INTO feature_flags (key, clinic_id, enabled)
          VALUES ('test.flag', ${c.clinicId}, true)`;
  return c;
}

/** Seeds the dock catalogue + plan (idempotent) and two fresh clinics. */
export async function buildWorld(o: Sql): Promise<World> {
  await seed(o);
  const superAdminId = randomUUID();
  const outsiderId = randomUUID();
  await o`INSERT INTO users (id, email, full_name, is_super_admin) VALUES
          (${superAdminId}, ${`sa-${superAdminId}@example.test`}, 'Test Super Admin', true),
          (${outsiderId}, ${`out-${outsiderId}@example.test`}, 'Test Outsider', false)`;
  const a = await makeClinic(o, 'A', Math.floor(Math.random() * 40000));
  const b = await makeClinic(o, 'B', 40000 + Math.floor(Math.random() * 40000));
  return { a, b, superAdminId, outsiderId, planId: SEED_IDS.planMvp };
}

export interface Ctx {
  userId?: string | null;
  clinicId?: string | null;
}

/** Runs `fn` as the connected role inside one transaction with SET LOCAL request settings. */
export async function asRole<T>(conn: Sql, ctx: Ctx, fn: (q: Q) => Promise<T>): Promise<T> {
  return (await conn.begin(async (q) => {
    if (ctx.userId !== undefined)
      await q`SELECT set_config('app.user_id', ${ctx.userId ?? ''}, true)`;
    if (ctx.clinicId !== undefined)
      await q`SELECT set_config('app.clinic_id', ${ctx.clinicId ?? ''}, true)`;
    return fn(q);
  })) as T;
}

export interface Attempt {
  ok: boolean;
  count: number;
  code?: string;
  message?: string;
}

/** Runs one statement in a savepoint so a denial doesn't abort the surrounding transaction. */
export async function attempt(q: Q, text: string, params: unknown[] = []): Promise<Attempt> {
  try {
    const res = await q.savepoint((sp) => sp.unsafe(text, params as never[]));
    return { ok: true, count: res.count };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    return { ok: false, count: 0, code: e.code ?? 'unknown', message: e.message ?? '' };
  }
}

/** True if the attempt was refused or touched nothing. */
export const deniedOrNoop = (r: Attempt): boolean => !r.ok || r.count === 0;
