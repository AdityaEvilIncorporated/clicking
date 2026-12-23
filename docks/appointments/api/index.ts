import {
  checkMeter,
  clinicTx,
  defineDockApi,
  publish,
  requireRole,
  sql,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import {
  createUpstashRealtime,
  createUpstashRedisFromEnv,
  type RealtimeEventInput,
} from '@clinic-os/station/realtime';
import { z } from 'zod';
import { manifest, settings } from '../manifest';
import {
  CreateBookingInputSchema,
  PatchBookingInputSchema,
  ScheduleQuerySchema,
  addDaysIso,
  buildWhatsAppConfirmationUrl,
  dayOfWeekOfIso,
  expandTimeWindow,
  formatTime12h,
  getTodayIst,
  maskPhoneLast4,
  normalizeAppointmentPhone,
  normalizeSlotTime,
} from './schemas';

export interface AppointmentsApiOptions {
  /** Optional override for publishing non-PHI realtime events (e.g. `queue.updated`). */
  publishClinicEvent?: (clinicId: string, event: RealtimeEventInput) => Promise<void>;
}

interface SlotConfigRow {
  [key: string]: unknown;
  id: string;
  doctor_id: string | null;
  doctor_name: string;
  specialty: string | null;
  day_of_week: number;
  start_time: string;
  end_time: string;
  slot_duration_mins: number;
  is_active: boolean;
}

interface BookingRow {
  [key: string]: unknown;
  id: string;
  patient_id: string | null;
  doctor_id: string | null;
  encounter_id: string | null;
  patient_phone: string;
  patient_name: string;
  slot_date: string;
  slot_time: string;
  duration_mins: number;
  status: 'booked' | 'checked_in' | 'completed' | 'cancelled' | 'no_show';
  reason: string | null;
  source: 'clinic' | 'public_web';
  reminder_sent_at: string | null;
  created_at: string;
  updated_at: string;
}

const UUID_SCHEMA = z.uuid();
const STAFF_ROLES = ['owner', 'doctor', 'receptionist', 'nurse'] as const;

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

function serializeBooking(row: BookingRow, doctorNameById: Map<string, string>) {
  const time = normalizeSlotTime(String(row.slot_time));
  const date = String(row.slot_date).slice(0, 10);
  const doctorName = row.doctor_id ? (doctorNameById.get(row.doctor_id) ?? null) : null;
  return {
    id: row.id,
    patientId: row.patient_id,
    doctorId: row.doctor_id,
    doctorName,
    encounterId: row.encounter_id,
    patientPhone: row.patient_phone,
    maskedPhone: maskPhoneLast4(row.patient_phone),
    patientName: row.patient_name,
    slotDate: date,
    slotTime: time,
    slotTimeLabel: formatTime12h(time),
    durationMins: row.duration_mins,
    status: row.status,
    reason: row.reason,
    source: row.source,
    reminderSentAt: row.reminder_sent_at,
    whatsappUrl: buildWhatsAppConfirmationUrl({
      phone: row.patient_phone,
      patientName: row.patient_name,
      slotDate: date,
      slotTime: time,
      doctorName,
    }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function emitQueueUpdated(
  c: { env?: Record<string, unknown> },
  clinicId: string,
  payload: Record<string, unknown>,
  override?: AppointmentsApiOptions['publishClinicEvent'],
): Promise<void> {
  const event: RealtimeEventInput = {
    type: 'queue.updated',
    payload,
  };
  if (override) {
    await override(clinicId, event);
    return;
  }
  const url =
    typeof c.env?.UPSTASH_REDIS_REST_URL === 'string' ? c.env.UPSTASH_REDIS_REST_URL : undefined;
  const token =
    typeof c.env?.UPSTASH_REDIS_REST_TOKEN === 'string'
      ? c.env.UPSTASH_REDIS_REST_TOKEN
      : undefined;
  if (url && token) {
    const broker = createUpstashRealtime({
      redis: createUpstashRedisFromEnv({
        UPSTASH_REDIS_REST_URL: url,
        UPSTASH_REDIS_REST_TOKEN: token,
      }),
    });
    await broker.publish(clinicId, event);
  }
}

export function createAppointmentsApi(opts: AppointmentsApiOptions = {}) {
  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    r.get('/schedule', requireRole(...STAFF_ROLES), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const parsed = ScheduleQuerySchema.safeParse({
        date: c.req.query('date') || undefined,
        view: c.req.query('view') || 'day',
        doctorId: c.req.query('doctorId') || undefined,
      });
      if (!parsed.success) {
        return c.json({ ok: false, error: 'invalid_query' }, 400);
      }

      const defaults = settings.parse({});
      const anchorDate = parsed.data.date ?? getTodayIst();
      const view = parsed.data.view;
      const days = view === 'week' ? 7 : 1;
      const endDate = addDaysIso(anchorDate, days - 1);
      const doctorId = parsed.data.doctorId ?? null;

      const data = await clinicTx(c, async (tx) => {
        const slotRows = await tx.execute<SlotConfigRow>(sql`
          SELECT id,
                 doctor_id,
                 doctor_name,
                 specialty,
                 day_of_week,
                 start_time::text AS start_time,
                 end_time::text AS end_time,
                 slot_duration_mins,
                 is_active
            FROM dk_appointments_slots
           WHERE is_active = true
           ORDER BY day_of_week ASC, start_time ASC, doctor_name ASC
        `);

        const bookingRows = await tx.execute<BookingRow>(sql`
          SELECT id,
                 patient_id,
                 doctor_id,
                 encounter_id,
                 patient_phone,
                 patient_name,
                 slot_date::text AS slot_date,
                 slot_time::text AS slot_time,
                 duration_mins,
                 status,
                 reason,
                 source,
                 reminder_sent_at::text AS reminder_sent_at,
                 created_at::text AS created_at,
                 updated_at::text AS updated_at
            FROM dk_appointments_bookings
           WHERE slot_date >= ${anchorDate}::date
             AND slot_date <= ${endDate}::date
             AND (${doctorId}::uuid IS NULL OR doctor_id = ${doctorId}::uuid)
           ORDER BY slot_date ASC, slot_time ASC, created_at ASC
        `);

        return { slotRows, bookingRows };
      });

      const doctorMap = new Map<string, { id: string; name: string; specialty: string | null }>();
      const doctorNameById = new Map<string, string>();
      for (const s of data.slotRows) {
        if (s.doctor_id) {
          doctorNameById.set(s.doctor_id, s.doctor_name);
          if (!doctorMap.has(s.doctor_id)) {
            doctorMap.set(s.doctor_id, {
              id: s.doctor_id,
              name: s.doctor_name,
              specialty: s.specialty,
            });
          }
        }
      }

      const activeSlots = doctorId
        ? data.slotRows.filter((s) => s.doctor_id === doctorId)
        : data.slotRows;

      const bookings = data.bookingRows.map((b) => serializeBooking(b, doctorNameById));
      const bookedKey = new Map<string, (typeof bookings)[number]>();
      for (const b of bookings) {
        if (b.status === 'booked' || b.status === 'checked_in' || b.status === 'completed') {
          bookedKey.set(`${b.slotDate}|${b.slotTime}|${b.doctorId ?? 'any'}`, b);
        }
      }

      const timelineDays = [];
      for (let i = 0; i < days; i += 1) {
        const date = addDaysIso(anchorDate, i);
        const dow = dayOfWeekOfIso(date);
        const matchingWindows = activeSlots.filter((w) => w.day_of_week === dow);
        const slotTimesSet = new Map<
          string,
          {
            slotDate: string;
            slotTime: string;
            durationMins: number;
            doctorId: string | null;
            doctorName: string;
          }
        >();
        for (const w of matchingWindows) {
          for (const t of expandTimeWindow(w.start_time, w.end_time, w.slot_duration_mins)) {
            const key = `${date}|${t}|${w.doctor_id ?? 'any'}`;
            if (!slotTimesSet.has(key)) {
              slotTimesSet.set(key, {
                slotDate: date,
                slotTime: t,
                durationMins: w.slot_duration_mins,
                doctorId: w.doctor_id,
                doctorName: w.doctor_name,
              });
            }
          }
        }

        const dayBookings = bookings.filter((b) => b.slotDate === date);
        // Ensure ad-hoc bookings outside configured windows also show up in the day timeline.
        for (const b of dayBookings) {
          const key = `${b.slotDate}|${b.slotTime}|${b.doctorId ?? 'any'}`;
          if (!slotTimesSet.has(key)) {
            slotTimesSet.set(key, {
              slotDate: b.slotDate,
              slotTime: b.slotTime,
              durationMins: b.durationMins,
              doctorId: b.doctorId,
              doctorName: b.doctorName ?? defaults.default_doctor_name,
            });
          }
        }

        const slots = [...slotTimesSet.entries()]
          .sort((a, b) => a[1].slotTime.localeCompare(b[1].slotTime))
          .map(([key, s]) => ({
            slotDate: s.slotDate,
            slotTime: s.slotTime,
            slotTimeLabel: formatTime12h(s.slotTime),
            durationMins: s.durationMins,
            doctorId: s.doctorId,
            doctorName: s.doctorName,
            booking: bookedKey.get(key) ?? null,
          }));

        timelineDays.push({
          date,
          slots,
          bookings: dayBookings,
        });
      }

      return c.json({
        ok: true,
        date: anchorDate,
        endDate,
        view,
        doctors: [...doctorMap.values()],
        tokenPrefix: defaults.token_prefix,
        days: timelineDays,
        bookings,
      });
    });

    r.post(
      '/bookings',
      requireRole(...STAFF_ROLES),
      checkMeter(manifest, 'appointments_booked'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const raw: unknown = await c.req.json().catch(() => null);
        const parsed = CreateBookingInputSchema.safeParse(raw);
        if (!parsed.success) {
          return c.json(
            {
              ok: false,
              error: 'invalid_body',
              field: parsed.error.issues[0]?.path.join('.') ?? '',
            },
            400,
          );
        }

        const phone = normalizeAppointmentPhone(parsed.data.patientPhone);
        if (!phone) {
          return c.json({ ok: false, error: 'invalid_phone' }, 400);
        }

        const slotTime = normalizeSlotTime(parsed.data.slotTime);
        const slotDate = parsed.data.slotDate;

        try {
          const created = await clinicTx(c, async (tx) => {
            let patientId = parsed.data.patientId ?? null;
            if (!patientId) {
              const matched = await tx.execute<{ id: string }>(sql`
                SELECT id
                  FROM patients
                 WHERE clinic_id = ${ctx.clinicId}::uuid
                   AND phone = ${phone}
                 ORDER BY created_at ASC
                 LIMIT 1
              `);
              if (matched[0]) {
                patientId = matched[0].id;
              } else if (parsed.data.createPatientIfMissing) {
                const insertedPatient = await tx.execute<{ id: string }>(sql`
                  INSERT INTO patients (clinic_id, phone, full_name, age_years, sex)
                  VALUES (
                    ${ctx.clinicId}::uuid,
                    ${phone},
                    ${parsed.data.patientName},
                    ${parsed.data.patientAgeYears ?? null}::integer,
                    ${parsed.data.patientSex ?? null}
                  )
                  RETURNING id
                `);
                patientId = insertedPatient[0]?.id ?? null;
              }
            }

            const rows = await tx.execute<BookingRow>(sql`
              INSERT INTO dk_appointments_bookings (
                clinic_id,
                patient_id,
                doctor_id,
                encounter_id,
                patient_phone,
                patient_name,
                slot_date,
                slot_time,
                duration_mins,
                status,
                reason,
                source,
                reminder_sent_at
              )
              VALUES (
                ${ctx.clinicId}::uuid,
                ${patientId}::uuid,
                ${parsed.data.doctorId ?? null}::uuid,
                NULL,
                ${phone},
                ${parsed.data.patientName},
                ${slotDate}::date,
                ${slotTime}::time,
                ${parsed.data.durationMins}::integer,
                'booked',
                ${parsed.data.reason ?? null},
                'clinic',
                NULL
              )
              RETURNING id,
                        patient_id,
                        doctor_id,
                        encounter_id,
                        patient_phone,
                        patient_name,
                        slot_date::text AS slot_date,
                        slot_time::text AS slot_time,
                        duration_mins,
                        status,
                        reason,
                        source,
                        reminder_sent_at::text AS reminder_sent_at,
                        created_at::text AS created_at,
                        updated_at::text AS updated_at
            `);
            const row = rows[0];
            if (!row) throw new Error('Failed to insert appointment booking');

            await tx.execute(sql`
              INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
              VALUES (
                ${ctx.clinicId}::uuid,
                ${ctx.userId}::uuid,
                'appointment.booked',
                'appointment',
                ${row.id}::uuid,
                ${JSON.stringify({
                  slot_date: slotDate,
                  slot_time: slotTime,
                  source: 'clinic',
                })}::text::jsonb
              )
            `);

            return row;
          });

          return c.json(
            {
              ok: true,
              booking: serializeBooking(created, new Map()),
            },
            201,
          );
        } catch (err) {
          if (sqlCodeOf(err) === '23505') {
            return c.json({ ok: false, error: 'slot_taken' }, 409);
          }
          throw err;
        }
      },
    );

    r.post('/bookings/:id/check-in', requireRole(...STAFF_ROLES), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const idCheck = UUID_SCHEMA.safeParse(c.req.param('id'));
      if (!idCheck.success) {
        return c.json({ ok: false, error: 'invalid_id' }, 400);
      }

      const defaults = settings.parse({});
      const result = await clinicTx(c, async (tx) => {
        const rows = await tx.execute<BookingRow>(sql`
          SELECT id,
                 patient_id,
                 doctor_id,
                 encounter_id,
                 patient_phone,
                 patient_name,
                 slot_date::text AS slot_date,
                 slot_time::text AS slot_time,
                 duration_mins,
                 status,
                 reason,
                 source,
                 reminder_sent_at::text AS reminder_sent_at,
                 created_at::text AS created_at,
                 updated_at::text AS updated_at
            FROM dk_appointments_bookings
           WHERE id = ${idCheck.data}::uuid
             AND clinic_id = ${ctx.clinicId}::uuid
           FOR UPDATE
        `);
        const booking = rows[0];
        if (!booking) return { kind: 'not_found' as const };
        if (booking.status === 'checked_in' && booking.encounter_id) {
          return { kind: 'already_checked_in' as const, booking };
        }
        if (booking.status !== 'booked') {
          return { kind: 'invalid_state' as const, status: booking.status };
        }

        let patientId = booking.patient_id;
        if (!patientId) {
          const matched = await tx.execute<{ id: string }>(sql`
            SELECT id
              FROM patients
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND phone = ${booking.patient_phone}
             ORDER BY created_at ASC
             LIMIT 1
          `);
          if (matched[0]) {
            patientId = matched[0].id;
          } else {
            const createdPatient = await tx.execute<{ id: string }>(sql`
              INSERT INTO patients (clinic_id, phone, full_name)
              VALUES (${ctx.clinicId}::uuid, ${booking.patient_phone}, ${booking.patient_name})
              RETURNING id
            `);
            patientId = createdPatient[0]?.id ?? null;
          }
        }
        if (!patientId) throw new Error('Failed to resolve patient for appointment check-in');

        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.clinicId} || ':qr_token'))`,
        );

        const [nextTokenRow] = await tx.execute<{ token_number: number }>(sql`
          SELECT (coalesce(max(token_number), 0) + 1)::int AS token_number
            FROM encounters
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date
        `);
        const [nextQueueRow] = await tx.execute<{ queue_position: number }>(sql`
          SELECT (coalesce(max(queue_position), -1) + 1)::int AS queue_position
            FROM encounters
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND status = 'waiting'
        `);

        const tokenNumber = nextTokenRow?.token_number ?? 1;
        const queuePosition = nextQueueRow?.queue_position ?? 0;
        const vitals = booking.reason ? { chief_complaint: booking.reason } : {};

        const [enc] = await tx.execute<{ id: string }>(sql`
          INSERT INTO encounters (clinic_id, patient_id, doctor_id, token_number, status, queue_position, vitals)
          VALUES (
            ${ctx.clinicId}::uuid,
            ${patientId}::uuid,
            ${booking.doctor_id}::uuid,
            ${tokenNumber}::integer,
            'waiting',
            ${queuePosition}::integer,
            ${JSON.stringify(vitals)}::text::jsonb
          )
          RETURNING id
        `);
        if (!enc) throw new Error('Failed to create encounter during appointment check-in');

        const updatedRows = await tx.execute<BookingRow>(sql`
          UPDATE dk_appointments_bookings
             SET status = 'checked_in',
                 patient_id = ${patientId}::uuid,
                 encounter_id = ${enc.id}::uuid,
                 updated_at = now()
           WHERE id = ${booking.id}::uuid
             AND clinic_id = ${ctx.clinicId}::uuid
          RETURNING id,
                    patient_id,
                    doctor_id,
                    encounter_id,
                    patient_phone,
                    patient_name,
                    slot_date::text AS slot_date,
                    slot_time::text AS slot_time,
                    duration_mins,
                    status,
                    reason,
                    source,
                    reminder_sent_at::text AS reminder_sent_at,
                    created_at::text AS created_at,
                    updated_at::text AS updated_at
        `);
        const updated = updatedRows[0] ?? booking;

        await publish(tx, {
          clinic_id: ctx.clinicId,
          type: 'encounter.created',
          idempotency_key: `appt-checkin:${booking.id}`,
          version: 1,
          payload: {
            encounter_id: enc.id,
            patient_id: patientId,
            doctor_id: booking.doctor_id,
            token_number: tokenNumber,
          },
        });

        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid,
            ${ctx.userId}::uuid,
            'appointment.checked_in',
            'appointment',
            ${booking.id}::uuid,
            ${JSON.stringify({
              encounter_id: enc.id,
              token_number: tokenNumber,
            })}::text::jsonb
          )
        `);

        return {
          kind: 'ok' as const,
          booking: updated,
          encounterId: enc.id,
          patientId,
          tokenNumber,
        };
      });

      if (result.kind === 'not_found') {
        return c.json({ ok: false, error: 'not_found' }, 404);
      }
      if (result.kind === 'already_checked_in') {
        return c.json({ ok: false, error: 'already_checked_in' }, 409);
      }
      if (result.kind === 'invalid_state') {
        return c.json({ ok: false, error: 'invalid_state', status: result.status }, 409);
      }

      try {
        await emitQueueUpdated(
          c as unknown as { env?: Record<string, unknown> },
          ctx.clinicId,
          {
            encounter_id: result.encounterId,
            patient_id: result.patientId,
            token_number: result.tokenNumber,
            source: 'appointment',
          },
          opts.publishClinicEvent,
        );
      } catch {
        // Realtime fan-out failure must never abort a committed check-in.
      }

      return c.json(
        {
          ok: true,
          encounterId: result.encounterId,
          patientId: result.patientId,
          tokenNumber: result.tokenNumber,
          token: `${defaults.token_prefix}-${result.tokenNumber}`,
          booking: serializeBooking(result.booking, new Map()),
        },
        200,
      );
    });

    r.patch('/bookings/:id', requireRole(...STAFF_ROLES), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const idCheck = UUID_SCHEMA.safeParse(c.req.param('id'));
      if (!idCheck.success) {
        return c.json({ ok: false, error: 'invalid_id' }, 400);
      }

      const raw: unknown = await c.req.json().catch(() => null);
      const parsed = PatchBookingInputSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ ok: false, error: 'invalid_body' }, 400);
      }

      const hasDoctor = parsed.data.doctorId !== undefined;
      const hasReason = parsed.data.reason !== undefined;
      const nextTime = parsed.data.slotTime ? normalizeSlotTime(parsed.data.slotTime) : null;

      try {
        const result = await clinicTx(c, async (tx) => {
          const [existing] = await tx.execute<{ status: BookingRow['status'] }>(sql`
            SELECT status
              FROM dk_appointments_bookings
             WHERE id = ${idCheck.data}::uuid
               AND clinic_id = ${ctx.clinicId}::uuid
             FOR UPDATE
          `);
          if (!existing) return { kind: 'not_found' as const };

          const movesSlot =
            parsed.data.slotDate !== undefined || parsed.data.slotTime !== undefined || hasDoctor;
          const nextStatus = parsed.data.status;

          if (
            existing.status === 'completed' &&
            (movesSlot || (nextStatus !== undefined && nextStatus !== 'completed'))
          ) {
            return { kind: 'invalid_transition' as const, status: existing.status };
          }
          if (
            existing.status === 'checked_in' &&
            (movesSlot || (nextStatus !== undefined && nextStatus !== 'completed'))
          ) {
            return { kind: 'invalid_transition' as const, status: existing.status };
          }

          const rows = await tx.execute<BookingRow>(sql`
            UPDATE dk_appointments_bookings
               SET status = coalesce(${parsed.data.status ?? null}, status),
                   slot_date = coalesce(${parsed.data.slotDate ?? null}::date, slot_date),
                   slot_time = coalesce(${nextTime}::time, slot_time),
                   doctor_id = CASE WHEN ${hasDoctor}::boolean THEN ${parsed.data.doctorId ?? null}::uuid ELSE doctor_id END,
                   reason = CASE WHEN ${hasReason}::boolean THEN ${parsed.data.reason ?? null} ELSE reason END,
                   updated_at = now()
             WHERE id = ${idCheck.data}::uuid
               AND clinic_id = ${ctx.clinicId}::uuid
            RETURNING id,
                      patient_id,
                      doctor_id,
                      encounter_id,
                      patient_phone,
                      patient_name,
                      slot_date::text AS slot_date,
                      slot_time::text AS slot_time,
                      duration_mins,
                      status,
                      reason,
                      source,
                      reminder_sent_at::text AS reminder_sent_at,
                      created_at::text AS created_at,
                      updated_at::text AS updated_at
          `);
          const row = rows[0];
          if (!row) return { kind: 'not_found' as const };

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'appointment.updated',
              'appointment',
              ${row.id}::uuid,
              ${JSON.stringify({
                status: row.status,
                slot_date: String(row.slot_date).slice(0, 10),
                slot_time: normalizeSlotTime(String(row.slot_time)),
              })}::text::jsonb
            )
          `);

          return { kind: 'ok' as const, row };
        });

        if (result.kind === 'not_found') {
          return c.json({ ok: false, error: 'not_found' }, 404);
        }
        if (result.kind === 'invalid_transition') {
          return c.json({ ok: false, error: 'invalid_transition', status: result.status }, 409);
        }

        return c.json({ ok: true, booking: serializeBooking(result.row, new Map()) });
      } catch (err) {
        if (sqlCodeOf(err) === '23505') {
          return c.json({ ok: false, error: 'slot_taken' }, 409);
        }
        throw err;
      }
    });
  });
}

export const api = createAppointmentsApi();

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {};
