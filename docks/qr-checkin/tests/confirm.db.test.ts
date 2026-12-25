import { createStaticEntitlements } from '@clinic-os/dock-sdk';
import { createDockRouter, type DockVariables } from '@clinic-os/dock-sdk/server';
import { asRole, buildWorld, openStack, refreshMirror, type World } from '@clinic-os/db/testing';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api } from '../api';

/*
 * T-081: reception turns an unverified QR check-in into a visit, on a real Postgres with RLS.
 * Consent rows appear only here, only for what the visitor ticked and reception confirmed.
 */

const s = openStack();
const db = s.orm('patientApp') as unknown as NonNullable<DockVariables['db']>;
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
  for (const c of [w.a, w.b]) {
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                    VALUES (${c.clinicId}, 'qr-checkin', true, 'override')`;
    await refreshMirror(s, c.clinicId);
  }
});
afterAll(async () => {
  await s.end();
});

/** The dock API, signed in as a clinic's owner. */
function as(c: { clinicId: string; ownerId: string }) {
  const app = new Hono<{ Variables: DockVariables }>();
  app.use('*', async (ctx, next) => {
    ctx.set('clinic', { clinicId: c.clinicId, userId: c.ownerId });
    ctx.set('role', 'receptionist');
    ctx.set('db', db);
    await next();
  });
  app.route('/', createDockRouter(api, createStaticEntitlements({ enabled: ['qr-checkin'] })));
  return {
    get: async (path: string) => {
      const res = await app.request(path);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    },
    post: async (path: string, body: unknown = {}) => {
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    },
  };
}

/** A visitor's submission, through the same function the public route uses (no signed-in user). */
async function visitorSubmits(
  clinicId: string,
  v: {
    phone?: string;
    name?: string;
    whatsapp?: boolean;
    ambient?: boolean;
    notice?: string | null;
  } = {},
): Promise<string> {
  const [row] = await s.patientApp<{ token_number: number }[]>`
    SELECT token_number FROM app.public_qr_submit_checkin(
      ${clinicId}, ${v.phone ?? '+919811100011'}, ${v.name ?? 'Test Walk-in'}, 40, 'female', 'Fever',
      ${v.whatsapp ?? false}, ${v.ambient ?? false}, 'hi',
      ${v.notice === undefined ? CONSENT_NOTICE_VERSION : v.notice})`;
  const [sub] = await s.patient<{ id: string }[]>`
    SELECT id FROM dk_qr_checkin_submissions
     WHERE clinic_id = ${clinicId} AND token_number = ${row?.token_number ?? 0}`;
  if (!sub) throw new Error('submission not stored');
  return sub.id;
}

const consentsOf = (patientId: string) =>
  s.patient<{ purpose: string; granted: boolean; recorded_by: string; language: string }[]>`
    SELECT purpose, granted, recorded_by, language FROM consents
     WHERE patient_id = ${patientId} ORDER BY recorded_at, purpose`;

describe('reception confirms a QR check-in', () => {
  it('creates a new patient, a visit and only the confirmed consent', async () => {
    const id = await visitorSubmits(w.a.clinicId, { whatsapp: true, ambient: true });
    const res = await as(w.a).post(`/submissions/${id}/confirm`, {
      patientId: null,
      consents: { whatsapp_rx: true, ambient_recording: null },
    });
    expect(res.status).toBe(201);
    const patientId = String(res.body.patientId);

    const [patient] = await s.patient`
      SELECT clinic_id, full_name, age_years, sex, phone FROM patients WHERE id = ${patientId}`;
    expect(patient).toEqual({
      clinic_id: w.a.clinicId,
      full_name: 'Test Walk-in',
      age_years: 40,
      sex: 'female',
      phone: '+919811100011',
    });
    expect(await consentsOf(patientId)).toEqual([
      { purpose: 'whatsapp_rx', granted: true, recorded_by: w.a.ownerId, language: 'hi' },
    ]);
    const [enc] = await s.patient`
      SELECT patient_id, status, vitals, token_number FROM encounters
       WHERE id = ${String(res.body.encounterId)}`;
    expect(enc).toMatchObject({
      patient_id: patientId,
      status: 'waiting',
      vitals: { chief_complaint: 'Fever' },
    });
    expect(res.body.queueToken).toBe(`A-${String(enc?.token_number).padStart(2, '0')}`);
    const outbox = await s.patient`
      SELECT type FROM event_outbox
       WHERE idempotency_key = ${`qr-checkin:${String(res.body.encounterId)}`}`;
    expect(outbox).toEqual([{ type: 'encounter.created' }]);
  });

  it('matches an existing patient without changing the record or the consents on file', async () => {
    const [before] = await s.patient`SELECT * FROM patients WHERE id = ${w.a.patientId}`;
    const consentsBefore = await consentsOf(w.a.patientId);
    // Nothing ticked: must not count as withdrawing the recording consent already on file.
    const id = await visitorSubmits(w.a.clinicId, {
      phone: String(before?.phone),
      name: 'Different Typed Name',
    });

    const found = await as(w.a).post(`/submissions/${id}/candidates`, {});
    expect(found.body.candidates).toContainEqual(
      expect.objectContaining({ id: w.a.patientId, samePhone: true }),
    );

    const res = await as(w.a).post(`/submissions/${id}/confirm`, {
      patientId: w.a.patientId,
      consents: { whatsapp_rx: null, ambient_recording: null },
    });
    expect(res.status).toBe(201);
    expect(res.body.patientId).toBe(w.a.patientId);
    const [after] = await s.patient`SELECT * FROM patients WHERE id = ${w.a.patientId}`;
    expect(after).toEqual(before);
    expect(await consentsOf(w.a.patientId)).toEqual(consentsBefore);
  });

  it('shows where a returning patient stands and records a spoken no as a new row', async () => {
    const [p] = await s.patient`SELECT phone FROM patients WHERE id = ${w.a.patientId}`;
    const before = await consentsOf(w.a.patientId);
    const visit = () => visitorSubmits(w.a.clinicId, { phone: String(p?.phone) });
    const standing = async (id: string) => {
      const res = await as(w.a).post(`/submissions/${id}/candidates`, {});
      const all = res.body.candidates as { id: string; consents: Record<string, unknown> }[];
      return all.find((c) => c.id === w.a.patientId)?.consents;
    };
    const first = await visit();
    expect(await standing(first)).toEqual({
      ambient_recording: {
        granted: true,
        notice_version: CONSENT_NOTICE_VERSION,
        language: 'en',
        recorded_at: expect.any(String) as string,
      },
      whatsapp_rx: null,
    });
    const res = await as(w.a).post(`/submissions/${first}/confirm`, {
      patientId: w.a.patientId,
      consents: { whatsapp_rx: null, ambient_recording: false },
    });
    expect(res.status).toBe(201);
    expect(await consentsOf(w.a.patientId)).toEqual([
      ...before,
      { purpose: 'ambient_recording', granted: false, recorded_by: w.a.ownerId, language: 'hi' },
    ]);
    expect(await standing(await visit())).toMatchObject({ ambient_recording: { granted: false } });
  });

  it('refuses a consent the visitor did not tick, and a second confirmation', async () => {
    const id = await visitorSubmits(w.a.clinicId, { whatsapp: true });
    const extra = await as(w.a).post(`/submissions/${id}/confirm`, {
      patientId: null,
      consents: { whatsapp_rx: true, ambient_recording: true },
    });
    expect(extra).toEqual({ status: 400, body: { error: 'consent_not_requested' } });

    const body = { patientId: null, consents: { whatsapp_rx: null, ambient_recording: null } };
    const both = await Promise.all([
      as(w.a).post(`/submissions/${id}/confirm`, body),
      as(w.a).post(`/submissions/${id}/confirm`, body),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await as(w.a).post(`/submissions/${id}/dismiss`)).status).toBe(409);
  });

  it.each([
    ['an older notice', '2026-12-v1', '2026-12-v1'],
    ['no notice', null, 'not reported'],
  ])(
    'checks in a visitor whose phone showed %s, without their ticks (T-138)',
    async (_, notice, saved) => {
      const id = await visitorSubmits(w.a.clinicId, { whatsapp: true, ambient: true, notice });
      const [stored] = await s.patient`
      SELECT consent_whatsapp, consent_ambient, notice_version
        FROM dk_qr_checkin_submissions WHERE id = ${id}`;
      expect(stored).toEqual({
        consent_whatsapp: false,
        consent_ambient: false,
        notice_version: saved,
      });
      const yes = { patientId: null, consents: { whatsapp_rx: true, ambient_recording: null } };
      expect((await as(w.a).post(`/submissions/${id}/confirm`, yes)).status).toBe(400);
      const res = await as(w.a).post(`/submissions/${id}/confirm`, {
        patientId: null,
        consents: { whatsapp_rx: null, ambient_recording: null },
      });
      expect(res.status).toBe(201);
      expect(await consentsOf(String(res.body.patientId))).toEqual([]);
    },
  );

  it('does not offer ticks that were stored before the notice changed (T-138)', async () => {
    const id = await visitorSubmits(w.a.clinicId, { whatsapp: true, ambient: true });
    await s.patient`
      UPDATE dk_qr_checkin_submissions SET notice_version = '2026-12-v1' WHERE id = ${id}`;
    const list = (await as(w.a).get('/submissions')).body.submissions as { id: string }[];
    expect(list.find((x) => x.id === id)).toMatchObject({
      requestedWhatsapp: false,
      requestedAmbient: false,
    });
    const yes = { patientId: null, consents: { whatsapp_rx: null, ambient_recording: true } };
    expect((await as(w.a).post(`/submissions/${id}/confirm`, yes)).status).toBe(400);
  });

  it('has no default notice version in the database (T-138)', async () => {
    const [column] = await s.patient`
      SELECT column_default, is_nullable FROM information_schema.columns
       WHERE table_name = 'dk_qr_checkin_submissions' AND column_name = 'notice_version'`;
    expect(column).toEqual({ column_default: null, is_nullable: 'NO' });
  });

  it('dismisses a check-in without creating anything', async () => {
    const id = await visitorSubmits(w.a.clinicId, { whatsapp: true });
    const count = () =>
      s.patient`SELECT (SELECT count(*) FROM patients) AS p, (SELECT count(*) FROM consents) AS c,
                       (SELECT count(*) FROM encounters) AS e`;
    const before = await count();
    expect((await as(w.a).post(`/submissions/${id}/dismiss`)).status).toBe(200);
    expect(await count()).toEqual(before);
    const [row] = await s.patient`
      SELECT status, patient_id FROM dk_qr_checkin_submissions WHERE id = ${id}`;
    expect(row).toEqual({ status: 'dismissed', patient_id: null });
  });

  it("keeps clinic B's check-ins and patients out of clinic A's reach", async () => {
    const idB = await visitorSubmits(w.b.clinicId, { whatsapp: true });
    const idA = await visitorSubmits(w.a.clinicId);
    const body = { patientId: null, consents: { whatsapp_rx: null, ambient_recording: null } };

    const list = await as(w.a).get('/submissions');
    const ids = (list.body.submissions as { id: string }[]).map((x) => x.id);
    expect(ids).toContain(idA);
    expect(ids).not.toContain(idB);
    expect(
      (await as(w.a).post(`/submissions/${idB}/candidates`, { q: 'te' })).body.candidates,
    ).toEqual([]);
    expect((await as(w.a).post(`/submissions/${idB}/confirm`, body)).status).toBe(404);
    expect((await as(w.a).post(`/submissions/${idB}/dismiss`)).status).toBe(409);

    // A's own check-in can't be linked to B's patient.
    const cross = await as(w.a).post(`/submissions/${idA}/confirm`, {
      ...body,
      patientId: w.b.patientId,
    });
    expect(cross).toEqual({ status: 404, body: { error: 'patient_not_found' } });

    const [rowB] = await s.patient`SELECT status FROM dk_qr_checkin_submissions WHERE id = ${idB}`;
    expect(rowB).toEqual({ status: 'unverified' });
    // And a member of A can't file a check-in for B through the public function.
    const err = await asRole(s.patientApp, { userId: w.a.ownerId, clinicId: w.a.clinicId }, (q) =>
      q.unsafe(
        `SELECT * FROM app.public_qr_submit_checkin($1, '+919811100012', 'Test Walk-in', NULL, NULL, NULL, false, false, 'en')`,
        [w.b.clinicId],
      ),
    ).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe('42501');
  });
});
