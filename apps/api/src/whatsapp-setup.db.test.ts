import { createHmac, randomUUID } from 'node:crypto';
import { deriveIntegrationsKey, encryptIntegrationSecrets } from '@clinic-os/db/crypto';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  PATIENT_SWEEPER_URL,
  type World,
} from '@clinic-os/db/testing';
import { CONSENT_NOTICE_VERSION, CONSENT_NOTICES } from '@clinic-os/schemas';
import { IntegrationRegistry, type FetchLike } from '@clinic-os/station/integrations';
import { runWhatsAppJob } from '@clinic-os/station/messaging';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerWhatsAppSetupRoutes } from './admin/whatsapp';
import { createApp } from './index';

/*
 * T-133: the set-up list, the test message, and the yes to real messages. Real databases and the
 * real API; Meta is a stand-in. Made-up keys and numbers, and nothing leaves this machine.
 */

const s = openStack();
const MINE = '+919000000001';
const PATIENT = `+917${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
const SECRETS = { appSecret: 'made-up-app-secret', webhookVerifyToken: 'made-up-verify-token' };
const HOOK = '/api/public/whatsapp/webhook';
let w: World;
let role: 'admin' | 'doctor' = 'admin';
let sent: { to: string; reference: string }[] = [];
let answer: () => Response;
const meta: FetchLike = (_url, init) => {
  const body = JSON.parse(String(init?.body)) as { to: string; biz_opaque_callback_data: string };
  sent.push({ to: body.to, reference: body.biz_opaque_callback_data });
  return Promise.resolve(answer());
};
const session = () =>
  role === 'admin'
    ? {
        user: { id: w.superAdminId, is_super_admin: true, two_factor_enabled: true },
        memberships: [],
        activeClinicId: null,
        activeRole: null,
        totp_verified_at: new Date().toISOString(),
      }
    : { user: { id: w.a.doctorId }, activeClinicId: w.a.clinicId, activeRole: 'doctor' };
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
  },
  storage: createMemoryStorage(),
  integrationFetch: meta,
  auth: async (c, next) => {
    c.set('session' as never, session() as never);
    await next();
  },
});

const clean = async () => {
  await s.control`DELETE FROM provider_configs WHERE kind = 'whatsapp'`;
  await s.control`UPDATE system_settings SET data_mode = 'synthetic'`;
  await s.control`UPDATE whatsapp_live SET config_version = NULL, business_verified_at = NULL,
    india_storage_for = NULL, webhook_set_for = NULL, texts_approved_for = NULL, arrived_for = NULL,
    webhook_seen_for = NULL, test_id = NULL, test_for = NULL, test_status = NULL, test_reason = NULL`;
};
beforeAll(async () => {
  w = await buildWorld(s);
  await s.patient`UPDATE patients SET phone = ${PATIENT} WHERE id = ${w.a.patientId}`;
  await s.patient`
    INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
    VALUES (${w.a.clinicId}, ${w.a.patientId}, 'whatsapp_rx', true, ${CONSENT_NOTICE_VERSION}, 'en', ${w.a.ownerId})`;
  await s.control`INSERT INTO clinic_whatsapp (clinic_id, enabled) VALUES (${w.a.clinicId}, true)`;
});
beforeEach(async () => {
  await clean();
  role = 'admin';
  sent = [];
  answer = () => Response.json({ messages: [{ id: `wamid.${randomUUID()}` }] });
  await s.patient`DELETE FROM whatsapp_messages WHERE clinic_id = ${w.a.clinicId}`;
});
afterAll(async () => {
  await clean();
  await s.control`DELETE FROM clinic_whatsapp WHERE clinic_id = ${w.a.clinicId}`;
  await s.patient`UPDATE whatsapp_clinics SET enabled = false`;
  await s.end();
});

/** Saves keys, as AI and connections does: every save is a new version. */
async function saveKeys(number = '12345', secrets: Record<string, string> = SECRETS) {
  const all = { accessToken: 'made-up-token', testNumbers: `${MINE}, +919000000002`, ...secrets };
  const secret = await encryptIntegrationSecrets(
    await deriveIntegrationsKey(DEV_CLINIC_DB_ENCRYPTION_KEY),
    'whatsapp',
    'meta_cloud',
    all,
  );
  const hints = Object.fromEntries(
    Object.entries(all).flatMap(([k, v]) => (v ? [[k, '…1234']] : [])),
  );
  await s.control`
    INSERT INTO provider_configs (kind, provider_id, enabled, settings, secret_enc, secret_hints)
    VALUES ('whatsapp', 'meta_cloud', true, ${s.control.json({ phoneNumberId: number })}, ${secret}, ${s.control.json(hints)})
    ON CONFLICT (kind) DO UPDATE SET settings = EXCLUDED.settings, secret_enc = EXCLUDED.secret_enc,
      secret_hints = EXCLUDED.secret_hints, enabled = true, version = provider_configs.version + 1`;
}
const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const overview = async () => (await call('GET', '/api/admin/whatsapp')).body;
const tick = (step: string, done = true) =>
  call('PUT', '/api/admin/whatsapp/setup', { step, done });
const allow = (live = true) => call('POST', '/api/admin/whatsapp/live', { live, confirm: true });
const sendTest = () => call('POST', '/api/admin/whatsapp/test');
const realData = () => s.control`UPDATE system_settings SET data_mode = 'real'`;

const status = async (reference: string | undefined, state: string) => {
  const body = JSON.stringify({
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: '12345' },
              statuses: [{ id: 'wamid.test', status: state, biz_opaque_callback_data: reference }],
            },
          },
        ],
      },
    ],
  });
  const mac = createHmac('sha256', SECRETS.appSecret).update(body).digest('hex');
  const res = await app.request(HOOK, {
    method: 'POST',
    headers: { 'x-hub-signature-256': `sha256=${mac}` },
    body,
  });
  expect(res.status).toBe(200);
};

const NOON = Date.parse('2026-12-24T18:00:00Z');
const run = () =>
  runWhatsAppJob(
    {
      CONTROL_DATABASE_URL: CONTROL_APP_URL,
      STORAGE_SWEEPER_DATABASE_URL: PATIENT_SWEEPER_URL,
      CLINIC_DB_ENCRYPTION_KEY: DEV_CLINIC_DB_ENCRYPTION_KEY,
    },
    NOON,
    { fetch: meta },
  );
const clinicIsOn = async () =>
  (await s.patient`SELECT enabled FROM whatsapp_clinics WHERE clinic_id = ${w.a.clinicId}`)[0]
    ?.enabled as boolean | undefined;
const queue = () => s.patient`
  INSERT INTO whatsapp_messages (clinic_id, patient_id, kind, entity_id, language, idempotency_key, status)
  VALUES (${w.a.clinicId}, ${w.a.patientId}, 'lab_ready', ${randomUUID()}, 'en', ${`t:${randomUUID()}`}, 'waiting')`;
const share = async () => {
  role = 'doctor';
  const res = await app.request(
    `/api/rx/${w.a.approvedPrescriptionId}/share`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pdfBase64: Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64'),
        send: true,
      }),
    },
    { PUBLIC_ORIGIN: 'https://public.example.test' },
  );
  role = 'admin';
  return (await res.json()) as { whatsappUrl: string; delivery: { state: string; reason: string } };
};
/** Tries to write the yes straight into the database, as the API's own login. */
const forceYes = (version: number) =>
  s.controlApp.begin(async (q) => {
    await q`SELECT set_config('app.user_id', ${w.superAdminId}, true)`;
    await q`UPDATE whatsapp_live SET config_version = ${version}, updated_by = ${w.superAdminId}`;
  });

describe('real messages', () => {
  it('leave for no clinic without a yes, whoever sends', async () => {
    await saveKeys();
    await realData();
    await queue();
    expect(await run()).toBe(0);
    expect(await clinicIsOn()).toBeFalsy();
    const [runtime] = await s.controlApp`SELECT app.whatsapp_runtime() AS r`;
    expect(
      (runtime?.r as { clinics: { enabled: boolean }[] }).clinics.map((c) => c.enabled),
    ).toEqual(expect.not.arrayContaining([true]));
    // Even with an older copy of the switch in the patient database, the request path refuses too.
    await s.patient`UPDATE whatsapp_clinics SET enabled = true WHERE clinic_id = ${w.a.clinicId}`;
    const shared = await share();
    expect(shared.delivery.state).toBe('failed');
    expect(shared.whatsappUrl).toContain('https://wa.me/');
    expect(sent).toEqual([]);
  });

  it('go to patients after the yes, and stop with other keys, a no, or the tick taken away', async () => {
    await saveKeys();
    await tick('storage');
    await realData();
    expect((await overview()).blockers).toEqual([]);
    const works = async () => {
      sent = [];
      await s.patient`DELETE FROM whatsapp_messages WHERE clinic_id = ${w.a.clinicId}`;
      await run();
      await queue();
      await run();
      return sent.map((m) => m.to);
    };
    expect(await works()).toEqual([]);

    expect((await allow()).status).toBe(200);
    expect(await works()).toEqual([PATIENT.slice(1)]);
    expect((await overview()).real_messages).toBe(true);

    await allow(false);
    expect(await works()).toEqual([]);

    await allow();
    await tick('storage', false);
    expect(await works()).toEqual([]);
    await tick('storage'); // The tick alone does not bring the yes back.
    expect(await works()).toEqual([]);

    await allow();
    expect(await works()).toHaveLength(1);
    await saveKeys();
    expect(await works()).toEqual([]);
    expect((await overview()).real_messages).toBe(false);
  });

  it('are refused with the reason until everything needed is there, also by the database', async () => {
    expect((await allow()).body.code).toBe('NO_KEYS');
    await saveKeys('12345', {});
    expect((await allow()).body.code).toBe('NO_REPLIES');
    await saveKeys();
    expect((await allow()).body).toMatchObject({
      code: 'STORAGE',
      error: expect.stringContaining('stored in India'),
    });
    const [cfg] = await s.control<{ version: number }[]>`
      SELECT version FROM provider_configs WHERE kind = 'whatsapp'`;
    await expect(forceYes(cfg?.version ?? 0)).rejects.toThrow(/storage in India/);

    // Storage was ticked for one number; another number needs its own tick.
    await tick('storage');
    await saveKeys('99999');
    expect((await allow()).body.code).toBe('STORAGE');
    await tick('storage');
    await expect(forceYes(1)).rejects.toThrow(/saved keys/);
    expect((await allow()).status).toBe(200);
  });

  it('are refused while the consent text does not name handling outside India', async () => {
    await saveKeys();
    await tick('storage');
    const other = new Hono<{ Variables: never }>();
    other.use(async (c, next) => {
      c.set('session' as never, session() as never);
      c.set('integrationRegistry' as never, new IntegrationRegistry() as never);
      c.set(
        'dbs' as never,
        {
          control: { db: s.orm('controlApp') },
          getDefaultPatientDb: () => s.orm('patientApp'),
        } as never,
      );
      await next();
    });
    registerWhatsAppSetupRoutes(other as never, {
      getEnv: () => ({}),
      notices: { ...CONSENT_NOTICES, hi: { whatsapp_rx: 'हम आपको WhatsApp पर संदेश भेजते हैं।' } },
    });
    const res = await other.request('/api/admin/whatsapp/live', {
      method: 'POST',
      body: JSON.stringify({ live: true, confirm: true }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'CONSENT_TEXT' });
    expect((await overview()).real_messages).toBe(false);
  });
});

describe('the test message', () => {
  it('goes to the first saved test number only, once, and shows how far it got', async () => {
    expect((await sendTest()).body.code).toBe('NO_KEYS');
    await saveKeys('12345', { ...SECRETS, testNumbers: '' });
    expect((await sendTest()).body.code).toBe('NO_TEST_NUMBER');
    await saveKeys();
    await realData(); // Works before the yes.
    const both = await Promise.all([sendTest(), sendTest()]);
    expect(both.some((r) => r.status === 200)).toBe(true);
    expect(sent.every((m) => m.to === MINE.slice(1))).toBe(true);
    const mine = sent.at(-1)?.reference;
    expect((await overview()).test).toMatchObject({ state: 'sent', reason: null });

    await status(randomUUID(), 'read');
    expect((await overview()).test.state).toBe('sent');
    await status(mine, 'delivered');
    await status(mine, 'sent');
    expect(await overview()).toMatchObject({
      test: { state: 'delivered' },
      setup: { arrived: 'seen' },
    });

    answer = () => Response.json({ error: { code: 132001 } }, { status: 404 });
    await sendTest();
    expect(await overview()).toMatchObject({
      test: { state: 'failed', reason: 'template_problem' },
      setup: { arrived: 'ticked' },
    });
  });

  it('is not sent twice while one is on its way', async () => {
    await saveKeys();
    await s.control`UPDATE whatsapp_live SET test_id = ${randomUUID()}, test_for = '12345',
      test_status = 'waiting', test_at = now()`;
    expect((await sendTest()).body.code).toBe('TEST_RUNNING');
    expect(sent).toEqual([]);
  });
});

describe('the set-up list', () => {
  it('keeps the ticks for the number they were made for, and shows no key', async () => {
    expect((await tick('storage')).body.code).toBe('NO_KEYS');
    expect((await tick('business')).status).toBe(200);
    await saveKeys();
    for (const step of ['storage', 'webhook', 'texts', 'arrived']) await tick(step);
    const seen = await overview();
    expect(seen.setup).toMatchObject({
      business: true,
      storage: true,
      webhook: 'ticked',
      texts: true,
      arrived: 'ticked',
      replies: true,
      test_number: true,
    });
    expect(seen.setup.webhook_url).toMatch(/^https?:\/\/.+\/api\/public\/whatsapp\/webhook$/);
    expect(seen.texts).toHaveLength(4);
    expect(JSON.stringify(seen)).not.toMatch(/made-up|9000000001/);

    await saveKeys('99999');
    expect((await overview()).setup).toMatchObject({
      business: true,
      storage: false,
      webhook: null,
      texts: false,
      arrived: null,
    });
  });

  it('sees by itself that Meta called the address with the right token', async () => {
    await saveKeys();
    const ask = (token: string) =>
      app.request(
        `${HOOK}?hub.mode=subscribe&hub.challenge=123&hub.verify_token=${encodeURIComponent(token)}`,
      );
    expect((await ask('wrong')).status).toBe(403);
    expect((await overview()).setup.webhook).toBeNull();
    expect((await ask(SECRETS.webhookVerifyToken)).status).toBe(200);
    expect((await overview()).setup.webhook).toBe('seen');
  });
});
