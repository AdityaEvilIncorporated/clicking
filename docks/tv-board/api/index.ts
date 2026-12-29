import {
  checkMeter,
  clinicDoctorIds,
  clinicDoctors,
  clinicSettings,
  clinicTx,
  defineDockApi,
  publicSiteOrigin,
  requireRole,
  sql,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { z } from 'zod';
import { manifest, settings } from '../manifest';
import { CreateDeviceInputSchema, UpdateDeviceInputSchema, generateDeviceCode } from './schemas';

interface DeviceRow {
  [key: string]: unknown;
  id: string;
  device_code: string;
  label: string;
  cabin_label: string;
  clinic_name: string;
  clinic_slug: string | null;
  doctor_display: string | null;
  doctor_id?: string | null;
  show_patient_name: boolean;
  show_qr_footer: boolean;
  last_seen_at: string | null;
  created_at: string;
}

const UUID_SCHEMA = z.uuid();
const STAFF_ROLES = ['owner', 'doctor', 'receptionist', 'nurse'] as const;
const MANAGE_ROLES = ['owner', 'doctor', 'receptionist'] as const;

/** `env` holds the public site's address: the TV has no sign-in, and the staff app asks for one. */
function serializeDevice(row: DeviceRow, env: unknown) {
  const site = publicSiteOrigin((env as { PUBLIC_ORIGIN?: string } | undefined)?.PUBLIC_ORIGIN);
  return {
    id: row.id,
    deviceCode: row.device_code,
    /** Null: the public site's address is not set up. */
    publicUrl: site && `${site}/p/tv/${row.device_code}`,
    label: row.label,
    cabinLabel: row.cabin_label,
    clinicName: row.clinic_name,
    clinicSlug: row.clinic_slug,
    doctorDisplay: row.doctor_display,
    doctorId: row.doctor_id ?? null,
    showPatientName: row.show_patient_name,
    showQrFooter: row.show_qr_footer,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  };
}

export const api = defineDockApi(manifest, (r) => {
  r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

  r.get('/devices', requireRole(...STAFF_ROLES), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

    const clinicPeopleLoader = c.get('clinicPeople');
    const people = clinicPeopleLoader ? await clinicPeopleLoader() : null;

    const { rows, config, doctorIds } = await clinicTx(c, async (tx) => ({
      config: await clinicSettings(tx, ctx.clinicId, manifest.id, settings),
      doctorIds: people ? await clinicDoctors(tx) : null,
      rows: await tx.execute<DeviceRow>(sql`
        SELECT id,
               device_code,
               label,
               cabin_label,
               clinic_name,
               clinic_slug,
               doctor_display,
               doctor_id,
               show_patient_name,
               show_qr_footer,
               last_seen_at::text AS last_seen_at,
               created_at::text AS created_at
          FROM dk_tv_board_devices
         ORDER BY created_at DESC
         LIMIT 50
      `),
    }));

    const doctors =
      people && doctorIds
        ? people
            .filter((p) => doctorIds.has(p.id))
            .map((p) => ({ id: p.id, name: p.name, cabin: p.cabin ?? null }))
        : [];

    return c.json({
      ok: true,
      devices: rows.map((row) => serializeDevice(row, c.env)),
      doctors,
      // What the form for a new screen starts with.
      newScreen: {
        cabinLabel: config.default_cabin_label,
        showPatientName: config.default_show_patient_name,
        showQrFooter: config.default_show_qr_footer,
      },
    });
  });

  r.post(
    '/devices',
    requireRole(...MANAGE_ROLES),
    checkMeter(manifest, 'tv_displays'),
    async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const raw: unknown = await c.req.json().catch(() => null);
      const parsed = CreateDeviceInputSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ ok: false, error: 'invalid_body' }, 400);
      }

      const deviceCode = generateDeviceCode(ctx.clinicId);
      const clinicName = parsed.data.clinicName ?? 'Clinic';
      const clinicSlug = parsed.data.clinicSlug ?? null;
      const doctorDisplay = parsed.data.doctorDisplay ?? null;
      const doctorId = parsed.data.doctorId ?? null;

      const created = await clinicTx(c, async (tx) => {
        if (doctorId && !(await clinicDoctorIds(tx)).has(doctorId)) {
          return 'unknown_doctor' as const;
        }
        const config = await clinicSettings(tx, ctx.clinicId, manifest.id, settings);
        const cabinLabel = parsed.data.cabinLabel ?? config.default_cabin_label;
        const showPatientName = parsed.data.showPatientName ?? config.default_show_patient_name;
        const showQrFooter = parsed.data.showQrFooter ?? config.default_show_qr_footer;
        const rows = await tx.execute<DeviceRow>(sql`
        INSERT INTO dk_tv_board_devices (
          clinic_id,
          device_code,
          label,
          cabin_label,
          clinic_name,
          clinic_slug,
          doctor_display,
          doctor_id,
          show_patient_name,
          show_qr_footer,
          created_by
        )
        VALUES (
          ${ctx.clinicId}::uuid,
          ${deviceCode},
          ${parsed.data.label},
          ${cabinLabel},
          ${clinicName},
          ${clinicSlug},
          ${doctorDisplay},
          ${doctorId}::uuid,
          ${showPatientName},
          ${showQrFooter},
          ${ctx.userId}::uuid
        )
        RETURNING id,
                  device_code,
                  label,
                  cabin_label,
                  clinic_name,
                  clinic_slug,
                  doctor_display,
                  doctor_id,
                  show_patient_name,
                  show_qr_footer,
                  last_seen_at::text AS last_seen_at,
                  created_at::text AS created_at
      `);
        const row = rows[0];
        if (!row) throw new Error('Failed to create TV device');

        await tx.execute(sql`
        INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
        VALUES (
          ${ctx.clinicId}::uuid,
          ${ctx.userId}::uuid,
          'tv_board.device_paired',
          'tv_device',
          ${row.id}::uuid,
          ${JSON.stringify({
            show_patient_name: showPatientName,
            show_qr_footer: showQrFooter,
          })}::text::jsonb
        )
      `);

        return row;
      });

      if (created === 'unknown_doctor') {
        return c.json({ ok: false, error: 'unknown_doctor' }, 400);
      }

      return c.json({ ok: true, device: serializeDevice(created, c.env) }, 201);
    },
  );

  r.patch('/devices/:id', requireRole(...MANAGE_ROLES), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

    const idCheck = UUID_SCHEMA.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ ok: false, error: 'invalid_id' }, 400);
    }

    const raw: unknown = await c.req.json().catch(() => null);
    const parsed = UpdateDeviceInputSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'invalid_body' }, 400);
    }

    const hasClinicSlug = parsed.data.clinicSlug !== undefined;
    const hasDoctorDisplay = parsed.data.doctorDisplay !== undefined;
    const hasDoctorId = parsed.data.doctorId !== undefined;

    const updated = await clinicTx(c, async (tx) => {
      if (parsed.data.doctorId && !(await clinicDoctorIds(tx)).has(parsed.data.doctorId)) {
        return 'unknown_doctor' as const;
      }
      const rows = await tx.execute<DeviceRow>(sql`
        UPDATE dk_tv_board_devices
           SET label = coalesce(${parsed.data.label ?? null}, label),
               cabin_label = coalesce(${parsed.data.cabinLabel ?? null}, cabin_label),
               clinic_name = coalesce(${parsed.data.clinicName ?? null}, clinic_name),
               clinic_slug = CASE WHEN ${hasClinicSlug}::boolean THEN ${parsed.data.clinicSlug ?? null} ELSE clinic_slug END,
               doctor_display = CASE WHEN ${hasDoctorDisplay}::boolean THEN ${parsed.data.doctorDisplay ?? null} ELSE doctor_display END,
               doctor_id = CASE WHEN ${hasDoctorId}::boolean THEN ${parsed.data.doctorId ?? null}::uuid ELSE doctor_id END,
               show_patient_name = coalesce(${parsed.data.showPatientName ?? null}::boolean, show_patient_name),
               show_qr_footer = coalesce(${parsed.data.showQrFooter ?? null}::boolean, show_qr_footer)
         WHERE id = ${idCheck.data}::uuid
         RETURNING id,
                   device_code,
                   label,
                   cabin_label,
                   clinic_name,
                   clinic_slug,
                   doctor_display,
                   doctor_id,
                   show_patient_name,
                   show_qr_footer,
                   last_seen_at::text AS last_seen_at,
                   created_at::text AS created_at
      `);
      const row = rows[0];
      if (!row) return null;

      await tx.execute(sql`
        INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
        VALUES (
          ${ctx.clinicId}::uuid,
          ${ctx.userId}::uuid,
          'tv_board.device_updated',
          'tv_device',
          ${row.id}::uuid,
          ${JSON.stringify({
            show_patient_name: row.show_patient_name,
            show_qr_footer: row.show_qr_footer,
          })}::text::jsonb
        )
      `);

      return row;
    });

    if (updated === 'unknown_doctor') {
      return c.json({ ok: false, error: 'unknown_doctor' }, 400);
    }

    if (!updated) {
      return c.json({ ok: false, error: 'not_found' }, 404);
    }

    return c.json({ ok: true, device: serializeDevice(updated, c.env) });
  });

  r.delete('/devices/:id', requireRole(...MANAGE_ROLES), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

    const idCheck = UUID_SCHEMA.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ ok: false, error: 'invalid_id' }, 400);
    }

    const deletedId = await clinicTx(c, async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        DELETE FROM dk_tv_board_devices
         WHERE id = ${idCheck.data}::uuid
         RETURNING id
      `);
      const row = rows[0];
      if (!row) return null;

      await tx.execute(sql`
        INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
        VALUES (
          ${ctx.clinicId}::uuid,
          ${ctx.userId}::uuid,
          'tv_board.device_revoked',
          'tv_device',
          ${row.id}::uuid,
          '{}'::jsonb
        )
      `);

      return row.id;
    });

    if (!deletedId) {
      return c.json({ ok: false, error: 'not_found' }, 404);
    }

    return c.json({ ok: true, deletedId });
  });
});

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {};
