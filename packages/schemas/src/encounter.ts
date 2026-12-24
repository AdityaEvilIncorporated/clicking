import { z } from 'zod';
import { TimestampSchema, UuidSchema } from './common';

/**
 * Every vital is optional and nullable: reception records what it measured. This is the only shape
 * vitals are saved and sent in; `readVitals` in ./vitals also understands older visits.
 */
export const VitalsSchema = z
  .strictObject({
    bp_systolic: z.number().int().min(40).max(300).nullable(),
    bp_diastolic: z.number().int().min(20).max(200).nullable(),
    pulse_bpm: z.number().int().min(20).max(260).nullable(),
    temperature_f: z.number().min(85).max(115).nullable(),
    spo2_pct: z.number().int().min(40).max(100).nullable(),
    weight_kg: z.number().min(0.1).max(400).nullable(),
    height_cm: z.number().min(0.1).max(250).nullable(),
    rbs_mg_dl: z.number().int().min(10).max(1000).nullable(),
  })
  .partial()
  .refine(
    (v) => v.bp_systolic == null || v.bp_diastolic == null || v.bp_diastolic < v.bp_systolic,
    { message: 'diastolic must be below systolic', path: ['bp_diastolic'] },
  )
  .refine((v) => (v.bp_systolic == null) === (v.bp_diastolic == null), {
    message: 'record systolic and diastolic together',
    path: ['bp_diastolic'],
  });
export type Vitals = z.infer<typeof VitalsSchema>;

export const EncounterStatusSchema = z.enum([
  'waiting',
  'in_consult',
  'completed',
  'skipped',
  'cancelled',
]);
export type EncounterStatus = z.infer<typeof EncounterStatusSchema>;

export const EncounterSchema = z
  .strictObject({
    id: UuidSchema,
    clinic_id: UuidSchema,
    patient_id: UuidSchema,
    doctor_id: UuidSchema.nullable(),
    token_number: z.number().int().positive(),
    status: EncounterStatusSchema,
    /** Position in the live queue; null once the patient has left it. */
    queue_position: z.number().int().min(0).nullable(),
    vitals: VitalsSchema,
    created_at: TimestampSchema,
  })
  .refine((e) => e.status === 'waiting' || e.queue_position === null, {
    message: 'only waiting encounters have a queue_position',
    path: ['queue_position'],
  })
  .refine((e) => (e.status !== 'in_consult' && e.status !== 'completed') || e.doctor_id !== null, {
    message: 'an encounter in consult or completed needs a doctor_id',
    path: ['doctor_id'],
  });
export type Encounter = z.infer<typeof EncounterSchema>;
