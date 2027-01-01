import { randomUUID } from 'node:crypto';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import { encryptPatientDbUrl, importClinicDbKeys, type ClinicDbKeys } from '../src/crypto';
import { DEV_CLINIC_DB_ENCRYPTION_KEY } from '../src/dev';
import { applyMirrorSnapshot, takeMirrorSnapshot } from '../src/mirror';
import * as schema from '../src/schema';
import { seedControl, SEED_IDS } from '../src/seed';
import {
  BYO_APP_URL,
  BYO_OWNER_URL,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  CONTROL_OWNER_URL,
  CONTROL_SYNC_URL,
  PATIENT_APP_URL,
  PATIENT_OUTBOX_URL,
  PATIENT_OWNER_URL,
  PATIENT_SWEEPER_URL,
  BYO_SWEEPER_URL,
} from './env';

/*
 * Synthetic multi-clinic world for the DB tests (D-024 topology). Each test file builds its own
 * clinics with fresh ids, so files never depend on each other. Control-plane rows go into the
 * control DB, patient rows into the clinic's patient DB (shared, or the BYO one); rows are
 * inserted as the migration owner (clinic_migrator, through the migration_owner policies), and
 * the patient DB learns about each clinic through the REAL signed mirror refresh (clinic_sync
 * snapshot → clinic_app apply). All assertions run as the app roles.
 */

export type Conn = Sql;
export type Q = TransactionSql;
export type PatientTarget = 'patient' | 'byo';

const conn = (url: string, max = 2): Sql => postgres(url, { max, onnotice: () => undefined });

/** Every connection a test needs. postgres.js connects lazily, so unused ones cost nothing. */
export interface Stack {
  /** Owners (clinic_migrator). */
  control: Sql;
  patient: Sql;
  byo: Sql;
  /** App roles. */
  controlApp: Sql;
  patientApp: Sql;
  byoApp: Sql;
  auth: Sql;
  outbox: Sql;
  /** Patient DB as clinic_storage_sweeper (the T-020 audio sweeper cron's login). */
  storageSweeper: Sql;
  sync: Sql;
  /** The owner / clinic_app connection of a patient target. */
  owner(target: PatientTarget): Sql;
  app(target: PatientTarget): Sql;
  /**
   * A Drizzle handle on its OWN connection to the same role. drizzle-orm's postgres-js driver
   * swaps the client's json/jsonb serializers for pass-through ones (it stringifies itself), so
   * wrapping a raw test connection breaks later raw `unsafe(..., [object])` calls (L-0xx).
   */
  orm(name: OrmName): Db;
  end(): Promise<void>;
}

type OrmName = 'sync' | 'controlApp' | 'patientApp' | 'byoApp';
type Db = ReturnType<typeof drizzle<typeof schema>>;

export function openStack(): Stack {
  const s = {
    control: conn(CONTROL_OWNER_URL),
    patient: conn(PATIENT_OWNER_URL),
    byo: conn(BYO_OWNER_URL),
    controlApp: conn(CONTROL_APP_URL),
    patientApp: conn(PATIENT_APP_URL),
    byoApp: conn(BYO_APP_URL),
    auth: conn(CONTROL_AUTH_URL, 1),
    outbox: conn(PATIENT_OUTBOX_URL),
    storageSweeper: conn(PATIENT_SWEEPER_URL, 1),
    sync: conn(CONTROL_SYNC_URL, 1),
  };
  const ormUrls: Record<OrmName, string> = {
    sync: CONTROL_SYNC_URL,
    controlApp: CONTROL_APP_URL,
    patientApp: PATIENT_APP_URL,
    byoApp: BYO_APP_URL,
  };
  const orms = new Map<OrmName, { sql: Sql; db: Db }>();
  return {
    ...s,
    orm: (name) => {
      let o = orms.get(name);
      if (!o) {
        const sql = conn(ormUrls[name], 1);
        o = { sql, db: drizzle(sql, { schema }) };
        orms.set(name, o);
      }
      return o.db;
    },
    owner: (t) => (t === 'byo' ? s.byo : s.patient),
    app: (t) => (t === 'byo' ? s.byoApp : s.patientApp),
    end: async () => {
      await Promise.all(
        [...Object.values(s), ...[...orms.values()].map((o) => o.sql)].map((c) => c.end()),
      );
    },
  };
}

export {
  PATIENT_SWEEPER_URL,
  BYO_SWEEPER_URL,
  BYO_APP_URL,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  CONTROL_SYNC_URL,
  PATIENT_APP_URL,
  PATIENT_OUTBOX_URL,
  PATIENT_OWNER_URL,
  CONTROL_OWNER_URL,
};

let keysP: Promise<ClinicDbKeys> | null = null;
/** The dev/test CLINIC_DB_ENCRYPTION_KEY (a published placeholder, loopback DBs only). */
export const testKeys = (): Promise<ClinicDbKeys> =>
  (keysP ??= importClinicDbKeys(DEV_CLINIC_DB_ENCRYPTION_KEY));
export { DEV_CLINIC_DB_ENCRYPTION_KEY };

/**
 * The background sync path for one clinic: snapshot as clinic_sync, sign, apply as clinic_app.
 * Call it after changing memberships/entitlements in the control plane.
 */
export async function refreshMirror(
  s: Stack,
  clinicId: string,
  target: PatientTarget = 'patient',
): Promise<boolean> {
  const snapshot = await takeMirrorSnapshot(s.orm('sync'), clinicId);
  if (!snapshot) throw new Error('no snapshot for clinic');
  return applyMirrorSnapshot(
    s.orm(target === 'byo' ? 'byoApp' : 'patientApp'),
    await testKeys(),
    snapshot,
  );
}

export interface ClinicWorld {
  clinicId: string;
  /** Which patient DB holds this clinic's data. */
  target: PatientTarget;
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

/** One clinic: control-plane rows, mirror refresh, then patient rows in `target`. */
export async function makeClinic(
  s: Stack,
  tag: string,
  n: number,
  target: PatientTarget = 'patient',
): Promise<ClinicWorld> {
  const o = s.control;
  const c: ClinicWorld = {
    clinicId: randomUUID(),
    target,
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
  if (target === 'byo') {
    const enc = await encryptPatientDbUrl(await testKeys(), c.clinicId, BYO_APP_URL);
    await o`UPDATE clinics SET patient_db_url_enc = ${enc},
              patient_db_region_note = 'test: local BYO stand-in for a Mumbai DB',
              patient_db_verified_at = now()
            WHERE id = ${c.clinicId}`;
  }
  await o`INSERT INTO users (id, email, full_name) VALUES
          (${c.ownerId}, ${`owner-${c.ownerId}@example.test`}, 'Test Owner'),
          (${c.doctorId}, ${`doctor-${c.doctorId}@example.test`}, 'Test Doctor')`;
  await o`INSERT INTO clinic_memberships (clinic_id, user_id, role, doctor_profile) VALUES
          (${c.clinicId}, ${c.ownerId}, 'owner', NULL),
          (${c.clinicId}, ${c.doctorId}, 'doctor', ${o.json(doctorProfile)})`;
  await o`INSERT INTO clinic_subscriptions (clinic_id, plan_id, status)
          VALUES (${c.clinicId}, ${SEED_IDS.planMvp}, 'active')`;
  await o`INSERT INTO clinic_online_payments (clinic_id, provider, live, amount_paise, status)
          VALUES (${c.clinicId}, 'fake', false, 100, 'closed')`;
  // Autopay terms that ran once and ended, long before any test's own dates (control 0018).
  const [autopay] = await o<{ id: string }[]>`
          INSERT INTO clinic_autopays (clinic_id, provider, live, amount_paise, max_paise, billing_period,
                                       first_charge_on, status, mandate_ref, approved_at)
          VALUES (${c.clinicId}, 'fake', false, 100, 100, 'monthly', '2020-01-01', 'active',
                  ${`soma-${randomUUID()}`}, now()) RETURNING id`;
  const autopayId = autopay?.id ?? '';
  await o`INSERT INTO clinic_autopay_charges
            (clinic_id, autopay_id, period_from, period_to, charge_on, amount_paise, status)
          VALUES (${c.clinicId}, ${autopayId}, '2020-01-01', '2020-02-01', '2020-01-01', 100, 'skipped')`;
  await o`UPDATE clinic_autopays SET status = 'ended', end_reason = 'admin', ended_at = now(),
            provider_closed_at = now() WHERE id = ${autopayId}`;
  // Asked and agreed long ago (control 0042).
  const [deal] = await o<{ id: string }[]>`
          SELECT id FROM clinic_deals WHERE clinic_id = ${c.clinicId} ORDER BY version DESC LIMIT 1`;
  const [asked] = await o<{ id: string }[]>`
          INSERT INTO clinic_agreement_requests (clinic_id, price_fixed_months, medicine_details_signed,
                                                 must_agree_first, asked_by, closed_at)
          VALUES (${c.clinicId}, 12, false, false, ${c.ownerId}, now()) RETURNING id`;
  await o`INSERT INTO clinic_agreements (clinic_id, request_id, deal_id, text_version, document, sha256,
                                         user_id, email, full_name, clinic_address,
                                         voice_outside_india, agreed_at)
          VALUES (${c.clinicId}, ${asked?.id ?? ''}, ${deal?.id ?? ''}, 'test-v1', '{}', ${'0'.repeat(64)},
                  ${c.ownerId}, 'owner@example.test', 'Test Owner', 'Test Street 1', true, '2020-01-01')`;
  // This month in India, like the app's own meter: a fixed month broke a test in January (T-187).
  await o`INSERT INTO usage_meters (clinic_id, dock_id, meter_key, period_start, used)
          VALUES (${c.clinicId}, 'ambient-scribe', 'consults',
                  date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')::date, 3)`;
  await o`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, reason)
          VALUES (${c.clinicId}, 'tv-board', true, 'override', 'test')`;
  await o`INSERT INTO dock_requests (clinic_id, dock_id, requested_by)
          VALUES (${c.clinicId}, 'billing', ${c.ownerId})`;
  await o`INSERT INTO support_submissions (
            kind, clinic_id, user_id, reporter_role, reporter_name, category, subject, message
          ) VALUES (
            'problem', ${c.clinicId}, ${c.ownerId}, 'owner', 'Test Owner', 'bug',
            'Test report', 'Synthetic problem report for isolation test.'
          )`;
  await o`INSERT INTO feature_flags (key, clinic_id, enabled)
          VALUES ('test.flag', ${c.clinicId}, true)`;

  // Scribe gate (control 0007, T-021): a synthetic-gold run (cannot open the gate) and the switch off.
  await o`INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
                                        predicted_rows, hallucinated_rows, pipeline_version)
          VALUES (${c.clinicId}, 'synthetic_gold', 'mock', 'mock', 50, 85, 0, 1, 85, 0, 'test')`;
  await o`INSERT INTO clinic_scribe_settings (clinic_id, live) VALUES (${c.clinicId}, false)`;
  await o`INSERT INTO clinic_invites (clinic_id, email, full_name, role, invited_by, status)
          VALUES (${c.clinicId}, ${`invite-${c.clinicId.slice(0, 8)}@example.test`}, 'Test Invite', 'nurse', ${c.ownerId}, 'pending')`;
  await o`INSERT INTO clinic_invite_emails (clinic_id, email)
          VALUES (${c.clinicId}, ${`invite-${c.clinicId.slice(0, 8)}@example.test`})`;

  await refreshMirror(s, c.clinicId, target);

  const p = s.owner(target);
  await p`INSERT INTO patients (id, clinic_id, phone, full_name, age_years, sex)
          VALUES (${c.patientId}, ${c.clinicId}, ${`+9190000${String(90000 + n).slice(-5)}`},
                  ${`Test Patient ${tag}`}, 30, 'other')`;
  await p`INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
          VALUES (${c.clinicId}, ${c.patientId}, 'ambient_recording', true, ${CONSENT_NOTICE_VERSION}, 'en', ${c.ownerId})`;
  await p`INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status)
          VALUES (${c.encounterId}, ${c.clinicId}, ${c.patientId}, ${c.doctorId}, 1, 'in_consult')`;
  await p`INSERT INTO prescriptions (id, clinic_id, encounter_id, version, status, structured_rx)
          VALUES (${c.prescriptionId}, ${c.clinicId}, ${c.encounterId}, 2, 'draft', ${p.json({ medications: [] })})`;
  await p`INSERT INTO prescriptions (id, clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
          VALUES (${c.approvedPrescriptionId}, ${c.clinicId}, ${c.encounterId}, 1, 'approved',
                  ${p.json({ medications: [] })}, now(), ${c.doctorId})`;
  await p`INSERT INTO event_outbox (clinic_id, type, idempotency_key, payload)
          VALUES (${c.clinicId}, 'encounter.created', ${`test-${c.encounterId}`},
                  ${p.json({ encounter_id: c.encounterId })})`;
  await p`INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id)
          VALUES (${c.clinicId}, ${c.ownerId}, 'patient.created', 'patient', ${c.patientId})`;
  await p`INSERT INTO drugs_master (id, clinic_id, brand_name, generic_salt, source)
          VALUES (${c.drugId}, ${c.clinicId}, ${`Testbrand ${tag}`}, 'testamol', 'custom')`;
  await p`INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id, use_count)
          VALUES (${c.clinicId}, ${c.doctorId}, ${c.drugId}, 3)`;
  await p`INSERT INTO clinic_settings (clinic_id, practice_type, phone)
          VALUES (${c.clinicId}, 'solo', ${`+9180000${String(90000 + n).slice(-5)}`})`;
  // Patient 0021: a changed setting that no dock defines, and the details of an owner who has left.
  await p`INSERT INTO dock_settings (clinic_id, dock_id, key, value, updated_by)
          VALUES (${c.clinicId}, 'hello-dock', 'removed_setting', 'true', ${c.ownerId})`;
  await p`INSERT INTO owner_registrations (clinic_id, user_id, doctor_profile)
          VALUES (${c.clinicId}, ${randomUUID()}, '{}')`;
  await p`INSERT INTO doctor_letterheads (clinic_id, user_id, letterhead)
          VALUES (${c.clinicId}, ${randomUUID()}, '{}')`;
  // T-029 object storage: one durable file and one raw-audio object (well-formed fake ciphertext:
  // version byte 1, then IV + body + tag of zeros; the DB never sees a real key).
  for (const [table, dir] of [
    ['storage_objects', 'rx'],
    ['storage_transient', 'audio'],
  ] as const) {
    await p.unsafe(
      `INSERT INTO ${table} (clinic_id, key, content_type, size, ciphertext)
       VALUES ($1, $2, 'application/octet-stream', 3, decode('01' || repeat('00', 31), 'hex'))`,
      [c.clinicId, `clinics/${c.clinicId}/${dir}/test.bin`],
    );
  }
  await p`INSERT INTO whatsapp_clinics (clinic_id, clinic_name, monthly_limit) VALUES (${c.clinicId}, 'Test Clinic', 100)`;
  await p`INSERT INTO whatsapp_messages (clinic_id, patient_id, kind, entity_id, language, idempotency_key, status, sent_at)
          VALUES (${c.clinicId}, ${c.patientId}, 'lab_ready', ${randomUUID()}, 'en', ${`test-${c.clinicId}`}, 'sent', now())`;
  // T-024 rx_share_tokens: one share token row per clinic pointing at its approved Rx.
  const seedTokenHash = `${c.clinicId.replaceAll('-', '')}${c.approvedPrescriptionId.replaceAll('-', '')}`;
  await p`INSERT INTO rx_share_tokens (clinic_id, prescription_id, patient_id, token_hash, pin_hash, pdf_storage_key, language, clinic_name, created_by)
          VALUES (${c.clinicId}, ${c.approvedPrescriptionId}, ${c.patientId}, ${seedTokenHash},
                  'pbkdf2_sha256$60000$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000',
                  ${`clinics/${c.clinicId}/rx/${c.approvedPrescriptionId}/v1.pdf`}, 'en', ${`Test Clinic ${tag}`}, ${c.doctorId})`;
  return c;
}

/**
 * Seeds the control-plane catalogue + plan (idempotent) and two fresh clinics. By default both
 * live in the shared patient DB (isolation inside one DB); `b: 'byo'` puts Clinic B in the BYO DB.
 */
export async function buildWorld(s: Stack, opts: { b?: PatientTarget } = {}): Promise<World> {
  await seedControl(s.control);
  const superAdminId = randomUUID();
  const outsiderId = randomUUID();
  await s.control`INSERT INTO users (id, email, full_name, is_super_admin) VALUES
          (${superAdminId}, ${`sa-${superAdminId}@example.test`}, 'Test Super Admin', true),
          (${outsiderId}, ${`out-${outsiderId}@example.test`}, 'Test Outsider', false)`;
  const a = await makeClinic(s, 'A', Math.floor(Math.random() * 40000));
  const b = await makeClinic(
    s,
    'B',
    40000 + Math.floor(Math.random() * 40000),
    opts.b ?? 'patient',
  );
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
