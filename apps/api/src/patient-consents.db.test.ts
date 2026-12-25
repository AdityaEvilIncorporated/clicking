import { randomUUID } from 'node:crypto';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import type { AuthenticatedContext } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import type { MiddlewareHandler } from 'hono';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './index';

/* T-093: consent on the patient's record, through the real API with the voice docks mounted. */

const s = openStack();
const storage = createMemoryStorage();
let w: World;
let a: ClinicWorld;

beforeEach(async () => {
  w = await buildWorld(s);
  a = w.a;
  for (const c of [w.a, w.b]) {
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${c.clinicId}, 'ambient-scribe', true, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
    await refreshMirror(s, c.clinicId);
  }
  const [run] = await s.control`
    INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
                                  predicted_rows, hallucinated_rows, pipeline_version, report_sha256)
    VALUES (${a.clinicId}, 'owner_clips', 'vertex', 'vertex_mumbai', 30, 60, 1, 2, 61, 0, 'test',
            ${'0'.repeat(64)})
    RETURNING id`;
  await s.control`UPDATE clinic_scribe_settings SET live = true, eval_run_id = ${run?.id as string}
                   WHERE clinic_id = ${a.clinicId}`;
});
afterAll(async () => {
  await s.end();
});

function appFor(clinic: ClinicWorld, role: 'owner' | 'receptionist' = 'owner') {
  const auth: MiddlewareHandler = async (c, next) => {
    const session: AuthenticatedContext = {
      user: {
        id: clinic.ownerId,
        email: 'owner@example.test',
        full_name: 'Test Owner',
        is_super_admin: false,
        two_factor_enabled: false,
      },
      memberships: [
        {
          clinic_id: clinic.clinicId,
          clinic_name: 'Test Clinic',
          clinic_slug: 'test-clinic',
          city: 'Testpur',
          role,
        },
      ],
      activeClinicId: clinic.clinicId,
      activeRole: role,
    };
    c.set('session', session);
    c.set('clinic', { userId: clinic.ownerId, clinicId: clinic.clinicId });
    c.set('role', role);
    await next();
  };
  return createApp({
    databases: {
      controlUrl: CONTROL_APP_URL,
      defaultPatientUrl: PATIENT_APP_URL,
      encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    },
    auth,
    storage,
  });
}

interface Row {
  purpose: string;
  granted: boolean;
  language: string;
  notice_version: string;
  recorded_at: string;
  recorded_by_name: string | null;
}

const consentsOf = async (clinic: ClinicWorld, patientId = clinic.patientId) => {
  const res = await appFor(clinic).request(`/api/patients/${patientId}/consents`);
  return { status: res.status, rows: ((await res.json()) as { consents?: Row[] }).consents ?? [] };
};
const answer = (clinic: ClinicWorld, body: object, patientId = clinic.patientId) =>
  appFor(clinic, 'receptionist').request(`/api/patients/${patientId}/consents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      purpose: 'ambient_recording',
      language: 'en',
      notice_version: CONSENT_NOTICE_VERSION,
      ...body,
    }),
  });

describe("consent on a patient's record", () => {
  it('shows every answer with its language, notice and recorder, and only adds rows', async () => {
    const before = (await consentsOf(a)).rows;
    const [owner] = await s.control`SELECT full_name FROM users WHERE id = ${a.ownerId}`;
    expect(before).toEqual([
      expect.objectContaining({
        purpose: 'ambient_recording',
        granted: true,
        language: 'en',
        notice_version: CONSENT_NOTICE_VERSION,
        recorded_by_name: owner?.full_name as string,
      }),
    ]);

    expect((await answer(a, { granted: false })).status).toBe(201);
    expect((await answer(a, { granted: true, language: 'hi' })).status).toBe(201);
    const whatsapp = { purpose: 'whatsapp_rx', granted: true };
    expect((await answer(a, whatsapp)).status).toBe(201);

    const { rows } = await consentsOf(a);
    expect(rows.map((r) => [r.purpose, r.granted, r.language])).toEqual([
      ['whatsapp_rx', true, 'en'],
      ['ambient_recording', true, 'hi'],
      ['ambient_recording', false, 'en'],
      ['ambient_recording', true, 'en'],
    ]);
    expect(rows.slice(3)).toEqual(before);

    const audit = await s.patient`
      SELECT action, actor_user_id, metadata FROM audit_logs
       WHERE entity_id = ${a.patientId} AND action LIKE 'consent.%' ORDER BY occurred_at`;
    expect(audit.map((r) => r.action as string)).toEqual([
      'consent.refused',
      'consent.agreed',
      'consent.agreed',
    ]);
    expect(audit[0]).toMatchObject({
      actor_user_id: a.ownerId,
      metadata: { purpose: 'ambient_recording', notice_version: CONSENT_NOTICE_VERSION },
    });
  });

  it('takes an agreement only to the notice in use, and a withdrawal of any', async () => {
    const old = { notice_version: '2025-01-v1' };
    const res = await answer(a, { granted: true, ...old });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'NOTICE_OUTDATED' });
    expect((await consentsOf(a)).rows).toHaveLength(1);
    expect((await answer(a, { granted: false, ...old })).status).toBe(201);
    for (const bad of [{ granted: null }, { granted: true, purpose: 'abdm_share' }, {}]) {
      expect((await answer(a, bad)).status).toBe(400);
    }
    expect((await consentsOf(a)).rows).toHaveLength(2);
  });

  it('lets the consultation page offer recording only after a yes to the notice in use (T-138)', async () => {
    const offered = async () => {
      const res = await appFor(a).request(`/api/consult/${a.encounterId}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { workspace: { ambient_consent_granted: boolean } };
      return body.workspace.ambient_consent_granted;
    };
    expect(await offered()).toBe(true);
    await s.patient`
      INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by, recorded_at)
      VALUES (${a.clinicId}, ${a.patientId}, 'ambient_recording', true, '2026-12-v1', 'en', ${a.ownerId}, clock_timestamp())`;
    expect(await offered()).toBe(false);
    expect((await answer(a, { granted: true })).status).toBe(201);
    expect(await offered()).toBe(true);
    expect((await answer(a, { granted: false })).status).toBe(201);
    expect(await offered()).toBe(false);
  });

  it('keeps clinics apart, also when their patients share a phone number', async () => {
    await s.patient`
      UPDATE patients SET phone = (SELECT phone FROM patients WHERE id = ${a.patientId})
       WHERE id = ${w.b.patientId}`;
    const inB = (await consentsOf(w.b)).rows;
    expect((await answer(a, { granted: false })).status).toBe(201);
    expect((await consentsOf(w.b)).rows).toEqual(inB);

    expect((await consentsOf(a, w.b.patientId)).status).toBe(404);
    expect((await answer(a, { granted: false }, w.b.patientId)).status).toBe(404);
    expect((await consentsOf(w.b)).rows).toEqual(inB);
  });

  it('a withdrawal stops a running recording, deletes its audio and refuses a new one', async () => {
    const app = appFor(a);
    const chunk = (session: string, seq: number) =>
      app.request(`/api/d/ambient-scribe/encounters/${a.encounterId}/chunks`, {
        method: 'POST',
        headers: {
          'content-type': 'audio/webm',
          'x-scribe-session': session,
          'x-scribe-seq': String(seq),
        },
        body: new TextEncoder().encode('SYNTHAUDIO'),
      });
    const audio = () => storage.list(`scribe-audio/${a.clinicId}/`);
    const running = randomUUID();
    expect((await chunk(running, 0)).status).toBe(201);
    expect(await audio()).not.toEqual([]);

    expect((await answer(a, { granted: false })).status).toBe(201);
    const next = await chunk(running, 1);
    expect(next.status).toBe(403);
    expect(await next.json()).toEqual({ error: 'consent_required', wiped: true });
    expect(await audio()).toEqual([]);
    expect((await chunk(randomUUID(), 0)).status).toBe(403);

    expect((await answer(a, { granted: true })).status).toBe(201);
    expect((await chunk(running, 2)).status).toBe(409);
    expect((await chunk(randomUUID(), 0)).status).toBe(201);
  });
});
