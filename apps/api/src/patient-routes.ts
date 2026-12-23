// Patient directory, longitudinal profile, queue check-in, and DPDP export/erasure routes (T-026).
// Every query runs inside clinicDb.withClinic(clinic, ...) so Postgres RLS enforces strict clinic
// isolation on both the shared patient DB and BYO patient DBs. No PII is ever logged.
import { ClinicDbError } from '@clinic-os/db/router';
import {
  auditLogs,
  consents,
  encounters,
  eventOutbox,
  patients,
  prescriptions,
} from '@clinic-os/db/schema';
import {
  AbhaNumberSchema,
  AllergySchema,
  SexSchema,
  type Allergy,
  type Sex,
} from '@clinic-os/schemas';
import { AuthError, assertClinicRole, normalizeIndianPhone } from '@clinic-os/station/auth';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from './auth-routes';

type C = Context<{ Variables: AuthRouteVariables }>;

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

const AddToQueueSchema = z.strictObject({
  doctor_id: z.uuid().nullable().optional(),
  vitals: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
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

function needClinicDb(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Clinic database is not configured');
  return dbs.clinicDb;
}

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

/** The clinic's patients, newest first. `q` matches part of a name, phone or ABHA number. */
function listPatients(
  clinicDb: ReturnType<typeof needClinicDb>,
  ctx: { userId: string; clinicId: string },
  q = '',
): Promise<PatientSummaryDto[]> {
  return clinicDb.withClinic(ctx, async (tx) => {
    const rows = await tx
      .select()
      .from(patients)
      .where(eq(patients.clinic_id, ctx.clinicId))
      .orderBy(desc(patients.created_at))
      .limit(200);

    const visitRows = await tx
      .select({
        patient_id: encounters.patient_id,
        last_visit_at: sql<string>`max(${encounters.created_at})::text`,
      })
      .from(encounters)
      .where(eq(encounters.clinic_id, ctx.clinicId))
      .groupBy(encounters.patient_id);

    const lastVisitByPatient = new Map(visitRows.map((v) => [v.patient_id, v.last_visit_at]));
    const familyCounts = new Map<string, number>();
    for (const p of rows) {
      familyCounts.set(p.phone, (familyCounts.get(p.phone) ?? 0) + 1);
    }

    const mapped: PatientSummaryDto[] = rows.map((p) => ({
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
      last_visit_at: lastVisitByPatient.get(p.id) ?? null,
      family_count: familyCounts.get(p.phone) ?? 1,
    }));

    if (!q) return mapped;
    return mapped.filter((p) => {
      const hay = `${p.full_name} ${p.phone} ${p.abha_number ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  });
}

export function registerPatientRoutes<E extends { Variables: AuthRouteVariables }>(
  app: Hono<E>,
): void {
  const r = app as unknown as Hono<{ Variables: AuthRouteVariables }>;

  r.get('/api/patients', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const clinicDb = needClinicDb(c);
      return c.json({ ok: true, patients: await listPatients(clinicDb, ctx) });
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
      return c.json({ ok: true, patients: await listPatients(clinicDb, ctx, q.toLowerCase()) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/patients', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const clinicDb = needClinicDb(c);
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

        return {
          patient: {
            ...patient,
            allergies: parseAllergies(patient.allergies),
          },
          familyMembers: familyRows.filter((f) => f.id !== patient.id),
          consents: consentRows,
          encounters: encounterRows,
          prescriptions: approvedRx,
        };
      });

      if (!detail) return fail(c, 404, 'NOT_FOUND', 'Patient not found');
      return c.json({ ok: true, ...detail });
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
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = AddToQueueSchema.parse(raw);

      const result = await clinicDb.withClinic(ctx, async (tx) => {
        const [patient] = await tx
          .select({ id: patients.id })
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patientId)));
        if (!patient) return null;

        const [maxRows] = await tx
          .select({
            maxToken: sql<number>`coalesce(max(${encounters.token_number}), 0)::int`,
            maxPos: sql<number>`coalesce(max(${encounters.queue_position}) filter (where ${encounters.status} = 'waiting'), -1)::int`,
          })
          .from(encounters)
          .where(eq(encounters.clinic_id, ctx.clinicId));

        const nextToken = (maxRows?.maxToken ?? 0) + 1;
        const nextPos = (maxRows?.maxPos ?? -1) + 1;

        const [encounter] = await tx
          .insert(encounters)
          .values({
            clinic_id: ctx.clinicId,
            patient_id: patient.id,
            doctor_id: input.doctor_id ?? null,
            token_number: nextToken,
            status: 'waiting',
            queue_position: nextPos,
            vitals: input.vitals ?? {},
          })
          .returning();

        if (!encounter) throw new Error('encounter insert returned no row');
        await tx.insert(eventOutbox).values({
          clinic_id: ctx.clinicId,
          type: 'encounter.created',
          idempotency_key: `encounter-created-${encounter.id}`,
          payload: { encounter_id: encounter.id, patient_id: patient.id, token_number: nextToken },
        });
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'encounter.queued',
          entity_type: 'encounter',
          entity_id: encounter.id,
          metadata: { token_number: nextToken, source: 'patients_directory' },
        });
        return encounter;
      });

      if (!result) return fail(c, 404, 'NOT_FOUND', 'Patient not found');
      return c.json({ ok: true, encounter: result }, 201);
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
          encounters: encounterRows,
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

        const mode = enc || con ? 'erased' : 'deleted';
        if (mode === 'deleted') {
          await tx
            .delete(patients)
            .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patient.id)));
        } else {
          await tx
            .update(patients)
            .set({
              full_name: 'Erased Patient',
              phone: '+910000000000',
              age_years: null,
              sex: null,
              weight_kg: null,
              abha_number: null,
              allergies: [],
            })
            .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, patient.id)));
        }

        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: mode === 'deleted' ? 'patient.deleted' : 'patient.erased',
          entity_type: 'patient',
          entity_id: patient.id,
          metadata: { mode, dpdp: true },
        });
        return mode;
      });

      if (!outcome) return fail(c, 404, 'NOT_FOUND', 'Patient not found');
      return c.json({ ok: true, mode: outcome });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
