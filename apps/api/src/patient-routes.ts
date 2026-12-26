// Patient directory, longitudinal profile, queue check-in, and DPDP export/erasure routes (T-026).
// Every query runs inside clinicDb.withClinic(clinic, ...) so Postgres RLS enforces strict clinic
// isolation on both the shared patient DB and BYO patient DBs. No PII is ever logged.
import { withClinic } from '@clinic-os/db/client';
import { ClinicDbError } from '@clinic-os/db/router';
import {
  auditLogs,
  clinicMemberships,
  consents,
  encounters,
  eventOutbox,
  patients,
  prescriptions,
  rxShareTokens,
  users,
} from '@clinic-os/db/schema';
import { clinicDoctorIds, FRONT_DESK_ONLY, worksFrontDesk } from '@clinic-os/dock-sdk/server';
import {
  AbhaNumberSchema,
  AllergySchema,
  AskedConsentSchema,
  CONSENT_NOTICE_VERSION,
  LanguageSchema,
  mergeVitals,
  readVitals,
  SexSchema,
  VitalsSchema,
  type Allergy,
  type Role,
  type Sex,
} from '@clinic-os/schemas';
import { AuthError, assertClinicRole, normalizeIndianPhone } from '@clinic-os/station/auth';
import { notifyClinic, type RealtimeSelectionEnv } from '@clinic-os/station/realtime';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { ERASED_PHONE } from './clinic-export';
import type { AuthRouteVariables } from './auth-routes';
import type { SettingsRouteVariables } from './settings-routes';

type C = Context<{ Variables: SettingsRouteVariables }>;

const CLINICAL_ROLES = ['owner', 'doctor', 'receptionist', 'nurse'] as const;
const ERASURE_ROLES = ['owner', 'doctor'] as const;

const UuidParamSchema = z.uuid();

const CreatePatientSchema = z.strictObject({
  full_name: z.string().trim().min(1, 'Patient name is required').max(120),
  phone: z.string().trim().min(8).max(20),
  age_years: z.number().int().min(0).max(130).nullable().default(null),
  sex: SexSchema.nullable().default(null),
  weight_kg: z.number().positive().max(400).nullable().default(null),
  abha_number: AbhaNumberSchema.nullable().default(null),
  allergies: z.array(AllergySchema).max(30).default([]),
});

const SearchPatientsSchema = z.strictObject({ q: z.string().trim().max(120) });

const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}[ T][\d:.]+(?:Z|[+-][\d:]+)$/;

/** Where a page ended: the last patient's creation time and id. Holds no patient details. */
function encodeCursor(p: { created_at: string; id: string }): string {
  return `${p.created_at}~${p.id}`;
}

const CursorSchema = z.string().transform((raw, issues) => {
  const [createdAt = '', id = '', ...rest] = raw.split('~');
  const valid =
    CURSOR_TIME.test(createdAt) &&
    !Number.isNaN(Date.parse(createdAt)) &&
    UuidParamSchema.safeParse(id).success &&
    rest.length === 0;
  if (!valid) {
    issues.addIssue('Invalid cursor');
    return z.NEVER;
  }
  return { createdAt, id };
});

const ListPatientsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(200),
  cursor: CursorSchema.optional(),
});

const AddAllergySchema = z.strictObject({
  substance: z.string().trim().min(1).max(120),
  reaction: z.string().trim().min(1).max(200).nullable().default(null),
  severity: AllergySchema.shape.severity.default(null),
});

const sameSubstance = (a: string, b: string) => {
  const plain = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return plain(a) === plain(b);
};

const AddToQueueSchema = z.strictObject({
  doctor_id: z.uuid().nullable().optional(),
  vitals: VitalsSchema.optional(),
});

/** One answer, as the patient gave it. A withdrawal is `granted: false`. */
const RecordConsentSchema = z.strictObject({
  purpose: AskedConsentSchema,
  granted: z.boolean(),
  language: LanguageSchema,
  /** The notice the patient was shown. For a withdrawal: the one they had agreed to. */
  notice_version: z.string().trim().min(1).max(40),
});

class DbNotConfiguredError extends Error {}

function fail(c: C, status: 400 | 401 | 403 | 404 | 409 | 503, code: string, error: string) {
  return c.json({ ok: false, code, error }, status);
}

function handleError(c: C, err: unknown): Response {
  if (err instanceof DbNotConfiguredError) {
    return fail(c, 503, 'DB_NOT_CONFIGURED', err.message);
  }
  if (err instanceof AuthError) return fail(c, err.status, err.code, err.message);
  if (err instanceof z.ZodError) {
    const path = err.issues[0]?.path.join('.') ?? '';
    return fail(c, 400, 'VALIDATION_ERROR', path ? `Check the field: ${path}` : 'Invalid input');
  }
  if (err instanceof ClinicDbError) {
    return fail(c, 403, 'FORBIDDEN', 'You do not have access to this clinic');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function needDbs(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Clinic database is not configured');
  return dbs;
}

const needClinicDb = (c: C) => needDbs(c).clinicDb;

type Ctx = { userId: string; clinicId: string; role: Role };

/** The shared front desk rule (packages/dock-sdk/src/server/front-desk.ts) for this request. */
const isFrontDesk = (c: C, ctx: Ctx) =>
  worksFrontDesk(ctx, (fn) => needClinicDb(c).withClinic(ctx, fn));

const frontDeskOnly = (c: C) =>
  fail(c, 403, FRONT_DESK_ONLY, 'The front desk adds patients and gives tokens.');

function parseUuidParam(raw: string | undefined): string | null {
  const parsed = UuidParamSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function parseAllergies(raw: unknown): Allergy[] {
  if (!Array.isArray(raw)) return [];
  const out: Allergy[] = [];
  for (const item of raw) {
    const p = AllergySchema.safeParse(item);
    if (p.success) out.push(p.data);
  }
  return out;
}

export interface PatientSummaryDto {
  id: string;
  clinic_id: string;
  phone: string;
  full_name: string;
  age_years: number | null;
  sex: Sex | null;
  weight_kg: number | null;
  abha_number: string | null;
  allergies: Allergy[];
  created_at: string;
  last_visit_at: string | null;
  family_count: number;
}

type ClinicCtx = { userId: string; clinicId: string };
type ClinicTx = Parameters<Parameters<ReturnType<typeof needClinicDb>['withClinic']>[1]>[0];

/** Adds the last visit and how many of the clinic's patients share the phone number. */
async function toSummaries(
  tx: ClinicTx,
  clinicId: string,
  rows: (typeof patients.$inferSelect)[],
): Promise<PatientSummaryDto[]> {
  if (rows.length === 0) return [];
  const visits = await tx
    .select({
      patient_id: encounters.patient_id,
      last_visit_at: sql<string>`max(${encounters.created_at})::text`,
    })
    .from(encounters)
    .where(
      and(
        eq(encounters.clinic_id, clinicId),
        inArray(
          encounters.patient_id,
          rows.map((p) => p.id),
        ),
      ),
    )
    .groupBy(encounters.patient_id);
  const families = await tx
    .select({ phone: patients.phone, members: sql<number>`count(*)::int` })
    .from(patients)
    .where(
      and(
        eq(patients.clinic_id, clinicId),
        inArray(patients.phone, [...new Set(rows.map((p) => p.phone))]),
      ),
    )
    .groupBy(patients.phone);

  const lastVisit = new Map(visits.map((v) => [v.patient_id, v.last_visit_at]));
  const members = new Map(families.map((f) => [f.phone, f.members]));
  return rows.map((p) => ({
    id: p.id,
    clinic_id: p.clinic_id,
    phone: p.phone,
    full_name: p.full_name,
    age_years: p.age_years,
    sex: p.sex,
    weight_kg: p.weight_kg,
    abha_number: p.abha_number,
    allergies: parseAllergies(p.allergies),
    created_at: p.created_at,
    last_visit_at: lastVisit.get(p.id) ?? null,
    family_count: members.get(p.phone) ?? 1,
  }));
}

/** One page of the clinic's patients, newest first. `next_cursor` is null on the last page. */
function listPatients(
  clinicDb: ReturnType<typeof needClinicDb>,
  ctx: ClinicCtx,
  page: z.infer<typeof ListPatientsSchema>,
): Promise<{ patients: PatientSummaryDto[]; next_cursor: string | null }> {
  return clinicDb.withClinic(ctx, async (tx) => {
    const after = page.cursor;
    const rows = await tx
      .select()
      .from(patients)
      .where(
        and(
          eq(patients.clinic_id, ctx.clinicId),
          after
            ? sql`(${patients.created_at}, ${patients.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(patients.created_at), desc(patients.id))
      .limit(page.limit + 1);

    const shown = rows.slice(0, page.limit);
    const last = shown.at(-1);
    return {
      patients: await toSummaries(tx, ctx.clinicId, shown),
      next_cursor: rows.length > page.limit && last ? encodeCursor(last) : null,
    };
  });
}

/** At most 50 patients from the whole clinic, best match first (patient migration 0018). */
function searchPatients(
  clinicDb: ReturnType<typeof needClinicDb>,
  ctx: ClinicCtx,
  q: string,
): Promise<PatientSummaryDto[]> {
  return clinicDb.withClinic(ctx, async (tx) => {
    const hits = await tx.execute<{ patient_id: string }>(
      sql`SELECT patient_id FROM app.search_patients(${q}) ORDER BY rank`,
    );
    const ids = hits.map((h) => h.patient_id);
    if (ids.length === 0) return [];
    const rows = await tx
      .select()
      .from(patients)
      .where(and(eq(patients.clinic_id, ctx.clinicId), inArray(patients.id, ids)));
    const byId = new Map(rows.map((p) => [p.id, p]));
    return toSummaries(
      tx,
      ctx.clinicId,
      ids.flatMap((id) => byId.get(id) ?? []),
    );
  });
}

export function registerPatientRoutes<E extends { Variables: AuthRouteVariables }>(
  app: Hono<E>,
): void {
  const r = app as unknown as Hono<{ Variables: SettingsRouteVariables }>;

  r.get('/api/patients', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const clinicDb = needClinicDb(c);
      const page = ListPatientsSchema.parse(c.req.query());
      return c.json({
        ok: true,
        // false: the screen offers neither "New patient" nor "Add to Queue".
        front_desk: await isFrontDesk(c, ctx),
        ...(await listPatients(clinicDb, ctx, page)),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // The text travels in the body: addresses end up in logs and browser history (T-080).
  r.post('/api/patients/search', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const clinicDb = needClinicDb(c);
      const raw: unknown = await c.req.json().catch(() => null);
      const { q } = SearchPatientsSchema.parse(raw);
      return c.json({ ok: true, patients: await searchPatients(clinicDb, ctx, q) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/patients', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const clinicDb = needClinicDb(c);
      if (!(await isFrontDesk(c, ctx))) return frontDeskOnly(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = CreatePatientSchema.parse(raw);
      const normalizedPhone = normalizeIndianPhone(input.phone);
      if (!/^\+[1-9][0-9]{7,14}$/.test(normalizedPhone)) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Enter a valid +91 mobile number');
      }

      const created = await clinicDb.withClinic(ctx, async (tx) => {
        const [patient] = await tx
          .insert(patients)
          .values({
            clinic_id: ctx.clinicId,
            phone: normalizedPhone,
            full_name: input.full_name,
            age_years: input.age_years,
            sex: input.sex,
            weight_kg: input.weight_kg,
            abha_number: input.abha_number,
            allergies: input.allergies,
          })
          .returning();

        if (!patient) throw new Error('patient insert returned no row');
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'patient.created',
          entity_type: 'patient',
          entity_id: patient.id,
          metadata: { source: 'directory' },
        });
        return {
          ...patient,
          allergies: parseAllergies(patient.allergies),
          last_visit_at: null,
          family_count: 1,
        };
      });

      return c.json({ ok: true, patient: created }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/patients/:id', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const patientId = parseUuidParam(c.req.param('id'));
      if (!patientId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid patient id');
      const clinicDb = needClinicDb(c);
      const frontDesk = await isFrontDesk(c, ctx);

      const detail = await clinicDb.withClinic(ctx, async (tx) => {
        const [patient] = await tx
          .select()
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patientId)));
        if (!patient) return null;

        const [familyRows, consentRows, encounterRows] = await Promise.all([
          tx
            .select({
              id: patients.id,
              full_name: patients.full_name,
              age_years: patients.age_years,
              sex: patients.sex,
            })
            .from(patients)
            .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.phone, patient.phone))),
          tx
            .select()
            .from(consents)
            .where(and(eq(consents.clinic_id, ctx.clinicId), eq(consents.patient_id, patient.id)))
            .orderBy(desc(consents.recorded_at)),
          tx
            .select()
            .from(encounters)
            .where(
              and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.patient_id, patient.id)),
            )
            .orderBy(desc(encounters.created_at)),
        ]);

        const encounterIds = encounterRows.map((e) => e.id);
        const approvedRx =
          encounterIds.length === 0
            ? []
            : await tx
                .select()
                .from(prescriptions)
                .where(
                  and(
                    eq(prescriptions.clinic_id, ctx.clinicId),
                    eq(prescriptions.status, 'approved'),
                    inArray(prescriptions.encounter_id, encounterIds),
                  ),
                )
                .orderBy(desc(prescriptions.approved_at), desc(prescriptions.version));

        const mine = new Set(
          encounterRows.filter((e) => e.doctor_id === ctx.userId).map((e) => e.id),
        );
        return {
          patient: {
            ...patient,
            allergies: parseAllergies(patient.allergies),
          },
          familyMembers: familyRows.filter((f) => f.id !== patient.id),
          consents: consentRows,
          encounters: encounterRows.map((e) => {
            const { vitals, unread } = readVitals(e.vitals);
            return { ...e, vitals, vitals_unread: unread };
          }),
          // A doctor prints and sends their own patients' only, as the share route enforces.
          prescriptions: approvedRx.map((rx) => ({
            ...rx,
            may_send: frontDesk || rx.approved_by === ctx.userId || mine.has(rx.encounter_id),
          })),
        };
      });

      if (!detail) return fail(c, 404, 'NOT_FOUND', 'Patient not found');
      return c.json({ ok: true, ...detail });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Adds one allergy to the record. It never changes or removes one: a doctor who can't check a
  // patient in must still be able to save what the patient tells them (T-129).
  r.post('/api/patients/:id/allergies', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const patientId = parseUuidParam(c.req.param('id'));
      if (!patientId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid patient id');
      const clinicDb = needClinicDb(c);
      const input = AddAllergySchema.parse(await c.req.json().catch(() => null));

      const saved = await clinicDb.withClinic(ctx, async (tx) => {
        // Locked, so two people adding at once both end up in the list.
        const [patient] = await tx
          .select({ allergies: patients.allergies })
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patientId)))
          .for('update');
        if (!patient) return null;
        const onRecord = parseAllergies(patient.allergies);
        if (onRecord.some((a) => sameSubstance(a.substance, input.substance))) {
          return { allergies: onRecord, added: false };
        }
        // Appended in the database, so nothing already in the list is rewritten.
        await tx
          .update(patients)
          .set({
            allergies: sql`${patients.allergies} || ${JSON.stringify([input])}::text::jsonb`,
          })
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patientId)));
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'patient.allergy_added',
          entity_type: 'patient',
          entity_id: patientId,
          metadata: {},
        });
        return { allergies: [...onRecord, input], added: true };
      });
      if (!saved) return fail(c, 404, 'NOT_FOUND', 'Patient not found');
      return c.json({ ok: true, ...saved }, saved.added ? 201 : 200);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/patients/:id/queue', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const patientId = parseUuidParam(c.req.param('id'));
      if (!patientId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid patient id');
      const clinicDb = needClinicDb(c);
      if (!(await isFrontDesk(c, ctx))) return frontDeskOnly(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = AddToQueueSchema.parse(raw);

      const result = await clinicDb.withClinic(ctx, async (tx) => {
        const [patient] = await tx
          .select({ id: patients.id })
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patientId)));
        if (!patient) return null;
        if (input.doctor_id && !(await clinicDoctorIds(tx)).has(input.doctor_id)) {
          return 'unknown_doctor' as const;
        }

        const [encounter] = await tx
          .insert(encounters)
          .values({
            clinic_id: ctx.clinicId,
            patient_id: patient.id,
            doctor_id: input.doctor_id ?? null,
            // The database gives the token and the place in the queue (patient migration 0019).
            token_number: sql`DEFAULT`,
            status: 'waiting',
            vitals: mergeVitals({}, input.vitals ?? {}),
          })
          .returning();

        if (!encounter) throw new Error('encounter insert returned no row');
        // The dose checks use the patient's weight, so it must be the one measured now.
        if (input.vitals?.weight_kg != null) {
          await tx
            .update(patients)
            .set({ weight_kg: input.vitals.weight_kg })
            .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patient.id)));
        }
        await tx.insert(eventOutbox).values({
          clinic_id: ctx.clinicId,
          type: 'encounter.created',
          idempotency_key: `encounter-created-${encounter.id}`,
          payload: {
            encounter_id: encounter.id,
            patient_id: patient.id,
            doctor_id: encounter.doctor_id,
            token_number: encounter.token_number,
          },
        });
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'encounter.queued',
          entity_type: 'encounter',
          entity_id: encounter.id,
          metadata: { token_number: encounter.token_number, source: 'patients_directory' },
        });
        return encounter;
      });

      if (!result) return fail(c, 404, 'NOT_FOUND', 'Patient not found');
      if (result === 'unknown_doctor') {
        return fail(c, 400, 'VALIDATION_ERROR', 'Choose one of the clinic’s doctors');
      }
      await notifyClinic(c.env as RealtimeSelectionEnv | undefined, ctx.clinicId, {
        type: 'queue.updated',
        payload: {},
      });
      return c.json({ ok: true, encounter: result }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Every answer the patient gave about recording and WhatsApp, newest first, with who recorded it.
  r.get('/api/patients/:id/consents', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const patientId = parseUuidParam(c.req.param('id'));
      if (!patientId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid patient id');
      const dbs = needDbs(c);

      const rows = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const [patient] = await tx
          .select({ id: patients.id })
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patientId)));
        if (!patient) return null;
        return (
          tx
            .select()
            .from(consents)
            .where(
              and(
                eq(consents.clinic_id, ctx.clinicId),
                eq(consents.patient_id, patient.id),
                inArray(consents.purpose, AskedConsentSchema.options),
              ),
            )
            // If two share a time, the refusal counts, as in the recording check.
            .orderBy(desc(consents.recorded_at), consents.granted)
        );
      });
      if (!rows) return fail(c, 404, 'NOT_FOUND', 'Patient not found');

      // Names live in the control database. People who left the clinic keep their name here.
      const ids = [...new Set(rows.map((row) => row.recorded_by))];
      const staff =
        ids.length === 0
          ? []
          : await withClinic(dbs.control.db, ctx, (tx) =>
              tx
                .select({ id: users.id, full_name: users.full_name })
                .from(clinicMemberships)
                .innerJoin(users, eq(users.id, clinicMemberships.user_id))
                .where(
                  and(
                    eq(clinicMemberships.clinic_id, ctx.clinicId),
                    inArray(clinicMemberships.user_id, ids),
                  ),
                ),
            );
      const names = new Map(staff.map((m) => [m.id, m.full_name]));
      return c.json({
        ok: true,
        consents: rows.map((row) => ({
          id: row.id,
          purpose: row.purpose,
          granted: row.granted,
          notice_version: row.notice_version,
          language: row.language,
          recorded_at: row.recorded_at,
          recorded_by_name: names.get(row.recorded_by) ?? null,
        })),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Adds one answer. Nothing is ever edited: a withdrawal is a new row, and the voice docks read the
  // latest row on every request, so a running recording is refused and wiped at its next one.
  r.post('/api/patients/:id/consents', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const patientId = parseUuidParam(c.req.param('id'));
      if (!patientId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid patient id');
      const clinicDb = needClinicDb(c);
      const raw: unknown = await c.req.json().catch(() => null);
      const input = RecordConsentSchema.parse(raw);
      if (input.granted && input.notice_version !== CONSENT_NOTICE_VERSION) {
        return fail(
          c,
          409,
          'NOTICE_OUTDATED',
          'The consent notice has changed. Reload the page and ask again.',
        );
      }

      const saved = await clinicDb.withClinic(ctx, async (tx) => {
        const [patient] = await tx
          .select({ id: patients.id })
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patientId)));
        if (!patient) return false;
        await tx.insert(consents).values({
          clinic_id: ctx.clinicId,
          patient_id: patient.id,
          ...input,
          recorded_by: ctx.userId,
        });
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: input.granted ? 'consent.agreed' : 'consent.refused',
          entity_type: 'patient',
          entity_id: patient.id,
          metadata: { purpose: input.purpose, notice_version: input.notice_version },
        });
        return true;
      });
      if (!saved) return fail(c, 404, 'NOT_FOUND', 'Patient not found');
      // The front desk queue shows who may be recorded.
      await notifyClinic(c.env as RealtimeSelectionEnv | undefined, ctx.clinicId, {
        type: 'queue.updated',
        payload: {},
      });
      return c.json({ ok: true }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/patients/:id/export', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const patientId = parseUuidParam(c.req.param('id'));
      if (!patientId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid patient id');
      const clinicDb = needClinicDb(c);

      const bundle = await clinicDb.withClinic(ctx, async (tx) => {
        const [patient] = await tx
          .select()
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patientId)));
        if (!patient) return null;

        const [consentRows, encounterRows] = await Promise.all([
          tx
            .select()
            .from(consents)
            .where(and(eq(consents.clinic_id, ctx.clinicId), eq(consents.patient_id, patient.id)))
            .orderBy(desc(consents.recorded_at)),
          tx
            .select()
            .from(encounters)
            .where(
              and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.patient_id, patient.id)),
            )
            .orderBy(desc(encounters.created_at)),
        ]);

        const encounterIds = encounterRows.map((e) => e.id);
        const rxRows =
          encounterIds.length === 0
            ? []
            : await tx
                .select()
                .from(prescriptions)
                .where(
                  and(
                    eq(prescriptions.clinic_id, ctx.clinicId),
                    eq(prescriptions.status, 'approved'),
                    inArray(prescriptions.encounter_id, encounterIds),
                  ),
                )
                .orderBy(desc(prescriptions.approved_at));

        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'patient.exported',
          entity_type: 'patient',
          entity_id: patient.id,
          metadata: { format: 'json', dpdp: true },
        });

        return {
          exported_at: new Date().toISOString(),
          clinic_id: ctx.clinicId,
          patient: { ...patient, allergies: parseAllergies(patient.allergies) },
          consents: consentRows,
          encounters: encounterRows.map((e) => {
            const { vitals, unread } = readVitals(e.vitals);
            return { ...e, vitals, vitals_unread: unread };
          }),
          prescriptions: rxRows,
        };
      });

      if (!bundle) return fail(c, 404, 'NOT_FOUND', 'Patient not found');
      if (c.req.query('download') === '1') {
        c.header('Content-Disposition', `attachment; filename="patient-${patientId}.json"`);
      }
      return c.json({ ok: true, export: bundle });
    } catch (err) {
      return handleError(c, err);
    }
  });

  async function erasePatientRow(tx: ClinicTx, clinicId: string, patientId: string): Promise<void> {
    await tx
      .update(patients)
      .set({
        full_name: 'Erased Patient',
        phone: ERASED_PHONE,
        age_years: null,
        sex: null,
        weight_kg: null,
        abha_number: null,
        allergies: [],
      })
      .where(and(eq(patients.clinic_id, clinicId), eq(patients.id, patientId)));
  }

  function sqlCodeOf(err: unknown): string | null {
    if (!err || typeof err !== 'object') return null;
    const direct = (err as { code?: unknown }).code;
    if (typeof direct === 'string') return direct;
    const cause = (err as { cause?: unknown }).cause;
    if (cause && typeof cause === 'object') {
      const nested = (cause as { code?: unknown }).code;
      if (typeof nested === 'string') return nested;
    }
    return null;
  }

  r.delete('/api/patients/:id', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...ERASURE_ROLES]);
      const patientId = parseUuidParam(c.req.param('id'));
      if (!patientId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid patient id');
      const clinicDb = needClinicDb(c);

      const outcome = await clinicDb.withClinic(ctx, async (tx) => {
        const [patient] = await tx
          .select({ id: patients.id })
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patientId)));
        if (!patient) return null;

        const [enc] = await tx
          .select({ id: encounters.id })
          .from(encounters)
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.patient_id, patient.id)))
          .limit(1);
        const [con] = await tx
          .select({ id: consents.id })
          .from(consents)
          .where(and(eq(consents.clinic_id, ctx.clinicId), eq(consents.patient_id, patient.id)))
          .limit(1);

        const rxRows = await tx
          .select({ id: prescriptions.id, version: prescriptions.version })
          .from(prescriptions)
          .innerJoin(
            encounters,
            and(
              eq(encounters.clinic_id, prescriptions.clinic_id),
              eq(encounters.id, prescriptions.encounter_id),
            ),
          )
          .where(
            and(eq(prescriptions.clinic_id, ctx.clinicId), eq(encounters.patient_id, patient.id)),
          );
        const rxIds = rxRows.map((row) => row.id);
        const shareCondition =
          rxIds.length > 0
            ? or(
                eq(rxShareTokens.patient_id, patient.id),
                inArray(rxShareTokens.prescription_id, rxIds),
              )
            : eq(rxShareTokens.patient_id, patient.id);
        const shareRows = await tx
          .select({ id: rxShareTokens.id, pdf_storage_key: rxShareTokens.pdf_storage_key })
          .from(rxShareTokens)
          .where(and(eq(rxShareTokens.clinic_id, ctx.clinicId), shareCondition));
        if (shareRows.length > 0) {
          await tx
            .delete(rxShareTokens)
            .where(and(eq(rxShareTokens.clinic_id, ctx.clinicId), shareCondition));
        }

        const pdfKeys = [
          ...new Set([
            ...rxRows.map((rx) => `clinics/${ctx.clinicId}/rx/${rx.id}/v${rx.version}.pdf`),
            ...shareRows.map((s) => s.pdf_storage_key),
          ]),
        ];

        let mode: 'deleted' | 'erased' = enc || con ? 'erased' : 'deleted';

        // Scrub denormalized PII on bookings when the appointments dock is active; if it is off
        // and still holds an FK reference, the savepoint below falls back to erasing the row.
        const [apptCheck] = await tx.execute<{ ready: boolean }>(sql`
          SELECT (
            to_regclass('public.dk_appointments_bookings') IS NOT NULL
            AND app.has_dock(${ctx.clinicId}::uuid, 'appointments')
          ) AS ready
        `);
        if (apptCheck?.ready) {
          await tx.execute(sql`
            UPDATE dk_appointments_bookings
               SET patient_name = 'Erased Patient',
                   patient_phone = ${ERASED_PHONE},
                   reason = NULL,
                   patient_id = CASE WHEN ${mode === 'deleted'}::boolean THEN NULL ELSE patient_id END,
                   updated_at = now()
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND patient_id = ${patient.id}::uuid
          `);
        }

        // The follow-up's reason is free text about the patient.
        const [followupCheck] = await tx.execute<{ ready: boolean }>(sql`
          SELECT (
            to_regclass('public.dk_followup_reminders_items') IS NOT NULL
            AND app.has_dock(${ctx.clinicId}::uuid, 'followup-reminders')
          ) AS ready
        `);
        if (followupCheck?.ready) {
          await tx.execute(sql`
            UPDATE dk_followup_reminders_items
               SET reason = NULL
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND patient_id = ${patient.id}::uuid
               AND reason IS NOT NULL
          `);
        }

        if (mode === 'deleted') {
          try {
            // Savepoint via nested tx so an FK from a disabled dock (e.g. bookings) falls back cleanly.
            await tx.transaction(async (sp) => {
              await sp
                .delete(patients)
                .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patient.id)));
            });
          } catch (err) {
            if (sqlCodeOf(err) !== '23503') throw err;
            mode = 'erased';
            await erasePatientRow(tx, ctx.clinicId, patient.id);
          }
        } else {
          await erasePatientRow(tx, ctx.clinicId, patient.id);
        }

        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: mode === 'deleted' ? 'patient.deleted' : 'patient.erased',
          entity_type: 'patient',
          entity_id: patient.id,
          metadata: { mode, dpdp: true, wiped_rx_pdfs: pdfKeys.length },
        });
        return { mode, pdfKeys };
      });

      if (!outcome) return fail(c, 404, 'NOT_FOUND', 'Patient not found');
      const storage = c.get('storage');
      if (storage && outcome.pdfKeys.length > 0) {
        await Promise.all(outcome.pdfKeys.map((key) => storage.delete(key)));
      }
      return c.json({ ok: true, mode: outcome.mode });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
