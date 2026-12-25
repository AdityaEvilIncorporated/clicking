import { mergeVitals, readVitals, UuidSchema } from '@clinic-os/schemas';
import { z } from 'zod';

export const UuidParamSchema = UuidSchema;

export const RecordVitalsInputSchema = z
  .strictObject({
    patient_id: UuidSchema,
    encounter_id: UuidSchema.nullable().optional(),
    bp_sys: z.number().int().min(40).max(300).nullable().optional(),
    bp_dia: z.number().int().min(20).max(200).nullable().optional(),
    temp_f: z.number().min(85).max(115).nullable().optional(),
    weight_kg: z.number().min(0.1).max(400).nullable().optional(),
    pulse: z.number().int().min(20).max(260).nullable().optional(),
    spo2: z.number().int().min(40).max(100).nullable().optional(),
    height_cm: z.number().min(0.1).max(250).nullable().optional(),
  })
  .refine(
    (v) =>
      v.bp_sys != null ||
      v.bp_dia != null ||
      v.temp_f != null ||
      v.weight_kg != null ||
      v.pulse != null ||
      v.spo2 != null ||
      v.height_cm != null,
    {
      message: 'at least one vital sign must be provided',
      path: ['bp_sys'],
    },
  )
  .refine((v) => (v.bp_sys == null) === (v.bp_dia == null), {
    message: 'Type both BP numbers, like 120 and 80.',
    path: ['bp_dia'],
  })
  .refine((v) => v.bp_sys == null || v.bp_dia == null || v.bp_dia < v.bp_sys, {
    message: 'The second BP number must be below the first.',
    path: ['bp_dia'],
  });

export type RecordVitalsInput = z.infer<typeof RecordVitalsInputSchema>;

export interface VitalsEntryRecord {
  id: string;
  clinic_id: string;
  patient_id: string;
  encounter_id: string | null;
  bp_sys: number | null;
  bp_dia: number | null;
  temp_f: number | null;
  weight_kg: number | null;
  pulse: number | null;
  spo2: number | null;
  height_cm: number | null;
  recorded_by: string | null;
  recorded_at: string;
}

export interface VitalsSparklines {
  weight_kg: number[];
  temp_f: number[];
  bp_sys: number[];
  pulse: number[];
  spo2: number[];
}

export function buildVitalsSparklines(entries: readonly VitalsEntryRecord[]): VitalsSparklines {
  const weight_kg: number[] = [];
  const temp_f: number[] = [];
  const bp_sys: number[] = [];
  const pulse: number[] = [];
  const spo2: number[] = [];

  for (const e of entries) {
    if (e.weight_kg !== null) weight_kg.push(e.weight_kg);
    if (e.temp_f !== null) temp_f.push(e.temp_f);
    if (e.bp_sys !== null) bp_sys.push(e.bp_sys);
    if (e.pulse !== null) pulse.push(e.pulse);
    if (e.spo2 !== null) spo2.push(e.spo2);
  }

  return { weight_kg, temp_f, bp_sys, pulse, spo2 };
}

/**
 * Adds a new entry to a visit's saved vitals. This feature's own table keeps short column names;
 * the visit is saved only in the shared shape (`VitalsSchema`).
 */
export function mergeEncounterVitals(
  existing: Record<string, unknown> | null | undefined,
  entry: Pick<
    VitalsEntryRecord,
    'bp_sys' | 'bp_dia' | 'temp_f' | 'weight_kg' | 'pulse' | 'spo2' | 'height_cm'
  >,
): Record<string, unknown> {
  const hasBp = entry.bp_sys !== null && entry.bp_dia !== null;
  return mergeVitals(existing, {
    // Not measured now: what the visit already has stays.
    ...(hasBp ? { bp_systolic: entry.bp_sys, bp_diastolic: entry.bp_dia } : {}),
    ...(entry.temp_f !== null ? { temperature_f: entry.temp_f } : {}),
    ...(entry.weight_kg !== null ? { weight_kg: entry.weight_kg } : {}),
    ...(entry.pulse !== null ? { pulse_bpm: entry.pulse } : {}),
    ...(entry.spo2 !== null ? { spo2_pct: entry.spo2 } : {}),
    ...(entry.height_cm !== null ? { height_cm: entry.height_cm } : {}),
  });
}

/** What is written on the visit itself and is not in one of the visit's entries, or null. */
export function visitReading(
  clinicId: string,
  visit: { id: string; patient_id: string; vitals: unknown; created_at: string },
  entries: readonly VitalsEntryRecord[],
): VitalsEntryRecord | null {
  const { vitals } = readVitals(visit.vitals);
  const own = entries.filter((e) => e.encounter_id === visit.id);
  type Field = Exclude<keyof RecordVitalsInput, 'patient_id' | 'encounter_id'>;
  const onlyHere = (field: Field, value: number | null | undefined): number | null =>
    value == null || own.some((e) => e[field] === value) ? null : value;
  // Both BP numbers belong together, also when only one of them was corrected.
  const sameBp = own.some(
    (e) => e.bp_sys === vitals.bp_systolic && e.bp_dia === vitals.bp_diastolic,
  );
  const reading = {
    bp_sys: sameBp ? null : (vitals.bp_systolic ?? null),
    bp_dia: sameBp ? null : (vitals.bp_diastolic ?? null),
    temp_f: onlyHere('temp_f', vitals.temperature_f),
    weight_kg: onlyHere('weight_kg', vitals.weight_kg),
    pulse: onlyHere('pulse', vitals.pulse_bpm),
    spo2: onlyHere('spo2', vitals.spo2_pct),
    height_cm: onlyHere('height_cm', vitals.height_cm),
  };
  if (Object.values(reading).every((v) => v === null)) return null;
  return {
    id: visit.id,
    clinic_id: clinicId,
    patient_id: visit.patient_id,
    encounter_id: visit.id,
    ...reading,
    recorded_by: null,
    recorded_at: visit.created_at,
  };
}

export function listRecordedVitalFields(input: RecordVitalsInput): string[] {
  const fields: string[] = [];
  if (input.bp_sys != null) fields.push('bp_sys');
  if (input.bp_dia != null) fields.push('bp_dia');
  if (input.temp_f != null) fields.push('temp_f');
  if (input.weight_kg != null) fields.push('weight_kg');
  if (input.pulse != null) fields.push('pulse');
  if (input.spo2 != null) fields.push('spo2');
  if (input.height_cm != null) fields.push('height_cm');
  return fields;
}

export function computeBmi(weightKg: number | null, heightCm: number | null): number | null {
  if (weightKg === null || heightCm === null || weightKg <= 0 || heightCm <= 0) return null;
  const heightM = heightCm / 100;
  return Math.round((weightKg / (heightM * heightM)) * 10) / 10;
}

export function formatBpReading(bpSys: number | null, bpDia: number | null): string | null {
  if (bpSys !== null && bpDia !== null) return `${bpSys}/${bpDia}`;
  if (bpSys !== null) return `${bpSys}/—`;
  if (bpDia !== null) return `—/${bpDia}`;
  return null;
}
