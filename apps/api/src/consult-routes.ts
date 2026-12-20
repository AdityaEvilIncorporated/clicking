// Consultation workspace a2 routes (T-022). Doctor and owner only. Every query runs inside
// clinicDb.withClinic(...) so RLS scopes rows to the clinic. Safety checks are re-run here with
// @clinic-os/safety on the exact Rx being approved (never trusted from the browser), and approval
// refuses a null required field (ApprovableRxSchema, then the DB CHECK) or a blocking alert
// without an override reason (D-015). Nothing here logs: no names, Rx text or quotes.
import type { Tx } from '@clinic-os/db/client';
import { withClinic } from '@clinic-os/db/client';
import { matchDrug, recordFormularyUse, loadSafetyRules, type DrugRow } from '@clinic-os/db/drugs';
import {
  auditLogs,
  clinicMemberships,
  clinics,
  clinicSettings,
  encounters,
  eventOutbox,
  patients,
  prescriptions,
  users,
} from '@clinic-os/db/schema';
import type { SafetyAlert, SafetyPatient } from '@clinic-os/safety';
import {
  AllergySchema,
  DoctorProfileSchema,
  RxDraftSchema,
  type DoctorProfile,
  type RxDraft,
} from '@clinic-os/schemas';
import {
  OverrideReasonSchema,
  ScribeDraftSchema,
  appliedOverrides,
  approvalBlockers,
  runConsultSafety,
  rxEditDiff,
  type MasterDrug,
  type ScribeDraft,
} from '@clinic-os/scribe';
import { getScribeMode } from '@clinic-os/scribe/db';
import { AuthError, assertClinicRole } from '@clinic-os/station/auth';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from './auth-routes';
import { ClinicDbError } from '@clinic-os/db/router';

type C = Context<{ Variables: AuthRouteVariables }>;

/** Only the people who sign prescriptions use the consult workspace. */
export const CONSULT_ROLES = ['owner', 'doctor'] as const;
const MAX_MEDICINES = 30;

const UuidSchema = z.uuid();

export const ConsultRxBodySchema = z.strictObject({
  rx: RxDraftSchema,
  /** Master drug per rx.medications row (same index); null for a typed or unmatched row. */
  drug_ids: z.array(z.uuid().nullable()).max(MAX_MEDICINES).default([]),
  /** alertKey → reason code, for block alerts the doctor overrode. */
  overrides: z.record(z.string().max(400), OverrideReasonSchema).default({}),
});
export type ConsultRxBody = z.infer<typeof ConsultRxBodySchema>;

class DbNotConfiguredError extends Error {}
class NotFoundError extends Error {}

function fail(
  c: C,
  status: 400 | 401 | 403 | 404 | 409 | 503,
  code: string,
  error: string,
  extra = {},
) {
  return c.json({ ok: false, code, error, ...extra }, status);
}

function handleError(c: C, err: unknown): Response {
  if (err instanceof DbNotConfiguredError) return fail(c, 503, 'DB_NOT_CONFIGURED', err.message);
  if (err instanceof NotFoundError) return fail(c, 404, 'NOT_FOUND', 'Consultation not found');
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

function encounterParam(c: C): string {
  const parsed = UuidSchema.safeParse(c.req.param('encounterId'));
  if (!parsed.success) throw new NotFoundError();
  return parsed.data;
}

const toMasterDrug = (d: DrugRow): MasterDrug => ({
  id: d.id,
  brand: d.brand_name,
  genericSalt: d.generic_salt,
  strength: d.strength,
  form: d.dosage_form,
  schedule: d.schedule,
  ingredients: d.ingredients,
  drugClasses: d.drug_classes,
});

async function drugsById(tx: Tx, ids: readonly string[]): Promise<Map<string, DrugRow>> {
  if (ids.length === 0) return new Map();
  const rows = (await tx.execute<DrugRow & Record<string, unknown>>(sql`
    SELECT id, clinic_id, brand_name, generic_salt, strength, dosage_form, schedule, source,
           ingredients, drug_classes
      FROM drugs_master WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])`)) as unknown as DrugRow[];
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * The master drug for each row: the one the doctor picked (drug_ids), else a GREEN match on the
 * typed brand, else null (the safety checks then fall back to the row's generic_salt).
 */
async function resolveDrugs(
  tx: Tx,
  rx: RxDraft,
  drugIds: readonly (string | null)[],
  doctorId: string,
): Promise<(MasterDrug | null)[]> {
  const ids = [...new Set(drugIds.filter((x): x is string => typeof x === 'string'))];
  const byId = await drugsById(tx, ids);
  const out: (MasterDrug | null)[] = [];
  for (const [i, med] of rx.medications.entries()) {
    const picked = drugIds[i] ? byId.get(drugIds[i]) : undefined;
    if (picked) {
      out.push(toMasterDrug(picked));
      continue;
    }
    const text = med.brand ?? med.generic_salt;
    const best = text ? (await matchDrug(tx, { text, doctorId, limit: 1 }))[0] : undefined;
    out.push(best && best.band === 'GREEN' ? toMasterDrug(best.drug) : null);
  }
  return out;
}

async function loadPatientForEncounter(tx: Tx, encounterId: string) {
  const [row] = await tx
    .select({ encounter: encounters, patient: patients })
    .from(encounters)
    .innerJoin(patients, eq(patients.id, encounters.patient_id))
    .where(eq(encounters.id, encounterId))
    .limit(1);
  if (!row) throw new NotFoundError();
  return row;
}

function allergiesOf(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a) => {
    const p = AllergySchema.safeParse(a);
    return p.success ? [p.data] : [];
  });
}

function safetyPatient(p: typeof patients.$inferSelect): SafetyPatient {
  return {
    age_years: p.age_years,
    weight_kg: p.weight_kg === null ? null : Number(p.weight_kg),
    allergies: allergiesOf(p.allergies).map((a) => a.substance),
  };
}

async function checkRx(tx: Tx, encounterId: string, body: ConsultRxBody, doctorId: string) {
  const { patient } = await loadPatientForEncounter(tx, encounterId);
  const [drugs, rules] = await Promise.all([
    resolveDrugs(tx, body.rx, body.drug_ids, doctorId),
    loadSafetyRules(tx),
  ]);
  const alerts = runConsultSafety({ rx: body.rx, drugs, patient: safetyPatient(patient), rules });
  const blockers = approvalBlockers({ rx: body.rx, alerts, overrides: body.overrides });
  return { alerts, blockers, drugs };
}

async function latestPrescription(tx: Tx, encounterId: string, lock = false) {
  const q = tx
    .select()
    .from(prescriptions)
    .where(eq(prescriptions.encounter_id, encounterId))
    .orderBy(desc(prescriptions.version))
    .limit(1);
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

async function aiDraftOf(tx: Tx, encounterId: string): Promise<ScribeDraft | null> {
  const [row] = await tx
    .select({ d: prescriptions.ai_draft_rx })
    .from(prescriptions)
    .where(
      and(
        eq(prescriptions.encounter_id, encounterId),
        sql`${prescriptions.ai_draft_rx} IS NOT NULL`,
      ),
    )
    .orderBy(asc(prescriptions.version))
    .limit(1);
  if (!row?.d) return null;
  const parsed = ScribeDraftSchema.safeParse(row.d);
  return parsed.success ? parsed.data : null;
}

function doctorCard(fullName: string | null, profile: DoctorProfile | null) {
  return {
    full_name: fullName,
    qualifications: profile?.qualifications ?? [],
    registration_number: profile?.registration_number ?? null,
    council: profile?.council ?? null,
    specialty: profile?.specialty ?? null,
  };
}

export function registerConsultRoutes<E extends { Variables: AuthRouteVariables }>(
  app: Hono<E>,
): void {
  const r = app as unknown as Hono<{ Variables: AuthRouteVariables }>;

  // Today's queue for the `Queue (n) ▾` pill.
  r.get('/api/consult/queue', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const { clinicDb } = needDbs(c);
      const queue = await clinicDb.withClinic(ctx, async (tx) =>
        tx
          .select({
            encounter_id: encounters.id,
            token_number: encounters.token_number,
            status: encounters.status,
            created_at: encounters.created_at,
            full_name: patients.full_name,
            age_years: patients.age_years,
            sex: patients.sex,
          })
          .from(encounters)
          .innerJoin(patients, eq(patients.id, encounters.patient_id))
          .where(
            and(
              inArray(encounters.status, ['waiting', 'in_consult']),
              sql`${encounters.created_at} >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')`,
            ),
          )
          .orderBy(asc(encounters.token_number))
          .limit(100),
      );
      return c.json({ ok: true, queue });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Type-ahead for `Add medicine...` and the AMBER top-3 picker.
  r.get('/api/consult/drugs', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const { clinicDb } = needDbs(c);
      const q = (c.req.query('q') ?? '').trim().slice(0, 80);
      if (q.length < 2) return c.json({ ok: true, drugs: [] });
      const drugs = await clinicDb.withClinic(ctx, async (tx) =>
        matchDrug(tx, { text: q, doctorId: ctx.userId, limit: 5 }),
      );
      return c.json({
        ok: true,
        drugs: drugs.map((m) => ({
          drug_id: m.drug.id,
          brand: m.drug.brand_name,
          generic_salt: m.drug.generic_salt,
          strength: m.drug.strength,
          form: m.drug.dosage_form,
          score: Math.round(m.score * 1e4) / 1e4,
          band: m.band,
        })),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/consult/:encounterId', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const dbs = needDbs(c);
      const encounterId = encounterParam(c);

      const data = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const { encounter, patient } = await loadPatientForEncounter(tx, encounterId);
        const latest = await latestPrescription(tx, encounterId);
        const aiDraft = await aiDraftOf(tx, encounterId);
        const [settings] = await tx
          .select({
            owner_doctor_profile: clinicSettings.owner_doctor_profile,
            letterhead: clinicSettings.letterhead,
          })
          .from(clinicSettings)
          .where(eq(clinicSettings.clinic_id, ctx.clinicId));
        return { encounter, patient, latest, aiDraft, settings: settings ?? null };
      });

      const control = await withClinic(dbs.control.db, ctx, async (tx) => {
        const [clinic] = await tx
          .select({ name: clinics.name })
          .from(clinics)
          .where(eq(clinics.id, ctx.clinicId));
        const [me] = await tx
          .select({ full_name: users.full_name, doctor_profile: clinicMemberships.doctor_profile })
          .from(clinicMemberships)
          .innerJoin(users, eq(users.id, clinicMemberships.user_id))
          .where(
            and(
              eq(clinicMemberships.clinic_id, ctx.clinicId),
              eq(clinicMemberships.user_id, ctx.userId),
            ),
          );
        const scribe = await getScribeMode(tx, ctx.clinicId).catch(() => null);
        return {
          clinic: clinic ?? null,
          me: me ?? null,
          scribeMode: scribe?.mode ?? 'dictation_or_manual',
        };
      });

      const memberProfile = DoctorProfileSchema.safeParse(control.me?.doctor_profile);
      const ownerProfile = DoctorProfileSchema.safeParse(data.settings?.owner_doctor_profile);
      const profile = memberProfile.success
        ? memberProfile.data
        : ownerProfile.success
          ? ownerProfile.data
          : null;

      const p = data.patient;
      return c.json({
        ok: true,
        encounter: {
          id: data.encounter.id,
          token_number: data.encounter.token_number,
          status: data.encounter.status,
          vitals: data.encounter.vitals,
          created_at: data.encounter.created_at,
        },
        patient: {
          id: p.id,
          full_name: p.full_name,
          age_years: p.age_years,
          sex: p.sex,
          weight_kg: p.weight_kg === null ? null : Number(p.weight_kg),
          allergies: allergiesOf(p.allergies),
        },
        prescription: data.latest
          ? {
              id: data.latest.id,
              version: data.latest.version,
              status: data.latest.status,
              structured_rx: data.latest.structured_rx,
              approved_at: data.latest.approved_at,
            }
          : null,
        ai_draft: data.aiDraft,
        clinic: { name: control.clinic?.name ?? null },
        doctor: doctorCard(control.me?.full_name ?? null, profile),
        scribe: { mode: control.scribeMode },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Opening a waiting patient puts them in consult with this doctor.
  r.post('/api/consult/:encounterId/start', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const { clinicDb } = needDbs(c);
      const encounterId = encounterParam(c);
      const status = await clinicDb.withClinic(ctx, async (tx) => {
        const { encounter } = await loadPatientForEncounter(tx, encounterId);
        if (encounter.status !== 'waiting') return encounter.status;
        await tx
          .update(encounters)
          .set({ status: 'in_consult', doctor_id: ctx.userId, queue_position: null })
          .where(eq(encounters.id, encounterId));
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'encounter.started',
          entity_type: 'encounter',
          entity_id: encounterId,
          metadata: { token_number: encounter.token_number },
        });
        return 'in_consult' as const;
      });
      return c.json({ ok: true, status });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Re-runs the deterministic safety checks on the doctor's current Rx (after every edit).
  r.post('/api/consult/:encounterId/check', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const { clinicDb } = needDbs(c);
      const encounterId = encounterParam(c);
      const body = ConsultRxBodySchema.parse(await c.req.json());
      const out = await clinicDb.withClinic(ctx, (tx) =>
        checkRx(tx, encounterId, body, ctx.userId),
      );
      return c.json({
        ok: true,
        alerts: out.alerts,
        blockers: out.blockers,
        drugs: out.drugs.map((d) =>
          d ? { drug_id: d.id, brand: d.brand, generic_salt: d.genericSalt } : null,
        ),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // `Save draft`: the working copy only. Never approves.
  r.put('/api/consult/:encounterId/draft', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const { clinicDb } = needDbs(c);
      const encounterId = encounterParam(c);
      const body = ConsultRxBodySchema.parse(await c.req.json());
      const saved = await clinicDb.withClinic(ctx, async (tx) => {
        await loadPatientForEncounter(tx, encounterId);
        const latest = await latestPrescription(tx, encounterId, true);
        if (latest && latest.status === 'draft') {
          await tx
            .update(prescriptions)
            .set({ structured_rx: body.rx })
            .where(eq(prescriptions.id, latest.id));
          return { id: latest.id, version: latest.version };
        }
        const [row] = await tx
          .insert(prescriptions)
          .values({
            clinic_id: ctx.clinicId,
            encounter_id: encounterId,
            version: (latest?.version ?? 0) + 1,
            status: 'draft',
            structured_rx: body.rx,
          })
          .returning({ id: prescriptions.id, version: prescriptions.version });
        if (!row) throw new Error('draft not saved');
        return row;
      });
      return c.json({ ok: true, prescription: { ...saved, status: 'draft' } });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // `Approve, Print & Send`: writes the immutable approved version, audit row and rx.approved event.
  r.post('/api/consult/:encounterId/approve', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const { clinicDb } = needDbs(c);
      const encounterId = encounterParam(c);
      const body = ConsultRxBodySchema.parse(await c.req.json());

      const result = await clinicDb.withClinic(ctx, async (tx) => {
        const { encounter } = await loadPatientForEncounter(tx, encounterId);
        const check = await checkRx(tx, encounterId, body, ctx.userId);
        if (check.blockers.length > 0)
          return { blocked: check.blockers, alerts: check.alerts } as const;

        const latest = await latestPrescription(tx, encounterId, true);
        const aiDraft = await aiDraftOf(tx, encounterId);
        const editDiff = rxEditDiff(aiDraft?.rx ?? null, body.rx);
        const now = new Date().toISOString();
        let saved: { id: string; version: number } | undefined;
        if (latest && latest.status === 'draft') {
          [saved] = await tx
            .update(prescriptions)
            .set({
              status: 'approved',
              structured_rx: body.rx,
              edit_diff: editDiff,
              approved_at: now,
              approved_by: ctx.userId,
            })
            .where(eq(prescriptions.id, latest.id))
            .returning({ id: prescriptions.id, version: prescriptions.version });
        } else {
          [saved] = await tx
            .insert(prescriptions)
            .values({
              clinic_id: ctx.clinicId,
              encounter_id: encounterId,
              version: (latest?.version ?? 0) + 1,
              status: 'approved',
              structured_rx: body.rx,
              edit_diff: editDiff,
              approved_at: now,
              approved_by: ctx.userId,
            })
            .returning({ id: prescriptions.id, version: prescriptions.version });
        }
        if (!saved) throw new Error('prescription not saved');

        const overrides = appliedOverrides(body.rx, check.alerts, body.overrides);
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'rx.approved',
          entity_type: 'prescription',
          entity_id: saved.id,
          // ids and codes only (AGENTS A1.3): no drug names, quotes or patient details.
          metadata: {
            encounter_id: encounterId,
            version: saved.version,
            medicines: body.rx.medications.length,
            from_ai_draft: aiDraft !== null,
            edits: editDiff?.length ?? 0,
            overrides: overrides.length,
            override_codes: overrides.map((o) => `${o.code}:${o.reason}`).join(','),
            warn_alerts: check.alerts.filter((a: SafetyAlert) => a.severity === 'warn').length,
          },
        });
        await tx.insert(eventOutbox).values({
          clinic_id: ctx.clinicId,
          type: 'rx.approved',
          idempotency_key: `rx-approved-${saved.id}`,
          payload: {
            prescription_id: saved.id,
            encounter_id: encounterId,
            patient_id: encounter.patient_id,
            prescription_version: saved.version,
            approved_by: ctx.userId,
          },
        });
        await tx
          .update(encounters)
          .set({
            status: 'completed',
            doctor_id: encounter.doctor_id ?? ctx.userId,
            queue_position: null,
          })
          .where(eq(encounters.id, encounterId));
        for (const drug of check.drugs) {
          if (drug?.id) await recordFormularyUse(tx, { doctorId: ctx.userId, drugId: drug.id });
        }
        return { saved, approvedAt: now } as const;
      });

      if ('blocked' in result) {
        return fail(
          c,
          409,
          'APPROVAL_BLOCKED',
          'This prescription still needs the doctor’s input',
          {
            blockers: result.blocked,
            alerts: result.alerts,
          },
        );
      }
      return c.json({
        ok: true,
        prescription: {
          id: result.saved.id,
          version: result.saved.version,
          status: 'approved',
          approved_at: result.approvedAt,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
