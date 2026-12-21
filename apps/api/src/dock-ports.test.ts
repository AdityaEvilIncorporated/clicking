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

describe('station dock ports (T-033)', () => {
  it('forwards station storage and IntegrationRegistry AI resolver to dock handlers', async () => {
    const probeDock = {
      manifest: TEST_DOCK_MANIFEST,
      settings: TEST_DOCK_SETTINGS,
      api: defineDockApi(TEST_DOCK_MANIFEST, (r) => {
        r.get('/probe', async (c) => {
          const storage = c.get('storage');
          const resolveAi = c.get('resolveAiProvider');
          const ai = resolveAi ? await resolveAi() : null;
          return c.json({
            storageKind: storage?.kind ?? null,
            aiId: ai?.id ?? null,
          });
        });
      }),
    };

    const storage = createMemoryStorage();
    const snapshot: RuntimeIntegrationsSnapshot = {
      data_mode: 'synthetic',
      settings_version: 2,
      configs: [
        {
          kind: 'ai',
          provider_id: 'mock',
          enabled: true,
          settings: {},
          secret_enc: null,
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
      storage,
      integrationRegistry: registry,
    });

    const res = await app.request('/api/d/port-probe/probe');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ storageKind: 'memory', aiId: 'mock' });
  });

  it('fails closed on storage and rejects synthetic AI keys in production mode', async () => {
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
    });
    const res = await realApp.fetch(new Request('https://api.example.test/api/d/port-probe/probe'), {
      AI_MODE: 'vertex_mumbai',
      GEMINI_DEV_SYNTHETIC_API_KEY: 'synthetic-key-blocked',
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'mode_guard', hasStorage: false });
    expect(caught).toBeTruthy();
    expect(IntegrationModeError).toBeDefined();
  });
});
