import { deriveIntegrationsKey, encryptIntegrationSecrets } from '@clinic-os/db/crypto';
import {
  createStaticEntitlements,
  defineDockApi,
  defineManifest,
  defineSettings,
} from '@clinic-os/dock-sdk/server';
import {
  IntegrationModeError,
  IntegrationRegistry,
  type RuntimeIntegrationsSnapshot,
} from '@clinic-os/station/integrations';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from './index';

const TEST_DOCK_MANIFEST = defineManifest({
  id: 'port-probe',
  name: 'Port Probe',
  version: '0.1.0',
  tier: 'shell',
  description: 'Test dock verifying station storage and AI ports (T-033).',
  routes: [],
  sidebar: [],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: [],
  meters: [],
});

const TEST_DOCK_SETTINGS = defineSettings(z.object({}));

const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';
const USER_A = '00000000-0000-4000-8000-00000000a0a1';
const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

describe('station dock ports (T-033)', () => {
  it('forwards station storage and decrypts DB-configured AI provider via IntegrationRegistry', async () => {
    const fetchCalls: string[] = [];
    const mockedFetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      fetchCalls.push(url);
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
                          source_quote: 'DOCTOR: Dolo 650 1 tablet BD 3 days',
                          confidence: 0.99,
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
    };

    const probeDock = {
      manifest: TEST_DOCK_MANIFEST,
      settings: TEST_DOCK_SETTINGS,
      api: defineDockApi(TEST_DOCK_MANIFEST, (r) => {
        r.get('/probe', async (c) => {
          const storage = c.get('storage');
          const resolveAi = c.get('resolveAiProvider');
          const ai = resolveAi ? await resolveAi() : null;
          const draft = ai
            ? await ai.extract({ text: 'DOCTOR: Dolo 650 1 tablet BD 3 days' })
            : null;
          return c.json({
            storageKind: storage?.kind ?? null,
            aiId: ai?.id ?? null,
            meds: draft?.medications.map((m) => m.brand) ?? [],
          });
        });
      }),
    };

    const key = await deriveIntegrationsKey(TEST_ENCRYPTION_KEY);
    const secretEnc = await encryptIntegrationSecrets(key, 'ai', 'gemini_dev', {
      apiKey: 'test-synthetic-api-key-1234',
    });

    const snapshot: RuntimeIntegrationsSnapshot = {
      data_mode: 'synthetic',
      settings_version: 2,
      configs: [
        {
          kind: 'ai',
          provider_id: 'gemini_dev',
          enabled: true,
          settings: { modelId: 'gemini-2.5-flash' },
          secret_enc: secretEnc,
          version: 1,
        },
      ],
    };
    const registry = new IntegrationRegistry({ ttlMs: 60_000 });
    await registry.getSnapshot(() => Promise.resolve(snapshot));

    const app = createApp({
      docks: [probeDock],
      entitlements: createStaticEntitlements({ enabled: ['port-probe'] }),
      auth: async (c, next) => {
        c.set('clinic', { clinicId: CLINIC_A, userId: USER_A });
        c.set('role', 'doctor');
        await next();
      },
      storage: createMemoryStorage(),
      integrationRegistry: registry,
      integrationFetch: mockedFetch,
    });

    const res = await app.fetch(new Request('http://localhost/api/d/port-probe/probe'), {
      CLINIC_DB_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      storageKind: 'memory',
      aiId: 'gemini_dev:gemini-2.5-flash',
      meds: ['Dolo 650'],
    });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]).toContain('generativelanguage.googleapis.com');
  });

  it('throws IntegrationModeError in real mode and fails closed on unconfigured storage', async () => {
    let caught: unknown = null;
    const probeDock = {
      manifest: TEST_DOCK_MANIFEST,
      settings: TEST_DOCK_SETTINGS,
      api: defineDockApi(TEST_DOCK_MANIFEST, (r) => {
        r.get('/probe', async (c) => {
          const storage = c.get('storage') ?? null;
          try {
            await c.get('resolveAiProvider')?.();
          } catch (err) {
            caught = err;
            return c.json({ error: 'mode_guard', hasStorage: storage !== null }, 503);
          }
          return c.json({ ok: true });
        });
      }),
    };

    const registry = new IntegrationRegistry({ ttlMs: 60_000 });
    await registry.getSnapshot(() =>
      Promise.resolve({
        data_mode: 'real',
        settings_version: 2,
        configs: [
          {
            kind: 'ai',
            provider_id: 'gemini_dev',
            enabled: true,
            settings: { modelId: 'gemini-2.5-flash' },
            secret_enc: null,
            version: 1,
          },
        ],
      }),
    );

    const realApp = createApp({
      docks: [probeDock],
      entitlements: createStaticEntitlements({ enabled: ['port-probe'] }),
      auth: async (c, next) => {
        c.set('clinic', { clinicId: CLINIC_A, userId: USER_A });
        c.set('role', 'doctor');
        await next();
      },
      authEnv: {
        BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
        BETTER_AUTH_URL: 'https://api.example.test',
        WEB_ORIGIN: 'https://app.example.test',
        APP_ENV: 'production',
        AUTH_OTP_PROVIDER: 'none',
      },
      integrationRegistry: registry,
    });

    const res = await realApp.fetch(new Request('https://api.example.test/api/d/port-probe/probe'));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'mode_guard', hasStorage: false });
    expect(caught).toBeInstanceOf(IntegrationModeError);
  });
});
