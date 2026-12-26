import {
  createCapabilityRegistry,
  createDockRouter,
  createStaticEntitlements,
  defineManifest,
  defineSettings,
} from '@clinic-os/dock-sdk/server';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { createMemoryRealtime } from '@clinic-os/station/realtime';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { fetchBillReceipt } from '../ui/api-client';
import { z } from 'zod';
import { api, createReceptionApi, createReceptionSubscriptions } from '../api';
import { keepAllergyDetails } from '../api/allergies';
import {
  CheckInInputSchema,
  formatTokenLabel,
  isRecordingConsentGranted,
  normalizePatientPhone,
} from '../api/schemas';
import { manifest } from '../manifest';
import {
  allergyNames,
  formatAgeSex,
  parseAgeSex,
  parseAllergies,
  resolvePaymentCapability,
} from '../ui/types';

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
    const notice_version = CONSENT_NOTICE_VERSION;
    expect(isRecordingConsentGranted({ granted: false, notice_version })).toBe(false);
    expect(isRecordingConsentGranted({ granted: true, notice_version })).toBe(true);
    expect(isRecordingConsentGranted({ granted: true, notice_version: 'older' })).toBe(false);
  });

  it('reads a question left out as not answered, never as a no', () => {
    const consent = (v: object) =>
      CheckInInputSchema.parse({ patient_id: ctx.userId, consent: v }).consent;
    expect(consent({})).toMatchObject({ ambient_recording: null, whatsapp_rx: null });
    expect(consent({ ambient_recording: false })).toMatchObject({
      ambient_recording: false,
      whatsapp_rx: null,
    });
  });

  it('formats tokens and age/sex cleanly', () => {
    expect(formatTokenLabel(4)).toBe('A-04');
    expect(parseAgeSex('62M')).toEqual({ age_years: 62, sex: 'male' });
    expect(parseAgeSex('58f')).toEqual({ age_years: 58, sex: 'female' });
    expect(formatAgeSex(62, 'male')).toBe('62M');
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
    const spy = { takesSplit: false, record: async () => ({ error: null }), saved: async () => [] };
    expect(
      resolvePaymentCapability([manifest, feeManifest], new Set(['reception-queue']), spy),
    ).toBeNull();
    const fn = resolvePaymentCapability(
      [manifest, feeManifest],
      new Set(['reception-queue', 'fee-tally']),
      spy,
    );
    expect(fn).toBe(spy);

    // Unused helper check to ensure settings/registry compile cleanly.
    expect(createCapabilityRegistry([manifest]).providerOf('payments.record')).toBeNull();
    expect(defineSettings(z.object({ a: z.boolean().default(true) })).parse({})).toEqual({
      a: true,
    });
  });
});

describe('allergies of a returning patient', () => {
  const penicillin = { substance: 'Penicillin', reaction: 'Rash', severity: 'severe' } as const;
  const sulfa = { substance: 'Sulfa, oral', reaction: 'Swelling', severity: null } as const;
  const bare = (substance: string) => ({ substance, reaction: null, severity: null });

  it('keeps the details of each one still listed, adds new ones and drops removed ones', () => {
    const shown = ['Penicillin', 'Sulfa, oral'];
    expect(
      keepAllergyDetails([penicillin, sulfa], [bare(' penicillin '), bare('Dust')], shown),
    ).toEqual([penicillin, bare('Dust')]);
    expect(keepAllergyDetails([penicillin], [], shown)).toEqual([]);
    expect(
      keepAllergyDetails([penicillin], [{ ...bare('Penicillin'), severity: 'mild' }], shown),
    ).toEqual([{ ...penicillin, severity: 'mild' }]);
    // Two entries for one substance: neither is lost. A name typed twice is saved once.
    const again = { ...penicillin, reaction: 'Breathless' };
    expect(
      keepAllergyDetails(
        [penicillin, again],
        [bare('Penicillin'), bare('Dust'), bare('dust')],
        shown,
      ),
    ).toEqual([penicillin, again, bare('dust')]);
  });

  it('never drops one the form did not show', () => {
    expect(keepAllergyDetails([penicillin, sulfa], [], ['penicillin'])).toEqual([sulfa]);
    expect(keepAllergyDetails([penicillin, sulfa], [bare('Dust')], [])).toEqual([
      penicillin,
      sulfa,
      bare('Dust'),
    ]);
  });

  it('reads the field back as names, with a known name that has a comma kept whole', () => {
    expect(allergyNames([penicillin, sulfa])).toBe('Penicillin, Sulfa, oral');
    expect(parseAllergies('Penicillin, Sulfa, oral, Dust,', [penicillin, sulfa])).toEqual([
      bare('Penicillin'),
      bare('Sulfa, oral'),
      bare('Dust'),
    ]);
    expect(parseAllergies(' ', [penicillin])).toEqual([]);
  });
});

describe('a split fee', () => {
  const parse = (fee_status: string, fee_split?: object) =>
    CheckInInputSchema.safeParse({
      patient_id: ctx.userId,
      consent: { ambient_recording: false },
      fee_status,
      fee_amount_paise: 50_000,
      ...(fee_split ? { fee_split } : {}),
    }).success;

  it('needs whole amounts, not more than the fee', () => {
    expect(parse('split', { cash_paise: 30_000, upi_paise: 20_000 })).toBe(true);
    expect(parse('split', { cash_paise: 30_000, upi_paise: 0 })).toBe(true);
    expect(parse('split', { cash_paise: 30_000, upi_paise: 20_001 })).toBe(false);
    expect(parse('split', { cash_paise: 0, upi_paise: 0 })).toBe(false);
    expect(parse('split', { cash_paise: -1, upi_paise: 20_000 })).toBe(false);
    expect(parse('split', { cash_paise: 29_999.5, upi_paise: 20_000.5 })).toBe(false);
    expect(parse('split', { cash_paise: 50_000 })).toBe(false);
    expect(parse('split')).toBe(false);
    expect(parse('cash', { cash_paise: 30_000, upi_paise: 20_000 })).toBe(false);
  });
});

describe('reception-queue live updates', () => {
  it('streams queue and print tray updates with zero PII', async () => {
    const realtime = createMemoryRealtime();
    const app = appWith(['reception-queue'], true, createReceptionApi({ realtime }));
    const subs = createReceptionSubscriptions(realtime);

    const abort = new AbortController();
    const res = await app.request('/api/d/reception-queue/stream', { signal: abort.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body?.getReader();
    const read = async () => new TextDecoder().decode((await reader?.read())?.value);
    expect(await read()).toContain(': connected');

    await realtime.publish(ctx.clinicId, { type: 'queue.updated', payload: {} });
    expect(await read()).toContain('event: queue.updated');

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
    const tray = await read();
    expect(tray).toContain('event: print_tray.updated');
    expect(tray).toContain('"payload":{}');

    abort.abort();
  });
});

describe('reception-queue bill receipt client', () => {
  it('unwraps { ok, receipt } from the billing receipt endpoint and rejects malformed replies', async () => {
    const sampleReceipt = {
      clinic_name: 'Test Clinic',
      clinic_gstin: '27ABCDE1234F1Z5',
      upi_vpa: null,
      upi_payee_name: 'Test Clinic',
      upi_uri: null,
      invoice: {
        id: '00000000-0000-4000-8000-00000000b001',
        invoice_number: 'INV-20261226-0001',
        invoice_date: '2026-12-26',
        status: 'paid',
        patient_name: 'Test Patient',
        patient_phone: '+919820100001',
        clinic_gstin: '27ABCDE1234F1Z5',
        subtotal_paise: 50000,
        cgst_paise: 4500,
        sgst_paise: 4500,
        total_paise: 59000,
        paid_paise: 59000,
        refunded_paise: 0,
        due_paise: 0,
        note: null,
      },
      line_items: [
        {
          id: 'li-1',
          description: 'Consultation',
          quantity: 1,
          unit_price_paise: 50000,
          gst_bps: 1800,
          taxable_paise: 50000,
          cgst_paise: 4500,
          sgst_paise: 4500,
          line_total_paise: 59000,
        },
      ],
      payments: [
        {
          id: 'p-1',
          method: 'cash',
          amount_paise: 59000,
          reference: null,
          received_on: '2026-12-26',
        },
      ],
      refunds: [],
    };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, receipt: sampleReceipt }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    try {
      const receipt = await fetchBillReceipt(sampleReceipt.invoice.id);
      expect(receipt).toEqual(sampleReceipt);
      await expect(fetchBillReceipt(sampleReceipt.invoice.id)).rejects.toThrow(
        'Could not load the bill receipt.',
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
