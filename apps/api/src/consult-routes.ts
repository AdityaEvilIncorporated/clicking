// Doctor consultation workspace API routes (T-022, Stitch A2).
// Every patient-DB query runs inside clinicDb.withClinic(ctx, ...) so Postgres RLS enforces strict
// clinic isolation. All clinical safety checks (allergy, max daily dose, duplicate salt, schedule,
// paediatric weight) are 100% deterministic via @clinic-os/safety + curated DB tables (AGENTS A1.3).
// Zero PII is ever logged or written into audit_logs metadata / event_outbox payloads.
import { withClinic, type Db, type Tx } from '@clinic-os/db/client';
import {
  knownSalt,
  loadSafetyRules,
  matchDrug,
  recordFormularyUse,
  toSafetyMed,
  type DrugMatch,
} from '@clinic-os/db/drugs';
import { ClinicDbError } from '@clinic-os/db/router';
import { clinicDoctorIds } from '@clinic-os/dock-sdk/server';
import {
  auditLogs,
  clinicMemberships,
  clinics,
  clinicSettings,
  ownerRegistrations,
  consents,
  encounters,
  eventOutbox,
  patients,
  prescriptions,
  users,
} from '@clinic-os/db/schema';
import {
  needsOverrideReason,
  runSafetyChecks,
  type SafetyAlert,
  type SafetyMed,
  type SafetyPatient,
  CONTENT_UNKNOWN,
  uncheckedWhenTyped,
  withDosing,
} from '@clinic-os/safety';
import {
  AllergySchema,
  ApprovableRxSchema,
  DoctorProfileSchema,
  mergeVitals,
  missingForApproval,
  readVitals,
  RxApprovedPayloadSchema,
  RxApproverSchema,
  RxDraftSchema,
  VitalsSchema,
  type Allergy,
  type DoctorProfile,
  type EditDiff,
  type MissingRxField,
  type RxApprover,
  type RxDraft,
  type RxSafetyOverride,
  type SwitchableCheck,
  type Sex,
  consentStanding,
} from '@clinic-os/schemas';
import { ScribeDraftSchema, type ScribeDraft } from '@clinic-os/scribe';
import { AuthError, assertClinicRole } from '@clinic-os/station/auth';
import type { RealtimeEventInput } from '@clinic-os/station/realtime';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AiEnv } from '@clinic-os/station/ai';
import type { AuthRouteVariables } from './auth-routes';
import { openCopiedDoses, placesIn } from './copied-doses';
import { clinicLetterheads } from './letterheads';
import { readClinicScribe } from './scribe/google';

type C = Context<{ Variables: AuthRouteVariables }>;

export interface ConsultRouteOptions {
  /** Publishes a non-PHI realtime event (e.g. rx.approved) to the clinic's SSE listeners. */
  publishClinicEvent?: (c: C, clinicId: string, event: RealtimeEventInput) => Promise<void>;
  /** APP_ENV (without it the scribe never opens for a test, T-125) and the paid Google settings. */
  getAiEnv?: (c: C) => AiEnv;
}

const READ_ROLES = ['owner', 'doctor', 'receptionist', 'nurse'] as const;
/** The consultation itself. Reception has its own screens (T-129). */
const CONSULT_ROLES = ['owner', 'doctor', 'nurse'] as const;
const PRESCRIBE_ROLES = ['owner', 'doctor'] as const;
const UuidSchema = z.uuid();

const SaveDraftBodySchema = z.strictObject({
  rx: RxDraftSchema,
  ai_draft: ScribeDraftSchema.nullable().optional(),
  /** Places of the copied doses not confirmed yet. Left out: the saved ones stay open (T-144). */
  doses_to_confirm: z.array(z.number().int().min(0)).max(200).optional(),
});

const SafetyCheckBodySchema = z.strictObject({
  rx: RxDraftSchema,
});

const ApproveBodySchema = z.strictObject({
  rx: RxDraftSchema,
  ai_draft: ScribeDraftSchema.nullable().optional(),
  /** Map of deterministic alert key -> doctor override reason (required where needsOverrideReason). */
  overrides: z.record(z.string().min(1).max(512), z.string().trim().min(3).max(240)).default({}),
  /** Indexes of RED ungrounded rows the doctor explicitly confirmed keeping. */
  confirmed_ungrounded_indexes: z.array(z.number().int().min(0)).max(50).default([]),
});

class DbNotConfiguredError extends Error {}

function fail(
  c: C,
  status: 400 | 401 | 403 | 404 | 409 | 503,
  code: string,
  error: string,
  extra: Record<string, unknown> = {},
) {
  return c.json({ ok: false, code, error, ...extra }, status);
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
  const pgCause =
    typeof err === 'object' && err !== null && 'cause' in err
      ? (err.cause as { code?: string; constraint?: string } | undefined)
      : undefined;
  if (pgCause?.code === '23514' && pgCause.constraint === 'prescriptions_approved_rx_complete') {
    return fail(
      c,
      400,
      'INCOMPLETE_RX',
      'Every medicine must have a dose, frequency, and duration before approval',
    );
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function needDbs(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Database is not configured');
  return dbs;
}

/** Read with the session on every call, so a change in the admin counts from the next one. */
const checksOff = (c: C): readonly SwitchableCheck[] => c.get('session')?.checksOff ?? [];

function parseUuid(raw: string | undefined): string | null {
  const r = UuidSchema.safeParse(raw);
  return r.success ? r.data : null;
}

function parseAllergies(raw: unknown): Allergy[] {
  if (!Array.isArray(raw)) return [];
  const out: Allergy[] = [];
  for (const item of raw) {
    const parsed = AllergySchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** The dose readers live with the other safety rules (T-128). */
export { parseUnitsPerAdmin, resolveDosing as resolveDosingForSafety } from '@clinic-os/safety';

/** Stable deterministic key for a SafetyAlert so frontend & API agree on override mapping. */
export function safetyAlertKey(alert: SafetyAlert): string {
  const idx = [...alert.indexes].sort((a, b) => a - b).join(',');
  const detail = (alert.allergen ?? alert.salt ?? '').toLowerCase().trim();
  const doseTag = alert.total_mg !== undefined ? `@${alert.total_mg}` : '';
  return detail ? `${alert.code}:${idx}:${detail}${doseTag}` : `${alert.code}:${idx}${doseTag}`;
}

/** Parses fallback salt strings like "Paracetamol 650 mg + Ibuprofen 400 mg" when not in master. */
function parseFallbackSalts(genericSalt: string): { salt: string; strength_mg: number | null }[] {
  return genericSalt
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const mgMatch = /(\d+(?:\.\d+)?)\s*mg\b/i.exec(part);
      const strength_mg = mgMatch?.[1] ? Number(mgMatch[1]) : null;
      const salt = part
        .replace(/\d+(?:\.\d+)?\s*(mg|mcg|g|ml|iu|%)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      return { salt: salt || part.toLowerCase(), strength_mg };
    });
}

const TABLET = /\b(tab|cap)/i;

/**
 * Many strengths of one name fit "Dolo" equally well. Within such a tie the clinic's own medicines
 * come first, then tablets and capsules, then the smaller strength. The order is otherwise the matcher's.
 */
export function tabletsFirst(hits: readonly DrugMatch[]): DrugMatch[] {
  const rank = ({ drug }: DrugMatch) => [
    drug.clinic_id === null ? 1 : 0,
    TABLET.test(drug.dosage_form ?? '') ? 0 : 1,
    drug.ingredients.reduce((sum, i) => sum + (i.strength_mg ?? 0), 0),
  ];
  const out: DrugMatch[] = [];
  for (let i = 0; i < hits.length;) {
    let end = i + 1;
    while (end < hits.length && sameFit(hits[i], hits[end])) end++;
    out.push(
      ...hits.slice(i, end).sort((a, b) => {
        const [x, y] = [rank(a), rank(b)];
        return x.reduce((d, v, k) => d || v - (y[k] ?? 0), 0);
      }),
    );
    i = end;
  }
  return out;
}

const sameFit = (a: DrugMatch | undefined, b: DrugMatch | undefined): boolean =>
  a?.score === b?.score && a?.band === b?.band;

export interface SafetyEvalResult {
  alerts: SafetyAlert[];
  missing: MissingRxField[];
  matchedDrugIds: (string | null)[];
  approvable: boolean;
}

/**
 * Resolves each medication against the clinic's drug master and runs deterministic safety checks
 * (@clinic-os/safety). Never uses an LLM.
 */
export async function evaluateRxSafety(
  tx: Tx,
  rx: RxDraft,
  patient: SafetyPatient,
  doctorId?: string | null,
  /** Checks a Super Admin switched off for this clinic (D-067). */
  off: readonly SwitchableCheck[] = [],
): Promise<SafetyEvalResult> {
  const rules = await loadSafetyRules(tx);
  const meds: SafetyMed[] = [];
  const matchedDrugIds: (string | null)[] = [];

  for (const med of rx.medications) {
    const query = (med.brand ?? med.generic_salt ?? '').trim();
    const hits = query
      ? await matchDrug(tx, { text: query, doctorId: doctorId ?? null, limit: 1 })
      : [];
    const top = hits[0];
    const notYet = { units_per_admin: null, admins_per_day: null };
    const addMed = (m: SafetyMed) => meds.push(withDosing(m, med.dose, med.frequency, rules));

    if (top && top.score >= 0.65) {
      matchedDrugIds.push(top.drug.id);
      // Without a salt from the doctor, a name that is only alike does not say what is in the
      // medicine (D-057). It is checked as the medicine it looks like, and said to be not checked.
      const guessed = med.generic_salt === null && !top.stages.includes('exact');
      addMed({
        ...toSafetyMed(top.drug, notYet),
        ...(guessed ? { unchecked: CONTENT_UNKNOWN } : {}),
      });
    } else {
      matchedDrugIds.push(null);
      const salts = med.generic_salt ? parseFallbackSalts(med.generic_salt) : [];
      addMed({
        brand: med.brand ?? med.generic_salt ?? 'Unknown medicine',
        salts,
        schedule: 'OTC',
        drug_classes: [],
        form: med.route ?? null,
        ...notYet,
        unchecked: uncheckedWhenTyped(salts, rules),
      });
    }
  }

  const alerts = runSafetyChecks({ patient, medications: meds, rules, off });
  const missing = off.includes('missing_dose') ? [] : missingForApproval(rx);
  const hasBlock = alerts.some((a) => a.severity === 'block');

  return {
    alerts,
    missing,
    matchedDrugIds,
    approvable: missing.length === 0 && !hasBlock,
  };
}

function escapeJsonPointer(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function collectJsonPointerDiff(
  out: EditDiff,
  path: string,
  before: unknown,
  after: unknown,
): void {
  if (Object.is(before, after)) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    const len = Math.max(before.length, after.length);
    for (let i = 0; i < len; i++) {
      const nextPath = `${path}/${i}`;
      if (i >= after.length) out.push({ op: 'remove', path: nextPath, before: before[i] });
      else if (i >= before.length) out.push({ op: 'add', path: nextPath, after: after[i] });
      else collectJsonPointerDiff(out, nextPath, before[i], after[i]);
    }
    return;
  }
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      const nextPath = `${path}/${escapeJsonPointer(key)}`;
      if (!(key in after)) out.push({ op: 'remove', path: nextPath, before: before[key] });
      else if (!(key in before)) out.push({ op: 'add', path: nextPath, after: after[key] });
      else collectJsonPointerDiff(out, nextPath, before[key], after[key]);
    }
    return;
  }
  out.push({ op: 'replace', path, before, after });
}

/**
 * Deterministic JSON Pointer diff between the initial AI draft and the signed prescription
 * (stored in `prescriptions.edit_diff`, matching `EditDiffSchema` and DB array CHECK).
 * Returns `null` when there was no AI draft.
 */
export function computeRxEditDiff(aiDraft: RxDraft | null, signed: RxDraft): EditDiff | null {
  if (!aiDraft) return null;
  const out: EditDiff = [];
  collectJsonPointerDiff(out, '', aiDraft, signed);
  return out;
}

/**
 * A medicine heard by the scribe that is not in the list and has no salt: nothing shows that the name
 * was heard right, so the doctor confirms it (D-057). One the doctor typed needs no confirmation.
 */
const heardWithoutSalt = (m: RxDraft['medications'][number]): boolean =>
  m.source_quote !== null && m.generic_salt === null;

/**
 * Checks whether any RED UNGROUNDED or QUOTE_UNCHECKED medication from `ai_draft` is still in `rx` without
 * explicit doctor confirmation.
 */
export function findUnconfirmedUngrounded(
  aiDraft: ScribeDraft | null,
  rx: RxDraft,
  confirmedIndexes: readonly number[],
): number[] {
  const confirmed = new Set(confirmedIndexes);
  const ungroundedQuotes = new Set<string>();
  const ungroundedBrands = new Set<string>();
  const ungroundedSalts = new Set<string>();
  aiDraft?.review.forEach((rev, idx) => {
    if (
      (rev.status === 'RED' && rev.flags.includes('UNGROUNDED')) ||
      rev.flags.includes('QUOTE_UNCHECKED')
    ) {
      const m = aiDraft.rx.medications[idx];
      if (m?.source_quote) ungroundedQuotes.add(m.source_quote.trim().toLowerCase());
      if (m?.brand) ungroundedBrands.add(m.brand.trim().toLowerCase());
      if (!m?.source_quote && !m?.brand && m?.generic_salt) {
        ungroundedSalts.add(m.generic_salt.trim().toLowerCase());
      }
    }
  });

  const pending: number[] = [];
  rx.medications.forEach((m, idx) => {
    if (confirmed.has(idx)) return;
    const q = (m.source_quote ?? '').trim().toLowerCase();
    const b = (m.brand ?? '').trim().toLowerCase();
    const s = (m.generic_salt ?? '').trim().toLowerCase();
    if (
      heardWithoutSalt(m) ||
      (q && ungroundedQuotes.has(q)) ||
      (b && ungroundedBrands.has(b)) ||
      (!q && !b && s && ungroundedSalts.has(s))
    ) {
      pending.push(idx);
    }
  });
  return pending;
}

/** The invite form stored this when the number was left empty, until T-114. */
const PLACEHOLDER_REGISTRATION = 'PENDING-REG';

export type ApproverResult =
  { ok: true; approver: RxApprover } | { ok: false; code: string; error: string };

export interface ApproverMember {
  name: string | null;
  role: string | null;
  profile: unknown;
  /** The clinic's name, which heads every prescription. */
  clinicName?: string | null;
}

/** Reads a (possibly removed) member's name, role and doctor details from the control plane. */
export async function readApproverMember(
  controlDb: Db,
  ctx: { userId: string; clinicId: string },
  approverId: string,
): Promise<ApproverMember> {
  const row = await withClinic(controlDb, ctx, async (tx) => {
    const [r] = await tx
      .select({
        name: users.full_name,
        role: clinicMemberships.role,
        profile: clinicMemberships.doctor_profile,
        clinicName: clinics.name,
      })
      .from(clinicMemberships)
      .innerJoin(users, eq(users.id, clinicMemberships.user_id))
      .innerJoin(clinics, eq(clinics.id, clinicMemberships.clinic_id))
      .where(
        and(
          eq(clinicMemberships.clinic_id, ctx.clinicId),
          eq(clinicMemberships.user_id, approverId),
        ),
      )
      .limit(1);
    return r;
  });
  return row ?? { name: null, role: null, profile: null };
}

/** An owner's own registration details in this clinic (patient 0021), or null. */
async function ownerProfileOf(tx: Tx, clinicId: string, ownerId: string): Promise<unknown> {
  const [row] = await tx
    .select({ profile: ownerRegistrations.doctor_profile })
    .from(ownerRegistrations)
    .where(and(eq(ownerRegistrations.clinic_id, clinicId), eq(ownerRegistrations.user_id, ownerId)))
    .limit(1);
  return row?.profile ?? null;
}

/**
 * The details to print next to a prescription this person approves (or approved). Never falls back
 * to another person's registration: anything missing is a refusal.
 */
export async function resolveApprover(
  tx: Tx,
  clinicId: string,
  approverId: string,
  member: ApproverMember,
): Promise<ApproverResult> {
  const isOwner = member.role === 'owner';
  const profile = isOwner ? await ownerProfileOf(tx, clinicId, approverId) : member.profile;
  const parsed = DoctorProfileSchema.safeParse(profile);
  const approver = RxApproverSchema.safeParse({
    name: member.name?.trim(),
    qualifications: parsed.data?.qualifications,
    council: parsed.data?.council,
    registration_number: parsed.data?.registration_number,
  });
  if (!approver.success || approver.data.registration_number === PLACEHOLDER_REGISTRATION) {
    return {
      ok: false,
      code: 'APPROVER_DETAILS_MISSING',
      error: isOwner
        ? 'The prescribing owner has not entered their own name, council and registration number. They can add them in Settings, under Doctor and signature.'
        : 'The prescribing doctor has no name, council or registration number saved. A clinic owner can add them in Settings, under Team.',
    };
  }
  return { ok: true, approver: approver.data };
}

/**
 * Does this person treat only their own patients here (T-175)? A doctor always; an owner when they
 * see patients themselves and another doctor works here too.
 */
async function hasOwnPatients(tx: Tx, ctx: { role: string; userId: string }): Promise<boolean> {
  if (ctx.role === 'doctor') return true;
  if (ctx.role !== 'owner') return false;
  const doctors = await clinicDoctorIds(tx);
  return doctors.size > 1 && doctors.has(ctx.userId);
}

function emptyDraft(): RxDraft {
  return {
    chief_complaints: [],
    diagnosis: [],
    investigations: [],
    advice: [],
    prior_meds_mentioned_not_prescribed: [],
    follow_up: null,
    audio_quality: null,
    medications: [],
  };
}

export interface ConsultQueueItemDto {
  encounter_id: string;
  token_number: number;
  status: 'waiting' | 'in_consult' | 'completed' | 'skipped' | 'cancelled';
  queue_position: number | null;
  created_at: string;
  doctor_id: string | null;
  doctor_name: string | null;
  doctor_cabin: string | null;
  /** In another doctor's cabin or queue: not who is next for this doctor. */
  with_another_doctor: boolean;
  patient: {
    id: string;
    patient_code: string;
    full_name: string;
    age_years: number | null;
    sex: Sex | null;
    allergies: Allergy[];
  };
}

interface ClinicDoctorOption {
  id: string;
  name: string;
  specialty: string | null;
  cabin: string | null;
}

const ReassignDoctorSchema = z.strictObject({
  doctor_id: z.uuid(),
});

async function readClinicDoctorProfiles(
  controlDb: Db,
  ctx: { userId: string; clinicId: string },
  doctorIds: ReadonlySet<string>,
): Promise<ClinicDoctorOption[]> {
  if (doctorIds.size === 0) return [];
  const rows = await withClinic(controlDb, ctx, (tx) =>
    tx
      .select({
        user_id: users.id,
        full_name: users.full_name,
        doctor_profile: clinicMemberships.doctor_profile,
      })
      .from(clinicMemberships)
      .innerJoin(users, eq(users.id, clinicMemberships.user_id))
      .where(
        and(
          eq(clinicMemberships.clinic_id, ctx.clinicId),
          eq(clinicMemberships.active, true),
          inArray(clinicMemberships.user_id, [...doctorIds]),
        ),
      ),
  );
  return rows
    .map((row) => {
      const prof =
        row.doctor_profile && typeof row.doctor_profile === 'object'
          ? (row.doctor_profile as { specialty?: unknown; cabin?: unknown })
          : null;
      return {
        id: row.user_id,
        name: row.full_name,
        specialty:
          typeof prof?.specialty === 'string' && prof.specialty.trim()
            ? prof.specialty.trim()
            : null,
        cabin: typeof prof?.cabin === 'string' && prof.cabin.trim() ? prof.cabin.trim() : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function registerConsultRoutes<E extends { Variables: AuthRouteVariables }>(
  app: Hono<E>,
  options: ConsultRouteOptions = {},
): void {
  const r = app as unknown as Hono<{ Variables: AuthRouteVariables }>;

  // ── 1. Doctor Queue Popover ───────────────────────────────────────────────────
  r.get('/api/consult/queue', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const dbs = needDbs(c);
      const readAhead = (
        c.var as {
          readAhead?: {
            userId: string;
            clinicId: string;
            clinicPeople?: readonly { id: string; name: string; cabin?: string | null }[];
          };
        }
      ).readAhead;
      const preloadedPeople =
        readAhead && readAhead.userId === ctx.userId && readAhead.clinicId === ctx.clinicId
          ? readAhead.clinicPeople
          : undefined;

      const { rows, ownOnly, doctorIds } = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const encRows = await tx
          .select({
            encounter_id: encounters.id,
            token_number: encounters.token_number,
            status: encounters.status,
            queue_position: encounters.queue_position,
            created_at: encounters.created_at,
            doctor_id: encounters.doctor_id,
            patient_id: patients.id,
            patient_code: patients.patient_code,
            full_name: patients.full_name,
            age_years: patients.age_years,
            sex: patients.sex,
            allergies: patients.allergies,
          })
          .from(encounters)
          .innerJoin(patients, eq(encounters.patient_id, patients.id))
          .where(
            and(
              eq(encounters.clinic_id, ctx.clinicId),
              inArray(encounters.status, ['in_consult', 'waiting', 'completed']),
            ),
          )
          .orderBy(
            sql`CASE ${encounters.status} WHEN 'in_consult' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END`,
            asc(encounters.queue_position),
            asc(encounters.token_number),
            desc(encounters.created_at),
          )
          .limit(50);

        return {
          rows: encRows,
          ownOnly: await hasOwnPatients(tx, ctx),
          doctorIds: preloadedPeople ? new Set<string>() : await clinicDoctorIds(tx),
        };
      });

      const doctors: ClinicDoctorOption[] = preloadedPeople
        ? preloadedPeople.map((p) => ({
            id: p.id,
            name: p.name,
            specialty: null,
            cabin: p.cabin ?? null,
          }))
        : await readClinicDoctorProfiles(dbs.control.db, ctx, doctorIds);
      const docById = new Map(doctors.map((d) => [d.id, d]));

      const items = rows.map<ConsultQueueItemDto>((row) => {
        const doc = row.doctor_id ? docById.get(row.doctor_id) : undefined;
        return {
          encounter_id: row.encounter_id,
          token_number: row.token_number,
          status: row.status,
          queue_position: row.queue_position,
          created_at: row.created_at,
          doctor_id: row.doctor_id,
          doctor_name: doc?.name ?? null,
          doctor_cabin: doc?.cabin ?? null,
          with_another_doctor: ownOnly && row.doctor_id !== null && row.doctor_id !== ctx.userId,
          patient: {
            id: row.patient_id,
            patient_code: row.patient_code,
            full_name: row.full_name,
            age_years: row.age_years,
            sex: row.sex,
            allergies: parseAllergies(row.allergies),
          },
        };
      });

      return c.json({ ok: true, items, doctors });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 2. Drug Master Typeahead Search ───────────────────────────────────────────
  r.get('/api/drugs/search', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...READ_ROLES]);
      const dbs = needDbs(c);
      const q = (c.req.query('q') ?? '').trim();
      if (!q) return c.json({ ok: true, matches: [] });

      const matches = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const found = await matchDrug(tx, { text: q, doctorId: ctx.userId, limit: 40 });
        const hits = tabletsFirst(found).slice(0, 8);
        return hits.map((m) => ({
          drug_id: m.drug.id,
          brand_name: m.drug.brand_name,
          generic_salt: knownSalt(m.drug.generic_salt),
          strength: m.drug.strength,
          dosage_form: m.drug.dosage_form,
          schedule: m.drug.schedule,
          score: m.score,
          band: m.band,
          ingredients: m.drug.ingredients,
          drug_classes: m.drug.drug_classes,
        }));
      });

      return c.json({ ok: true, matches });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 3. Load Consultation Workspace (who was called in, or by :encounterId) ────
  const loadWorkspace = async (c: C, rawEncounterId: string | null) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const dbs = needDbs(c);

      const controlInfo = await withClinic(dbs.control.db, ctx, async (tx) => {
        const [clinicRow] = await tx
          .select({
            id: clinics.id,
            name: clinics.name,
            city: clinics.city,
            state: clinics.state,
            address: clinics.address,
          })
          .from(clinics)
          .where(eq(clinics.id, ctx.clinicId))
          .limit(1);

        const scribeMode = await readClinicScribe(
          tx,
          ctx.clinicId,
          options.getAiEnv?.(c) ?? {},
        ).catch(() => ({
          mode: 'dictation_or_manual' as const,
          testOnly: false,
          untested: false,
          google: null,
        }));

        const memberRows = await tx
          .select({
            user_id: users.id,
            full_name: users.full_name,
            role: clinicMemberships.role,
            doctor_profile: clinicMemberships.doctor_profile,
          })
          .from(clinicMemberships)
          .innerJoin(users, eq(users.id, clinicMemberships.user_id))
          .where(
            and(
              eq(clinicMemberships.clinic_id, ctx.clinicId),
              eq(clinicMemberships.active, true),
              or(
                inArray(clinicMemberships.role, ['owner', 'doctor']),
                eq(clinicMemberships.user_id, ctx.userId),
              ),
            ),
          );

        return { clinicRow, scribeMode, memberRows };
      });
      const viewerRow = controlInfo.memberRows.find((row) => row.user_id === ctx.userId);
      const viewer = {
        name: viewerRow?.full_name ?? null,
        role: viewerRow?.role ?? ctx.role,
        profile: viewerRow?.doctor_profile ?? null,
        clinicName: controlInfo.clinicRow?.name ?? null,
      };
      const doctors: ClinicDoctorOption[] = controlInfo.memberRows
        .filter((row) => row.role === 'owner' || row.role === 'doctor')
        .map((row) => {
          const prof =
            row.doctor_profile && typeof row.doctor_profile === 'object'
              ? (row.doctor_profile as { specialty?: unknown; cabin?: unknown })
              : null;
          return {
            id: row.user_id,
            name: row.full_name,
            specialty:
              typeof prof?.specialty === 'string' && prof.specialty.trim()
                ? prof.specialty.trim()
                : null,
            cabin: typeof prof?.cabin === 'string' && prof.cabin.trim() ? prof.cabin.trim() : null,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));

      let visitDoctorIds = new Set<string>();
      const payload = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        visitDoctorIds = await clinicDoctorIds(tx);
        let encounterId = rawEncounterId;
        if (!encounterId) {
          const mine = or(isNull(encounters.doctor_id), eq(encounters.doctor_id, ctx.userId));
          const [first] = await tx
            .select({ id: encounters.id })
            .from(encounters)
            .where(
              and(
                eq(encounters.clinic_id, ctx.clinicId),
                // Nobody is opened who was not called in: writing into the wrong visit is easy.
                eq(encounters.status, 'in_consult'),
                // With several doctors, never the patient in another doctor's cabin.
                (await hasOwnPatients(tx, ctx)) ? mine : undefined,
              ),
            )
            .orderBy(
              sql`CASE WHEN ${mine} THEN 0 ELSE 1 END`,
              asc(encounters.queue_position),
              asc(encounters.token_number),
              desc(encounters.created_at),
            )
            .limit(1);
          encounterId = first?.id ?? null;
        }

        if (!encounterId) {
          return null;
        }

        const [enc] = await tx
          .select()
          .from(encounters)
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)))
          .limit(1);
        if (!enc) return 'not_found' as const;

        const [pat] = await tx
          .select()
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, enc.patient_id)))
          .limit(1);
        if (!pat) return 'not_found' as const;

        const [settingsRow] = await tx
          .select()
          .from(clinicSettings)
          .where(eq(clinicSettings.clinic_id, ctx.clinicId))
          .limit(1);

        const [latestRx] = await tx
          .select()
          .from(prescriptions)
          .where(
            and(eq(prescriptions.clinic_id, ctx.clinicId), eq(prescriptions.encounter_id, enc.id)),
          )
          .orderBy(desc(prescriptions.version))
          .limit(1);

        const [latestConsent] = await tx
          .select({ granted: consents.granted, notice_version: consents.notice_version })
          .from(consents)
          .where(
            and(
              eq(consents.clinic_id, ctx.clinicId),
              eq(consents.patient_id, pat.id),
              eq(consents.purpose, 'ambient_recording'),
            ),
          )
          .orderBy(desc(consents.recorded_at), consents.granted)
          .limit(1);

        const historyRows = await tx
          .select({
            id: prescriptions.id,
            encounter_id: prescriptions.encounter_id,
            version: prescriptions.version,
            structured_rx: prescriptions.structured_rx,
            approved_at: prescriptions.approved_at,
            approver: prescriptions.approver,
            approved_by: prescriptions.approved_by,
            safety_overrides: prescriptions.safety_overrides,
          })
          .from(prescriptions)
          .innerJoin(encounters, eq(prescriptions.encounter_id, encounters.id))
          .where(
            and(
              eq(prescriptions.clinic_id, ctx.clinicId),
              eq(encounters.patient_id, pat.id),
              eq(prescriptions.status, 'approved'),
            ),
          )
          .orderBy(desc(prescriptions.approved_at))
          .limit(20);

        const parsedDraft = latestRx ? RxDraftSchema.safeParse(latestRx.structured_rx) : null;
        const workingRx: RxDraft = parsedDraft?.success ? parsedDraft.data : emptyDraft();
        const parsedAi = latestRx?.ai_draft_rx
          ? ScribeDraftSchema.safeParse(latestRx.ai_draft_rx)
          : null;
        const aiDraft: ScribeDraft | null = parsedAi?.success ? parsedAi.data : null;

        const allergies = parseAllergies(pat.allergies);
        const safety = await evaluateRxSafety(
          tx,
          workingRx,
          {
            allergies: allergies.map((a) => a.substance),
            age_years: pat.age_years,
            weight_kg: pat.weight_kg,
          },
          ctx.userId,
          checksOff(c),
        );

        const { vitals, unread } = readVitals(enc.vitals);
        const letterheadOf = await clinicLetterheads(tx, ctx.clinicId);
        // The viewer's own details only: never the owner's registration under someone else's name.
        const viewerProfileParsed = DoctorProfileSchema.safeParse(
          viewer.role === 'owner'
            ? await ownerProfileOf(tx, ctx.clinicId, ctx.userId)
            : viewer.profile,
        );

        return {
          encounter: {
            id: enc.id,
            token_number: enc.token_number,
            status: enc.status,
            doctor_id: enc.doctor_id,
            vitals,
            vitals_unread: unread,
            created_at: enc.created_at,
          },
          patient: {
            id: pat.id,
            patient_code: pat.patient_code,
            full_name: pat.full_name,
            phone: pat.phone,
            age_years: pat.age_years,
            sex: pat.sex,
            weight_kg: pat.weight_kg,
            abha_number: pat.abha_number,
            allergies,
          },
          clinic: {
            id: ctx.clinicId,
            name: controlInfo.clinicRow?.name ?? '',
            city: controlInfo.clinicRow?.city ?? null,
            state: controlInfo.clinicRow?.state ?? null,
            address: controlInfo.clinicRow?.address ?? null,
            phone: settingsRow?.phone ?? null,
            // Of whoever will approve this visit: the reader, or for a nurse the visit's doctor.
            letterhead: letterheadOf(ctx.role === 'nurse' ? enc.doctor_id : ctx.userId),
            doctor_name: viewer.name ?? 'Doctor',
            doctor_profile: (viewerProfileParsed.success
              ? viewerProfileParsed.data
              : null) as DoctorProfile | null,
          },
          prescription: latestRx
            ? {
                id: latestRx.id,
                version: latestRx.version,
                status: latestRx.status,
                structured_rx: workingRx,
                ai_draft_rx: aiDraft,
                doses_to_confirm: placesIn(workingRx, latestRx.doses_to_confirm),
                approved_at: latestRx.approved_at ?? null,
                approved_by: latestRx.approved_by,
                approver: latestRx.approver ?? null,
                // An approved prescription keeps its approver's letterhead, whoever opens it.
                letterhead:
                  latestRx.status === 'approved' ? letterheadOf(latestRx.approved_by) : null,
              }
            : {
                id: null,
                version: 0,
                status: 'draft' as const,
                structured_rx: workingRx,
                ai_draft_rx: null,
                doses_to_confirm: [],
                approved_at: null,
                approved_by: null,
                approver: null,
                letterhead: null,
              },
          safety_alerts: safety.alerts,
          missing: safety.missing,
          checks_off: checksOff(c),
          ambient_consent_granted: consentStanding(latestConsent) === 'agreed',
          scribe_mode: controlInfo.scribeMode.mode,
          scribe_test_only: controlInfo.scribeMode.testOnly,
          scribe_untested: controlInfo.scribeMode.untested,
          scribe_refusal: controlInfo.scribeMode.google?.startRefusal ?? null,
          history: historyRows.map((h) => ({
            id: h.id,
            encounter_id: h.encounter_id,
            version: h.version,
            structured_rx: h.structured_rx as RxDraft,
            approved_at: h.approved_at ?? null,
            approver: h.approver ?? null,
            letterhead: letterheadOf(h.approved_by),
            safety_overrides: h.safety_overrides ?? [],
          })),
        };
      });

      if (payload === 'not_found') return fail(c, 404, 'NOT_FOUND', 'Encounter not found');
      if (payload) {
        const doc = payload.encounter.doctor_id
          ? doctors.find((d) => d.id === payload.encounter.doctor_id)
          : undefined;
        Object.assign(payload.encounter, {
          doctor_name: doc?.name ?? null,
          doctor_cabin: doc?.cabin ?? null,
        });
        // Only those a visit can be given to: not an owner who doesn't see patients.
        Object.assign(payload, {
          doctors: doctors.filter((d) => visitDoctorIds.has(d.id)),
        });
      }
      const prescription = payload?.prescription;
      // Older prescriptions saved no approver: then that doctor's own current details, never the
      // reader's. A doctor without details leaves the line empty.
      if (
        prescription?.status === 'approved' &&
        !prescription.approver &&
        prescription.approved_by
      ) {
        const approverId = prescription.approved_by;
        const approver = await readApproverMember(dbs.control.db, ctx, approverId);
        const resolved = await dbs.clinicDb.withClinic(ctx, (tx) =>
          resolveApprover(tx, ctx.clinicId, approverId, approver),
        );
        if (resolved.ok) prescription.approver = resolved.approver;
      }
      return c.json({ ok: true, workspace: payload });
    } catch (err) {
      return handleError(c, err);
    }
  };

  r.get('/api/consult/active', (c) => loadWorkspace(c, null));
  r.get('/api/consult/:encounterId', (c) => {
    const id = parseUuid(c.req.param('encounterId'));
    if (!id) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid encounter id');
    return loadWorkspace(c, id);
  });

  // ── 4. Update Vitals Inline ───────────────────────────────────────────────────
  r.patch('/api/consult/:encounterId/vitals', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const encounterId = parseUuid(c.req.param('encounterId'));
      if (!encounterId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid encounter id');

      const body = VitalsSchema.parse(await c.req.json());
      const dbs = needDbs(c);

      const updated = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const [enc] = await tx
          .select()
          .from(encounters)
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)))
          .limit(1)
          // Two people saving at once: the second adds to what the first saved.
          .for('update');
        if (!enc) return null;

        const nextVitals = mergeVitals(enc.vitals, body);
        await tx
          .update(encounters)
          .set({ vitals: nextVitals })
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)));

        if (body.weight_kg !== undefined) {
          await tx
            .update(patients)
            .set({ weight_kg: body.weight_kg })
            .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, enc.patient_id)));
        }

        return readVitals(nextVitals);
      });

      if (!updated) return fail(c, 404, 'NOT_FOUND', 'Encounter not found');
      return c.json({ ok: true, vitals: updated.vitals, vitals_unread: updated.unread });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 5. Live Deterministic Safety Check ────────────────────────────────────────
  r.post('/api/consult/:encounterId/safety-check', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const encounterId = parseUuid(c.req.param('encounterId'));
      if (!encounterId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid encounter id');

      const body = SafetyCheckBodySchema.parse(await c.req.json());
      const dbs = needDbs(c);

      const result = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const [enc] = await tx
          .select({ patient_id: encounters.patient_id })
          .from(encounters)
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)))
          .limit(1);
        if (!enc) return null;

        const [pat] = await tx
          .select({
            allergies: patients.allergies,
            age_years: patients.age_years,
            weight_kg: patients.weight_kg,
          })
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, enc.patient_id)))
          .limit(1);
        if (!pat) return null;

        return evaluateRxSafety(
          tx,
          body.rx,
          {
            allergies: parseAllergies(pat.allergies).map((a) => a.substance),
            age_years: pat.age_years,
            weight_kg: pat.weight_kg,
          },
          ctx.userId,
          checksOff(c),
        );
      });

      if (!result) return fail(c, 404, 'NOT_FOUND', 'Encounter not found');
      return c.json({ ok: true, ...result, checks_off: checksOff(c) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 6. Save Working Draft ─────────────────────────────────────────────────────
  r.put('/api/consult/:encounterId/draft', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...PRESCRIBE_ROLES]);
      const encounterId = parseUuid(c.req.param('encounterId'));
      if (!encounterId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid encounter id');

      const body = SaveDraftBodySchema.parse(await c.req.json());
      const dbs = needDbs(c);

      const saved = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const [enc] = await tx
          .select()
          .from(encounters)
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)))
          .limit(1)
          // Saves and an approval at the same moment go one after the other.
          .for('update');
        if (!enc) return null;

        const [pat] = await tx
          .select()
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, enc.patient_id)))
          .limit(1);
        if (!pat) return null;

        const [latest] = await tx
          .select()
          .from(prescriptions)
          .where(
            and(
              eq(prescriptions.clinic_id, ctx.clinicId),
              eq(prescriptions.encounter_id, encounterId),
            ),
          )
          .orderBy(desc(prescriptions.version))
          .limit(1);

        const storedRx = RxDraftSchema.safeParse(latest?.structured_rx);
        const toConfirm = body.doses_to_confirm
          ? placesIn(body.rx, body.doses_to_confirm)
          : latest && storedRx.success
            ? openCopiedDoses(storedRx.data, latest.doses_to_confirm, body.rx)
            : [];

        // Saved again with nothing changed since the approval: that is still the approved version.
        const asApproved =
          latest?.status === 'approved' &&
          toConfirm.length === 0 &&
          (
            await tx.execute<{ same: boolean }>(sql`
              SELECT structured_rx = ${JSON.stringify(body.rx)}::text::jsonb AS same
                FROM prescriptions
               WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${latest.id}::uuid`)
          )[0]?.same === true;

        let rxRow: typeof latest;
        if (asApproved) {
          rxRow = latest;
        } else if (!latest) {
          const [inserted] = await tx
            .insert(prescriptions)
            .values({
              clinic_id: ctx.clinicId,
              encounter_id: encounterId,
              version: 1,
              status: 'draft',
              structured_rx: body.rx,
              ai_draft_rx: body.ai_draft ?? null,
              doses_to_confirm: toConfirm,
            })
            .returning();
          rxRow = inserted;
        } else if (latest.status === 'draft') {
          const [updated] = await tx
            .update(prescriptions)
            .set({
              structured_rx: body.rx,
              doses_to_confirm: toConfirm,
              ...(body.ai_draft !== undefined && latest.ai_draft_rx === null
                ? { ai_draft_rx: body.ai_draft }
                : {}),
            })
            .where(and(eq(prescriptions.clinic_id, ctx.clinicId), eq(prescriptions.id, latest.id)))
            .returning();
          rxRow = updated;
        } else {
          const [inserted] = await tx
            .insert(prescriptions)
            .values({
              clinic_id: ctx.clinicId,
              encounter_id: encounterId,
              version: latest.version + 1,
              status: 'draft',
              structured_rx: body.rx,
              ai_draft_rx: body.ai_draft ?? latest.ai_draft_rx,
              doses_to_confirm: toConfirm,
            })
            .returning();
          rxRow = inserted;
        }

        if (enc.status === 'waiting') {
          await tx
            .update(encounters)
            .set({
              status: 'in_consult',
              queue_position: null,
              doctor_id: enc.doctor_id ?? ctx.userId,
            })
            .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)));
        }

        const safety = await evaluateRxSafety(
          tx,
          body.rx,
          {
            allergies: parseAllergies(pat.allergies).map((a) => a.substance),
            age_years: pat.age_years,
            weight_kg: pat.weight_kg,
          },
          ctx.userId,
          checksOff(c),
        );

        return { prescription: rxRow, safety };
      });

      if (!saved || !saved.prescription) return fail(c, 404, 'NOT_FOUND', 'Encounter not found');
      return c.json({
        ok: true,
        prescription: {
          id: saved.prescription.id,
          version: saved.prescription.version,
          status: saved.prescription.status,
          structured_rx: body.rx,
          doses_to_confirm: placesIn(body.rx, saved.prescription.doses_to_confirm),
          approved_at: saved.prescription.approved_at ?? null,
          approved_by: saved.prescription.approved_by,
        },
        safety_alerts: saved.safety.alerts,
        missing: saved.safety.missing,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 7. Approve Prescription (Immutable Version + Audit + Outbox) ──────────────
  r.post('/api/consult/:encounterId/approve', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...PRESCRIBE_ROLES]);
      const encounterId = parseUuid(c.req.param('encounterId'));
      if (!encounterId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid encounter id');

      const body = ApproveBodySchema.parse(await c.req.json());

      // 1. Deterministic missing-fields gate (AGENTS A1.3, D-007).
      // Where that check is off, what is missing stays null and is printed as not written (D-067).
      const off = checksOff(c);
      const approvableParsed = (
        off.includes('missing_dose') ? RxDraftSchema : ApprovableRxSchema
      ).safeParse(body.rx);
      if (!approvableParsed.success) {
        return fail(
          c,
          400,
          'INCOMPLETE_RX',
          'Fill every missing dose, frequency, and duration before approval',
          { missing: missingForApproval(body.rx) },
        );
      }
      const signedRx: RxDraft = approvableParsed.data;
      const dbs = needDbs(c);
      const member = await readApproverMember(dbs.control.db, ctx, ctx.userId);
      if (!member.clinicName?.trim()) {
        return fail(
          c,
          409,
          'CLINIC_NAME_MISSING',
          'This clinic has no name saved. A clinic owner can add it in Settings, under Clinic.',
        );
      }

      const outcome = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const [enc] = await tx
          .select()
          .from(encounters)
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)))
          .limit(1)
          .for('update');
        if (!enc) return { kind: 'not_found' as const };

        const [pat] = await tx
          .select()
          .from(patients)
          .where(and(eq(patients.clinic_id, ctx.clinicId), eq(patients.id, enc.patient_id)))
          .limit(1);
        if (!pat) return { kind: 'not_found' as const };

        const [latest] = await tx
          .select()
          .from(prescriptions)
          .where(
            and(
              eq(prescriptions.clinic_id, ctx.clinicId),
              eq(prescriptions.encounter_id, encounterId),
            ),
          )
          .orderBy(desc(prescriptions.version))
          .limit(1);

        const storedAiParsed = latest?.ai_draft_rx
          ? ScribeDraftSchema.safeParse(latest.ai_draft_rx)
          : null;
        const storedRxOnlyParsed =
          latest?.ai_draft_rx && !storedAiParsed?.success
            ? RxDraftSchema.safeParse(latest.ai_draft_rx)
            : null;
        const effectiveAi: ScribeDraft | null = storedAiParsed?.success
          ? storedAiParsed.data
          : (body.ai_draft ?? null);
        const baselineAiRx: RxDraft | null =
          effectiveAi?.rx ?? (storedRxOnlyParsed?.success ? storedRxOnlyParsed.data : null);

        // 2. RED ungrounded rows must be explicitly kept or removed.
        const unconfirmed = findUnconfirmedUngrounded(
          effectiveAi,
          signedRx,
          body.confirmed_ungrounded_indexes,
        );
        if (unconfirmed.length > 0) {
          return { kind: 'ungrounded' as const, unconfirmed_indexes: unconfirmed };
        }

        // Doses copied from an earlier visit must be confirmed on the saved draft (T-144).
        if (latest && latest.doses_to_confirm.length > 0) {
          const savedRx = RxDraftSchema.safeParse(latest.structured_rx);
          const open = savedRx.success
            ? openCopiedDoses(savedRx.data, latest.doses_to_confirm, body.rx)
            : body.rx.medications.map((_, i) => i);
          if (open.length > 0) return { kind: 'copied_dose' as const, unconfirmed_indexes: open };
        }

        // 3. Deterministic clinical safety checks (D-006, D-015).
        const safety = await evaluateRxSafety(
          tx,
          signedRx,
          {
            allergies: parseAllergies(pat.allergies).map((a) => a.substance),
            age_years: pat.age_years,
            weight_kg: pat.weight_kg,
          },
          ctx.userId,
          checksOff(c),
        );
        const toAnswer = safety.alerts.filter(needsOverrideReason);
        const missingOverrides = toAnswer
          .map((a) => safetyAlertKey(a))
          .filter((k) => !body.overrides[k] || body.overrides[k].trim().length < 3);

        if (missingOverrides.length > 0) {
          return {
            kind: 'safety_blocked' as const,
            alerts: safety.alerts,
            missing_override_keys: missingOverrides,
          };
        }

        // 4. The approving doctor's details are saved with the prescription (T-088).
        const resolved = await resolveApprover(tx, ctx.clinicId, ctx.userId, member);
        if (!resolved.ok) return { kind: 'no_approver' as const, refusal: resolved };

        const editDiff = computeRxEditDiff(baselineAiRx, signedRx);
        const safetyOverrides = toAnswer.map<RxSafetyOverride>((a) => ({
          code: a.code,
          indexes: a.indexes,
          subject: a.allergen ?? a.salt ?? null,
          reason: body.overrides[safetyAlertKey(a)] ?? '',
        }));
        const approvedAt = new Date().toISOString();

        let approvedRow: typeof latest;
        if (latest && latest.status === 'draft') {
          const [updated] = await tx
            .update(prescriptions)
            .set({
              status: 'approved',
              structured_rx: signedRx,
              ...(effectiveAi && latest.ai_draft_rx === null ? { ai_draft_rx: effectiveAi } : {}),
              edit_diff: editDiff,
              approved_at: approvedAt,
              approved_by: ctx.userId,
              approver: resolved.approver,
              safety_overrides: safetyOverrides,
              checks_off: [...off],
              doses_to_confirm: [],
            })
            .where(and(eq(prescriptions.clinic_id, ctx.clinicId), eq(prescriptions.id, latest.id)))
            .returning();
          approvedRow = updated;
        } else {
          const nextVersion = (latest?.version ?? 0) + 1;
          const [inserted] = await tx
            .insert(prescriptions)
            .values({
              clinic_id: ctx.clinicId,
              encounter_id: encounterId,
              version: nextVersion,
              status: 'approved',
              structured_rx: signedRx,
              ai_draft_rx: effectiveAi ?? null,
              edit_diff: editDiff,
              approved_at: approvedAt,
              approved_by: ctx.userId,
              approver: resolved.approver,
              safety_overrides: safetyOverrides,
              checks_off: [...off],
            })
            .returning();
          approvedRow = inserted;
        }

        if (!approvedRow) return { kind: 'not_found' as const };

        await tx
          .update(encounters)
          .set({
            status: 'completed',
            queue_position: null,
            doctor_id: enc.doctor_id ?? ctx.userId,
          })
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)));

        // Bump personal formulary use counts for matched brands.
        for (const drugId of safety.matchedDrugIds) {
          if (drugId) {
            await recordFormularyUse(tx, { doctorId: ctx.userId, drugId, by: 1 });
          }
        }

        // Strict non-PHI event_outbox payload (AGENTS A1.1, A1.3).
        const outboxPayload = RxApprovedPayloadSchema.parse({
          prescription_id: approvedRow.id,
          encounter_id: encounterId,
          patient_id: pat.id,
          prescription_version: approvedRow.version,
          approved_by: ctx.userId,
        });
        await tx
          .insert(eventOutbox)
          .values({
            clinic_id: ctx.clinicId,
            type: 'rx.approved',
            idempotency_key: `rx.approved:${approvedRow.id}:v${approvedRow.version}`,
            payload: outboxPayload,
            version: 1,
          })
          .onConflictDoNothing();

        // Append-only audit log (IDs & counts only, zero PII).
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'rx.approved',
          entity_type: 'prescription',
          entity_id: approvedRow.id,
          metadata: {
            encounter_id: encounterId,
            version: approvedRow.version,
            med_count: signedRx.medications.length,
            override_count: safetyOverrides.length,
            had_ai_draft: baselineAiRx !== null,
            checks_off: off,
          },
        });

        return {
          kind: 'approved' as const,
          prescription: approvedRow,
          patientId: pat.id,
          alerts: safety.alerts,
          editDiff,
        };
      });

      if (outcome.kind === 'not_found') return fail(c, 404, 'NOT_FOUND', 'Encounter not found');
      if (outcome.kind === 'no_approver') {
        return fail(c, 409, outcome.refusal.code, outcome.refusal.error);
      }
      if (outcome.kind === 'ungrounded') {
        return fail(
          c,
          409,
          'UNGROUNDED_UNCONFIRMED',
          'Confirm or remove every ungrounded medication before approval',
          { unconfirmed_indexes: outcome.unconfirmed_indexes },
        );
      }
      if (outcome.kind === 'copied_dose') {
        return fail(
          c,
          409,
          'COPIED_DOSE_UNCONFIRMED',
          'Confirm each dose copied from the last visit, or change it, before approval',
          { unconfirmed_indexes: outcome.unconfirmed_indexes },
        );
      }
      if (outcome.kind === 'safety_blocked') {
        return fail(
          c,
          409,
          'SAFETY_OVERRIDE_REQUIRED',
          'Type a reason for every allergy, daily dose and duplicate medicine warning before approval',
          {
            safety_alerts: outcome.alerts,
            missing_override_keys: outcome.missing_override_keys,
          },
        );
      }

      if (options.publishClinicEvent) {
        await options
          .publishClinicEvent(c, ctx.clinicId, {
            type: 'rx.approved',
            payload: {
              prescription_id: outcome.prescription.id,
              encounter_id: encounterId,
              patient_id: outcome.patientId,
              prescription_version: outcome.prescription.version,
            },
          })
          .catch(() => undefined);
      }

      return c.json({
        ok: true,
        prescription: {
          id: outcome.prescription.id,
          version: outcome.prescription.version,
          status: outcome.prescription.status,
          structured_rx: signedRx,
          edit_diff: outcome.editDiff,
          approved_at: outcome.prescription.approved_at ?? null,
          approved_by: outcome.prescription.approved_by,
          approver: outcome.prescription.approver,
        },
        safety_alerts: outcome.alerts,
        handoff: {
          encounter_id: encounterId,
          prescription_id: outcome.prescription.id,
          version: outcome.prescription.version,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── Refer / reassign an encounter to another doctor in the same clinic ────────
  r.patch('/api/consult/:encounterId/doctor', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CONSULT_ROLES]);
      const encounterId = parseUuid(c.req.param('encounterId'));
      if (!encounterId) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid encounter id');
      const raw: unknown = await c.req.json().catch(() => null);
      const { doctor_id: targetDoctorId } = ReassignDoctorSchema.parse(raw);
      const dbs = needDbs(c);

      const outcome = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const doctorIds = await clinicDoctorIds(tx);
        if (!doctorIds.has(targetDoctorId)) {
          return { kind: 'unknown_doctor' as const };
        }
        const [enc] = await tx
          .select({
            id: encounters.id,
            status: encounters.status,
            doctor_id: encounters.doctor_id,
          })
          .from(encounters)
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)))
          .for('update');
        if (!enc) return { kind: 'not_found' as const };
        if (enc.status === 'completed' || enc.status === 'cancelled') {
          return { kind: 'invalid_state' as const };
        }

        await tx
          .update(encounters)
          .set({
            doctor_id: targetDoctorId,
            // The patient waits for the new doctor. Left in consultation, the visit would be closed
            // unseen when that doctor calls the next patient.
            ...(enc.status === 'in_consult' && enc.doctor_id !== targetDoctorId
              ? { status: 'waiting' as const, queue_position: null }
              : {}),
          })
          .where(and(eq(encounters.clinic_id, ctx.clinicId), eq(encounters.id, encounterId)));

        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'encounter.doctor_reassigned',
          entity_type: 'encounter',
          entity_id: encounterId,
          metadata: {
            from_doctor_id: enc.doctor_id,
            to_doctor_id: targetDoctorId,
          },
        });
        return { kind: 'ok' as const, doctorIds };
      });

      if (outcome.kind === 'unknown_doctor') {
        return fail(c, 400, 'unknown_doctor', 'Choose one of the clinic’s doctors');
      }
      if (outcome.kind === 'not_found') {
        return fail(c, 404, 'NOT_FOUND', 'Encounter not found');
      }
      if (outcome.kind === 'invalid_state') {
        return fail(c, 409, 'invalid_state', 'Completed or cancelled visits cannot be reassigned');
      }

      const docs = await readClinicDoctorProfiles(dbs.control.db, ctx, outcome.doctorIds);
      const target = docs.find((d) => d.id === targetDoctorId);

      if (options.publishClinicEvent) {
        await options
          .publishClinicEvent(c, ctx.clinicId, {
            type: 'queue.updated',
            payload: { encounter_id: encounterId, doctor_id: targetDoctorId },
          })
          .catch(() => undefined);
      }

      return c.json({
        ok: true,
        encounter_id: encounterId,
        doctor_id: targetDoctorId,
        doctor_name: target?.name ?? null,
        doctor_cabin: target?.cabin ?? null,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
