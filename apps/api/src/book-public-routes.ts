// Public C5 online appointment booking API routes (T-046).
// Unauthenticated mobile endpoints under `/api/public/book/:slug/*` backed by
// control `app.lookup_public_clinic_by_slug` (0012) + patient `app.public_appointments_*` (0015).
// Exposes ZERO patient PII publicly, enforces IP+slug rate limiting, and prevents double-booking.
import type { Db } from '@clinic-os/db/client';
import { ClinicDbError } from '@clinic-os/db/router';
import {
  createMemoryRateLimitStorage,
  createRateLimitStorage,
  type RateLimitStorage,
} from '@clinic-os/station/realtime';
import { sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { SettingsRouteVariables } from './settings-routes';

type C = Context<{ Variables: SettingsRouteVariables }>;

export interface PublicBookClinicRow {
  id: string;
  name: string;
  slug: string;
  city: string | null;
  state: string | null;
}

export interface PublicBookSlotRow {
  doctor_id: string | null;
  doctor_name: string;
  specialty: string | null;
  slot_date: string;
  slot_time: string;
  duration_mins: number;
}

export interface PublicBookSubmitResultRow {
  booking_id: string;
  doctor_id: string | null;
  doctor_name: string;
  slot_date: string;
  slot_time: string;
  duration_mins: number;
  status: string;
}

export interface PublicBookRouteOptions {
  rateLimit?: {
    enabled?: boolean;
    storage?: RateLimitStorage;
    submitMax?: number;
    submitWindowSeconds?: number;
  };
  /** Optional test overrides so unit tests can run without Postgres. */
  lookupClinicBySlug?: (slug: string) => Promise<PublicBookClinicRow | null>;
  listOpenSlots?: (clinicId: string, days: number) => Promise<PublicBookSlotRow[]>;
  createBooking?: (input: {
    clinicId: string;
    doctorId: string | null;
    slotDate: string;
    slotTime: string;
    patientName: string;
    patientPhone: string;
    reason: string | null;
  }) => Promise<PublicBookSubmitResultRow>;
}

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const DEFAULT_SUBMIT_MAX = 15;
const DEFAULT_SUBMIT_WINDOW_SEC = 60;
const HORIZON_DAYS = 7;

const SubmitBookingSchema = z.strictObject({
  doctorId: z.uuid().nullable().optional(),
  slotDate: z.string().regex(DATE_RE),
  slotTime: z.string().regex(TIME_RE),
  patientPhone: z.string().trim().min(7).max(24),
  patientName: z.string().trim().min(1).max(120).optional().default('Patient'),
  reason: z.string().trim().max(200).nullable().optional(),
});

class DbNotConfiguredError extends Error {}

function fail(
  c: C,
  status: 400 | 403 | 404 | 409 | 429 | 503,
  code: string,
  error: string,
  headers?: Record<string, string>,
) {
  return c.json({ ok: false, code, error }, status, headers);
}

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
export function normalizePublicBookPhone(raw: string): string | null {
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

function normalizeTime(raw: string): string {
  const m = /^(\d{2}):(\d{2})/.exec(raw.trim());
  return m ? `${m[1]}:${m[2]}` : raw.trim();
}

function formatTimeLabel(hhmm: string): string {
  const m = /^(\d{2}):(\d{2})/.exec(hhmm);
  if (!m) return hhmm;
  const h24 = Number.parseInt(m[1] ?? '0', 10);
  const mins = m[2] ?? '00';
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${mins} ${period}`;
}

function needDbs(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Database is not configured');
  return dbs;
}

async function resolveClinicBySlug(
  c: C,
  slug: string,
  opts: PublicBookRouteOptions,
): Promise<PublicBookClinicRow | null> {
  if (!SLUG_RE.test(slug)) return null;
  if (opts.lookupClinicBySlug) {
    return opts.lookupClinicBySlug(slug);
  }
  const dbs = needDbs(c);
  const rows = await dbs.control.db.execute<Record<string, unknown>>(
    sql`SELECT id, name, slug, city, state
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
  };
}

async function queryOpenSlots(
  db: Db,
  clinicId: string,
  days: number,
): Promise<PublicBookSlotRow[]> {
  const rows = await db.execute<Record<string, unknown>>(
    sql`SELECT doctor_id,
               doctor_name,
               specialty,
               slot_date::text AS slot_date,
               slot_time::text AS slot_time,
               duration_mins
          FROM app.public_appointments_list_slots(${clinicId}::uuid, ${days}::integer)`,
  );
  return rows.map((r) => ({
    doctor_id: typeof r.doctor_id === 'string' ? r.doctor_id : null,
    doctor_name: String(r.doctor_name ?? 'Clinic Doctor'),
    specialty: typeof r.specialty === 'string' ? r.specialty : null,
    slot_date: String(r.slot_date).slice(0, 10),
    slot_time: normalizeTime(String(r.slot_time)),
    duration_mins: Number(r.duration_mins ?? 15),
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
    return fail(c, 403, 'FORBIDDEN', 'Online booking is not available for this clinic');
  }
  const code = sqlCodeOf(err);
  if (code === '42501') {
    return fail(c, 403, 'DOCK_DISABLED', 'Online booking is not enabled for this clinic');
  }
  if (code === '23505') {
    return fail(
      c,
      409,
      'SLOT_TAKEN',
      'That slot was just booked. Please pick another available time.',
    );
  }
  if (code === '22023') {
    return fail(c, 400, 'VALIDATION_ERROR', 'Requested slot or booking details are not available');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

export function registerPublicBookRoutes<E extends { Variables: SettingsRouteVariables }>(
  app: Hono<E>,
  opts: PublicBookRouteOptions = {},
): void {
  const r = app as unknown as Hono<{ Variables: SettingsRouteVariables }>;
  const fallbackStore = opts.rateLimit?.storage ?? createMemoryRateLimitStorage();

  async function enforceSubmitRateLimit(c: C, slug: string): Promise<Response | null> {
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
    const max = opts.rateLimit?.submitMax ?? DEFAULT_SUBMIT_MAX;
    const window = opts.rateLimit?.submitWindowSeconds ?? DEFAULT_SUBMIT_WINDOW_SEC;
    // Key strictly on slug + client IP (never phone numbers or patient names).
    const key = `book-submit:${slug}:${extractClientIpKey(c)}`;
    const result = await store.consume(key, { window, max });
    if (!result.allowed) {
      const retryAfter = String(result.retryAfter ?? window);
      return fail(
        c,
        429,
        'RATE_LIMITED',
        'Too many booking attempts. Please wait a moment before trying again.',
        { 'retry-after': retryAfter },
      );
    }
    return null;
  }

  r.get('/api/public/book/:slug/info', async (c) => {
    try {
      const slug = c.req.param('slug').trim().toLowerCase();
      const clinic = await resolveClinicBySlug(c, slug, opts);
      if (!clinic) {
        return fail(c, 404, 'CLINIC_NOT_FOUND', 'Clinic booking link not found');
      }

      const rawSlots = opts.listOpenSlots
        ? await opts.listOpenSlots(clinic.id, HORIZON_DAYS)
        : await queryOpenSlots(
            await needDbs(c).clinicDb.getClinicDb(clinic.id),
            clinic.id,
            HORIZON_DAYS,
          );

      const doctorMap = new Map<
        string,
        { id: string | null; name: string; specialty: string | null }
      >();
      const daySet = new Set<string>();
      const slots = rawSlots.map((s) => {
        const docKey = s.doctor_id ?? s.doctor_name;
        if (!doctorMap.has(docKey)) {
          doctorMap.set(docKey, {
            id: s.doctor_id,
            name: s.doctor_name,
            specialty: s.specialty,
          });
        }
        daySet.add(s.slot_date);
        return {
          doctorId: s.doctor_id,
          doctorName: s.doctor_name,
          specialty: s.specialty,
          slotDate: s.slot_date,
          slotTime: s.slot_time,
          slotTimeLabel: formatTimeLabel(s.slot_time),
          durationMins: s.duration_mins,
        };
      });

      return c.json(
        {
          ok: true,
          clinic: {
            name: clinic.name,
            slug: clinic.slug,
            city: clinic.city,
            state: clinic.state,
          },
          doctors: [...doctorMap.values()],
          days: [...daySet].sort(),
          slots,
        },
        200,
        { 'cache-control': 'no-store' },
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/public/book/:slug/submit', async (c) => {
    try {
      const slug = c.req.param('slug').trim().toLowerCase();
      const limited = await enforceSubmitRateLimit(c, slug);
      if (limited) return limited;

      const raw: unknown = await c.req.json().catch(() => ({}));
      const parsed = SubmitBookingSchema.parse(raw);
      const phone = normalizePublicBookPhone(parsed.patientPhone);
      if (!phone) {
        return fail(c, 400, 'INVALID_PHONE', 'Enter a valid 10-digit WhatsApp mobile number');
      }

      const clinic = await resolveClinicBySlug(c, slug, opts);
      if (!clinic) {
        return fail(c, 404, 'CLINIC_NOT_FOUND', 'Clinic booking link not found');
      }

      const slotTime = normalizeTime(parsed.slotTime);
      let outcome: PublicBookSubmitResultRow;

      if (opts.createBooking) {
        outcome = await opts.createBooking({
          clinicId: clinic.id,
          doctorId: parsed.doctorId ?? null,
          slotDate: parsed.slotDate,
          slotTime,
          patientName: parsed.patientName,
          patientPhone: phone,
          reason: parsed.reason ?? null,
        });
      } else {
        const patientDb = await needDbs(c).clinicDb.getClinicDb(clinic.id);
        const rows = await patientDb.execute<Record<string, unknown>>(
          sql`SELECT booking_id,
                     doctor_id,
                     doctor_name,
                     slot_date::text AS slot_date,
                     slot_time::text AS slot_time,
                     duration_mins,
                     status
                FROM app.public_appointments_create_booking(
                  ${clinic.id}::uuid,
                  ${parsed.doctorId ?? null}::uuid,
                  ${parsed.slotDate}::date,
                  ${slotTime}::time,
                  ${parsed.patientName},
                  ${phone},
                  ${parsed.reason ?? null}
                )`,
        );
        const r0 = rows[0];
        if (!r0) {
          throw new Error('Booking did not return a confirmation row');
        }
        outcome = {
          booking_id: String(r0.booking_id),
          doctor_id: typeof r0.doctor_id === 'string' ? r0.doctor_id : null,
          doctor_name: String(r0.doctor_name ?? 'Clinic Doctor'),
          slot_date: String(r0.slot_date).slice(0, 10),
          slot_time: normalizeTime(String(r0.slot_time)),
          duration_mins: Number(r0.duration_mins ?? 15),
          status: String(r0.status ?? 'booked'),
        };
      }

      return c.json(
        {
          ok: true,
          bookingId: outcome.booking_id,
          clinicName: clinic.name,
          doctorName: outcome.doctor_name,
          slotDate: outcome.slot_date,
          slotTime: outcome.slot_time,
          slotTimeLabel: formatTimeLabel(outcome.slot_time),
          durationMins: outcome.duration_mins,
          status: outcome.status,
        },
        201,
        { 'cache-control': 'no-store' },
      );
    } catch (err) {
      return handleError(c, err);
    }
  });
}
