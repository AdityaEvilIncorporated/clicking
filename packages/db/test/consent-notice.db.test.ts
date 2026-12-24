import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, buildWorld, openStack, type World } from './world';

/* T-138: the one place in SQL that says whether a patient agrees (patient 0027). */

const s = openStack();
let w: World;
beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await s.end();
});

const says = (granted: boolean, version: string, at: string) => s.patient`
  INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by, recorded_at)
  VALUES (${w.a.clinicId}, ${w.a.patientId}, 'whatsapp_rx', ${granted}, ${version}, 'hi', ${w.a.ownerId}, ${at})`;
const latest = (clinicId = w.a.clinicId, patientId = w.a.patientId, purpose = 'whatsapp_rx') =>
  asRole(s.patientApp, { userId: w.a.ownerId, clinicId: w.a.clinicId }, async (q) => [
    ...(await q`SELECT * FROM app.latest_consent(${clinicId}, ${patientId}, ${purpose})`),
  ]);

describe('the consent rule in SQL', () => {
  it('uses the same notice version as the screens', async () => {
    const [row] = await s.patient`SELECT app.consent_notice_version() AS version`;
    expect(row?.version).toBe(CONSENT_NOTICE_VERSION);
  });

  it('counts only the latest answer, and only a yes to the notice in use', async () => {
    expect(await latest()).toEqual([]);
    await says(true, CONSENT_NOTICE_VERSION, '2026-12-24T01:00:00Z');
    expect(await latest()).toEqual([{ agreed: true, language: 'hi' }]);
    await says(true, '2026-12-v1', '2026-12-24T02:00:00Z');
    expect(await latest()).toEqual([{ agreed: false, language: 'hi' }]);
    // Two answers at the same moment: the refusal wins.
    await says(true, CONSENT_NOTICE_VERSION, '2026-12-24T03:00:00Z');
    await says(false, CONSENT_NOTICE_VERSION, '2026-12-24T03:00:00Z');
    expect(await latest()).toEqual([{ agreed: false, language: 'hi' }]);
  });

  it("shows nothing of another clinic's patients", async () => {
    expect(await latest(w.b.clinicId, w.b.patientId, 'ambient_recording')).toEqual([]);
    expect(await latest(w.a.clinicId, w.a.patientId, 'ambient_recording')).toHaveLength(1);
  });
});
