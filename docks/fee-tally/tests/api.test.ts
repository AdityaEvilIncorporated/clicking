import {
  createCapabilityRegistry,
  createDockRouter,
  createStaticEntitlements,
  defineManifest,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { api, registerFeeTallyCapabilities } from '../api';
import {
  formatInrFromPaise,
  makeReceiptNumber,
  parseRupeesToPaise,
  todayIstDate,
} from '../api/schemas';
import { manifest } from '../manifest';

const CLINIC = '00000000-0000-4000-8000-0000000000c1';
const USER = '00000000-0000-4000-8000-0000000000u1';

function buildApp(
  enabled: string[],
  role: 'owner' | 'receptionist' | 'doctor' | 'nurse' = 'receptionist',
) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: CLINIC, userId: USER });
    c.set('role', role);
    await next();
  });
  app.route('/api/d/fee-tally', createDockRouter(api, createStaticEntitlements({ enabled })));
  return app;
}

describe('fee-tally schemas & helpers', () => {
  it('formats paise to INR cleanly without floats', () => {
    expect(formatInrFromPaise(50_000)).toBe('₹500');
    expect(formatInrFromPaise(125_050)).toBe('₹1,250.50');
    expect(formatInrFromPaise(0)).toBe('₹0');
    expect(formatInrFromPaise(-5_050)).toBe('-₹50.50');
    expect(parseRupeesToPaise('1,250.5')).toBe(125_050);
    expect(parseRupeesToPaise('19.99')).toBe(1_999);
    expect(parseRupeesToPaise('-5')).toBeNull();
    expect(parseRupeesToPaise('')).toBeNull();
  });

  it('produces IST YYYY-MM-DD dates and deterministic receipt codes', () => {
    expect(todayIstDate(new Date('2026-12-20T19:00:00Z'))).toBe('2026-12-21');
    expect(makeReceiptNumber('2026-12-20', 'abcdef12-3456-7890-abcd-ef1234567890')).toBe(
      'FT-20261220-ABCDEF',
    );
  });
});

describe('fee-tally API & Port 5 capability', () => {
  it('answers 403 when disabled, 200 on root when enabled, and validates inputs', async () => {
    expect((await buildApp([]).request('/api/d/fee-tally')).status).toBe(403);

    const enabled = buildApp(['fee-tally']);
    const root = await enabled.request('/api/d/fee-tally');
    expect(root.status).toBe(200);
    expect(await root.json()).toEqual({ dock: 'fee-tally', ok: true });

    expect((await enabled.request('/api/d/fee-tally/summary?date=bad-date')).status).toBe(400);
    expect(
      (
        await enabled.request('/api/d/fee-tally/entries', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fee_status: 'cash' }),
        })
      ).status,
    ).toBe(400);

    // Doctor cannot lock day-close (owner or receptionist only).
    const doc = buildApp(['fee-tally'], 'doctor');
    expect((await doc.request('/api/d/fee-tally/day-close', { method: 'POST' })).status).toBe(403);
    expect(
      (await enabled.request('/api/d/fee-tally/day-close/reopen', { method: 'POST' })).status,
    ).toBe(403);
  });

  it('provides payments.record via CapabilityRegistry when fee-tally is enabled', () => {
    const consumerManifest = defineManifest({
      id: 'sample-consumer',
      name: 'Consumer',
      version: '0.1.0',
      tier: 'mvp',
      description: 'Test consumer requiring payments.record',
      routes: [],
      sidebar: [],
      slots: [],
      capabilities: { provides: [], requires: ['payments.record'] },
      events: { emits: [], consumes: [] },
      tables: [],
      meters: [],
    });

    const registry = createCapabilityRegistry([manifest, consumerManifest]);
    registerFeeTallyCapabilities(registry, async () => {
      throw new Error('not called in unit test');
    });

    expect(registry.providerOf('payments.record')).toBe('fee-tally');
    expect(registry.resolve('payments.record', new Set(['sample-consumer']))).toBeNull();
    expect(
      registry.resolve('payments.record', new Set(['sample-consumer', 'fee-tally'])),
    ).toBeTypeOf('function');
  });
});
