import {
  defineManifest,
  defineSettings,
  setting,
  tokenPrefixSetting,
  type VisitPayments,
} from '@clinic-os/dock-sdk';
import { z } from 'zod';

declare module '@clinic-os/dock-sdk' {
  interface CapabilityMap {
    'payments.bill': VisitPayments;
  }
}

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
// Note (L-053): manifest.name avoids `&`, `<`, `>`.
// Note: a capability name has one provider, so billing offers the front desk `payments.bill` and
// fee-tally offers `payments.record`. The front desk uses billing's when both are on.
export const manifest = defineManifest({
  id: 'billing',
  name: 'Billing and Invoices',
  version: '0.1.0',
  tier: 'v1',
  description:
    'Itemized OPD invoices, GST breakdowns, clinic UPI QR, printable receipts, and refunds.',
  routes: [{ path: '/billing', title: 'Billing and Invoices' }],
  sidebar: [{ label: 'Billing and Invoices', path: '/billing', icon: 'receipt' }],
  slots: [],
  capabilities: { provides: ['payments.bill'], requires: [] },
  events: { emits: ['invoice.paid'], consumes: ['encounter.created', 'invoice.paid'] },
  tables: [
    'dk_billing_invoices',
    'dk_billing_line_items',
    'dk_billing_payments',
    'dk_billing_refunds',
    'dk_billing_day_closes',
    'dk_billing_cash_outs',
  ],
  meters: [{ key: 'invoices_issued', label: 'Invoices issued', unit: 'invoices' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    gst_enabled: setting(z.boolean().default(false), {
      label: 'Enable GST on bills',
      help: 'Adds CGST and SGST to new bills and at reception. Works only once your GSTIN is filled in. Doctor consultations are usually exempt.',
    }),
    default_gst_rate: setting(z.enum(['0', '5', '18']).default('0'), {
      label: 'Default GST rate (%)',
      help: 'Applied automatically when GST is enabled.',
    }),
    gst_mode: setting(z.enum(['exclusive', 'inclusive']).default('exclusive'), {
      label: 'GST calculation',
      help: 'Exclusive adds GST on top of the fee; Inclusive extracts GST from the fee.',
    }),
    clinic_gstin: setting(
      z
        .string()
        .trim()
        .toUpperCase()
        .refine(
          (v) => v === '' || /^[0-9A-Z]{15}$/.test(v),
          'GSTIN must be 15 alphanumeric characters',
        )
        .default(''),
      { label: 'GSTIN', help: 'Printed on bills with GST. Without it no GST is charged.' },
    ),
    default_gst_bps: z.number().int().min(0).max(2800).default(0),
    upi_vpa: setting(
      z
        .string()
        .trim()
        .max(100)
        .refine(
          (v) => v === '' || /^[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9.-]+$/.test(v),
          'A UPI ID looks like clinic@bank',
        )
        .default(''),
      { label: 'UPI ID', help: 'Patients who scan the code on a bill pay this ID.' },
    ),
    /** Empty: the clinic's own name is shown. */
    upi_payee_name: setting(z.string().trim().max(100).default(''), {
      label: 'Name patients see when they pay by UPI',
    }),
    invoice_prefix: setting(
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9-]{1,12}$/, 'Prefix must be 1-12 uppercase letters, digits, or hyphens')
        .default('INV'),
      { label: 'Letters before a bill number', help: 'Used for new bills only.' },
    ),
    token_prefix: tokenPrefixSetting(),
    allow_refunds: setting(z.boolean().default(true), { label: 'Allow refunds' }),
  }),
);

export type BillingSettings = z.infer<typeof settings>;

/** Effective default GST in basis points (0..2800), honoring the optional gst_enabled switch. */
export function effectiveDefaultGstBps(
  cfg: Pick<BillingSettings, 'gst_enabled' | 'default_gst_rate' | 'default_gst_bps'>,
): number {
  if (!cfg.gst_enabled) return 0;
  const fromRate = Number(cfg.default_gst_rate) * 100;
  return fromRate > 0 ? fromRate : cfg.default_gst_bps;
}
