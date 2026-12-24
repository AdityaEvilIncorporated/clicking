import {
  createDockRouter,
  createStaticEntitlements,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { api, subscriptions } from '../api';
import {
  buildVitalsSparklines,
  computeBmi,
  formatBpReading,
  listRecordedVitalFields,
  mergeEncounterVitals,
  RecordVitalsInputSchema,
  type VitalsEntryRecord,
} from '../api/schemas';

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const USER = '00000000-0000-4000-8000-0000000000d1';
const PATIENT = '00000000-0000-4000-8000-000000001001';

function makeApp(
  enabled: string[],
  role: 'owner' | 'doctor' | 'nurse' | 'receptionist' | null = 'doctor',
) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    if (role !== null) {
      c.set('clinic', { clinicId: CLINIC, userId: USER });
      c.set('role', role);
    }
    await next();
  });
  app.route('/api/d/vitals-panel', createDockRouter(api, createStaticEntitlements({ enabled })));
  return app;
}

const sampleEntries: VitalsEntryRecord[] = [
  {
    id: '00000000-0000-4000-8000-000000002001',
    clinic_id: CLINIC,
    patient_id: PATIENT,
    encounter_id: null,
    bp_sys: 128,
    bp_dia: 84,
    temp_f: 99.4,
    weight_kg: 18.2,
    pulse: 102,
    spo2: 98,
    height_cm: 108,
    recorded_by: USER,
    recorded_at: '2026-12-19T08:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000002002',
    clinic_id: CLINIC,
    patient_id: PATIENT,
    encounter_id: null,
    bp_sys: 118,
    bp_dia: 76,
    temp_f: 98.4,
    weight_kg: 18.5,
    pulse: 94,
    spo2: 99,
    height_cm: null,
    recorded_by: USER,
    recorded_at: '2026-12-21T08:00:00.000Z',
  },
];

describe('vitals-panel schemas and helpers', () => {
  it('validates vitals payloads and rejects empty or inverted BP values', () => {
    expect(
      RecordVitalsInputSchema.safeParse({
        patient_id: PATIENT,
        bp_sys: 120,
        bp_dia: 80,
        weight_kg: 18.5,
      }).success,
    ).toBe(true);

    expect(RecordVitalsInputSchema.safeParse({ patient_id: PATIENT }).success).toBe(false);
    expect(
      RecordVitalsInputSchema.safeParse({
        patient_id: PATIENT,
        bp_sys: 80,
        bp_dia: 120,
      }).success,
    ).toBe(false);
    expect(
      RecordVitalsInputSchema.safeParse({
        patient_id: PATIENT,
        weight_kg: -2,
      }).success,
    ).toBe(false);
  });

  it('rejects weights and heights that would round to zero in the database', () => {
    for (const field of ['weight_kg', 'height_cm']) {
      expect(
        RecordVitalsInputSchema.safeParse({
          patient_id: '11111111-1111-4111-8111-111111111111',
          [field]: 0.004,
        }).success,
      ).toBe(false);
      expect(
        RecordVitalsInputSchema.safeParse({
          patient_id: '11111111-1111-4111-8111-111111111111',
          [field]: 0.1,
        }).success,
      ).toBe(true);
    }
  });

  it('builds chronological sparkline series, merges encounter vitals, and computes BMI', () => {
    expect(buildVitalsSparklines(sampleEntries)).toEqual({
      weight_kg: [18.2, 18.5],
      temp_f: [99.4, 98.4],
      bp_sys: [128, 118],
      pulse: [102, 94],
      spo2: [98, 99],
    });

    expect(
      mergeEncounterVitals(
        { note_legacy: 'ok', bp: '130/85' },
        {
          bp_sys: 120,
          bp_dia: 80,
          temp_f: 98.6,
          weight_kg: 18.5,
          pulse: 92,
          spo2: 99,
          height_cm: 108,
        },
      ),
    ).toEqual({
      note_legacy: 'ok',
      bp_systolic: 120,
      bp_diastolic: 80,
      temperature_f: 98.6,
      weight_kg: 18.5,
      pulse_bpm: 92,
      spo2_pct: 99,
      height_cm: 108,
    });

    expect(computeBmi(62, 168)).toBe(22);
    expect(computeBmi(null, 168)).toBeNull();
    expect(formatBpReading(120, 80)).toBe('120/80');
    expect(formatBpReading(null, null)).toBeNull();
    expect(
      listRecordedVitalFields({
        patient_id: PATIENT,
        weight_kg: 18.5,
        spo2: 99,
      }),
    ).toEqual(['weight_kg', 'spo2']);
  });
});

describe('vitals-panel API gating and validation', () => {
  it('exports an empty subscriptions map', () => {
    expect(subscriptions).toEqual({});
  });

  it('returns 401 without session context', async () => {
    const res = await makeApp(['vitals-panel'], null).request('/api/d/vitals-panel');
    expect(res.status).toBe(401);
  });

  it('returns 403 when the dock is disabled for the clinic', async () => {
    const res = await makeApp([], 'doctor').request('/api/d/vitals-panel');
    expect(res.status).toBe(403);
  });

  it('returns 200 on health route when enabled and validates UUID params & body', async () => {
    const doc = makeApp(['vitals-panel'], 'doctor');
    const health = await doc.request('/api/d/vitals-panel');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ dock: 'vitals-panel', ok: true });

    expect((await doc.request('/api/d/vitals-panel/patients/not-a-uuid/entries')).status).toBe(400);
    expect((await doc.request('/api/d/vitals-panel/encounters/not-a-uuid/summary')).status).toBe(
      400,
    );
    expect(
      (
        await doc.request('/api/d/vitals-panel/entries', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ patient_id: PATIENT }),
        })
      ).status,
    ).toBe(400);
  });
});
