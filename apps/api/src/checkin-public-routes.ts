// Public C4 QR self-check-in API routes (T-043).
// Unauthenticated mobile endpoints under `/api/public/checkin/:slug/*` backed by narrow
// `clinic_security` SECURITY DEFINER helpers (control 0012 + patient 0013) + `dk_qr_checkin_record_submission`.
// Exposes zero allergies, clinical notes, or Rx history; writes zero-PII audit & outbox rows.
import type { Db } from '@clinic-os/db/client';
import { ClinicDbError } from '@clinic-os/db/router';
import {
  createMemoryRateLimitStorage,
  createRateLimitStorage,
  type RateLimitStorage,
  type RealtimeEventInput,
} from '@clinic-os/station/realtime';
import { sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { SettingsRouteVariables } from './settings-routes';

type C = Context<{ Variables: SettingsRouteVariables }>;

export interface PublicClinicSlugRow {
  id: string;
  name: string;
  slug: string;
  city: string | null;
  state: string | null;
  qr_checkin_enabled: boolean;
}

export interface PublicFamilyChipRow {
  id: string;
  display_name: string;
  age_years: number | null;
  sex: 'male' | 'female' | 'other' | null;
}

export interface PublicSubmitResultRow {
  encounter_id: string;
  patient_id: string;
  token_number: number;
  waiting_ahead: number;
  display_name: string;
}

export interface PublicCheckinRouteOptions {
  /** Publishes a non-PHI realtime event (e.g. `queue.updated`) to the clinic's SSE listeners. */
  publishClinicEvent?: (c: C, clinicId: string, event: RealtimeEventInput) => Promise<void>;
  /** Rate limit overrides for `/lookup` and `/submit` (defaults to Upstash when configured, else memory). */
  rateLimit?: {
    enabled?: boolean;
    storage?: RateLimitStorage;
    lookupMax?: number;
    lookupWindowSeconds?: number;
    submitMax?: number;
    submitWindowSeconds?: number;
  };
  /** Optional test overrides so unit tests can run without Postgres. */
  lookupClinicBySlug?: (slug: string) => Promise<PublicClinicSlugRow | null>;
  lookupFamily?: (clinicId: string, phone: string) => Promise<PublicFamilyChipRow[]>;
  submitCheckin?: (input: {
    clinicId: string;
    phone: string;
    patientId: string | null;
    fullName: string | null;
    ageYears: number | null;
    sex: 'male' | 'female' | 'other' | null;
    symptomChip: string | null;
    consentWhatsapp: boolean;
    consentAmbient: boolean;
    language: 'en' | 'hi';
  }) => Promise<PublicSubmitResultRow>;
}

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DEFAULT_SYMPTOM_CHIPS = ['Fever', 'Cough / Cold', 'Follow-up'] as const;
const DEFAULT_TOKEN_PREFIX = 'A';

const LookupBodySchema = z.strictObject({
  phone: z.string().trim().min(7).max(24),
});

const SubmitBodySchema = z.strictObject({
  phone: z.string().trim().min(7).max(24),
  patientId: z.uuid().nullable().optional(),
  fullName: z.string().trim().min(1).max(120).nullable().optional(),
  ageYears: z.number().int().min(0).max(130).nullable().optional(),
  sex: z.enum(['male', 'female', 'other']).nullable().optional(),
  symptomChip: z.string().trim().max(80).nullable().optional(),
  consentWhatsapp: z.boolean().optional().default(false),
  consentAmbient: z.boolean().optional().default(false),
  language: z.enum(['en', 'hi']).optional().default('en'),
});

class DbNotConfiguredError extends Error {}

function fail(
  c: C,
  status: 400 | 403 | 404 | 429 | 503,
  code: string,
  error: string,
  headers?: Record<string, string>,
) {
  return c.json({ ok: false, code, error }, status, headers);
}

const DEFAULT_LOOKUP_MAX = 20;
const DEFAULT_LOOKUP_WINDOW_SEC = 60;
const DEFAULT_SUBMIT_MAX = 15;
const DEFAULT_SUBMIT_WINDOW_SEC = 60;

function extractClientIpKey(c: C): string {
  const cfIp = c.req.header('cf-connecting-ip')?.trim();
  const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  const raw = cfIp || xff || 'local';
  const cleaned = raw.replace(/[^a-zA-Z0-9.:_-]/g, '').slice(0, 64);
  return cleaned || 'local';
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

/** Normalizes a 10-digit Indian mobile number or E.164 phone string into `+<digits>`, else null. */
export function normalizePublicCheckinPhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `+91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return `+${digits}`;
  }
  if (trimmed.startsWith('+') && /^\+[1-9][0-9]{7,14}$/.test(`+${digits}`)) {
    return `+${digits}`;
  }
  return null;
}

function needDbs(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Database is not configured');
  return dbs;
}

async function resolveClinicBySlug(
  c: C,
  slug: string,
  opts: PublicCheckinRouteOptions,
): Promise<PublicClinicSlugRow | null> {
  if (!SLUG_RE.test(slug)) return null;
  if (opts.lookupClinicBySlug) {
    return opts.lookupClinicBySlug(slug);
  }
  const dbs = needDbs(c);
  const rows = await dbs.control.db.execute<Record<string, unknown>>(
    sql`SELECT id, name, slug, city, state, qr_checkin_enabled
          FROM app.lookup_public_clinic_by_slug(${slug})`,
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    city: typeof row.city === 'string' ? row.city : null,
    state: typeof row.state === 'string' ? row.state : null,
    qr_checkin_enabled: row.qr_checkin_enabled === true,
  };
}

async function queryFamilyMembers(
  db: Db,
  clinicId: string,
  phone: string,
): Promise<PublicFamilyChipRow[]> {
  const rows = await db.execute<Record<string, unknown>>(
    sql`SELECT id, display_name, age_years, sex
          FROM app.public_qr_lookup_family(${clinicId}::uuid, ${phone})`,
  );
  return rows.map((r) => ({
    id: String(r.id),
    display_name: String(r.display_name ?? 'Patient'),
    age_years: typeof r.age_years === 'number' ? r.age_years : null,
    sex: r.sex === 'male' || r.sex === 'female' || r.sex === 'other' ? r.sex : null,
  }));
}

function handleError(c: C, err: unknown): Response {
  if (err instanceof DbNotConfiguredError) {
    return fail(c, 503, 'DB_NOT_CONFIGURED', err.message);
  }
  if (err instanceof z.ZodError) {
    const path = err.issues[0]?.path.join('.') ?? '';
    return fail(c, 400, 'VALIDATION_ERROR', path ? `Check field: ${path}` : 'Invalid input');
  }
  if (err instanceof ClinicDbError) {
    return fail(c, 403, 'FORBIDDEN', 'Self check-in is not available for this clinic');
  }
  const code = sqlCodeOf(err);
  if (code === '42501') {
    return fail(c, 403, 'DOCK_DISABLED', 'QR self check-in is not enabled for this clinic');
  }
  if (code === '22023') {
    return fail(c, 400, 'VALIDATION_ERROR', 'Check patient details and try again');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

export function registerPublicCheckinRoutes<E extends { Variables: SettingsRouteVariables }>(
  app: Hono<E>,
  opts: PublicCheckinRouteOptions = {},
): void {
  const r = app as unknown as Hono<{ Variables: SettingsRouteVariables }>;
  const fallbackStore = opts.rateLimit?.storage ?? createMemoryRateLimitStorage();

  async function enforceRateLimit(
    c: C,
    bucket: 'lookup' | 'submit',
    slug: string,
  ): Promise<Response | null> {
    if (opts.rateLimit?.enabled === false) return null;
    const env = (
      c as unknown as {
        env?: { UPSTASH_REDIS_REST_URL?: string; UPSTASH_REDIS_REST_TOKEN?: string };
      }
    ).env;
    const store =
      opts.rateLimit?.storage ??
      (env?.UPSTASH_REDIS_REST_URL && env?.UPSTASH_REDIS_REST_TOKEN
        ? createRateLimitStorage(env)
        : fallbackStore);
    const max =
      bucket === 'lookup'
        ? (opts.rateLimit?.lookupMax ?? DEFAULT_LOOKUP_MAX)
        : (opts.rateLimit?.submitMax ?? DEFAULT_SUBMIT_MAX);
    const window =
      bucket === 'lookup'
        ? (opts.rateLimit?.lookupWindowSeconds ?? DEFAULT_LOOKUP_WINDOW_SEC)
        : (opts.rateLimit?.submitWindowSeconds ?? DEFAULT_SUBMIT_WINDOW_SEC);
    // Key strictly on slug + client IP (never phone numbers or patient names).
    const key = `qr-${bucket}:${slug}:${extractClientIpKey(c)}`;
    const result = await store.consume(key, { window, max });
    if (!result.allowed) {
      const retryAfter = String(result.retryAfter ?? window);
      return fail(
        c,
        429,
        'RATE_LIMITED',
        'Too many check-in attempts. Please wait a moment before trying again.',
        { 'retry-after': retryAfter },
      );
    }
    return null;
  }

  r.get('/api/public/checkin/:slug/info', async (c) => {
    try {
      const slug = c.req.param('slug').trim().toLowerCase();
      const clinic = await resolveClinicBySlug(c, slug, opts);
      if (!clinic) {
        return fail(c, 404, 'CLINIC_NOT_FOUND', 'Clinic check-in link not found');
      }
      if (!clinic.qr_checkin_enabled) {
        return fail(c, 403, 'DOCK_DISABLED', 'QR self check-in is not enabled for this clinic');
      }
      return c.json(
        {
          ok: true,
          clinic: {
            name: clinic.name,
            slug: clinic.slug,
            city: clinic.city,
            state: clinic.state,
          },
          tokenPrefix: DEFAULT_TOKEN_PREFIX,
          symptomChips: [...DEFAULT_SYMPTOM_CHIPS],
        },
        200,
        { 'cache-control': 'no-store' },
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/public/checkin/:slug/lookup', async (c) => {
    try {
      const slug = c.req.param('slug').trim().toLowerCase();
      const limited = await enforceRateLimit(c, 'lookup', slug);
      if (limited) return limited;

      const raw: unknown = await c.req.json().catch(() => ({}));
      const parsed = LookupBodySchema.parse(raw);
      const phone = normalizePublicCheckinPhone(parsed.phone);
      if (!phone) {
        return fail(c, 400, 'INVALID_PHONE', 'Enter a valid 10-digit mobile number');
      }

      const clinic = await resolveClinicBySlug(c, slug, opts);
      if (!clinic) {
        return fail(c, 404, 'CLINIC_NOT_FOUND', 'Clinic check-in link not found');
      }
      if (!clinic.qr_checkin_enabled) {
        return fail(c, 403, 'DOCK_DISABLED', 'QR self check-in is not enabled for this clinic');
      }

      const members = opts.lookupFamily
        ? await opts.lookupFamily(clinic.id, phone)
        : await queryFamilyMembers(
            await needDbs(c).clinicDb.getClinicDb(clinic.id),
            clinic.id,
            phone,
          );

      return c.json(
        {
          ok: true,
          members: members.map((m) => ({
            id: m.id,
            displayName: m.display_name,
            ageYears: m.age_years,
            sex: m.sex,
          })),
        },
        200,
        { 'cache-control': 'no-store' },
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/public/checkin/:slug/submit', async (c) => {
    try {
      const slug = c.req.param('slug').trim().toLowerCase();
      const limited = await enforceRateLimit(c, 'submit', slug);
      if (limited) return limited;

      const raw: unknown = await c.req.json().catch(() => ({}));
      const parsed = SubmitBodySchema.parse(raw);
      const phone = normalizePublicCheckinPhone(parsed.phone);
      if (!phone) {
        return fail(c, 400, 'INVALID_PHONE', 'Enter a valid 10-digit mobile number');
      }
      if (!parsed.patientId && !parsed.fullName) {
        return fail(
          c,
          400,
          'VALIDATION_ERROR',
          'Select an existing family member or enter full name',
        );
      }

      const clinic = await resolveClinicBySlug(c, slug, opts);
      if (!clinic) {
        return fail(c, 404, 'CLINIC_NOT_FOUND', 'Clinic check-in link not found');
      }
      if (!clinic.qr_checkin_enabled) {
        return fail(c, 403, 'DOCK_DISABLED', 'QR self check-in is not enabled for this clinic');
      }

      let outcome: PublicSubmitResultRow;
      if (opts.submitCheckin) {
        outcome = await opts.submitCheckin({
          clinicId: clinic.id,
          phone,
          patientId: parsed.patientId ?? null,
          fullName: parsed.fullName ?? null,
          ageYears: parsed.ageYears ?? null,
          sex: parsed.sex ?? null,
          symptomChip: parsed.symptomChip ?? null,
          consentWhatsapp: parsed.consentWhatsapp,
          consentAmbient: parsed.consentAmbient,
          language: parsed.language,
        });
      } else {
        const patientDb = await needDbs(c).clinicDb.getClinicDb(clinic.id);
        outcome = await patientDb.transaction(async (tx) => {
          const rows = await tx.execute<Record<string, unknown>>(
            sql`SELECT encounter_id, patient_id, token_number, waiting_ahead, display_name
                  FROM app.public_qr_submit_checkin(
                    ${clinic.id}::uuid,
                    ${phone},
                    ${parsed.patientId ?? null}::uuid,
                    ${parsed.fullName ?? null},
                    ${parsed.ageYears ?? null}::integer,
                    ${parsed.sex ?? null},
                    ${parsed.symptomChip ?? null},
                    ${parsed.consentWhatsapp}::boolean,
                    ${parsed.consentAmbient}::boolean,
                    ${parsed.language}
                  )`,
          );
          const r0 = rows[0];
          if (!r0) {
            throw new Error('QR check-in submission did not return an encounter');
          }
          const encounterId = String(r0.encounter_id);
          const patientId = String(r0.patient_id);
          const tokenNumber = Number(r0.token_number);
          await tx.execute(
            sql`SELECT public.dk_qr_checkin_record_submission(
                  ${clinic.id}::uuid,
                  ${encounterId}::uuid,
                  ${patientId}::uuid,
                  ${phone},
                  ${parsed.symptomChip ?? null},
                  ${parsed.consentWhatsapp}::boolean,
                  ${parsed.consentAmbient}::boolean,
                  ${parsed.language},
                  ${tokenNumber}::integer
                )`,
          );
          return {
            encounter_id: encounterId,
            patient_id: patientId,
            token_number: tokenNumber,
            waiting_ahead: Number(r0.waiting_ahead ?? 0),
            display_name: String(r0.display_name ?? 'Patient'),
          };
        });
      }

      if (opts.publishClinicEvent) {
        try {
          await opts.publishClinicEvent(c, clinic.id, {
            type: 'queue.updated',
            payload: {
              encounter_id: outcome.encounter_id,
              patient_id: outcome.patient_id,
              token_number: outcome.token_number,
              source: 'qr_checkin',
            },
          });
        } catch {
          // Realtime fan-out failure must never abort a committed self check-in.
        }
      }

      const estimatedWaitMinutes = Math.max(5, outcome.waiting_ahead * 8);
      return c.json(
        {
          ok: true,
          encounterId: outcome.encounter_id,
          patientId: outcome.patient_id,
          tokenNumber: outcome.token_number,
          token: `${DEFAULT_TOKEN_PREFIX}-${outcome.token_number}`,
          waitingAhead: outcome.waiting_ahead,
          estimatedWaitMinutes,
          displayName: outcome.display_name,
        },
        201,
        { 'cache-control': 'no-store' },
      );
    } catch (err) {
      return handleError(c, err);
    }
  });
}
