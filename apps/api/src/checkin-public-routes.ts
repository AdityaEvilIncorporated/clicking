// Public C4 QR self-check-in API routes (T-043, T-081).
// Unauthenticated mobile endpoints under `/api/public/checkin/:slug/*`. A submission is stored as an
// unverified request (patient 0016 + dock qr-checkin 0002) for reception to match or create.
// These routes never look up, link or change a patient, so no reply depends on whether a phone
// number is known. Do not add a lookup here.
import { ClinicDbError } from '@clinic-os/db/router';
import { settings as checkinSettings } from '@clinic-os/dock-qr-checkin/manifest';
import { resolveSettings } from '@clinic-os/dock-sdk';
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

export interface PublicSubmitResultRow {
  token_number: number;
  waiting_ahead: number;
}

export interface PublicSubmitInput {
  clinicId: string;
  phone: string;
  fullName: string;
  ageYears: number | null;
  sex: 'male' | 'female' | 'other' | null;
  symptomChip: string | null;
  /** What the visitor ticked. A request only: reception turns it into a consent row. */
  consentWhatsapp: boolean;
  consentAmbient: boolean;
  language: 'en' | 'hi';
  /** The notice the phone showed. Under any other than the one in use, a tick doesn't count. */
  noticeVersion: string | null;
}

export interface PublicCheckinRouteOptions {
  /** Publishes a non-PHI realtime event (e.g. `queue.updated`) to the clinic's SSE listeners. */
  publishClinicEvent?: (c: C, clinicId: string, event: RealtimeEventInput) => Promise<void>;
  /** Rate limit overrides for `/submit` (defaults to Upstash when configured, else memory). */
  rateLimit?: {
    enabled?: boolean;
    storage?: RateLimitStorage;
    /** Per client address, per clinic link. */
    submitMax?: number;
    submitWindowSeconds?: number;
    /** All addresses together, per clinic. */
    clinicMax?: number;
    clinicWindowSeconds?: number;
  };
  /** Optional test overrides so unit tests can run without Postgres. */
  lookupClinicBySlug?: (slug: string) => Promise<PublicClinicSlugRow | null>;
  submitCheckin?: (input: PublicSubmitInput) => Promise<PublicSubmitResultRow>;
}

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Check-in numbers are `Q-n`, a separate series from the clinic's own queue tokens (`A-n`). */
const CHECKIN_TOKEN_PREFIX = 'Q';

const SubmitBodySchema = z.strictObject({
  phone: z.string().trim().min(7).max(24),
  fullName: z.string().trim().min(1).max(120),
  ageYears: z.number().int().min(0).max(130).nullable().optional(),
  sex: z.enum(['male', 'female', 'other']).nullable().optional(),
  symptomChip: z.string().trim().max(80).nullable().optional(),
  consentWhatsapp: z.boolean().optional().default(false),
  consentAmbient: z.boolean().optional().default(false),
  language: z.enum(['en', 'hi']).optional().default('en'),
  noticeVersion: z.string().trim().max(40).nullable().optional(),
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

const DEFAULT_SUBMIT_MAX = 15;
const DEFAULT_SUBMIT_WINDOW_SEC = 60;
const DEFAULT_CLINIC_MAX = 60;
const DEFAULT_CLINIC_WINDOW_SEC = 60;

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

/** The clinic's own symptom list, or the standard one. */
async function symptomChipsOf(c: C, clinicId: string): Promise<string[]> {
  const dbs = c.get('dbs');
  let saved: unknown;
  if (dbs) {
    const db = await dbs.clinicDb.getClinicDb(clinicId);
    const [row] = await db.execute<{ value: unknown }>(
      sql`SELECT app.public_dock_setting(${clinicId}::uuid, 'qr-checkin') AS value`,
    );
    saved = row?.value;
  }
  return resolveSettings('qr-checkin', checkinSettings, [
    { dock_id: 'qr-checkin', key: 'symptom_chips', value: saved },
  ]).symptom_chips;
}

async function storeUnverifiedCheckin(
  c: C,
  input: PublicSubmitInput,
): Promise<PublicSubmitResultRow> {
  const db = await needDbs(c).clinicDb.getClinicDb(input.clinicId);
  const [row] = await db.execute<Record<string, unknown>>(
    sql`SELECT token_number, waiting_ahead
          FROM app.public_qr_submit_checkin(
            ${input.clinicId}::uuid,
            ${input.phone},
            ${input.fullName},
            ${input.ageYears}::integer,
            ${input.sex},
            ${input.symptomChip},
            ${input.consentWhatsapp}::boolean,
            ${input.consentAmbient}::boolean,
            ${input.language},
            ${input.noticeVersion}
          )`,
  );
  if (!row) throw new Error('QR check-in submission did not return a token');
  return {
    token_number: Number(row.token_number),
    waiting_ahead: Number(row.waiting_ahead ?? 0),
  };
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
    scope: 'address' | 'clinic',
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
    const [max, window] =
      scope === 'clinic'
        ? [
            opts.rateLimit?.clinicMax ?? DEFAULT_CLINIC_MAX,
            opts.rateLimit?.clinicWindowSeconds ?? DEFAULT_CLINIC_WINDOW_SEC,
          ]
        : [
            opts.rateLimit?.submitMax ?? DEFAULT_SUBMIT_MAX,
            opts.rateLimit?.submitWindowSeconds ?? DEFAULT_SUBMIT_WINDOW_SEC,
          ];
    // Keys hold the clinic link and client address only (never phone numbers or patient names).
    const key =
      scope === 'clinic'
        ? `qr-submit-clinic:${slug}`
        : `qr-submit:${slug}:${extractClientIpKey(c)}`;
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
          tokenPrefix: CHECKIN_TOKEN_PREFIX,
          symptomChips: await symptomChipsOf(c, clinic.id),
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
      const limited = await enforceRateLimit(c, 'address', slug);
      if (limited) return limited;

      const raw: unknown = await c.req.json().catch(() => ({}));
      const parsed = SubmitBodySchema.parse(raw);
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

      // Counted last, so malformed or already limited requests don't use up the clinic's allowance.
      const clinicLimited = await enforceRateLimit(c, 'clinic', clinic.slug);
      if (clinicLimited) return clinicLimited;

      const input: PublicSubmitInput = {
        clinicId: clinic.id,
        phone,
        fullName: parsed.fullName,
        ageYears: parsed.ageYears ?? null,
        sex: parsed.sex ?? null,
        symptomChip: parsed.symptomChip ?? null,
        consentWhatsapp: parsed.consentWhatsapp,
        consentAmbient: parsed.consentAmbient,
        language: parsed.language,
        noticeVersion: parsed.noticeVersion || null,
      };
      const outcome = await (opts.submitCheckin?.(input) ?? storeUnverifiedCheckin(c, input));

      if (opts.publishClinicEvent) {
        try {
          await opts.publishClinicEvent(c, clinic.id, {
            type: 'queue.updated',
            payload: { source: 'qr_checkin' },
          });
        } catch {
          // Realtime fan-out failure must never abort a committed self check-in.
        }
      }

      const estimatedWaitMinutes = Math.max(5, outcome.waiting_ahead * 8);
      return c.json(
        {
          ok: true,
          tokenNumber: outcome.token_number,
          token: `${CHECKIN_TOKEN_PREFIX}-${outcome.token_number}`,
          waitingAhead: outcome.waiting_ahead,
          estimatedWaitMinutes,
        },
        201,
        { 'cache-control': 'no-store' },
      );
    } catch (err) {
      return handleError(c, err);
    }
  });
}
