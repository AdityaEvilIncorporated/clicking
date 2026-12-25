import type { DockManifest } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createCapabilityRegistry,
  createStaticEntitlements,
  defineManifest,
  defineSettings,
  dockApiBase,
  enabledDockIds,
  meterPeriodStart,
  meterStatus,
  routeBelongsToDock,
  samePayments,
} from './index';
import { baseManifest } from './test-fixtures';

const ctx = {
  userId: '00000000-0000-4000-8000-00000000d001',
  clinicId: '00000000-0000-4000-8000-00000000d0c1',
};

describe('samePayments', () => {
  it('matches one method by method, and a split by both amounts', () => {
    const cash = (amountPaise: number) => ({ method: 'cash' as const, amountPaise });
    const upi = (amountPaise: number) => ({ method: 'upi' as const, amountPaise });
    expect(samePayments([], [])).toBe(true);
    expect(samePayments([cash(500)], [cash(400)])).toBe(true);
    expect(samePayments([cash(500)], [upi(500)])).toBe(false);
    expect(samePayments([upi(200), cash(300)], [cash(300), upi(200)])).toBe(true);
    expect(samePayments([cash(200), upi(300)], [cash(300), upi(200)])).toBe(false);
    expect(samePayments([cash(500)], [cash(300), upi(200)])).toBe(false);
    expect(samePayments([cash(300), upi(200)], [cash(300)])).toBe(false);
  });
});

describe('manifest helpers', () => {
  it('defineManifest accepts a valid manifest and freezes it', () => {
    const m = defineManifest(baseManifest);
    expect(m.id).toBe('demo-dock');
    expect(Object.isFrozen(m)).toBe(true);
  });

  it('defineManifest throws on a non-dk_ table, naming the dock', () => {
    expect(() => defineManifest({ ...baseManifest, tables: ['patients'] })).toThrow(
      /invalid dock manifest demo-dock/,
    );
  });

  it('defineSettings requires a default for every field', () => {
    expect(() => defineSettings(z.object({ a: z.boolean().default(true) }))).not.toThrow();
    expect(() => defineSettings(z.object({ a: z.string() }))).toThrow(/default/);
  });

  it('routes and API paths are namespaced by dock id', () => {
    expect(routeBelongsToDock('demo-dock', '/demo-dock')).toBe(true);
    expect(routeBelongsToDock('demo-dock', '/demo-dock/x')).toBe(true);
    expect(routeBelongsToDock('demo-dock', '/demo-dockx')).toBe(false);
    expect(dockApiBase('demo-dock')).toBe('/api/d/demo-dock');
  });
});

describe('entitlements and meters', () => {
  it('static source: only listed docks are enabled; meters default to unlimited', async () => {
    const src = createStaticEntitlements({ enabled: ['demo-dock'] });
    const ent = await src.get(ctx, baseManifest);
    expect(ent).toMatchObject({ enabled: true, clinic_id: ctx.clinicId, dock_id: 'demo-dock' });
    expect(ent.meters).toEqual([{ key: 'pings', period: 'month', limit: null, used: 0 }]);
    const off = await createStaticEntitlements({ enabled: [] }).get(ctx, baseManifest);
    expect(off.enabled).toBe(false);
    expect(
      await enabledDockIds(src, ctx, [baseManifest, { ...baseManifest, id: 'other' }]),
    ).toEqual(['demo-dock']);
  });

  it('meterStatus: limit, remaining, unlimited, undeclared and disabled', async () => {
    const src = createStaticEntitlements({
      enabled: ['demo-dock'],
      limits: { 'demo-dock': { pings: 2 } },
    });
    await src.recordUsage(ctx, 'demo-dock', 'pings', 1);
    const ent = await src.get(ctx, baseManifest);
    expect(meterStatus(ent, 'pings')).toEqual({
      key: 'pings',
      limit: 2,
      used: 1,
      remaining: 1,
      allowed: true,
    });
    expect(meterStatus(ent, 'pings', 2).allowed).toBe(false);
    expect(meterStatus(ent, 'undeclared').allowed).toBe(false);
    expect(meterStatus({ ...ent, enabled: false }, 'pings').allowed).toBe(false);
    const unl = await createStaticEntitlements({ enabled: ['demo-dock'] }).get(ctx, baseManifest);
    expect(meterStatus(unl, 'pings')).toMatchObject({
      limit: null,
      remaining: null,
      allowed: true,
    });
  });

  it('meterPeriodStart uses the IST month', () => {
    expect(meterPeriodStart(new Date('2026-12-31T18:29:00Z'))).toBe('2026-12-01');
    expect(meterPeriodStart(new Date('2026-12-31T18:31:00Z'))).toBe('2027-01-01');
  });
});

describe('capability registry', () => {
  const other: DockManifest = {
    ...baseManifest,
    id: 'other-dock',
    capabilities: { provides: [], requires: ['demo.ping'] },
  };

  it('resolves a capability only while its provider dock is enabled', () => {
    const reg = createCapabilityRegistry([baseManifest, other]);
    const impl = () => 'pong';
    reg.provide('demo-dock', 'demo.ping', impl);
    expect(reg.resolve('demo.ping', new Set(['demo-dock', 'other-dock']))).toBe(impl);
    expect(reg.resolve('demo.ping', new Set(['other-dock']))).toBeNull();
    expect(reg.resolve('nobody.provides', new Set(['demo-dock']))).toBeNull();
    expect(reg.providerOf('demo.ping')).toBe('demo-dock');
  });

  it('refuses undeclared providers, duplicates and double registration', () => {
    const reg = createCapabilityRegistry([baseManifest, other]);
    expect(() => reg.provide('other-dock', 'demo.ping', () => 1)).toThrow(/capabilities\.provides/);
    reg.provide('demo-dock', 'demo.ping', () => 1);
    expect(() => reg.provide('demo-dock', 'demo.ping', () => 2)).toThrow(/already/);
    expect(() =>
      createCapabilityRegistry([
        baseManifest,
        { ...other, capabilities: { provides: ['demo.ping'], requires: [] } },
      ]),
    ).toThrow(/provided by both/);
  });
});
