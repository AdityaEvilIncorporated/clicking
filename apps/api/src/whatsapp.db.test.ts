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
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import type { AuthenticatedContext } from '@clinic-os/station/auth';
import type { FetchLike } from '@clinic-os/station/integrations';
import { runWhatsAppJob } from '@clinic-os/station/messaging';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './index';

/* T-053: Meta's callback and the automatic prescription message, through the real API. */

const s = openStack();
const owner = s.patient;
const PHONE = `+918${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
const SECRETS = { appSecret: 'made-up-app-secret', webhookVerifyToken: 'made-up-verify-token' };
const HOOK = '/api/public/whatsapp/webhook';
let w: World;
let sent: string[] = [];
let answer: () => Response;
const meta: FetchLike = (_url, init) => {
  sent.push(String(init?.body));
  return Promise.resolve(answer());
};
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
  },
  storage: createMemoryStorage(),
  integrationFetch: meta,
  auth: async (c, next) => {
    c.set(
      'session' as never,
      {
        user: { id: w.a.doctorId },
        activeClinicId: w.a.clinicId,
        activeRole: 'doctor',
      } as unknown as AuthenticatedContext as never,
    );
    await next();
  },
});

const runJob = () =>
  runWhatsAppJob(
    {
      CONTROL_DATABASE_URL: CONTROL_APP_URL,
      STORAGE_SWEEPER_DATABASE_URL: PATIENT_SWEEPER_URL,
      CLINIC_DB_ENCRYPTION_KEY: DEV_CLINIC_DB_ENCRYPTION_KEY,
    },
    Date.parse('2026-12-24T18:00:00Z'),
    { fetch: meta },
  );

beforeAll(async () => {
  w = await buildWorld(s);
  await owner`UPDATE patients SET phone = ${PHONE} WHERE id = ${w.a.patientId}`;
  const key = await deriveIntegrationsKey(DEV_CLINIC_DB_ENCRYPTION_KEY);
  const secret = await encryptIntegrationSecrets(key, 'whatsapp', 'meta_cloud', {
    accessToken: 'test-token',
    testNumbers: PHONE,
    ...SECRETS,
  });
  await s.control`DELETE FROM provider_configs WHERE kind = 'whatsapp'`;
  await s.control`INSERT INTO provider_configs (kind, provider_id, settings, secret_enc)
                  VALUES ('whatsapp', 'meta_cloud', '{"phoneNumberId":"12345"}'::jsonb, ${secret})`;
  await s.control`INSERT INTO clinic_whatsapp (clinic_id, enabled) VALUES (${w.a.clinicId}, true)`;
  await owner`INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
              VALUES (${w.a.clinicId}, ${w.a.patientId}, 'whatsapp_rx', true, ${CONSENT_NOTICE_VERSION}, 'en', ${w.a.ownerId})`;
  await runJob();
});
beforeEach(async () => {
  sent = [];
  answer = () => Response.json({ messages: [{ id: `wamid.${randomUUID()}` }] });
  await owner`DELETE FROM whatsapp_messages WHERE clinic_id = ${w.a.clinicId}`;
  await owner`DELETE FROM whatsapp_opt_outs WHERE phone = ${PHONE}`;
});
afterAll(async () => {
  await s.control`DELETE FROM provider_configs WHERE kind = 'whatsapp'`;
  await s.control`DELETE FROM clinic_whatsapp WHERE clinic_id = ${w.a.clinicId}`;
  await owner`UPDATE whatsapp_clinics SET enabled = false`;
  await s.end();
});

const callback = async (value: object, options: { secret?: string; numberId?: string } = {}) => {
  const body = JSON.stringify({
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: { metadata: { phone_number_id: options.numberId ?? '12345' }, ...value },
          },
        ],
      },
    ],
  });
  const mac = createHmac('sha256', options.secret ?? SECRETS.appSecret)
    .update(body)
    .digest('hex');
  const res = await app.request(HOOK, {
    method: 'POST',
    headers: { 'x-hub-signature-256': `sha256=${mac}`, 'content-type': 'application/json' },
    body,
  });
  return { status: res.status, text: await res.text() };
};
const share = async (extra: object = { send: true }) => {
  const res = await app.request(
    `/api/rx/${w.a.approvedPrescriptionId}/share`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pdfBase64: Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64'),
        ...extra,
      }),
    },
    { PUBLIC_ORIGIN: 'https://public.clinicos.test' },
  );
  expect(res.status).toBe(201);
  return (await res.json()) as {
    token: string;
    whatsappUrl: string;
    delivery?: { state: string; reason: string | null };
  };
};
const delivery = async () => {
  const res = await app.request(`/api/rx/${w.a.approvedPrescriptionId}/delivery`);
  return ((await res.json()) as { delivery: unknown }).delivery;
};
const message = async () =>
  (
    await owner<{ id: string; wamid: string }[]>`
      SELECT id, provider_message_id AS wamid FROM whatsapp_messages WHERE clinic_id = ${w.a.clinicId}`
  )[0];

describe('Meta’s callback', () => {
  it('answers Meta’s set-up check only with the right token', async () => {
    const ask = (token: string, challenge = '12345678', mode = 'subscribe') =>
      app.request(
        `${HOOK}?${new URLSearchParams({ 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge }).toString()}`,
      );
    const ok = await ask(SECRETS.webhookVerifyToken);
    expect([ok.status, await ok.text()]).toEqual([200, '12345678']);
    expect(ok.headers.get('content-type')).toContain('text/plain');
    for (const res of [
      await ask('wrong'),
      await ask(SECRETS.webhookVerifyToken, '<script>'),
      await ask(SECRETS.webhookVerifyToken, '1', 'other'),
      await app.request(HOOK),
    ]) {
      expect([res.status, await res.text()]).toEqual([403, '']);
    }
  });

  it('refuses everything unproven in the same way, and tells a proven caller nothing', async () => {
    const stop = (from: string) => ({
      messages: [{ from, timestamp: '1766570000', text: { body: 'STOP' } }],
    });
    const digits = PHONE.slice(1);
    const refused = { status: 403, text: '' };
    expect(await callback(stop(digits), { secret: 'wrong' })).toEqual(refused);
    const unsigned = await app.request(HOOK, { method: 'POST', body: '{}' });
    expect([unsigned.status, await unsigned.text()]).toEqual([403, '']);
    const huge = await app.request(HOOK, {
      method: 'POST',
      headers: { 'x-hub-signature-256': 'sha256=x', 'content-length': '99999999' },
      body: '{}',
    });
    expect([huge.status, await huge.text()]).toEqual([403, '']);
    const optOuts = () => owner`SELECT phone FROM whatsapp_opt_outs WHERE phone = ${PHONE}`;
    expect(await optOuts()).toHaveLength(0);

    const accepted = { status: 200, text: '{"ok":true}' };
    expect(await callback(stop('14155550100'))).toEqual(accepted);
    expect(await callback(stop(digits), { numberId: '777' })).toEqual(accepted);
    expect(await optOuts()).toHaveLength(0);
    expect(await callback(stop(digits))).toEqual(accepted);
    expect(await callback(stop(digits))).toEqual(accepted);
    expect(await optOuts()).toHaveLength(1);
  });
});

describe('sending a prescription link', () => {
  it('sends nothing unless asked, as before', async () => {
    expect(await share({})).not.toHaveProperty('delivery');
    expect(sent).toEqual([]);
    expect(await delivery()).toBeNull();
  });

  it('sends the PIN-gated link once and shows how far it got', async () => {
    const first = await share();
    expect(first.delivery).toEqual({ state: 'sent', reason: null });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(first.token);
    expect(sent[0]).toContain('soma_prescription_ready');
    expect(sent[0]).not.toMatch(/Test Patient|PIN|medic/i);

    const again = await share();
    expect(again.delivery?.state).toBe('sent');
    expect(again.whatsappUrl).toContain('https://wa.me/');
    expect(sent).toHaveLength(1);

    const m = await message();
    const update = { id: m?.wamid, biz_opaque_callback_data: m?.id, recipient_id: PHONE.slice(1) };
    await callback({ statuses: [{ ...update, status: 'read' }] });
    await callback({ statuses: [{ ...update, status: 'delivered' }] });
    expect(await delivery()).toEqual({ state: 'read', reason: null });
  });

  it('always leaves the link to send by hand, whatever stops the message', async () => {
    answer = () => Response.json({ error: { code: 131026 } }, { status: 400 });
    const failed = await share();
    expect(failed.delivery).toEqual({ state: 'failed', reason: 'not_on_whatsapp' });
    expect(failed.whatsappUrl).toContain('https://wa.me/');

    await callback({
      messages: [{ from: PHONE.slice(1), timestamp: '1766570000', text: { body: 'बंद करो' } }],
    });
    const stopped = await share();
    expect(stopped.delivery).toEqual({ state: 'failed', reason: 'opted_out' });
    expect(stopped.whatsappUrl).toContain('https://wa.me/');
    expect(sent).toHaveLength(1);
  });
});
