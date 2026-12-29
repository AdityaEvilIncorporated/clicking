import { z } from 'zod';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

export const BookingStatusSchema = z.enum([
  'booked',
  'checked_in',
  'completed',
  'cancelled',
  'no_show',
]);
export type BookingStatus = z.infer<typeof BookingStatusSchema>;

export const BookingSourceSchema = z.enum(['clinic', 'public_web']);
export type BookingSource = z.infer<typeof BookingSourceSchema>;

export const ScheduleQuerySchema = z.object({
  date: z.string().regex(DATE_RE).optional(),
  view: z.enum(['day', 'week']).default('day'),
  doctorId: z.uuid().optional(),
});

export const CreateBookingInputSchema = z.strictObject({
  patientId: z.uuid().nullable().optional(),
  patientName: z.string().trim().min(1).max(120),
  patientPhone: z.string().trim().min(7).max(24),
  doctorId: z.uuid().nullable().optional(),
  slotDate: z.string().regex(DATE_RE),
  slotTime: z.string().regex(TIME_RE),
  /** Left out: the clinic's own appointment length. */
  durationMins: z.number().int().min(5).max(120).optional(),
  reason: z.string().trim().max(200).nullable().optional(),
  createPatientIfMissing: z.boolean().optional().default(false),
  patientAgeYears: z.number().int().min(0).max(130).nullable().optional(),
  patientSex: z.enum(['male', 'female', 'other']).nullable().optional(),
});

export const PatchBookingInputSchema = z
  .strictObject({
    status: z.enum(['booked', 'completed', 'cancelled', 'no_show']).optional(),
    slotDate: z.string().regex(DATE_RE).optional(),
    slotTime: z.string().regex(TIME_RE).optional(),
    doctorId: z.uuid().nullable().optional(),
    durationMins: z.number().int().min(5).max(120).optional(),
    reason: z.string().trim().max(200).nullable().optional(),
  })
  .refine(
    (v) =>
      v.status !== undefined ||
      v.slotDate !== undefined ||
      v.slotTime !== undefined ||
      v.doctorId !== undefined ||
      v.durationMins !== undefined ||
      v.reason !== undefined,
    { message: 'At least one field must be updated' },
  );

const HoursTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** One doctor's week. Every window fits an appointment, and two on the same day never overlap. */
export const DoctorHoursInputSchema = z
  .strictObject({
    slotMins: z.number().int().min(5).max(120),
    windows: z
      .array(
        z.strictObject({
          day: z.number().int().min(0).max(6),
          start: HoursTimeSchema,
          end: HoursTimeSchema,
        }),
      )
      .max(28),
  })
  .refine(({ slotMins, windows }) =>
    windows.every(
      (w, i) =>
        minutesOf(w.end) - minutesOf(w.start) >= slotMins &&
        windows.every((o, j) => i === j || o.day !== w.day || o.end <= w.start || o.start >= w.end),
    ),
  );

/** Normalizes a 10-digit Indian mobile number or E.164 phone string into `+<digits>`, else null. */
export function normalizeAppointmentPhone(raw: string): string | null {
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

/** Normalizes Postgres `time` string (`HH:MM:SS` or `HH:MM`) to `HH:MM`. */
export function normalizeSlotTime(raw: string): string {
  const m = /^(\d{2}):(\d{2})/.exec(raw.trim());
  return m ? `${m[1]}:${m[2]}` : raw.trim();
}

/** Formats `HH:MM` (24-hour) as `hh:mm AM/PM` for clinic display. */
export function formatTime12h(hhmm: string): string {
  const m = /^(\d{2}):(\d{2})/.exec(hhmm.trim());
  if (!m) return hhmm;
  const h24 = Number.parseInt(m[1] ?? '0', 10);
  const mins = m[2] ?? '00';
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${mins} ${period}`;
}

/** Returns today's calendar date in IST (`YYYY-MM-DD`). */
export function getTodayIst(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Adds `days` to a `YYYY-MM-DD` date string without local timezone drift. */
export function addDaysIso(dateIso: string, days: number): string {
  const parts = dateIso.split('-').map((p) => Number.parseInt(p, 10));
  const dt = new Date(Date.UTC(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Returns 0 (Sun) .. 6 (Sat) for a `YYYY-MM-DD` date string. */
export function dayOfWeekOfIso(dateIso: string): number {
  const parts = dateIso.split('-').map((p) => Number.parseInt(p, 10));
  return new Date(Date.UTC(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1)).getUTCDay();
}

/** Expands a recurring time window into `HH:MM` slot starts. */
export function expandTimeWindow(
  startTime: string,
  endTime: string,
  durationMins: number,
): string[] {
  const toMinutes = (t: string): number => {
    const m = /^(\d{2}):(\d{2})/.exec(t);
    return Number.parseInt(m?.[1] ?? '0', 10) * 60 + Number.parseInt(m?.[2] ?? '0', 10);
  };
  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  const step = Math.max(5, durationMins);
  const out: string[] = [];
  for (let t = start; t + step <= end; t += step) {
    const hh = String(Math.floor(t / 60)).padStart(2, '0');
    const mm = String(t % 60).padStart(2, '0');
    out.push(`${hh}:${mm}`);
  }
  return out;
}

/** Builds a zero-PHI-URL-safe `wa.me` confirmation link for clinic staff to send manually. */
export function buildWhatsAppConfirmationUrl(input: {
  phone: string;
  patientName: string;
  slotDate: string;
  slotTime: string;
  doctorName?: string | null;
}): string {
  const digits = input.phone.replace(/\D/g, '');
  const timeLabel = formatTime12h(input.slotTime);
  const who = input.doctorName ? ` with ${input.doctorName}` : '';
  const message = `Hello ${input.patientName}, your appointment${who} is confirmed for ${input.slotDate} at ${timeLabel}.`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/** Masks an E.164 phone down to the last 4 digits for quiet secondary display. */
export function maskPhoneLast4(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '••••';
  return `•••• ${digits.slice(-4)}`;
}
