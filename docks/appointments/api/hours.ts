import {
  clinicDoctorIds,
  clinicTx,
  requireRole,
  sql,
  type ClinicPerson,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import type { Hono } from 'hono';
import { z } from 'zod';
import { DoctorHoursInputSchema, normalizeSlotTime } from './schemas';

/**
 * Days and times each doctor takes appointments. An owner sets everyone's (T-175), a doctor only
 * their own (T-181).
 */
export function registerHoursRoutes(r: Hono<DockEnv>): void {
  r.get('/hours', requireRole('owner', 'doctor'), async (c) => {
    const onlyId = c.get('role') === 'owner' ? null : c.get('clinic')?.userId;
    const people = (await c.get('clinicPeople')?.()) ?? [];
    const { ids, rows } = await clinicTx(c, async (tx) => ({
      ids: await clinicDoctorIds(tx),
      rows: await tx.execute<{
        doctor_id: string;
        day_of_week: number;
        start_time: string;
        end_time: string;
        slot_duration_mins: number;
      }>(sql`
        SELECT doctor_id, day_of_week, start_time::text AS start_time,
               end_time::text AS end_time, slot_duration_mins
          FROM dk_appointments_slots
         WHERE is_active AND doctor_id IS NOT NULL
         ORDER BY day_of_week, start_time`),
    }));
    return c.json({
      ok: true,
      doctors: people
        .filter((p) => ids.has(p.id) && (onlyId === null || p.id === onlyId))
        .map((p) => {
          const own = rows.filter((row) => row.doctor_id === p.id);
          return {
            id: p.id,
            name: p.name,
            slotMins: own[0]?.slot_duration_mins ?? null,
            windows: own.map((w) => ({
              day: w.day_of_week,
              start: normalizeSlotTime(w.start_time),
              end: normalizeSlotTime(w.end_time),
            })),
          };
        }),
    });
  });

  r.put('/hours/:doctorId', requireRole('owner', 'doctor'), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const doctorId = z.uuid().safeParse(c.req.param('doctorId'));
    const body = DoctorHoursInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!doctorId.success || !body.success)
      return c.json({ ok: false, error: 'invalid_body' }, 400);
    if (c.get('role') !== 'owner' && doctorId.data !== ctx.userId)
      return c.json({ ok: false, error: 'not_own_hours' }, 403);

    const people: readonly ClinicPerson[] = (await c.get('clinicPeople')?.()) ?? [];
    const doctor = people.find((p) => p.id === doctorId.data);
    const { slotMins, windows } = body.data;
    const saved = await clinicTx(c, async (tx) => {
      if (!doctor || !(await clinicDoctorIds(tx)).has(doctor.id)) return false;
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock(hashtextextended(${`appointment-hours:${ctx.clinicId}`}, 0))`);
      // Bookings are kept in their own table, so nothing already booked is lost.
      await tx.execute(sql`
        DELETE FROM dk_appointments_slots
         WHERE clinic_id = ${ctx.clinicId}::uuid AND doctor_id = ${doctor.id}::uuid`);
      for (const w of windows) {
        await tx.execute(sql`
          INSERT INTO dk_appointments_slots
            (clinic_id, doctor_id, doctor_name, day_of_week, start_time, end_time, slot_duration_mins)
          VALUES (${ctx.clinicId}::uuid, ${doctor.id}::uuid, ${doctor.name.slice(0, 120)},
                  ${w.day}::integer, ${w.start}::time, ${w.end}::time, ${slotMins}::integer)`);
      }
      await tx.execute(sql`
        INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
        VALUES (${ctx.clinicId}::uuid, ${ctx.userId}::uuid, 'appointment.hours_changed',
                'membership', ${doctor.id}::uuid,
                ${JSON.stringify({ windows: windows.length, slot_mins: slotMins })}::text::jsonb)`);
      return true;
    });
    if (!saved) return c.json({ ok: false, error: 'unknown_doctor' }, 400);
    return c.json({ ok: true });
  });
}
