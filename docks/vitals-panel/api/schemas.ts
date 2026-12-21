import { UuidSchema } from '@clinic-os/schemas';
import { z } from 'zod';

export const UuidParamSchema = UuidSchema;

export const RecordVitalsInputSchema = z
  .strictObject({
    patient_id: UuidSchema,
    encounter_id: UuidSchema.nullable().optional(),
    bp_sys: z.number().int().min(40).max(300).nullable().optional(),
    bp_dia: z.number().int().min(20).max(200).nullable().optional(),
    temp_f: z.number().min(85).max(115).nullable().optional(),
    weight_kg: z.number().positive().max(400).nullable().optional(),
    pulse: z.number().int().min(20).max(260).nullable().optional(),
    spo2: z.number().int().min(40).max(100).nullable().optional(),
    height_cm: z.number().positive().max(250).nullable().optional(),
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
  .refine((v) => v.bp_sys == null || v.bp_dia == null || v.bp_dia < v.bp_sys, {
    message: 'diastolic BP must be below systolic BP',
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
 * Merges newly recorded vitals into an encounter's `vitals` JSONB payload while keeping both
 * ConsultPage keys (`bp`, `temp_f`, `weight_kg`, `pulse`, `spo2`) and PatientsPage sparkline keys
 * (`bp_sys`, `bp_dia`, `height_cm`) synchronized.
 */
export function mergeEncounterVitals(
  existing: Record<string, unknown> | null | undefined,
  entry: Pick<
    VitalsEntryRecord,
    'bp_sys' | 'bp_dia' | 'temp_f' | 'weight_kg' | 'pulse' | 'spo2' | 'height_cm'
  >,
): Record<string, string | number> {
  const next: Record<string, string | number> = {};
  if (existing && typeof existing === 'object') {
    for (const [k, v] of Object.entries(existing)) {
      if (typeof v === 'string' || typeof v === 'number') {
        next[k] = v;
      }
    }
  }
  if (entry.bp_sys !== null) next.bp_sys = entry.bp_sys;
  if (entry.bp_dia !== null) next.bp_dia = entry.bp_dia;
  if (entry.bp_sys !== null && entry.bp_dia !== null) {
    next.bp = `${entry.bp_sys}/${entry.bp_dia}`;
  }
  if (entry.temp_f !== null) next.temp_f = entry.temp_f;
  if (entry.weight_kg !== null) next.weight_kg = entry.weight_kg;
  if (entry.pulse !== null) next.pulse = entry.pulse;
  if (entry.spo2 !== null) next.spo2 = entry.spo2;
  if (entry.height_cm !== null) next.height_cm = entry.height_cm;
  return next;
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
