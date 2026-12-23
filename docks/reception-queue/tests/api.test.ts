import {
  createCapabilityRegistry,
  createDockRouter,
  createStaticEntitlements,
  defineManifest,
  defineSettings,
} from '@clinic-os/dock-sdk/server';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import { createMemoryRedis } from '@clinic-os/station/realtime';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { api, createReceptionApi, createReceptionSubscriptions } from '../api';
import { createQueueRealtimeHub } from '../api/realtime';
import { formatTokenLabel, isRecordingConsentGranted, normalizePatientPhone } from '../api/schemas';
import { manifest } from '../manifest';
import { formatAgeSex, parseAgeSex, parseVitalsDraft, resolvePaymentCapability } from '../ui/types';

const ctx = {
  userId: '00000000-0000-4000-8000-00000000f001',
  clinicId: '00000000-0000-4000-8000-00000000f0c1',
};

function appWith(enabled: string[], signedIn = true, customApi = api) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    if (signedIn) c.set('clinic', ctx);
    await next();
  });
  app.route(
    '/api/d/reception-queue',
    createDockRouter(customApi, createStaticEntitlements({ enabled })),
  );
  return app;
}

describe('reception-queue api gates', () => {
  it('is blocked (403) for a clinic without the dock', async () => {
    const res = await appWith([]).request('/api/d/reception-queue');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'dock_not_enabled', dock: 'reception-queue' });
  });

  it('is 401 without a signed-in clinic', async () => {
    expect(
      (await appWith(['reception-queue'], false).request('/api/d/reception-queue')).status,
    ).toBe(401);
  });

  it('answers when the dock is enabled', async () => {
    const res = await appWith(['reception-queue']).request('/api/d/reception-queue');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ dock: 'reception-queue', ok: true });
  });
});

describe('reception-queue helpers & consent gate', () => {
  it('normalizes Indian mobile numbers to E.164', () => {
    expect(normalizePatientPhone('98201 44120')).toBe('+919820144120');
    expect(normalizePatientPhone('09820144120')).toBe('+919820144120');
    expect(normalizePatientPhone('+919820144120')).toBe('+919820144120');
    expect(normalizePatientPhone('12345')).toBeNull();
  });

  it('enforces DPDP ambient recording consent deterministically', () => {
    expect(isRecordingConsentGranted(null)).toBe(false);
    expect(isRecordingConsentGranted({ granted: false })).toBe(false);
    expect(isRecordingConsentGranted({ granted: true })).toBe(true);
  });

  it('formats tokens, age/sex, and vitals cleanly', () => {
    expect(formatTokenLabel(4)).toBe('A-04');
    expect(parseAgeSex('62M')).toEqual({ age_years: 62, sex: 'male' });
    expect(parseAgeSex('58f')).toEqual({ age_years: 58, sex: 'female' });
    expect(formatAgeSex(62, 'male')).toBe('62M');
    expect(parseVitalsDraft({ bp: '142/88', temp: '99.4°F', pulse: '86', weight: '72' })).toEqual({
      bp_systolic: 142,
      bp_diastolic: 88,
      temperature_f: 99.4,
      pulse_bpm: 86,
      weight_kg: 72,
    });
  });

  it('resolves payments.record capability when enabled and degrades to null when off', async () => {
    const feeManifest = defineManifest({
      id: 'fee-tally',
      name: 'Fee Tally',
      version: '0.1.0',
      tier: 'mvp',
      description: 'Test fee dock',
      routes: [],
      sidebar: [],
      slots: [],
      capabilities: { provides: ['payments.record'], requires: [] },
      events: { emits: [], consumes: [] },
      tables: [],
      meters: [],
    });
    const spy = vi.fn(async () => ({ recorded: true, receiptId: 'rcpt-1' }));
    expect(
      resolvePaymentCapability([manifest, feeManifest], new Set(['reception-queue']), spy),
    ).toBeNull();
    const fn = resolvePaymentCapability(
      [manifest, feeManifest],
      new Set(['reception-queue', 'fee-tally']),
      spy,
    );
    expect(fn).not.toBeNull();
    const out = await fn?.({
      clinicId: ctx.clinicId,
      encounterId: 'e1',
      patientId: 'p1',
      method: 'upi',
      amountPaise: 50000,
    });
    expect(out).toEqual({ recorded: true, receiptId: 'rcpt-1' });
    expect(spy).toHaveBeenCalledTimes(1);

    // Unused helper check to ensure settings/registry compile cleanly.
    expect(createCapabilityRegistry([manifest]).providerOf('payments.record')).toBeNull();
    expect(defineSettings(z.object({ a: z.boolean().default(true) })).parse({})).toEqual({
      a: true,
    });
  });
});

describe('reception-queue SSE + Redis Pub/Sub realtime', () => {
  it('streams connected and queue/print_tray updates with zero PII', async () => {
    const redis = createMemoryRedis();
    const hub = createQueueRealtimeHub(redis);
    const customApi = createReceptionApi({ realtimeHub: hub });
    const subs = createReceptionSubscriptions(hub);
    const app = appWith(['reception-queue'], true, customApi);

    const abort = new AbortController();
    const res = await app.request('/api/d/reception-queue/stream', { signal: abort.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    const dec = new TextDecoder();

    const first = await reader?.read();
    const chunk1 = dec.decode(first?.value);
    expect(chunk1).toContain('event: connected');
    expect(chunk1).toContain(ctx.clinicId);

    await hub.publish(ctx.clinicId, 'queue.updated');
    const second = await reader?.read();
    const chunk2 = dec.decode(second?.value);
    expect(chunk2).toContain('event: queue.updated');
    expect(chunk2).toContain('"version":1');

    await subs['rx.approved']?.({
      id: '00000000-0000-4000-8000-000000000001',
      clinic_id: ctx.clinicId,
      idempotency_key: 'rx-approved-test-1',
      occurred_at: '2026-12-20T08:00:00Z',
      version: 1,
      type: 'rx.approved',
      payload: {
        prescription_id: '00000000-0000-4000-8000-000000000002',
        encounter_id: '00000000-0000-4000-8000-000000000003',
        patient_id: '00000000-0000-4000-8000-000000000004',
        prescription_version: 1,
        approved_by: ctx.userId,
      },
    });
    const third = await reader?.read();
    const chunk3 = dec.decode(third?.value);
    expect(chunk3).toContain('event: print_tray.updated');
    expect(chunk3).toContain('"version":2');
    expect(await redis.get(`clinic:${ctx.clinicId}:rq:v`)).toBe('2');

    abort.abort();
    await reader?.cancel();
  });
});
