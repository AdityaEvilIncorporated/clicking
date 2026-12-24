import { createDbEntitlements, createDockRouter, type DockEnv } from '@clinic-os/dock-sdk/server';
import { buildWorld, openStack, type World } from '@clinic-os/db/testing';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api } from '../api';

const s = openStack();
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
});

afterAll(async () => {
  await s.end();
});

function appFor(
  clinicId: string,
  userId: string,
  role: 'owner' | 'receptionist' | 'doctor' | 'nurse' = 'receptionist',
) {
  const app = new Hono<DockEnv>();
  const db = s.orm('patientApp');
  const controlDb = s.orm('controlApp');
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId, userId });
    c.set('role', role);
    c.set('db', db);
    await next();
  });
  app.route('/api/d/reception-queue', createDockRouter(api, createDbEntitlements(controlDb)));
  return app;
}

describe('reception-queue DB API end-to-end', () => {
  it('supports check-in, family lookup, consent gate, queue reorder, call-next, skip, and print tray', async () => {
    const clinicApp = appFor(w.a.clinicId, w.a.ownerId, 'owner');

    // 1. Check-in new patient with consent = false first, verify consent gate blocks audio.
    const chk1 = await clinicApp.request('/api/d/reception-queue/check-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        new_patient: {
          phone: '98201 44120',
          full_name: 'Test Ramesh Family',
          age_years: 62,
          sex: 'male',
          allergies: [{ substance: 'Penicillin', reaction: 'Rash', severity: 'moderate' }],
        },
        vitals: { bp_systolic: 142, bp_diastolic: 88, pulse_bpm: 84 },
        fee_status: 'upi',
        fee_amount_paise: 50000,
        consent: {
          ambient_recording: false,
          whatsapp_rx: true,
          language: 'en',
          notice_version: '2026-12-v1',
        },
      }),
    });
    expect(chk1.status).toBe(201);
    const body1 = (await chk1.json()) as {
      encounter_id: string;
      patient_id: string;
      token_number: number;
    };

    const gate1 = await clinicApp.request(
      `/api/d/reception-queue/consent-status/${body1.patient_id}`,
    );
    expect(await gate1.json()).toMatchObject({ can_record_audio: false });

    // 2. Check-in second family member sharing the same phone with ambient consent = true.
    const chk2 = await clinicApp.request('/api/d/reception-queue/check-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        new_patient: {
          phone: '+919820144120',
          full_name: 'Test Sunita Family',
          age_years: 58,
          sex: 'female',
        },
        fee_status: 'cash',
        consent: {
          ambient_recording: true,
          whatsapp_rx: true,
          language: 'hi',
          notice_version: '2026-12-v1',
        },
      }),
    });
    expect(chk2.status).toBe(201);
    const body2 = (await chk2.json()) as {
      encounter_id: string;
      patient_id: string;
      token_number: number;
    };

    // Family lookup returns both members sharing +919820144120.
    const searchRes = await clinicApp.request('/api/d/reception-queue/patients/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: '9820144120' }),
    });
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as { patients: { full_name: string }[] };
    expect(searchJson.patients.map((p) => p.full_name)).toEqual([
      'Test Ramesh Family',
      'Test Sunita Family',
    ]);

    // Gate for patient 2 is true.
    const gate2 = await clinicApp.request(
      `/api/d/reception-queue/consent-status/${body2.patient_id}`,
    );
    expect(await gate2.json()).toMatchObject({ can_record_audio: true });

    // 3. Reorder queue: put body2 ahead of body1.
    const reorderRes = await clinicApp.request('/api/d/reception-queue/queue/reorder', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ordered_encounter_ids: [body2.encounter_id, body1.encounter_id] }),
    });
    expect(reorderRes.status).toBe(200);

    const stateAfterReorder = (await (
      await clinicApp.request('/api/d/reception-queue/state')
    ).json()) as {
      waiting: { encounter_id: string }[];
      print_tray: { prescription_id: string }[];
    };
    expect(stateAfterReorder.waiting.map((wRow) => wRow.encounter_id)).toEqual([
      body2.encounter_id,
      body1.encounter_id,
    ]);
    // world.ts seeds one approved prescription for Clinic A; it appears in Ready to Print.
    expect(
      stateAfterReorder.print_tray.some((t) => t.prescription_id === w.a.approvedPrescriptionId),
    ).toBe(true);

    // 4. Clinic B cannot call-next on Clinic A's encounter.
    const clinicBApp = appFor(w.b.clinicId, w.b.ownerId, 'owner');
    const crossRes = await clinicBApp.request(
      `/api/d/reception-queue/queue/${body2.encounter_id}/call-next`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    );
    expect(crossRes.status).toBe(404);

    // 5. Call next moves body2 to in_consult; skip moves body1 out of waiting.
    const callRes = await clinicApp.request(
      `/api/d/reception-queue/queue/${body2.encounter_id}/call-next`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ doctor_id: w.a.doctorId }),
      },
    );
    expect(callRes.status).toBe(200);

    const skipRes = await clinicApp.request(
      `/api/d/reception-queue/queue/${body1.encounter_id}/skip`,
      { method: 'POST' },
    );
    expect(skipRes.status).toBe(200);

    // 6. WhatsApp + Printed on approved Rx tray.
    const waRes = await clinicApp.request(
      `/api/d/reception-queue/print-tray/${w.a.approvedPrescriptionId}/whatsapp`,
      { method: 'POST' },
    );
    expect(waRes.status).toBe(200);
    expect(await waRes.json()).toMatchObject({ ok: true });

    const printRes = await clinicApp.request(
      `/api/d/reception-queue/print-tray/${w.a.approvedPrescriptionId}/printed`,
      { method: 'POST' },
    );
    expect(printRes.status).toBe(200);
  });

  it('keeps the reaction and severity of allergies still listed when a patient comes back', async () => {
    const app = appFor(w.b.clinicId, w.b.ownerId);
    const penicillin = { substance: 'Penicillin', reaction: 'Rash', severity: 'severe' };
    const dust = { substance: 'Dust', reaction: null, severity: null };
    await s.patient`
      UPDATE patients SET allergies = ${s.patient.json([penicillin])} WHERE id = ${w.b.patientId}`;
    const comeBack = async (allergies?: object[]) => {
      const res = await app.request('/api/d/reception-queue/check-in', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          patient_id: w.b.patientId,
          consent: { ambient_recording: false },
          ...(allergies ? { allergies } : {}),
        }),
      });
      expect(res.status).toBe(201);
      const [row] = await s.patient`SELECT allergies FROM patients WHERE id = ${w.b.patientId}`;
      return row?.allergies as unknown;
    };
    expect(await comeBack()).toEqual([penicillin]);
    expect(await comeBack([{ ...penicillin, reaction: null, severity: null }, dust])).toEqual([
      penicillin,
      dust,
    ]);
    expect(await comeBack([dust])).toEqual([dust]);
  });
});
