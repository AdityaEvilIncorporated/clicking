import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import {
  asRole,
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import { createApp } from './index';

/*
 * T-072 through the real API and both databases: an owner's feature settings are saved, reach the
 * feature on the next request, stay inside the clinic, and never include the consent settings.
 */
const s = openStack();
const inbox = new TestOtpInbox();
const storage = createMemoryStorage();
const ORIGIN = 'http://localhost:5173';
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

const PATH = '/api/settings/features';
const save = (b: Browser, ...changes: [string, string, unknown][]) =>
  b.call(PATH, {
    method: 'PUT',
    body: { changes: changes.map(([dock_id, key, value]) => ({ dock_id, key, value })) },
  });
const signedIn = async (email: string) => {
  const b = new Browser();
  await b.signIn(email);
  return b;
};
const savedRows = (clinicId: string) => s.patient`
  SELECT dock_id, key, value FROM dock_settings
   WHERE clinic_id = ${clinicId} AND dock_id <> 'hello-dock' ORDER BY dock_id, key`;

let ownerA: Browser;
let ownerB: Browser;
let doctorA: Browser;

beforeAll(async () => {
  w = await buildWorld(s);
  for (const { clinicId } of [w.a, w.b]) {
    for (const dock of ['billing', 'reception-queue', 'qr-checkin', 'tv-board']) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${clinicId}, ${dock}, true, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
    }
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${clinicId}, 'lab-lite', false, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = false`;
    await refreshMirror(s, clinicId);
  }
  ownerA = await signedIn(`owner-${w.a.ownerId}@example.test`);
  ownerB = await signedIn(`owner-${w.b.ownerId}@example.test`);
  doctorA = await signedIn(`doctor-${w.a.doctorId}@example.test`);
});
afterAll(async () => {
  await s.end();
});

describe('feature settings (T-072)', () => {
  it('offers each setting once, only for the features that are on, and never a consent setting', async () => {
    const res = await ownerA.call(PATH);
    expect(res.status).toBe(200);
    expect(res.body.can_edit).toBe(true);
    const groups = res.body.groups as { id: string; fields: { key: string }[] }[];
    const ids = groups.map((g) => g.id);
    expect(ids[0]).toBe('_clinic');
    expect(ids).toContain('billing');
    expect(ids).not.toContain('lab-lite');
    const keys = groups.flatMap((g) => g.fields.map((f) => f.key));
    expect(keys.filter((k) => k === 'token_prefix')).toHaveLength(1);
    expect(keys).toEqual(expect.arrayContaining(['clinic_gstin', 'upi_vpa', 'symptom_chips']));
    for (const key of ['require_ambient_consent', 'consent_notice_version', 'removed_setting']) {
      expect(keys).not.toContain(key);
    }
  });

  it('refuses a locked, unknown or wrong setting, and then saves nothing of the request', async () => {
    const good: [string, string, unknown] = ['billing', 'invoice_prefix', 'ZZZ'];
    for (const [change, status, code] of [
      [['reception-queue', 'require_ambient_consent', false], 403, 'SETTING_LOCKED'],
      [['reception-queue', 'consent_notice_version', 'none'], 403, 'SETTING_LOCKED'],
      [['billing', 'removed_setting', true], 400, 'SETTING_UNKNOWN'],
      [['billing', '__proto__', true], 400, 'SETTING_UNKNOWN'],
      [['billing', 'default_gst_bps', 500], 400, 'SETTING_UNKNOWN'],
      [['lab-lite', 'own_test_list_only', true], 403, 'DOCK_NOT_ENABLED'],
      [['billing', 'clinic_gstin', 'BAD'], 400, 'VALIDATION_ERROR'],
      [['reception-queue', 'token_prefix', 'Q'], 400, 'VALIDATION_ERROR'],
      [['billing', 'upi_vpa', undefined], 400, 'VALIDATION_ERROR'],
    ] as [[string, string, unknown], number, string][]) {
      const res = await save(ownerA, good, change);
      expect([change[1], res.status, res.body.code]).toEqual([change[1], status, code]);
    }
    expect(await savedRows(w.a.clinicId)).toHaveLength(0);
  });

  it('lets only an owner save', async () => {
    const read = await doctorA.call(PATH);
    expect(read.status).toBe(200);
    expect(read.body.can_edit).toBe(false);
    expect((await save(doctorA, ['billing', 'invoice_prefix', 'DOC'])).status).toBe(403);
  });

  it('two clinics keep different settings, and each change is recorded with old and new', async () => {
    const saved = await save(
      ownerA,
      ['billing', 'upi_vpa', 'clinic-a@testupi'],
      ['billing', 'invoice_prefix', 'AAA'],
      ['reception-queue', 'token_prefix', 'c'],
      ['billing', 'allow_refunds', true], // the value it already has
    );
    expect(saved.status).toBe(200);
    expect((await save(ownerB, ['billing', 'invoice_prefix', 'BBB'])).status).toBe(200);
    expect(await savedRows(w.a.clinicId)).toEqual([
      { dock_id: '_clinic', key: 'token_prefix', value: 'C' },
      { dock_id: 'billing', key: 'invoice_prefix', value: 'AAA' },
      { dock_id: 'billing', key: 'upi_vpa', value: 'clinic-a@testupi' },
    ]);

    // The features use them from the next request.
    const configOf = async (b: Browser) =>
      (await b.call('/api/d/billing/summary')).body.config as Record<string, unknown>;
    expect(await configOf(ownerA)).toMatchObject({
      invoice_prefix: 'AAA',
      upi_vpa: 'clinic-a@testupi',
      upi_payee_name: 'Test Clinic A', // no UPI name chosen: the clinic's own name
      token_prefix: 'C',
    });
    expect(await configOf(ownerB)).toMatchObject({ invoice_prefix: 'BBB', upi_vpa: '' });

    const logs = (await ownerA.call('/api/audit-logs')).body.logs as {
      action: string;
      metadata: Record<string, string>;
    }[];
    expect(
      logs
        .filter((l) => l.action === 'clinic.feature_setting_changed')
        .map((l) => l.metadata)
        .sort((x, y) => String(x.setting).localeCompare(String(y.setting))),
    ).toEqual([
      { feature: 'billing', setting: 'invoice_prefix', old: 'INV', new: 'AAA' },
      { feature: 'clinic', setting: 'token_prefix', old: 'A', new: 'C' },
      { feature: 'billing', setting: 'upi_vpa', old: '', new: 'clinic-a@testupi' },
    ]);
  });

  it('a value that is no longer valid falls back alone', async () => {
    await s.patient`UPDATE dock_settings SET value = '"not a prefix!"'::jsonb
                     WHERE clinic_id = ${w.b.clinicId} AND key = 'invoice_prefix'`;
    await save(ownerB, ['billing', 'upi_vpa', 'clinic-b@testupi']);
    const { config } = (await ownerB.call('/api/d/billing/summary')).body;
    expect(config).toMatchObject({ invoice_prefix: 'INV', upi_vpa: 'clinic-b@testupi' });
  });

  it('stops refunds when the owner turns them off', async () => {
    await save(ownerA, ['billing', 'allow_refunds', false]);
    const res = await ownerA.call(`/api/d/billing/invoices/${w.a.encounterId}/refund`, {
      body: { amount_paise: 100, method: 'cash', reason: 'Test' },
    });
    expect([res.status, res.body.error]).toEqual([403, 'refunds_disabled']);
  });

  it('reaches the waiting-room TV and the self check-in page', async () => {
    const code = `tv-${w.a.clinicId.replace(/-/g, '')}-set00001`;
    await s.patient`
      INSERT INTO dk_tv_board_devices (clinic_id, device_code, label, cabin_label, clinic_name,
                                       clinic_slug, doctor_display, created_by)
      VALUES (${w.a.clinicId}, ${code}, 'Test TV', 'Cabin 1', 'Test Clinic', 'test-clinic',
              'Test Doctor', ${w.a.ownerId})`;
    const tv = await ownerA.call(`/api/public/tv/${code}`);
    expect(tv.status).toBe(200);
    expect(tv.body.settings.tokenPrefix).toBe('C');
    expect(tv.body.settings.showPatientName).toBe(false);

    await save(ownerA, ['qr-checkin', 'symptom_chips', ['Back pain', 'Fever']]);
    const chipsOf = async (clinicId: string) => {
      const [clinic] = await s.control`SELECT slug FROM clinics WHERE id = ${clinicId}`;
      const res = await ownerA.call(`/api/public/checkin/${String(clinic?.slug)}/info`);
      return res.body.symptomChips as string[];
    };
    expect(await chipsOf(w.a.clinicId)).toEqual(['Back pain', 'Fever']);
    expect(await chipsOf(w.b.clinicId)).toEqual(['Fever', 'Cough / Cold', 'Follow-up']);
  });

  it('the database itself refuses a consent setting and a save by anyone but an owner', async () => {
    const insert = `INSERT INTO dock_settings (clinic_id, dock_id, key, value, updated_by)
                    VALUES ($1, 'reception-queue', $2, 'false', $3)`;
    const consent = await s.patient.begin((q) =>
      attempt(q, insert, [w.a.clinicId, 'require_ambient_consent', w.a.ownerId]),
    );
    expect(consent.message).toContain('dock_settings_key_check');
    const asDoctor = await asRole(
      s.patientApp,
      { userId: w.a.doctorId, clinicId: w.a.clinicId },
      (q) => attempt(q, insert, [w.a.clinicId, 'some_key', w.a.doctorId]),
    );
    expect(asDoctor.code).toBe('42501');
  });
});
