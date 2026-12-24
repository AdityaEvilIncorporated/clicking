import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { createApp, type CreateAppOptions } from './index';
import { hashShareToken } from './rx-share-routes';

/*
 * T-024 Postgres 16 + API integration tests:
 *   - Authenticated PDF upload & share-token creation under RLS (draft Rx refused, cross-clinic denied);
 *   - Non-PII object storage key & neutral wa.me link (zero PHI);
 *   - Public C2 /meta zero PHI, 5-attempt brute-force 15-min lockout persisted in Postgres,
 *     valid PIN unlock + PDF download via X-Rx-Pin, and 30-day expiry (410 TOKEN_EXPIRED).
 */
const s = openStack();
const inbox = new TestOtpInbox();
const storage = createMemoryStorage();
const ORIGIN = 'http://localhost:5173';
const PUBLIC_SITE = 'https://public.clinicos.test';
const config: CreateAppOptions = {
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
};
const app = createApp({ ...config, storage });

let w: World;

const SAMPLE_PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const SAMPLE_PDF_B64 = Buffer.from(SAMPLE_PDF_BYTES).toString('base64');

class Browser {
  constructor(private server = app) {}
  private jar = new Map<string, string>();
  async call(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      env?: Record<string, string>;
    } = {},
  ) {
    const headers: Record<string, string> = { origin: ORIGIN, ...init.headers };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    const res = await this.server.request(
      path,
      {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      },
      init.env ?? { PUBLIC_ORIGIN: PUBLIC_SITE },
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

  async callRaw(path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { origin: ORIGIN, ...init.headers };
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    return this.server.request(path, {
      method: init.method ?? 'GET',
      headers,
    });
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

beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await s.end();
});

describe('Rx PDF share tokens, RLS isolation, PIN lockout & expiry (T-024)', () => {
  it('stores PDF under non-PII key, enforces cross-clinic RLS, locks after 5 wrong PINs, unlocks on valid PIN, and rejects expired tokens', async () => {
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const ownerB = new Browser();
    await ownerB.signIn(`owner-${w.b.ownerId}@example.test`);

    // 1. Draft prescription cannot be shared.
    const draftShare = await doctorA.call(`/api/rx/${w.a.prescriptionId}/share`, {
      body: { pdfBase64: SAMPLE_PDF_B64, language: 'en' },
    });
    expect(draftShare.status).toBe(400);
    expect(draftShare.body.code).toBe('PRESCRIPTION_NOT_APPROVED');

    // 2. Clinic B cannot share or download Clinic A's prescription (RLS isolation).
    const crossShare = await ownerB.call(`/api/rx/${w.a.approvedPrescriptionId}/share`, {
      body: { pdfBase64: SAMPLE_PDF_B64, language: 'en' },
    });
    expect(crossShare.status).toBe(404);

    // 3. Clinic A shares its approved prescription with an explicit 4-digit PIN.
    const shared = await doctorA.call(`/api/rx/${w.a.approvedPrescriptionId}/share`, {
      body: {
        pdfBase64: SAMPLE_PDF_B64,
        language: 'en',
        pin: '4821',
      },
    });
    expect(shared.status).toBe(201);
    expect(shared.body.ok).toBe(true);
    expect(shared.body.pdfStorageKey).toBe(
      `clinics/${w.a.clinicId}/rx/${w.a.approvedPrescriptionId}/v1.pdf`,
    );
    expect(shared.body.sharePath).toBe(`/p/rx/${shared.body.token as string}`);
    expect(shared.body.shareUrl).toBe(`${PUBLIC_SITE}/p/rx/${shared.body.token as string}`);
    expect(decodeURIComponent(shared.body.whatsappUrl as string)).toContain(`${PUBLIC_SITE}/p/rx/`);
    expect(shared.body.whatsappUrl).toMatch(/^https:\/\/wa\.me\/9190000\d+\?text=/);
    expect(decodeURIComponent(shared.body.whatsappUrl as string)).not.toContain('Test Patient A');
    expect(decodeURIComponent(shared.body.whatsappUrl as string)).not.toContain('4821');

    const token = shared.body.token as string;
    const tokenHash = await hashShareToken(token);

    // Verify raw token is NOT stored in DB (only its SHA-256 hash).
    const dbRows = await s.patient<{ token_hash: string }[]>`
      SELECT token_hash FROM rx_share_tokens WHERE clinic_id = ${w.a.clinicId} AND token_hash = ${tokenHash}`;
    expect(dbRows).toHaveLength(1);

    // Unauthenticated download is 401; authenticated Clinic A downloads PDF; Clinic B gets 404.
    const unauthPdf = await app.request(`/api/rx/${w.a.approvedPrescriptionId}/pdf`, {
      headers: { origin: ORIGIN },
    });
    expect(unauthPdf.status).toBe(401);

    const clinicAPdf = await doctorA.callRaw(`/api/rx/${w.a.approvedPrescriptionId}/pdf`);
    expect(clinicAPdf.status).toBe(200);
    expect(clinicAPdf.headers.get('content-type')).toBe('application/pdf');
    expect(await clinicAPdf.text()).toContain('%PDF-1.4');

    const clinicBPdf = await ownerB.call(`/api/rx/${w.a.approvedPrescriptionId}/pdf`);
    expect(clinicBPdf.status).toBe(404);

    // 4. Public /meta exposes ZERO PHI before PIN verification.
    const metaRes = await app.request(`/api/public/rx/${token}/meta`);
    expect(metaRes.status).toBe(200);
    const metaBody = (await metaRes.json()) as Record<string, unknown>;
    expect(metaBody).toEqual({
      ok: true,
      clinicName: 'Test Clinic A',
      expired: false,
      lockedUntil: null,
      language: 'en',
    });

    // 5. Public PDF download without X-Rx-Pin is rejected.
    const noPinPdf = await app.request(`/api/public/rx/${token}/pdf`);
    expect(noPinPdf.status).toBe(401);

    // 6. 5 consecutive wrong PINs lock the token in Postgres for 15 minutes.
    for (let attempt = 1; attempt <= 4; attempt++) {
      const bad = await app.request(`/api/public/rx/${token}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pin: '9999' }),
      });
      expect(bad.status).toBe(401);
      const badBody = (await bad.json()) as { code: string; attemptsRemaining: number };
      expect(badBody.code).toBe('INVALID_PIN');
      expect(badBody.attemptsRemaining).toBe(5 - attempt);
    }

    const lockedRes = await app.request(`/api/public/rx/${token}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '9999' }),
    });
    expect(lockedRes.status).toBe(429);
    const lockedBody = (await lockedRes.json()) as { code: string; lockedUntil: string };
    expect(lockedBody.code).toBe('PIN_LOCKED');
    expect(lockedBody.lockedUntil).toBeTruthy();

    // Even valid PIN is blocked while locked.
    const blockedValid = await app.request(`/api/public/rx/${token}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '4821' }),
    });
    expect(blockedValid.status).toBe(429);

    // Clear lockout window (simulating 15 minutes passing) and verify valid PIN unlocks card + PDF.
    await s.patient`UPDATE rx_share_tokens SET locked_until = now() - interval '1 minute' WHERE token_hash = ${tokenHash}`;

    const unlocked = await app.request(`/api/public/rx/${token}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '4821' }),
    });
    expect(unlocked.status).toBe(200);
    const unlockedBody = (await unlocked.json()) as {
      ok: boolean;
      prescription: { patient: { fullName: string }; clinic: { name: string } };
      pdfPath: string;
    };
    expect(unlockedBody.ok).toBe(true);
    expect(unlockedBody.prescription.patient.fullName).toBe('Test Patient A');
    expect(unlockedBody.prescription.clinic.name).toBe('Test Clinic A');

    const pdfRes = await app.request(unlockedBody.pdfPath, {
      headers: { 'x-rx-pin': '4821' },
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(new TextDecoder().decode(pdfBytes)).toContain('%PDF-1.4');

    // 7. Token expiry after 30 days returns 410 TOKEN_EXPIRED.
    await s.patient`UPDATE rx_share_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = ${tokenHash}`;

    const expiredMeta = await app.request(`/api/public/rx/${token}/meta`);
    expect(((await expiredMeta.json()) as { expired: boolean }).expired).toBe(true);

    const expiredVerify = await app.request(`/api/public/rx/${token}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '4821' }),
    });
    expect(expiredVerify.status).toBe(410);
    expect(((await expiredVerify.json()) as { code: string }).code).toBe('TOKEN_EXPIRED');

    const expiredPdf = await app.request(unlockedBody.pdfPath, {
      headers: { 'x-rx-pin': '4821' },
    });
    expect(expiredPdf.status).toBe(410);
  });
});

describe('the PDF stored at approval (T-134)', () => {
  const b64 = (text: string) => Buffer.from(`%PDF-1.4\n${text}\n%%EOF\n`).toString('base64');
  const signedIn = async (email: string) => {
    const b = new Browser();
    await b.signIn(email);
    return b;
  };

  it('is stored once by a prescriber, never replaced, and is what everyone prints and shares', async () => {
    const world = await buildWorld(s);
    const rxId = world.a.approvedPrescriptionId;
    const path = `/api/rx/${rxId}/pdf`;
    const key = `clinics/${world.a.clinicId}/rx/${rxId}/v1.pdf`;
    const doctor = await signedIn(`doctor-${world.a.doctorId}@example.test`);
    const deskEmail = `reception-${world.a.clinicId}@example.test`;
    const [deskUser] = await s.control<{ id: string }[]>`
      INSERT INTO users (email, full_name) VALUES (${deskEmail}, 'Test Reception') RETURNING id`;
    await s.control`
      INSERT INTO clinic_memberships (clinic_id, user_id, role)
      VALUES (${world.a.clinicId}, ${deskUser?.id ?? ''}, 'receptionist')`;
    const desk = await signedIn(deskEmail);
    const other = await signedIn(`owner-${world.b.ownerId}@example.test`);

    // Nothing stored: the desk can neither print nor share, and can't store one either.
    expect((await desk.call(path)).status).toBe(404);
    const early = await desk.call(`/api/rx/${rxId}/share`, { body: { pdfBase64: b64('desk') } });
    expect([early.status, early.body.code]).toEqual([409, 'PDF_NOT_FOUND']);
    expect((await desk.call(path, { body: { pdfBase64: b64('desk') } })).status).toBe(403);
    expect((await other.call(path, { body: { pdfBase64: b64('other') } })).status).toBe(404);
    expect(await storage.head(key)).toBeNull();

    const draft = await doctor.call(`/api/rx/${world.a.prescriptionId}/pdf`, {
      body: { pdfBase64: b64('draft') },
    });
    expect([draft.status, draft.body.code]).toEqual([400, 'PRESCRIPTION_NOT_APPROVED']);
    expect((await doctor.call(path, { body: { pdfBase64: 'bm90IGEgcGRm' } })).status).toBe(400);

    // Two at once: one is stored. The other is told so or told to wait.
    const both = await Promise.all(
      ['one', 'two'].map((t) => doctor.call(path, { body: { pdfBase64: b64(t) } })),
    );
    const saved = both.filter((r) => r.status === 201);
    expect(saved).toHaveLength(1);
    expect([200, 409]).toContain(both.find((r) => r.status !== 201)?.status);
    const kept = both[0]?.status === 201 ? 'one' : 'two';

    const again = await doctor.call(path, { body: { pdfBase64: b64('three') } });
    expect([again.status, again.body.already_stored]).toEqual([200, true]);
    const shared = await doctor.call(`/api/rx/${rxId}/share`, { body: { pdfBase64: b64('four') } });
    expect(shared.status).toBe(201);
    expect(await (await desk.callRaw(path)).text()).toContain(kept);

    // The desk shares without sending a PDF.
    const byDesk = await desk.call(`/api/rx/${rxId}/share`, { body: { language: 'en' } });
    expect(byDesk.status).toBe(201);
    expect(byDesk.body.shareUrl).toMatch(/^https:\/\/public\.clinicos\.test\/p\/rx\//);

    const actions = await s.patient<{ action: string }[]>`
      SELECT action FROM audit_logs WHERE entity_id = ${rxId} AND action LIKE 'rx.pdf_%'
      ORDER BY occurred_at`;
    expect(actions.filter((a) => a.action === 'rx.pdf_saved').length).toBeGreaterThan(0);
    expect(actions[0]?.action).toBe('rx.pdf_saving');
  });

  it('makes no link while storing, can be tried again after a failure, and needs a public site', async () => {
    const world = await buildWorld(s);
    const rxId = world.a.approvedPrescriptionId;
    const path = `/api/rx/${rxId}/pdf`;
    const doctor = await signedIn(`doctor-${world.a.doctorId}@example.test`);

    const links = async () =>
      (await s.patient`SELECT 1 FROM rx_share_tokens WHERE prescription_id = ${rxId}`).length;
    const linksBefore = await links();

    const put = storage.put.bind(storage);
    storage.put = () => Promise.reject(new Error('storage is down'));
    try {
      expect((await doctor.call(path, { body: { pdfBase64: b64('a') } })).status).toBe(500);
    } finally {
      storage.put = put;
    }
    const [rx] = await s.patient`SELECT status FROM prescriptions WHERE id = ${rxId}`;
    expect(rx?.status).toBe('approved');
    expect((await doctor.call(path, { body: { pdfBase64: b64('a') } })).status).toBe(201);
    expect(await links()).toBe(linksBefore);

    const refused = await doctor.call(`/api/rx/${rxId}/share`, { body: {}, env: {} });
    expect([refused.status, refused.body.code]).toEqual([503, 'PUBLIC_SITE_NOT_SET']);
    expect(await links()).toBe(linksBefore);
  });

  it("opens from the patient's link when files are kept in the database", async () => {
    const world = await buildWorld(s);
    const rxId = world.a.approvedPrescriptionId;
    const inDb = createApp(config);
    const doctor = new Browser(inDb);
    await doctor.signIn(`doctor-${world.a.doctorId}@example.test`);
    expect(
      (await doctor.call(`/api/rx/${rxId}/pdf`, { body: { pdfBase64: SAMPLE_PDF_B64 } })).status,
    ).toBe(201);
    const shared = await doctor.call(`/api/rx/${rxId}/share`, { body: { pin: '4321' } });
    expect(shared.status).toBe(201);
    const token = shared.body.token as string;
    const hash = await hashShareToken(token);
    const open = (pin: string) =>
      inDb.request(`/api/public/rx/${token}/pdf`, { headers: { 'x-rx-pin': pin } });

    const good = await open('4321');
    expect(good.status).toBe(200);
    expect(new Uint8Array(await good.arrayBuffer())).toEqual(SAMPLE_PDF_BYTES);
    expect((await open('0000')).status).toBe(401);

    // The database itself gives nothing for an unknown, locked or expired link.
    const read = async (tokenHash: string) =>
      (await s.patientApp`SELECT key FROM app.read_shared_rx_pdf(${tokenHash})`).map((r) => r.key);
    const [link] = await s.patient`
      SELECT pdf_storage_key FROM rx_share_tokens WHERE token_hash = ${hash}`;
    expect(await read(hash)).toEqual([link?.pdf_storage_key]);
    expect(await read('0'.repeat(64))).toEqual([]);
    expect(await s.patientApp`SELECT key FROM storage_objects`).toEqual([]);

    await s.patient`UPDATE rx_share_tokens SET locked_until = now() + interval '5 minutes'
                     WHERE token_hash = ${hash}`;
    expect(await read(hash)).toEqual([]);
    await s.patient`UPDATE rx_share_tokens
                       SET locked_until = NULL, expires_at = now() - interval '1 minute'
                     WHERE token_hash = ${hash}`;
    expect(await read(hash)).toEqual([]);
    expect((await open('4321')).status).toBe(410);
  });
});
