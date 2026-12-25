import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import {
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import { createApp } from './index';
import { hashShareToken, MAX_PIN_ATTEMPTS } from './rx-share-routes';

/*
 * T-088 through the real API and both databases: an approved prescription keeps its approver's
 * details whatever happens to that person later, the owner's registration is never borrowed, and
 * simultaneous wrong PINs are all counted.
 */
const s = openStack();
const inbox = new TestOtpInbox();
const storage = createMemoryStorage();
const ORIGIN = 'http://localhost:5173';
const ENV = { PUBLIC_ORIGIN: 'https://public.clinicos.test' };
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    authUrl: CONTROL_AUTH_URL,
  },
  authEnv: {
    BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: inbox,
  storage,
});

let w: World;

const SAMPLE_PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const SAMPLE_PDF_B64 = Buffer.from(SAMPLE_PDF_BYTES).toString('base64');

class Browser {
  private jar = new Map<string, string>();
  async call(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = { origin: ORIGIN, ...init.headers };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    const res = await app.request(
      path,
      {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      },
      ENV,
    );
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const eq = pair?.indexOf('=') ?? -1;
      if (!pair || eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /max-age=0/i.test(sc)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }

  async sendPdf(path: string, extra: Record<string, string>) {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.request(
      path,
      { method: 'POST', headers: { origin: ORIGIN, cookie, ...extra }, body: SAMPLE_PDF_BYTES },
      ENV,
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  async signIn(email: string) {
    const sent = await this.call('/api/auth/email-otp/send-verification-otp', {
      body: { email, type: 'sign-in' },
    });
    expect(sent.status).toBe(200);
    const code = inbox.take('email', email);
    expect(code?.otp).toMatch(/^\d{6}$/);
    const res = await this.call('/api/auth/sign-in/email-otp', {
      body: { email, otp: code?.otp },
    });
    expect(res.status).toBe(200);
    return res;
  }
}

beforeEach(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await s.end();
});

const DOCTOR = {
  name: 'Test Doctor',
  qualifications: ['MBBS'],
  council: 'Test Medical Council',
  registration_number: 'TEST-99999',
};
const OWNER_PROFILE = {
  registration_number: 'OWNER-11111',
  council: 'Test Owner Council',
  qualifications: ['MD'],
  specialty: null,
  signature_url: null,
};
const RX = {
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [{ text: 'Rest', source_quote: null }],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: null,
  medications: [],
};

const signedIn = async (kind: 'owner' | 'doctor', id: string) => {
  const b = new Browser();
  await b.signIn(`${kind}-${id}@example.test`);
  return b;
};
const approve = (b: Browser, c: ClinicWorld) =>
  b.call(`/api/consult/${c.encounterId}/approve`, { body: { rx: RX } });
const share = (b: Browser, rxId: string, extra: object = {}) =>
  b.call(`/api/rx/${rxId}/share`, {
    body: { pdfBase64: SAMPLE_PDF_B64, language: 'en', ...extra },
  });
const approverOf = (b: Browser, rxId: string) => b.call(`/api/rx/${rxId}/approver`);
const membershipOf = async (c: ClinicWorld, userId: string) => {
  const [m] = await s.control<{ id: string }[]>`
    SELECT id FROM clinic_memberships WHERE clinic_id = ${c.clinicId} AND user_id = ${userId}`;
  return m?.id ?? '';
};
/** Gives the clinic an owner-doctor profile through the real settings route. */
const saveOwnerProfile = async (b: Browser) => {
  const res = await b.call('/api/settings', {
    method: 'PUT',
    body: { owner_doctor_profile: OWNER_PROFILE },
  });
  expect(res.status).toBe(200);
};
const sharedMeta = async (token: string) => {
  const [row] = await s.patient`
    SELECT doctor_meta FROM rx_share_tokens WHERE token_hash = ${await hashShareToken(token)}`;
  return row?.doctor_meta as unknown;
};
const tryPin = (token: string, pin: string) =>
  app.request(`/api/public/rx/${token}/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin }),
  });

describe('approver details saved with the prescription (T-088)', () => {
  it('keeps them after the doctor moves to another role, and the owner re-shares with them', async () => {
    const owner = await signedIn('owner', w.a.ownerId);
    await saveOwnerProfile(owner);
    const approved = await approve(await signedIn('doctor', w.a.doctorId), w.a);
    expect(approved.status).toBe(200);
    const rxId = approved.body.prescription.id as string;

    const moved = await owner.call(
      `/api/settings/staff/members/${await membershipOf(w.a, w.a.doctorId)}`,
      { method: 'PATCH', body: { role: 'receptionist', doctor_profile: null } },
    );
    expect(moved.status).toBe(200);
    await s.control`UPDATE users SET full_name = 'Renamed Person' WHERE id = ${w.a.doctorId}`;

    expect((await approverOf(owner, rxId)).body.approver).toEqual(DOCTOR);
    const shared = await share(owner, rxId);
    expect(shared.status).toBe(201);
    expect(await sharedMeta(shared.body.token as string)).toEqual(DOCTOR);

    // An older prescription has nothing saved, and its approver has no details any more: refused,
    // never the owner's registration.
    for (const res of [
      await share(owner, w.a.approvedPrescriptionId),
      await approverOf(owner, w.a.approvedPrescriptionId),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('APPROVER_DETAILS_MISSING');
      expect(JSON.stringify(res.body)).not.toContain('OWNER-11111');
    }
  });

  it('keeps them after the doctor is removed; older prescriptions use their current details', async () => {
    const owner = await signedIn('owner', w.a.ownerId);
    await saveOwnerProfile(owner);
    const approved = await approve(await signedIn('doctor', w.a.doctorId), w.a);
    const removed = await owner.call(
      `/api/settings/staff/members/${await membershipOf(w.a, w.a.doctorId)}`,
      { method: 'DELETE' },
    );
    expect(removed.status).toBe(200);
    for (const id of [approved.body.prescription.id as string, w.a.approvedPrescriptionId]) {
      const shared = await share(owner, id);
      expect(shared.status).toBe(201);
      expect(await sharedMeta(shared.body.token as string)).toEqual(DOCTOR);
    }
  });

  it('two owners approve, each with their own details, never with the details of the other (T-114)', async () => {
    const owner = await signedIn('owner', w.a.ownerId);
    const without = await approve(owner, w.a);
    expect(without.status).toBe(409);
    expect(without.body.code).toBe('APPROVER_DETAILS_MISSING');

    await saveOwnerProfile(owner);
    const approved = await approve(owner, w.a);
    expect(approved.status).toBe(200);
    expect(approved.body.prescription.approver).toMatchObject({
      name: 'Test Owner',
      registration_number: 'OWNER-11111',
    });

    // The doctor becomes a co-owner. They have not entered their own details yet.
    const promoted = await owner.call(
      `/api/settings/staff/members/${await membershipOf(w.a, w.a.doctorId)}`,
      { method: 'PATCH', body: { role: 'owner', doctor_profile: null } },
    );
    expect(promoted.status).toBe(200);
    const coOwner = await signedIn('doctor', w.a.doctorId);
    const refused = await approve(coOwner, w.a);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('APPROVER_DETAILS_MISSING');
    expect(JSON.stringify(refused.body)).not.toContain('OWNER-11111');
    expect((await coOwner.call('/api/settings')).body.settings.owner_doctor_profile).toBeNull();
    const workspace = await coOwner.call(`/api/consult/${w.a.encounterId}`);
    expect(workspace.body.workspace.clinic.doctor_profile).toBeNull();

    const own = { ...OWNER_PROFILE, registration_number: 'OWNER-22222', council: 'Test Council 2' };
    expect(
      (
        await coOwner.call('/api/settings', {
          method: 'PUT',
          body: { owner_doctor_profile: own },
        })
      ).status,
    ).toBe(200);
    const second = await approve(coOwner, w.a);
    expect(second.status).toBe(200);
    expect(second.body.prescription.approver).toMatchObject({
      name: 'Test Doctor',
      council: 'Test Council 2',
      registration_number: 'OWNER-22222',
    });
    // The first owner's details did not change, and each prescription keeps its own approver.
    const third = await approve(owner, w.a);
    expect(third.status).toBe(200);
    expect(third.body.prescription.approver.registration_number).toBe('OWNER-11111');
    const secondId = second.body.prescription.id as string;
    expect((await approverOf(owner, secondId)).body.approver.registration_number).toBe(
      'OWNER-22222',
    );
  });

  it('a clinic can never be left without a name to print (T-116)', async () => {
    await expect(
      s.control`UPDATE clinics SET name = ' ' WHERE id = ${w.a.clinicId}`,
    ).rejects.toThrow('clinics_name_check');
  });

  it('a visit reopened by another person still names its approver (T-116)', async () => {
    const owner = await signedIn('owner', w.a.ownerId);
    await saveOwnerProfile(owner);
    const reopened = () => owner.call(`/api/consult/${w.a.encounterId}`);
    expect((await approve(await signedIn('doctor', w.a.doctorId), w.a)).status).toBe(200);
    const res = await reopened();
    expect(res.status).toBe(200);
    expect(res.body.workspace.prescription.approver).toEqual(DOCTOR);
  });

  it('refuses approval on the placeholder registration number', async () => {
    await s.control`UPDATE clinic_memberships
      SET doctor_profile = jsonb_set(doctor_profile, '{registration_number}', '"PENDING-REG"')
      WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
    const res = await approve(await signedIn('doctor', w.a.doctorId), w.a);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('APPROVER_DETAILS_MISSING');
  });

  it('hides the approver from other clinics, and the database refuses edits and bad values', async () => {
    const approved = await approve(await signedIn('doctor', w.a.doctorId), w.a);
    const rxId = approved.body.prescription.id as string;
    expect((await approverOf(await signedIn('owner', w.b.ownerId), rxId)).status).toBe(404);
    const [edit, draftApprover, badApprover] = await s.patient.begin(async (q) => [
      await attempt(q, `UPDATE prescriptions SET approver = NULL WHERE id = $1`, [rxId]),
      await attempt(
        q,
        `INSERT INTO prescriptions (clinic_id, encounter_id, version, status, structured_rx, approver)
         VALUES ($1, $2, 90, 'draft', '{"medications":[]}', $3)`,
        [w.a.clinicId, w.a.encounterId, DOCTOR],
      ),
      await attempt(
        q,
        `INSERT INTO prescriptions (clinic_id, encounter_id, version, status, structured_rx,
                                    approved_at, approved_by, approver)
         VALUES ($1, $2, 91, 'approved', '{"medications":[]}', now(), $3, $4)`,
        [w.a.clinicId, w.a.encounterId, randomUUID(), { ...DOCTOR, registration_number: ' ' }],
      ),
    ]);
    expect(edit?.message).toContain('immutable');
    expect(draftApprover?.message).toContain('prescriptions_approver_valid');
    expect(badApprover?.message).toContain('prescriptions_approver_valid');
  });
});

describe('share link PIN (T-088)', () => {
  it('counts simultaneous wrong PINs, and checks at most five', async () => {
    const owner = await signedIn('owner', w.a.ownerId);
    const shared = await share(owner, w.a.approvedPrescriptionId, { pin: '4821' });
    const token = shared.body.token as string;

    const results = await Promise.all(Array.from({ length: 12 }, () => tryPin(token, '9999')));
    const statuses = results.map((r) => r.status);
    // Four plain refusals, then the fifth locks; everything after it is locked out unchecked.
    expect(statuses.filter((x) => x === 401)).toHaveLength(MAX_PIN_ATTEMPTS - 1);
    expect(statuses.filter((x) => x === 429)).toHaveLength(12 - (MAX_PIN_ATTEMPTS - 1));
    const [row] = await s.patient`
      SELECT failed_attempts, locked_until FROM rx_share_tokens
      WHERE token_hash = ${await hashShareToken(token)}`;
    expect(row?.failed_attempts).toBe(MAX_PIN_ATTEMPTS);
    expect(row?.locked_until).not.toBeNull();
    expect((await tryPin(token, '4821')).status).toBe(429);
  });

  it('a PIN that arrives while another try is locking the link is not checked', async () => {
    const owner = await signedIn('owner', w.a.ownerId);
    const shared = await share(owner, w.a.approvedPrescriptionId, { pin: '4821' });
    const token = shared.body.token as string;
    const hash = await hashShareToken(token);
    let late: ReturnType<typeof tryPin> | undefined;
    await s.patient.begin(async (q) => {
      await q`SELECT 1 FROM rx_share_tokens WHERE token_hash = ${hash} FOR UPDATE`;
      late = tryPin(token, '4821'); // reads "not locked", then waits for this row
      await new Promise((r) => setTimeout(r, 500));
      await q`UPDATE rx_share_tokens SET failed_attempts = 5,
                locked_until = now() + interval '15 minutes' WHERE token_hash = ${hash}`;
    });
    expect((await late)?.status).toBe(429);
  });

  it('a correct PIN takes its try back and resets the count', async () => {
    const owner = await signedIn('owner', w.a.ownerId);
    const shared = await share(owner, w.a.approvedPrescriptionId, { pin: '4821' });
    const token = shared.body.token as string;
    for (let i = 1; i < MAX_PIN_ATTEMPTS; i++) await tryPin(token, '9999');
    expect((await tryPin(token, '4821')).status).toBe(200);
    const next = (await (await tryPin(token, '9999')).json()) as { attemptsRemaining: number };
    expect(next.attemptsRemaining).toBe(MAX_PIN_ATTEMPTS - 1);
  });

  it('refuses a PIN in the web address, whatever the body, and takes it from the header', async () => {
    const owner = await signedIn('owner', w.a.ownerId);
    const path = `/api/rx/${w.a.approvedPrescriptionId}/share`;
    const json = await owner.call(`${path}?pin=4821`, { body: { pdfBase64: SAMPLE_PDF_B64 } });
    expect(json.body.code).toBe('PIN_IN_URL');
    const pdf = (url: string, headers: Record<string, string> = {}) =>
      owner.sendPdf(url, { 'content-type': 'application/pdf', ...headers });
    const inUrl = await pdf(`${path}?pin=4821`);
    expect(inUrl.status).toBe(400);
    expect(inUrl.body.code).toBe('PIN_IN_URL');
    const inHeader = await pdf(path, { 'x-rx-pin': '4821' });
    expect(inHeader.status).toBe(201);
    expect((await tryPin(inHeader.body.token as string, '4821')).status).toBe(200);
  });
});
