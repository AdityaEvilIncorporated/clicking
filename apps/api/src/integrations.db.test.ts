import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import {
  IntegrationModeError,
  IntegrationRegistry,
  type RuntimeIntegrationsSnapshot,
} from '@clinic-os/station/integrations';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { createApp } from './index';

const s = openStack();
const inbox = new TestOtpInbox();
const ORIGIN = 'http://localhost:5174';

const fetchCalls: Array<{ url: string; headers: Headers; body: string }> = [];
const mockedFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const headers = new Headers(init?.headers);
  const body = typeof init?.body === 'string' ? init.body : '';
  fetchCalls.push({ url, headers, body });

  if (url.includes('generativelanguage.googleapis.com')) {
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    chief_complaints: [],
                    diagnosis: [],
                    investigations: [],
                    advice: [],
                    prior_meds_mentioned_not_prescribed: [],
                    follow_up: null,
                    audio_quality: 'ok',
                    medications: [
                      {
                        brand: 'Dolo 650',
                        generic_salt: null,
                        dose: '1 tablet',
                        frequency: 'BD',
                        duration: { value: 3, unit: 'days' },
                        route: 'oral',
                        instructions: null,
                        source_quote: 'DOCTOR: Dolo 650 1 tablet BD for 3 days.',
                        confidence: 0.98,
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  if (url.includes('api.brevo.com/v3/account')) {
    return new Response(JSON.stringify({ email: 'ops@example.test' }), { status: 200 });
  }
  if (url.includes('api.brevo.com/v3/smtp/email')) {
    return new Response(JSON.stringify({ messageId: '<msg-1@example.test>' }), { status: 201 });
  }
  return new Response(JSON.stringify({ error: 'unexpected url in test' }), { status: 404 });
};

const registry = new IntegrationRegistry({ ttlMs: 60_000 });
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
  integrationRegistry: registry,
  integrationFetch: mockedFetch,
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
    return this.call('/api/auth/sign-in/email-otp', { body: { email, otp: code?.otp } });
  }
}

function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of input.replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error('bad base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function totp(secretB32: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const off = (h[h.length - 1] ?? 0) & 0xf;
  const code = ((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000).toString();
  return code.padStart(6, '0');
}

beforeAll(async () => {
  w = await buildWorld(s);
});

afterAll(async () => {
  // The files that run after this one expect made-up data.
  await s.control`UPDATE system_settings SET data_mode = 'synthetic'`;
  await s.end();
});

describe('T-028: Integrations RLS, HKDF secret protection, hot-reload & data mode guard', () => {
  it('enforces RLS on provider_configs, system_settings, and platform_audit_events', async () => {
    await s.controlApp.begin(async (tx) => {
      await tx`SELECT set_config('app.user_id', ${w.a.ownerId}, true), set_config('app.clinic_id', '', true)`;
      const rows = await tx`SELECT * FROM provider_configs`;
      expect(rows).toEqual([]);
      const sysRows = await tx`SELECT * FROM system_settings`;
      expect(sysRows).toEqual([]);
      await expect(
        tx.savepoint(
          (sp) => sp`INSERT INTO provider_configs (kind, provider_id) VALUES ('ai', 'mock')`,
        ),
      ).rejects.toMatchObject({ code: '42501' });
      const updatedSys = await tx.savepoint(
        (sp) => sp`UPDATE system_settings SET data_mode = 'real' WHERE id = 1 RETURNING id`,
      );
      expect(updatedSys).toEqual([]);
      await expect(
        tx.savepoint(
          (sp) =>
            sp`INSERT INTO platform_audit_events (actor_user_id, action, target) VALUES (${w.a.ownerId}, 'test', 'ai')`,
        ),
      ).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('saves AI Studio encrypted, never returns or logs secrets, switches scribe live, and enforces real-mode guard', async () => {
    const adminEmail = `super-int-${randomUUID()}@example.test`;
    const [u] = await s.control<{ id: string }[]>`
      INSERT INTO users (email, email_verified, full_name, is_super_admin)
      VALUES (${adminEmail}, true, 'Super Int Admin', true)
      RETURNING id`;
    const adminId = u?.id ?? '';

    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...a) => logs.push(a.join(' ')));
    const errSpy = vi.spyOn(console, 'error').mockImplementation((...a) => logs.push(a.join(' ')));

    try {
      const browser = new Browser();
      await browser.signIn(adminEmail);
      const enr = await browser.call('/api/auth/two-factor/enable', { body: {} });
      expect(enr.status).toBe(200);
      const secret = new URL(enr.body.totpURI as string).searchParams.get('secret') ?? '';
      expect(
        (await browser.call('/api/auth/two-factor/verify-totp', { body: { code: totp(secret) } }))
          .status,
      ).toBe(200);

      // Non-admin clinic owner is refused (403).
      const [ownerUser] = await s.control<{ email: string }[]>`
        SELECT email FROM users WHERE id = ${w.a.ownerId}`;
      const ownerBrowser = new Browser();
      await ownerBrowser.signIn(ownerUser?.email ?? '');
      expect((await ownerBrowser.call('/api/admin/integrations')).status).toBe(403);

      // Save AI Studio with a synthetic secret.
      const secretKey = 'AIzaSySyntheticIntegrationSecret7788';
      const saveRes = await browser.call('/api/admin/integrations/ai', {
        method: 'PUT',
        body: {
          provider_id: 'gemini_dev',
          settings: { modelId: 'gemini-2.5-flash' },
          secrets: { apiKey: secretKey },
        },
      });
      expect(saveRes.status).toBe(200);
      expect(JSON.stringify(saveRes.body)).not.toContain(secretKey);
      expect(saveRes.body.config?.secret_hints).toEqual({ apiKey: '…7788' });
      expect(saveRes.body.config?.secret_enc).toBeUndefined();

      // DB holds ciphertext only, never plaintext.
      const [dbRow] = await s.control<{ secret_enc: string }[]>`
        SELECT secret_enc FROM provider_configs WHERE kind = 'ai'`;
      expect(dbRow?.secret_enc).toMatch(/^v1\./);
      expect(dbRow?.secret_enc).not.toContain(secretKey);

      // Test Connection passes via mocked fetch and leaves masked GET state intact.
      const testRes = await browser.call('/api/admin/integrations/ai/test', {
        method: 'POST',
        body: {
          provider_id: 'gemini_dev',
          settings: { modelId: 'gemini-2.5-flash' },
          secrets: {},
        },
      });
      expect(testRes.status).toBe(200);
      expect(testRes.body.ok).toBe(true);

      const getRes = await browser.call('/api/admin/integrations');
      expect(getRes.status).toBe(200);
      expect(JSON.stringify(getRes.body)).not.toContain(secretKey);
      expect(getRes.body.resolved?.ai).toMatchObject({
        provider_id: 'gemini_dev',
        source: 'config',
      });
      // Files are in the clinics' own databases, and nobody can move them into memory.
      const got = getRes.body as unknown as {
        resolved: Record<string, unknown>;
        catalog: { kind: string; providerId: string }[];
      };
      expect(got.resolved.storage).toEqual({ provider_id: 'postgres', source: 'default' });
      expect(got.catalog.filter((d) => d.kind === 'storage').map((d) => d.providerId)).toEqual([
        'postgres',
        'gcs',
      ]);
      const inMemory = await browser.call('/api/admin/integrations/storage', {
        method: 'PUT',
        body: { provider_id: 'memory', settings: {}, secrets: {} },
      });
      expect(inMemory.status).toBe(400);

      // Runtime status & extractEncounter use the newly saved AI Studio provider without restart.
      const statusRes = await browser.call('/api/admin/integrations/runtime-status');
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.ai).toMatchObject({
        provider_id: 'gemini_dev',
        adapter_id: 'gemini_dev:gemini-2.5-flash',
        source: 'config',
      });

      const snapRows = await s.controlApp.unsafe<{ snapshot: RuntimeIntegrationsSnapshot }[]>(
        'SELECT app.runtime_integrations_snapshot() AS snapshot',
      );
      const { provider } = await registry.resolveAiProvider(
        { CLINIC_DB_ENCRYPTION_KEY: DEV_CLINIC_DB_ENCRYPTION_KEY },
        snapRows[0]?.snapshot ?? { data_mode: 'synthetic', settings_version: 1, configs: [] },
        { fetch: mockedFetch },
      );
      const scribeDraft = await provider.extract({
        text: 'DOCTOR: Dolo 650 1 tablet BD for 3 days.',
      });
      expect(scribeDraft.medications[0]?.brand).toBe('Dolo 650');
      expect(fetchCalls.some((c) => c.headers.get('x-goog-api-key') === secretKey)).toBe(true);

      // Switching to real mode is blocked while AI is gemini_dev (synthetic only) and eval gate missing.
      const blockedReal = await browser.call('/api/admin/system/data-mode', {
        method: 'PUT',
        body: { data_mode: 'real', confirm_pilot_and_consent: true },
      });
      expect(blockedReal.status).toBe(409);

      // Disable AI Studio → reverts to mock default without restart.
      const disRes = await browser.call('/api/admin/integrations/ai/disable', { method: 'POST' });
      expect(disRes.status).toBe(200);
      const statusAfterDisable = await browser.call('/api/admin/integrations/runtime-status');
      expect(statusAfterDisable.body.ai).toMatchObject({ provider_id: 'mock', source: 'default' });

      // Configure India-only Vertex AI + record passing owner_clips eval + test connection → real mode allowed.
      const fakeSa = JSON.stringify({
        type: 'service_account',
        project_id: 'clinic-os-india',
        private_key_id: 'k1',
        private_key:
          '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n',
        client_email: 'sa@clinic-os-india.iam.gserviceaccount.com',
        token_uri: 'https://oauth2.googleapis.com/token',
      });
      await browser.call('/api/admin/integrations/ai', {
        method: 'PUT',
        body: {
          provider_id: 'vertex',
          settings: {
            projectId: 'clinic-os-india',
            location: 'asia-south1',
            modelId: 'gemini-2.5-flash',
          },
          secrets: { serviceAccountJson: fakeSa },
        },
      });
      // Record a passing integration.tested audit event and passing owner_clips eval run.
      await s.control`
        INSERT INTO platform_audit_events (actor_user_id, action, target, metadata)
        VALUES (${adminId}, 'integration.tested', 'ai:vertex', '{"ok": true}'::jsonb)`;
      await s.control`
        INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn, predicted_rows, hallucinated_rows, pipeline_version, report_sha256, recorded_by)
        VALUES (${w.a.clinicId}, 'owner_clips', 'vertex', 'vertex_mumbai', 10, 20, 0, 0, 20, 0, 'v1', ${'a'.repeat(64)}, ${adminId})`;

      const realOk = await browser.call('/api/admin/system/data-mode', {
        method: 'PUT',
        body: { data_mode: 'real', confirm_pilot_and_consent: true },
      });
      expect(realOk.status).toBe(200);
      expect(realOk.body.data_mode).toBe('real');

      // Saving a synthetic-only provider (gemini_dev) in real mode is refused (409).
      const blockedSave = await browser.call('/api/admin/integrations/ai', {
        method: 'PUT',
        body: {
          provider_id: 'gemini_dev',
          settings: { modelId: 'gemini-2.5-flash' },
          secrets: { apiKey: 'AIzaSyBlockedInReal' },
        },
      });
      expect(blockedSave.status).toBe(409);

      // Runtime also refuses dev_display in real mode.
      await expect(
        registry.resolveEmailOtpProvider(
          { APP_ENV: 'development', AUTH_OTP_PROVIDER: 'test' },
          { data_mode: 'real', settings_version: 2, configs: [] },
          { testInbox: inbox },
        ),
      ).rejects.toBeInstanceOf(IntegrationModeError);

      // Real data stays real (T-141): not through the API, and not in the database.
      const back = await browser.call('/api/admin/system/data-mode', {
        method: 'PUT',
        body: { data_mode: 'synthetic' },
      });
      expect(back.status).toBe(409);
      expect(back.body.code).toBe('REAL_DATA_STAYS');
      const asAdmin = (statement: string) =>
        s.controlApp.begin(async (tx) => {
          await tx`SELECT set_config('app.user_id', ${adminId}, true)`;
          await tx.unsafe(statement);
        });
      for (const statement of [
        `UPDATE system_settings SET data_mode = 'synthetic'`,
        `INSERT INTO system_settings (id, data_mode) VALUES (1, 'synthetic')
           ON CONFLICT (id) DO UPDATE SET data_mode = 'synthetic'`,
        `DELETE FROM system_settings`,
      ]) {
        await expect(asAdmin(statement)).rejects.toMatchObject({ code: '42501' });
      }
      // The same person may change the rest of the row, so it is the way back that is refused.
      await asAdmin(`UPDATE system_settings SET version = version + 1`);
      const [mode] = await s.control`SELECT data_mode FROM system_settings`;
      expect(mode?.data_mode).toBe('real');

      expect(logs.join('\n')).not.toContain(secretKey);
      expect(logs.join('\n')).not.toContain('BEGIN PRIVATE KEY');
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});
