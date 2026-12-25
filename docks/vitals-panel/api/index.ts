import {
  checkMeter,
  clinicTx,
  defineDockApi,
  requireRole,
  sql,
  type DockApi,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import type { Tx } from '@clinic-os/db/client';
import { readVitals } from '@clinic-os/schemas';
import { manifest } from '../manifest';
import {
  buildVitalsSparklines,
  listRecordedVitalFields,
  mergeEncounterVitals,
  RecordVitalsInputSchema,
  UuidParamSchema,
  visitReading,
  type VitalsEntryRecord,
} from './schemas';

interface RawVitalsRow {
  [key: string]: unknown;
  id: string;
  clinic_id: string;
  patient_id: string;
  encounter_id: string | null;
  bp_sys: number | null;
  bp_dia: number | null;
  temp_f: string | number | null;
  weight_kg: string | number | null;
  pulse: number | null;
  spo2: number | null;
  height_cm: string | number | null;
  recorded_by: string | null;
  recorded_at: string;
}

interface PatientMetaRow {
  [key: string]: unknown;
  id: string;
  weight_kg: string | number | null;
  age_years: number | null;
}

interface EncounterRow {
  [key: string]: unknown;
  id: string;
  patient_id: string;
  vitals: Record<string, unknown> | null;
}

function toNullableNumber(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  const n = typeof val === 'number' ? val : Number.parseFloat(val);
  return Number.isFinite(n) ? n : null;
}

function mapVitalsRow(row: RawVitalsRow): VitalsEntryRecord {
  return {
    id: row.id,
    clinic_id: row.clinic_id,
    patient_id: row.patient_id,
    encounter_id: row.encounter_id,
    bp_sys: row.bp_sys,
    bp_dia: row.bp_dia,
    temp_f: toNullableNumber(row.temp_f),
    weight_kg: toNullableNumber(row.weight_kg),
    pulse: row.pulse,
    spo2: row.spo2,
    height_cm: toNullableNumber(row.height_cm),
    recorded_by: row.recorded_by,
    recorded_at: row.recorded_at,
  };
}

/**
 * A patient's readings, oldest first: this dock's own entries, and what reception or the doctor
 * wrote on a visit itself. An entry is copied to its visit, so the visit adds only what is new.
 */
async function patientReadings(
  tx: Tx,
  clinicId: string,
  patientId: string,
): Promise<VitalsEntryRecord[]> {
  const rows = await tx.execute<RawVitalsRow>(sql`
    SELECT id, clinic_id, patient_id, encounter_id, bp_sys, bp_dia, temp_f, weight_kg, pulse, spo2,
           height_cm, recorded_by, recorded_at::text AS recorded_at
      FROM dk_vitals_panel_entries
     WHERE clinic_id = ${clinicId}::uuid
       AND patient_id = ${patientId}::uuid
     ORDER BY recorded_at ASC, id ASC
  `);
  const entries = rows.map(mapVitalsRow);
  const visits = await tx.execute<EncounterRow & { created_at: string }>(sql`
    SELECT id, patient_id, vitals, created_at::text AS created_at
      FROM encounters
     WHERE clinic_id = ${clinicId}::uuid
       AND patient_id = ${patientId}::uuid
  `);
  const onVisits = visits.flatMap((visit) => {
    const reading = visitReading(clinicId, visit, entries);
    return reading ? [reading] : [];
  });
  return [...entries, ...onVisits].sort(
    (x, y) => new Date(x.recorded_at).getTime() - new Date(y.recorded_at).getTime(),
  );
}

export function createVitalsPanelApi() {
  const build: DockApi['build'] = (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    r.get('/recent', requireRole('owner', 'doctor', 'nurse', 'receptionist'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const rows = await clinicTx(c, (tx) =>
        tx.execute<RawVitalsRow>(sql`
          SELECT id,
                 clinic_id,
                 patient_id,
                 encounter_id,
                 bp_sys,
                 bp_dia,
                 temp_f,
                 weight_kg,
                 pulse,
                 spo2,
                 height_cm,
                 recorded_by,
                 recorded_at::text AS recorded_at
            FROM dk_vitals_panel_entries
           WHERE clinic_id = ${ctx.clinicId}::uuid
           ORDER BY recorded_at DESC, id DESC
           LIMIT 50
        `),
      );

      const entries = rows.map(mapVitalsRow);
      return c.json({ ok: true, entries });
    });

    r.get(
      '/patients/:patientId/entries',
      requireRole('owner', 'doctor', 'nurse', 'receptionist'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const parsedId = UuidParamSchema.safeParse(c.req.param('patientId'));
        if (!parsedId.success) return c.json({ error: 'invalid_id' }, 400);

        const result = await clinicTx(c, async (tx) => {
          const [patient] = await tx.execute<PatientMetaRow>(sql`
            SELECT id, weight_kg, age_years
              FROM patients
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${parsedId.data}::uuid
             LIMIT 1
          `);
          if (!patient) return null;

          const entries = await patientReadings(tx, ctx.clinicId, parsedId.data);
          const latest = entries[entries.length - 1] ?? null;
          return {
            patient_id: patient.id,
            patient_weight_kg: toNullableNumber(patient.weight_kg),
            age_years: patient.age_years,
            entries,
            latest,
            sparklines: buildVitalsSparklines(entries),
          };
        });

        if (!result) return c.json({ error: 'patient_not_found' }, 404);
        return c.json({ ok: true, ...result });
      },
    );

    r.get(
      '/encounters/:encounterId/summary',
      requireRole('owner', 'doctor', 'nurse', 'receptionist'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const parsedId = UuidParamSchema.safeParse(c.req.param('encounterId'));
        if (!parsedId.success) return c.json({ error: 'invalid_id' }, 400);

        const result = await clinicTx(c, async (tx) => {
          const [enc] = await tx.execute<EncounterRow>(sql`
            SELECT id, patient_id, vitals
              FROM encounters
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${parsedId.data}::uuid
             LIMIT 1
          `);
          if (!enc) return null;

          const [patient] = await tx.execute<PatientMetaRow>(sql`
            SELECT id, weight_kg, age_years
              FROM patients
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${enc.patient_id}::uuid
             LIMIT 1
          `);

          const entries = await patientReadings(tx, ctx.clinicId, enc.patient_id);
          const latest = entries[entries.length - 1] ?? null;
          return {
            encounter_id: enc.id,
            patient_id: enc.patient_id,
            patient_weight_kg: toNullableNumber(patient?.weight_kg),
            age_years: patient?.age_years ?? null,
            encounter_vitals: readVitals(enc.vitals).vitals,
            entries,
            latest,
            sparklines: buildVitalsSparklines(entries),
          };
        });

        if (!result) return c.json({ error: 'encounter_not_found' }, 404);
        return c.json({ ok: true, ...result });
      },
    );

    r.post(
      '/entries',
      requireRole('owner', 'doctor', 'nurse', 'receptionist'),
      checkMeter(manifest, 'entries_recorded'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const body = RecordVitalsInputSchema.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: 'invalid_body' }, 400);
        const data = body.data;

        const outcome = await clinicTx(c, async (tx) => {
          const [patient] = await tx.execute<{ id: string }>(sql`
            SELECT id
              FROM patients
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${data.patient_id}::uuid
             LIMIT 1
          `);
          if (!patient) return { kind: 'patient_not_found' as const };

          let encounter: EncounterRow | null;
          if (data.encounter_id) {
            const [enc] = await tx.execute<EncounterRow>(sql`
              SELECT id, patient_id, vitals
                FROM encounters
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND id = ${data.encounter_id}::uuid
               LIMIT 1
                 FOR UPDATE
            `);
            if (!enc || enc.patient_id !== data.patient_id) {
              return { kind: 'encounter_not_found' as const };
            }
            encounter = enc;
          } else {
            // The front desk picks a patient, not a visit: the doctor reads the open visit (T-134).
            const [open] = await tx.execute<EncounterRow>(sql`
              SELECT id, patient_id, vitals
                FROM encounters
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND patient_id = ${data.patient_id}::uuid
                 AND status IN ('waiting', 'in_consult')
               ORDER BY created_at DESC
               LIMIT 1
                 FOR UPDATE
            `);
            encounter = open ?? null;
          }

          const [inserted] = await tx.execute<RawVitalsRow>(sql`
            INSERT INTO dk_vitals_panel_entries (
              clinic_id,
              patient_id,
              encounter_id,
              bp_sys,
              bp_dia,
              temp_f,
              weight_kg,
              pulse,
              spo2,
              height_cm,
              recorded_by
            )
            VALUES (
              ${ctx.clinicId}::uuid,
              ${data.patient_id}::uuid,
              ${encounter?.id ?? null}::uuid,
              ${data.bp_sys ?? null},
              ${data.bp_dia ?? null},
              ${data.temp_f ?? null},
              ${data.weight_kg ?? null},
              ${data.pulse ?? null},
              ${data.spo2 ?? null},
              ${data.height_cm ?? null},
              ${ctx.userId}::uuid
            )
            RETURNING id,
                      clinic_id,
                      patient_id,
                      encounter_id,
                      bp_sys,
                      bp_dia,
                      temp_f,
                      weight_kg,
                      pulse,
                      spo2,
                      height_cm,
                      recorded_by,
                      recorded_at::text AS recorded_at
          `);
          if (!inserted) throw new Error('insert vitals entry returned no row');
          const entry = mapVitalsRow(inserted);

          let syncedPatientWeight = false;
          if (data.weight_kg != null) {
            await tx.execute(sql`
              UPDATE patients
                 SET weight_kg = ${data.weight_kg}
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND id = ${data.patient_id}::uuid
            `);
            syncedPatientWeight = true;
          }

          let syncedEncounterVitals = false;
          if (encounter) {
            const nextVitals = mergeEncounterVitals(encounter.vitals, entry);
            await tx.execute(sql`
              UPDATE encounters
                 SET vitals = ${JSON.stringify(nextVitals)}::text::jsonb
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND id = ${encounter.id}::uuid
            `);
            syncedEncounterVitals = true;
          }

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'vitals.recorded',
              'vitals_entry',
              ${entry.id}::uuid,
              ${JSON.stringify({
                patient_id: data.patient_id,
                encounter_id: encounter?.id ?? null,
                fields: listRecordedVitalFields(data),
                synced_patient_weight: syncedPatientWeight,
                synced_encounter_vitals: syncedEncounterVitals,
              })}::text::jsonb
            )
          `);

          return {
            kind: 'ok' as const,
            entry,
            synced_patient_weight: syncedPatientWeight,
            synced_encounter_vitals: syncedEncounterVitals,
          };
        });

        if (outcome.kind === 'patient_not_found') {
          return c.json({ error: 'patient_not_found' }, 404);
        }
        if (outcome.kind === 'encounter_not_found') {
          return c.json({ error: 'encounter_not_found' }, 404);
        }

        return c.json(
          {
            ok: true,
            entry: outcome.entry,
            synced_patient_weight: outcome.synced_patient_weight,
            synced_encounter_vitals: outcome.synced_encounter_vitals,
          },
          201,
        );
      },
    );
  };
  return defineDockApi(manifest, build, { readableWhenOff: ['/patients/:patientId/entries'] });
}

export const api = createVitalsPanelApi();

// Port 1: events this dock consumes (empty for vitals-panel).
export const subscriptions: DockSubscriptions = {};
