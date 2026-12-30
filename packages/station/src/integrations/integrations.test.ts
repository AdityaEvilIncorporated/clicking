import { deriveIntegrationsKey, encryptIntegrationSecrets } from '@clinic-os/db/crypto';
import { describe, expect, it } from 'vitest';
import { TestOtpInbox } from '../auth/providers';
import { createMemoryRealtime } from '../realtime/broker-memory';
import { createMemoryStorage } from '../storage/memory';
import {
  findProviderDefinition,
  listProviderDescriptors,
  validateProviderPayload,
} from './catalog';
import { BrevoEmailOtpProvider, ZeptoMailEmailOtpProvider } from './email-adapters';
import {
  IntegrationModeError,
  IntegrationRegistry,
  testProviderConnection,
  type RuntimeIntegrationsSnapshot,
} from './registry';
import { createMetaCloudWhatsAppProvider, createWaMeProvider } from './whatsapp';

const ENC_KEY = Buffer.alloc(32, 7).toString('base64');

function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; method: string; headers: Headers; body: string }> = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : '';
    calls.push({ url, method: init?.method ?? 'GET', headers, body });
    return handler(url, init);
  };
  return { fetch: fetchImpl, calls };
}

describe('integrations catalog & validation', () => {
  it('describes all 6 kinds with field schemas and residency tags', () => {
    const descriptors = listProviderDescriptors();
    const kinds = new Set(descriptors.map((d) => d.kind));
    expect([...kinds].sort()).toEqual([
      'ai',
      'email',
      'payments',
      'realtime',
      'storage',
      'whatsapp',
    ]);
    expect(findProviderDefinition('ai', 'vertex')?.allowedInRealMode).toBe(true);
    expect(findProviderDefinition('ai', 'gemini_dev')?.allowedInRealMode).toBe(false);
    expect(findProviderDefinition('email', 'dev_display')?.allowedInRealMode).toBe(false);
  });

  it('merges existing secrets when omitted on edit and masks hints without leaking secrets', () => {
    const def = findProviderDefinition('ai', 'gemini_dev');
    expect(def).toBeDefined();
    if (!def) return;

    const saved = validateProviderPayload(
      def,
      { modelId: 'gemini-3.5-flash-lite' },
      { apiKey: 'AIzaSySyntheticKey9988' },
    );
    expect(saved.secrets.apiKey).toBe('AIzaSySyntheticKey9988');
    expect(saved.secretHints).toEqual({ apiKey: '…9988' });

    const edited = validateProviderPayload(
      def,
      { modelId: 'gemini-3.5-flash-lite' },
      { apiKey: '' },
      saved.secrets,
    );
    expect(edited.secrets.apiKey).toBe('AIzaSySyntheticKey9988');
    expect(edited.secretHints).toEqual({ apiKey: '…9988' });
  });

  it('refuses Razorpay keys that are for the other kind of money', () => {
    const def = findProviderDefinition('payments', 'razorpay');
    if (!def) throw new Error('no razorpay');
    const secrets = { keyId: 'rzp_live_made_up', keySecret: 'x', webhookSecret: 'y' };
    expect(() => validateProviderPayload(def, { environment: 'test' }, secrets)).toThrow(
      /starts with rzp_test_/,
    );
    expect(
      validateProviderPayload(def, { environment: 'live' }, secrets).settings.environment,
    ).toBe('live');
    // Also when only the setting changes and the old keys stay.
    expect(() => validateProviderPayload(def, { environment: 'test' }, {}, secrets)).toThrow();
  });

  it('never leaks submitted values in validation errors', () => {
    const def = findProviderDefinition('email', 'zeptomail');
    expect(def).toBeDefined();
    if (!def) return;
    const err = (() => {
      try {
        validateProviderPayload(
          def,
          { fromEmail: 'secret-bad-email-value', apiEndpoint: 'http://insecure.example' },
          { apiKey: 'Zoho-secret-token-should-not-leak' },
        );
      } catch (e) {
        return e as Error;
      }
      return null;
    })();
    expect(err).not.toBeNull();
    expect(err?.message).not.toContain('secret-bad-email-value');
    expect(err?.message).not.toContain('Zoho-secret-token');
  });
});

describe('IntegrationRegistry resolution, caching, defaults, env overrides & mode guard', () => {
  it('resolves zero-account defaults in synthetic mode and AI Studio when key is in env', async () => {
    const registry = new IntegrationRegistry();
    const empty: RuntimeIntegrationsSnapshot = {
      data_mode: 'synthetic',
      settings_version: 1,
      configs: [],
    };

    const aiDefault = await registry.resolveAiProvider({}, empty);
    expect(aiDefault.meta).toMatchObject({ providerId: 'mock', source: 'default' });

    const aiStudioEnv = await registry.resolveAiProvider(
      { GEMINI_DEV_SYNTHETIC_API_KEY: 'AIzaSyTest1234' },
      empty,
    );
    expect(aiStudioEnv.meta).toMatchObject({ providerId: 'gemini_dev', source: 'env' });

    const storageDefault = await registry.resolveStorageProvider({}, empty);
    expect(storageDefault.meta).toMatchObject({ providerId: 'memory', source: 'default' });

    const waDefault = await registry.resolveWhatsAppProvider({}, empty);
    expect(waDefault.meta).toMatchObject({ providerId: 'wa_me', source: 'default' });
    expect(waDefault.provider.createShareLink('9876543210', 'Hello')).toBe(
      'https://wa.me/919876543210?text=Hello',
    );

    const inbox = new TestOtpInbox();
    const emailDev = await registry.resolveEmailOtpProvider({ APP_ENV: 'development' }, empty, {
      testInbox: inbox,
    });
    expect(emailDev.meta).toMatchObject({ providerId: 'dev_display', source: 'default' });

    const emailProd = await registry.resolveEmailOtpProvider({ APP_ENV: 'production' }, empty, {
      testInbox: inbox,
    });
    expect(emailProd.meta).toMatchObject({ providerId: 'none', source: 'default' });
    expect(emailProd.provider.isConfigured()).toBe(false);
  });

  it('switches active provider from encrypted DB config without restart and invalidates cache', async () => {
    const key = await deriveIntegrationsKey(ENC_KEY);
    const encAi = await encryptIntegrationSecrets(key, 'ai', 'gemini_dev', {
      apiKey: 'AIzaSySavedInDb5678',
    });

    let loadCount = 0;
    let currentSnapshot: RuntimeIntegrationsSnapshot = {
      data_mode: 'synthetic',
      settings_version: 1,
      configs: [],
    };
    const loader = async () => {
      loadCount += 1;
      return currentSnapshot;
    };

    const registry = new IntegrationRegistry({ ttlMs: 60_000 });
    const s1 = await registry.getSnapshot(loader);
    const s2 = await registry.getSnapshot(loader);
    expect(s1).toBe(s2);
    expect(loadCount).toBe(1);

    // Save gemini_dev config and invalidate cache: switches immediately without restart.
    currentSnapshot = {
      data_mode: 'synthetic',
      settings_version: 2,
      configs: [
        {
          kind: 'ai',
          provider_id: 'gemini_dev',
          enabled: true,
          settings: { modelId: 'gemini-3.5-flash-lite' },
          secret_enc: encAi,
          version: 1,
        },
      ],
    };
    registry.invalidate();

    const s3 = await registry.getSnapshot(loader);
    expect(loadCount).toBe(2);

    const f = fakeFetch(
      () =>
        new Response(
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
                            dose: '1 tab',
                            frequency: 'SOS',
                            duration: null,
                            route: 'oral',
                            instructions: null,
                            source_quote: 'DOCTOR: Dolo 650 SOS.',
                            confidence: 0.96,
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
        ),
    );

    const resolved = await registry.resolveAiProvider({ CLINIC_DB_ENCRYPTION_KEY: ENC_KEY }, s3, {
      fetch: f.fetch,
    });
    expect(resolved.meta).toMatchObject({ providerId: 'gemini_dev', source: 'config' });
    const draft = await resolved.provider.extract({ text: 'DOCTOR: Dolo 650 SOS.' });
    expect(draft.medications[0]?.brand).toBe('Dolo 650');
    expect(f.calls[0]?.url).toContain('generativelanguage.googleapis.com');
    expect(f.calls[0]?.headers.get('x-goog-api-key')).toBe('AIzaSySavedInDb5678');

    // Env override beats DB config.
    const envOverride = await registry.resolveAiProvider(
      { CLINIC_DB_ENCRYPTION_KEY: ENC_KEY, AI_MODE: 'mock' },
      s3,
    );
    expect(envOverride.meta).toMatchObject({ providerId: 'mock', source: 'env' });
  });

  it('refuses synthetic-only providers (gemini_dev, mock, memory, dev_display) in real mode', async () => {
    const key = await deriveIntegrationsKey(ENC_KEY);
    const encAi = await encryptIntegrationSecrets(key, 'ai', 'gemini_dev', {
      apiKey: 'AIzaSyBlockedInReal1234',
    });
    const registry = new IntegrationRegistry();
    const realSnapshot: RuntimeIntegrationsSnapshot = {
      data_mode: 'real',
      settings_version: 2,
      configs: [
        {
          kind: 'ai',
          provider_id: 'gemini_dev',
          enabled: true,
          settings: { modelId: 'gemini-3.5-flash-lite' },
          secret_enc: encAi,
          version: 1,
        },
        {
          kind: 'storage',
          provider_id: 'memory',
          enabled: true,
          settings: {},
          secret_enc: null,
          version: 1,
        },
        {
          kind: 'realtime',
          provider_id: 'memory',
          enabled: true,
          settings: {},
          secret_enc: null,
          version: 1,
        },
        {
          kind: 'email',
          provider_id: 'dev_display',
          enabled: true,
          settings: {},
          secret_enc: null,
          version: 1,
        },
      ],
    };

    await expect(
      registry.resolveAiProvider({ CLINIC_DB_ENCRYPTION_KEY: ENC_KEY }, realSnapshot),
    ).rejects.toBeInstanceOf(IntegrationModeError);
    await expect(
      registry.resolveAiProvider({ GEMINI_DEV_SYNTHETIC_API_KEY: 'x' }, realSnapshot),
    ).rejects.toBeInstanceOf(IntegrationModeError);
    await expect(
      registry.resolveStorageProvider({}, realSnapshot, { memoryFallback: createMemoryStorage() }),
    ).rejects.toBeInstanceOf(IntegrationModeError);
    await expect(
      registry.resolveRealtimeBroker({}, realSnapshot, {
        memoryFallback: createMemoryRealtime(),
      }),
    ).rejects.toBeInstanceOf(IntegrationModeError);
    await expect(
      registry.resolveEmailOtpProvider({ APP_ENV: 'development' }, realSnapshot, {
        testInbox: new TestOtpInbox(),
      }),
    ).rejects.toBeInstanceOf(IntegrationModeError);
    await expect(
      registry.resolveEmailOtpProvider(
        { APP_ENV: 'development', AUTH_OTP_PROVIDER: 'test' },
        realSnapshot,
        { testInbox: new TestOtpInbox() },
      ),
    ).rejects.toBeInstanceOf(IntegrationModeError);
  });

  it('supports Brevo env bootstrap in preview/production/real mode and lets DB config override it', async () => {
    const registry = new IntegrationRegistry();
    const emptyReal: RuntimeIntegrationsSnapshot = {
      data_mode: 'real',
      settings_version: 1,
      configs: [],
    };

    const okFetch = fakeFetch(() => new Response('{"messageId":"m-1"}', { status: 201 }));
    const fromEnv = await registry.resolveEmailOtpProvider(
      {
        APP_ENV: 'production',
        BREVO_API_KEY: 'xkeysib-bootstrap',
        BREVO_FROM_EMAIL: 'otp@example.test',
        BREVO_FROM_NAME: 'Clinic OS Test',
      },
      emptyReal,
      { fetch: okFetch.fetch },
    );
    expect(fromEnv.provider.isConfigured()).toBe(true);
    expect(fromEnv.meta).toMatchObject({
      kind: 'email',
      providerId: 'brevo',
      source: 'env',
      dataMode: 'real',
    });
    await fromEnv.provider.sendOtp({ email: 'doc@example.test', otp: '123456', type: 'sign-in' });
    expect(okFetch.calls[0]?.url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(okFetch.calls[0]?.headers.get('api-key')).toBe('xkeysib-bootstrap');

    // Missing BREVO_FROM_EMAIL still fails closed (503).
    const missingFrom = await registry.resolveEmailOtpProvider(
      { APP_ENV: 'preview', BREVO_API_KEY: 'xkeysib-bootstrap' },
      emptyReal,
    );
    expect(missingFrom.provider.isConfigured()).toBe(false);
    expect(missingFrom.meta).toMatchObject({
      kind: 'email',
      providerId: 'none',
      source: 'default',
    });

    // Active DB config (including explicit 'none' or 'zeptomail') overrides the env bootstrap.
    const disabledInDb: RuntimeIntegrationsSnapshot = {
      data_mode: 'real',
      settings_version: 2,
      configs: [
        {
          kind: 'email',
          provider_id: 'none',
          enabled: true,
          settings: {},
          secret_enc: null,
          version: 1,
        },
      ],
    };
    const overridden = await registry.resolveEmailOtpProvider(
      {
        APP_ENV: 'production',
        BREVO_API_KEY: 'xkeysib-bootstrap',
        BREVO_FROM_EMAIL: 'otp@example.test',
      },
      disabledInDb,
    );
    expect(overridden.provider.isConfigured()).toBe(false);
    expect(overridden.meta).toMatchObject({
      kind: 'email',
      providerId: 'none',
      source: 'config',
    });

    const key = await deriveIntegrationsKey(ENC_KEY);
    const enc = await encryptIntegrationSecrets(key, 'email', 'zeptomail', {
      apiKey: 'Zoho-enczapikey db-key',
    });
    const zeptoInDb: RuntimeIntegrationsSnapshot = {
      data_mode: 'real',
      settings_version: 3,
      configs: [
        {
          kind: 'email',
          provider_id: 'zeptomail',
          enabled: true,
          settings: { fromEmail: 'noreply@example.in', fromName: 'Clinic' },
          secret_enc: enc,
          version: 1,
        },
      ],
    };
    const zeptoResolved = await registry.resolveEmailOtpProvider(
      {
        APP_ENV: 'production',
        CLINIC_DB_ENCRYPTION_KEY: ENC_KEY,
        BREVO_API_KEY: 'xkeysib-bootstrap',
        BREVO_FROM_EMAIL: 'otp@example.test',
      },
      zeptoInDb,
    );
    expect(zeptoResolved.provider.isConfigured()).toBe(true);
    expect(zeptoResolved.meta).toMatchObject({
      kind: 'email',
      providerId: 'zeptomail',
      source: 'config',
    });

    // AUTH_OTP_PROVIDER=test in synthetic development still takes precedence over BREVO_* env vars.
    const testInbox = new TestOtpInbox();
    const testResolved = await registry.resolveEmailOtpProvider(
      {
        APP_ENV: 'development',
        AUTH_OTP_PROVIDER: 'test',
        BREVO_API_KEY: 'xkeysib-bootstrap',
        BREVO_FROM_EMAIL: 'otp@example.test',
      },
      { data_mode: 'synthetic', settings_version: 1, configs: [] },
      { testInbox },
    );
    expect(testResolved.provider.isConfigured()).toBe(true);
    expect(testResolved.meta).toMatchObject({
      kind: 'email',
      providerId: 'dev_display',
      source: 'env',
      dataMode: 'synthetic',
    });
  });
});

describe('connection test probes and email/whatsapp adapters', () => {
  it('tests AI Studio, Upstash, Meta Cloud, Brevo, and ZeptoMail via mocked fetch', async () => {
    const aiFetch = fakeFetch(
      () =>
        new Response(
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
                        medications: [],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
    );
    const aiRes = await testProviderConnection(
      'ai',
      'gemini_dev',
      { modelId: 'gemini-3.5-flash-lite' },
      { apiKey: 'AIzaSyTest' },
      { dataMode: 'synthetic', fetch: aiFetch.fetch },
    );
    expect(aiRes.ok).toBe(true);
    expect(aiFetch.calls[0]?.url).toContain(':generateContent');

    const upstashFetch = fakeFetch(
      () => new Response(JSON.stringify({ result: 'PONG' }), { status: 200 }),
    );
    const upstashRes = await testProviderConnection(
      'realtime',
      'upstash',
      { restUrl: 'https://ap-south-1-test.upstash.io' },
      { restToken: 'tok' },
      { dataMode: 'real', fetch: upstashFetch.fetch },
    );
    expect(upstashRes.ok).toBe(true);
    expect(upstashRes.detail).toContain('PONG');

    const waFetch = fakeFetch(
      () => new Response(JSON.stringify({ id: '12345', verified_name: 'Clinic' }), { status: 200 }),
    );
    const waRes = await testProviderConnection(
      'whatsapp',
      'meta_cloud',
      { phoneNumberId: '12345', apiVersion: 'v25.0' },
      { accessToken: 'meta-token' },
      { dataMode: 'synthetic', fetch: waFetch.fetch },
    );
    expect(waRes.ok).toBe(true);

    const brevoFetch = fakeFetch(
      () => new Response(JSON.stringify({ email: 'ops@example.test' }), { status: 200 }),
    );
    const brevoRes = await testProviderConnection(
      'email',
      'brevo',
      { fromEmail: 'ops@example.test' },
      { apiKey: 'xkeysib-test' },
      { dataMode: 'real', fetch: brevoFetch.fetch },
    );
    expect(brevoRes.ok).toBe(true);

    const zeptoFetch = fakeFetch(() => new Response('{"error":"validation"}', { status: 400 }));
    const zeptoRes = await testProviderConnection(
      'email',
      'zeptomail',
      { fromEmail: 'ops@example.test', apiEndpoint: 'https://api.zeptomail.in/v1.1/email' },
      { apiKey: 'Zoho-enczapikey test' },
      { dataMode: 'real', fetch: zeptoFetch.fetch },
    );
    expect(zeptoRes.ok).toBe(true);
  });

  it('sends OTP emails and WhatsApp messages without leaking PII on errors', async () => {
    const f = fakeFetch(() => new Response('{"message":"bad"}', { status: 401 }));
    const zepto = new ZeptoMailEmailOtpProvider({
      apiKey: 'secret-key',
      fromEmail: 'noreply@example.test',
      fetch: f.fetch,
    });
    const err = await zepto
      .sendOtp({ email: 'doctor.pii@example.test', otp: '987654', type: 'sign-in' })
      .catch((e: Error) => e);
    expect((err as Error).message).not.toContain('doctor.pii');
    expect((err as Error).message).not.toContain('987654');
    expect((err as Error).message).not.toContain('secret-key');

    const okFetch = fakeFetch(
      () => new Response('{"messages":[{"id":"wamid.1"}]}', { status: 200 }),
    );
    const brevo = new BrevoEmailOtpProvider({
      apiKey: 'brevo-key',
      fromEmail: 'noreply@example.test',
      fetch: okFetch.fetch,
    });
    await brevo.sendOtp({ email: 'doc@example.test', otp: '112233', type: 'sign-in' });
    expect(okFetch.calls[0]?.url).toBe('https://api.brevo.com/v3/smtp/email');

    // The code is in the subject, so two emails can't be mistaken for each other.
    expect(JSON.parse(String(okFetch.calls[0]?.body))).toMatchObject({
      subject: '112233 is your Soma sign-in code',
    });

    // Invitations (T-126) go the same way, as plain text, through both providers.
    const mail = { to: 'desk.pii@example.test', subject: 'Test subject', text: 'Line 1\nLine 2' };
    const refused = await zepto.sendPlain(mail).catch((e: Error) => e);
    expect(String(refused)).toBe('EmailDeliveryError: zeptomail email delivery failed (401)');
    await brevo.sendPlain(mail);
    const body = JSON.parse(String(okFetch.calls[1]?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      sender: { email: 'noreply@example.test', name: 'Soma' },
      to: [{ email: mail.to }],
      subject: mail.subject,
      textContent: mail.text,
    });

    const metaWa = createMetaCloudWhatsAppProvider({
      phoneNumberId: '1234567890',
      accessToken: 'wa-token',
      allowedNumbers: ['9876543210'],
      fetch: okFetch.fetch,
    });
    const message = { name: 't', language: 'en' as const, body: ['Test Clinic'] };
    expect(await metaWa.sendTemplate?.('9876543210', message, 'ref')).toEqual({
      ok: true,
      messageId: 'wamid.1',
    });
    expect(createWaMeProvider().createShareLink('+91 98765 43210', 'Hi')).toBe(
      'https://wa.me/919876543210?text=Hi',
    );
  });
});
