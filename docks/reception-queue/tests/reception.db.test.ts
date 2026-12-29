import { createDbEntitlements, createDockRouter, type DockEnv } from '@clinic-os/dock-sdk/server';
import { buildWorld, openStack, type World } from '@clinic-os/db/testing';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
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
        vitals: { bp_systolic: 142, bp_diastolic: 88, pulse_bpm: 84, weight_kg: 71.5 },
        fee_status: 'upi',
        fee_amount_paise: 50000,
        consent: {
          ambient_recording: false,
          whatsapp_rx: true,
          language: 'en',
          notice_version: CONSENT_NOTICE_VERSION,
        },
      }),
    });
    expect(chk1.status).toBe(201);
    const body1 = (await chk1.json()) as {
      encounter_id: string;
      patient_id: string;
      token_number: number;
    };

    // The desk's vitals are saved in the one shape, and the dose checks read the weight.
    const [saved] = await s.patient`
      SELECT e.vitals, p.weight_kg FROM encounters e JOIN patients p ON p.id = e.patient_id
       WHERE e.id = ${body1.encounter_id}`;
    expect(saved?.vitals).toEqual({
      bp_systolic: 142,
      bp_diastolic: 88,
      pulse_bpm: 84,
      weight_kg: 71.5,
    });
    expect(Number(saved?.weight_kg)).toBe(71.5);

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
          notice_version: CONSENT_NOTICE_VERSION,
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
    const searchJson = (await searchRes.json()) as {
      patients: { full_name: string; patient_code: string }[];
    };
    expect(searchJson.patients.map((p) => p.full_name)).toEqual([
      'Test Ramesh Family',
      'Test Sunita Family',
    ]);
    expect(searchJson.patients.every((p) => /^[A-Z0-9]{1,6}-\d{4,}$/.test(p.patient_code))).toBe(
      true,
    );

    const firstCode = searchJson.patients[0]?.patient_code ?? '';
    // Search by Patient ID finds the matching patient directly.
    const byCode = await clinicApp.request('/api/d/reception-queue/patients/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: firstCode }),
    });
    expect(byCode.status).toBe(200);
    expect(
      ((await byCode.json()) as { patients: { patient_code: string }[] }).patients[0]?.patient_code,
    ).toBe(firstCode);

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
      waiting: { encounter_id: string; patient_code: string }[];
      print_tray: { prescription_id: string; patient_code: string }[];
    };
    expect(stateAfterReorder.waiting.map((wRow) => wRow.encounter_id)).toEqual([
      body2.encounter_id,
      body1.encounter_id,
    ]);
    expect(
      stateAfterReorder.waiting.every((row) => /^[A-Z0-9]{1,6}-\d{4,}$/.test(row.patient_code)),
    ).toBe(true);
    expect(
      stateAfterReorder.print_tray.every((row) => /^[A-Z0-9]{1,6}-\d{4,}$/.test(row.patient_code)),
    ).toBe(true);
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
    const comeBack = async (allergies?: object[], allergies_shown?: string[]) => {
      const res = await app.request('/api/d/reception-queue/check-in', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          patient_id: w.b.patientId,
          consent: { ambient_recording: false },
          ...(allergies ? { allergies, allergies_shown } : {}),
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
    // A doctor adds one after the form was opened: the form never showed it, so it stays.
    const latex = { substance: 'Latex', reaction: 'Swelling', severity: 'severe' };
    await s.patient`
      UPDATE patients SET allergies = ${s.patient.json([penicillin, dust, latex])}
       WHERE id = ${w.b.patientId}`;
    expect(await comeBack([dust], ['Penicillin', 'Dust'])).toEqual([dust, latex]);
    // Without the names shown, nothing can be told apart, so nothing is removed.
    expect(await comeBack([])).toEqual([dust, latex]);
  });

  describe('consent at check-in', () => {
    const PHONE = '+919811100093';
    type Answers = Record<string, { granted: boolean; notice_version: string } | null>;
    interface State {
      waiting: { patient_id: string; consent_ambient: boolean; consent_whatsapp: boolean }[];
    }
    const api = (c: World['a']) => {
      const app = appFor(c.clinicId, c.ownerId);
      const post = async <T>(path: string, body: object, status: number) => {
        const res = await app.request(`/api/d/reception-queue/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(status);
        return (await res.json()) as T;
      };
      return {
        arrive: (who: object, consent: object) =>
          post<{ patient_id: string }>(
            'check-in',
            { ...who, consent: { notice_version: CONSENT_NOTICE_VERSION, ...consent } },
            201,
          ),
        find: async (id: string) =>
          (
            await post<{ patients: { id: string; consents: Answers }[] }>(
              'patients/search',
              { q: PHONE },
              200,
            )
          ).patients.find((p) => p.id === id)?.consents,
        inQueue: async (id: string) => {
          const state = (await (await app.request('/api/d/reception-queue/state')).json()) as State;
          return state.waiting.find((row) => row.patient_id === id);
        },
        mayRecord: async (id: string) => {
          const res = await app.request(`/api/d/reception-queue/consent-status/${id}`);
          return ((await res.json()) as { can_record_audio: boolean }).can_record_audio;
        },
      };
    };
    const newcomer = (full_name: string) => ({ new_patient: { phone: PHONE, full_name } });
    const rowsOf = (patientId: string) => s.patient`
      SELECT purpose, granted, notice_version, language, recorded_by FROM consents
       WHERE patient_id = ${patientId} ORDER BY recorded_at, purpose`;

    it('writes a row for each answer and none for a question left open', async () => {
      const a = api(w.a);
      const { patient_id } = await a.arrive(newcomer('Test Consent One'), {
        ambient_recording: null,
        whatsapp_rx: null,
      });
      expect(await rowsOf(patient_id)).toEqual([]);
      expect(await a.find(patient_id)).toEqual({ ambient_recording: null, whatsapp_rx: null });
      expect(await a.mayRecord(patient_id)).toBe(false);
      expect(await a.inQueue(patient_id)).toMatchObject({
        consent_ambient: false,
        consent_whatsapp: false,
      });

      await a.arrive({ patient_id }, { ambient_recording: true, language: 'hi' });
      const agreed = {
        purpose: 'ambient_recording',
        granted: true,
        notice_version: CONSENT_NOTICE_VERSION,
        language: 'hi',
        recorded_by: w.a.ownerId,
      };
      expect(await rowsOf(patient_id)).toEqual([agreed]);

      // Back on a busy day, nobody asks: the answer on file stands.
      await a.arrive({ patient_id }, {});
      expect(await rowsOf(patient_id)).toEqual([agreed]);
      expect(await a.mayRecord(patient_id)).toBe(true);
      expect(await a.inQueue(patient_id)).toMatchObject({ consent_ambient: true });
      expect((await a.find(patient_id))?.ambient_recording).toMatchObject({ granted: true });

      // A change of mind is a new row, and the old one is untouched.
      await a.arrive({ patient_id }, { ambient_recording: false });
      expect(await rowsOf(patient_id)).toEqual([
        agreed,
        { ...agreed, granted: false, language: 'en' },
      ]);
      expect(await a.mayRecord(patient_id)).toBe(false);
    });

    it('does not count an agreement to an older notice', async () => {
      const a = api(w.a);
      const { patient_id } = await a.arrive(newcomer('Test Consent Two'), {
        ambient_recording: true,
        whatsapp_rx: true,
        notice_version: '2025-01-v1',
      });
      expect(await a.mayRecord(patient_id)).toBe(false);
      expect(await a.inQueue(patient_id)).toMatchObject({
        consent_ambient: false,
        consent_whatsapp: false,
      });
      expect((await a.find(patient_id))?.whatsapp_rx).toMatchObject({
        granted: true,
        notice_version: '2025-01-v1',
      });
    });

    it('saves a yes from a page that did not say which notice it showed, but does not count it', async () => {
      const a = api(w.a);
      const { patient_id } = await a.arrive(newcomer('Test Consent Three'), {
        ambient_recording: true,
        notice_version: undefined,
      });
      expect(await a.mayRecord(patient_id)).toBe(false);
      expect((await a.find(patient_id))?.ambient_recording).toMatchObject({
        granted: true,
        notice_version: 'not reported',
      });
    });

    it('never names a notice version to the screen, which knows which words it shows', async () => {
      const res = await appFor(w.a.clinicId, w.a.ownerId).request('/api/d/reception-queue/state');
      const { settings } = (await res.json()) as { settings: Record<string, unknown> };
      expect(settings).toHaveProperty('token_prefix');
      expect(settings).not.toHaveProperty('consent_notice_version');
    });

    it('keeps two clinics apart when a patient of each has the same phone', async () => {
      const [a, b] = [api(w.a), api(w.b)];
      const yes = { ambient_recording: true, whatsapp_rx: true };
      const inA = (await a.arrive(newcomer('Test Same Phone'), yes)).patient_id;
      const inB = (await b.arrive(newcomer('Test Same Phone'), {})).patient_id;
      expect(await b.find(inB)).toEqual({ ambient_recording: null, whatsapp_rx: null });
      expect(await b.find(inA)).toBeUndefined();
      expect(await b.mayRecord(inA)).toBe(false);
      await b.arrive({ patient_id: inB }, { ambient_recording: false, whatsapp_rx: false });
      expect(await a.mayRecord(inA)).toBe(true);
      expect(await rowsOf(inA)).toHaveLength(2);
    });
  });
});
