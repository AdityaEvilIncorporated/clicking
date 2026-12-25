import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryRealtime } from '@clinic-os/station/realtime';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { createApp } from './index';

// vitals-panel through the real app and Postgres (T-040): save, sync, read back, clinic isolation.
const s = openStack();
const inbox = new TestOtpInbox();
const storage = createMemoryStorage();
const realtime = createMemoryRealtime();
const ORIGIN = 'http://localhost:5173';
const BASE = '/api/d/vitals-panel';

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
  realtime,
});

let w: World;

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
    const res = await app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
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

const doctorA = new Browser();

beforeAll(async () => {
  w = await buildWorld(s);
  await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
});

afterAll(async () => {
  await s.end();
});

describe('vitals-panel API', () => {
  it('saves an entry, syncs patient weight and encounter vitals, and audits field names only', async () => {
    const saved = await doctorA.call(`${BASE}/entries`, {
      body: {
        patient_id: w.a.patientId,
        encounter_id: w.a.encounterId,
        bp_sys: 118,
        bp_dia: 76,
        weight_kg: 18.5,
      },
    });
    expect(saved.status).toBe(201);

    const read = await doctorA.call(`${BASE}/patients/${w.a.patientId}/entries`);
    expect(read.status).toBe(200);
    expect(read.body.latest).toMatchObject({ bp_sys: 118, bp_dia: 76, weight_kg: 18.5 });
    expect(read.body.patient_weight_kg).toBe(18.5);

    const [enc] = await s.patient`SELECT vitals FROM encounters WHERE id = ${w.a.encounterId}`;
    expect(enc?.vitals).toEqual({ bp_systolic: 118, bp_diastolic: 76, weight_kg: 18.5 });

    const [audit] = await s.patient`
      SELECT metadata FROM audit_logs WHERE entity_id = ${saved.body.entry.id as string}`;
    expect(audit?.metadata).toEqual({
      patient_id: w.a.patientId,
      encounter_id: w.a.encounterId,
      fields: ['bp_sys', 'bp_dia', 'weight_kg'],
      synced_patient_weight: true,
      synced_encounter_vitals: true,
    });
  });

  it('puts an entry saved without a visit on the open visit, and refuses half a BP (T-134)', async () => {
    const [before] = await s.patient`
      SELECT vitals, status FROM encounters WHERE id = ${w.a.encounterId}`;
    await s.patient`UPDATE encounters SET status = 'waiting',
      vitals = ${s.patient.json({ chief_complaint: 'cough', bp: '130/85', pulse: 70 })}
      WHERE id = ${w.a.encounterId}`;
    try {
      const half = await doctorA.call(`${BASE}/entries`, {
        body: { patient_id: w.a.patientId, bp_sys: 120 },
      });
      expect(half.status).toBe(400);
      const saved = await doctorA.call(`${BASE}/entries`, {
        body: { patient_id: w.a.patientId, pulse: 88 },
      });
      expect(saved.status).toBe(201);
      expect(saved.body.entry.encounter_id).toBe(w.a.encounterId);
      const [enc] = await s.patient`SELECT vitals FROM encounters WHERE id = ${w.a.encounterId}`;
      expect(enc?.vitals).toEqual({
        chief_complaint: 'cough',
        bp_systolic: 130,
        bp_diastolic: 85,
        pulse_bpm: 88,
      });
    } finally {
      await s.patient`UPDATE encounters SET status = ${before?.status as string},
        vitals = ${s.patient.json(before?.vitals as never)} WHERE id = ${w.a.encounterId}`;
    }
  });

  it('answers 400, not 500, for a weight that would round to zero', async () => {
    const res = await doctorA.call(`${BASE}/entries`, {
      body: { patient_id: w.a.patientId, weight_kg: 0.001 },
    });
    expect(res.status).toBe(400);
  });

  it("cannot read or write another clinic's patient", async () => {
    const write = await doctorA.call(`${BASE}/entries`, {
      body: { patient_id: w.b.patientId, weight_kg: 9 },
    });
    expect(write.status).toBe(404);
    const read = await doctorA.call(`${BASE}/patients/${w.b.patientId}/entries`);
    expect(read.status).toBe(404);
  });
});
