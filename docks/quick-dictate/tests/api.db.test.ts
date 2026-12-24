import { createClinicDbRouter, createDb } from '@clinic-os/db';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { createDbEntitlements, type DockEnv } from '@clinic-os/dock-sdk/server';
import { CONSENT_NOTICE_VERSION, type Role } from '@clinic-os/schemas';
import { createDockApi } from '@clinic-os/station/server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api } from '../api';
import { manifest, settings } from '../manifest';

/*
 * T-065 over the real patient DB (SQL repo through the router, RLS, has_dock): who may dictate, and
 * that the latest voice consent is read for every clip. The AI is the mock provider.
 */

const s = openStack();
const control = createDb(CONTROL_APP_URL, { max: 2 });
const router = createClinicDbRouter({
  control: control.db,
  defaultPatientDatabaseUrl: PATIENT_APP_URL,
  encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
});
let w: World;

function as(c: World['a'], role: Role = 'doctor') {
  const app = new Hono<DockEnv>();
  app.use('*', async (ctx, next) => {
    ctx.set('clinic', { userId: c.doctorId, clinicId: c.clinicId });
    ctx.set('role', role);
    await next();
  });
  app.route(
    '/',
    createDockApi({
      docks: [{ manifest, settings, api }],
      entitlements: createDbEntitlements(control.db),
      clinicDb: router,
    }),
  );
  return app;
}
const dictate = (app: Hono<DockEnv>, encounterId: string) =>
  app.request(
    `/api/d/quick-dictate/encounters/${encounterId}/dictate?durationMs=3000`,
    {
      method: 'POST',
      headers: { 'content-type': 'audio/webm' },
      body: new TextEncoder().encode('SYNTHAUDIO'),
    },
    { AI_MODE: 'mock' },
  );
const recordConsent = (
  granted: boolean,
  purpose = 'ambient_recording',
  version = CONSENT_NOTICE_VERSION,
) =>
  s.patient`INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
            VALUES (${w.a.clinicId}, ${w.a.patientId}, ${purpose}, ${granted}, ${version}, 'en', ${w.a.ownerId})`;
const clipCount = async () =>
  (
    await s.patient`SELECT count(*)::int AS n FROM dk_quick_dictate_clips WHERE clinic_id = ${w.a.clinicId}`
  )[0]?.n as number;

beforeAll(async () => {
  w = await buildWorld(s);
  for (const c of [w.a, w.b]) {
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                    VALUES (${c.clinicId}, 'quick-dictate', true, 'override')
                    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
  }
});
afterAll(async () => {
  await Promise.all([s.end(), router.close(), control.sql.end()]);
});

describe('quick-dictate consent over the real database', () => {
  it('takes a clip with consent granted, even with the ambient scribe gate off', async () => {
    // buildWorld leaves clinic_scribe_settings.live = false: dictation has no scribe gate.
    expect((await dictate(as(w.a), w.a.encounterId)).status).toBe(200);
    expect((await dictate(as(w.a, 'owner'), w.a.encounterId)).status).toBe(200);
    expect(await clipCount()).toBe(2);
  });

  it('refuses receptionists and nurses', async () => {
    const before = await clipCount();
    for (const role of ['receptionist', 'nurse'] as const) {
      const res = await dictate(as(w.a, role), w.a.encounterId);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'role_not_allowed' });
    }
    expect(await clipCount()).toBe(before);
  });

  it("refuses another clinic's encounter", async () => {
    const res = await dictate(as(w.b), w.a.encounterId);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'encounter_not_found' });
  });

  it('a withdrawal stops the next clip; repeat-last still works; agreeing again reopens it', async () => {
    const before = await clipCount();
    await recordConsent(false);
    await recordConsent(true, 'whatsapp_rx'); // another purpose never counts
    const res = await dictate(as(w.a), w.a.encounterId);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'consent_required' });
    expect(await clipCount()).toBe(before);

    const repeat = await as(w.a).request(
      `/api/d/quick-dictate/encounters/${w.a.encounterId}/repeat-last`,
      { method: 'POST' },
    );
    expect(repeat.status).not.toBe(403);

    // An agreement to an older notice doesn't count: the patient has to be asked again (T-093).
    await recordConsent(true, 'ambient_recording', '2025-01-v1');
    expect((await dictate(as(w.a), w.a.encounterId)).status).toBe(403);
    await recordConsent(true);
    expect((await dictate(as(w.a), w.a.encounterId)).status).toBe(200);
  });
});
