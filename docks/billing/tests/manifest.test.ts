import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('billing manifest', () => {
  it('passes the manifest schema', () => {
    expect(DockManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('namespaces routes and tables under the dock id', () => {
    for (const r of manifest.routes) expect(r.path.startsWith('/billing')).toBe(true);
    for (const t of manifest.tables) expect(t.startsWith('dk_billing_')).toBe(true);
    expect(manifest.tables).toEqual([
      'dk_billing_invoices',
      'dk_billing_line_items',
      'dk_billing_payments',
      'dk_billing_refunds',
      'dk_billing_day_closes',
      'dk_billing_cash_outs',
    ]);
  });

  it('avoids HTML special characters in manifest.name (L-053)', () => {
    expect(manifest.name).not.toMatch(/[&<>]/);
  });

  it('declares v1 tier, its own payment capability, and outbox events', () => {
    expect(manifest.tier).toBe('v1');
    expect(manifest.capabilities.provides).toEqual(['payments.bill']);
    expect(manifest.events.emits).toContain('invoice.paid');
    expect(manifest.events.consumes).toContain('encounter.created');
    expect(manifest.events.consumes).toContain('invoice.paid');
    expect(manifest.meters.some((m) => m.key === 'invoices_issued')).toBe(true);
  });

  it('has defaults for every setting and enforces GST bounds', () => {
    const defaults = settings.parse({});
    expect(defaults).toEqual({
      gst_enabled: false,
      default_gst_rate: '0',
      gst_mode: 'exclusive',
      clinic_gstin: '',
      default_gst_bps: 0,
      upi_vpa: '',
      upi_payee_name: '',
      invoice_prefix: 'INV',
      token_prefix: 'A',
      allow_refunds: true,
    });
    expect(settings.safeParse({ default_gst_bps: 2800 }).success).toBe(true);
    expect(settings.safeParse({ default_gst_bps: 2801 }).success).toBe(false);
    expect(settings.safeParse({ clinic_gstin: '27ABCDE1234F1Z5' }).success).toBe(true);
    expect(settings.safeParse({ clinic_gstin: 'BAD' }).success).toBe(false);
  });
});
