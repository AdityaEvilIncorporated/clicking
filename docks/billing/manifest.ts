import { defineManifest, defineSettings, type VisitPayments } from '@clinic-os/dock-sdk';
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
    clinic_gstin: z
      .string()
      .trim()
      .toUpperCase()
      .refine(
        (v) => v === '' || /^[0-9A-Z]{15}$/.test(v),
        'GSTIN must be 15 alphanumeric characters',
      )
      .default(''),
    default_gst_bps: z.number().int().min(0).max(2800).default(0),
    upi_vpa: z.string().trim().max(100).default(''),
    upi_payee_name: z.string().trim().max(100).default('Clinic OS'),
    invoice_prefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9-]{1,12}$/, 'Prefix must be 1-12 uppercase letters, digits, or hyphens')
      .default('INV'),
    allow_refunds: z.boolean().default(true),
  }),
);

export type BillingSettings = z.infer<typeof settings>;
