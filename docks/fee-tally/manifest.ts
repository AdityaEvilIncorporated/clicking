import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

declare module '@clinic-os/dock-sdk' {
  interface CapabilityMap {
    'payments.record': (input: {
      clinicId: string;
      encounterId: string;
      patientId: string;
      method: 'cash' | 'upi' | 'due';
      amountPaise: number;
    }) => Promise<{ recorded: boolean; receiptId?: string }>;
  }
}

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'fee-tally',
  name: 'Fee Tally',
  version: '0.1.0',
  tier: 'mvp',
  description: 'Cash/UPI per-visit fee tally, unpaid queue tracker, and daily close ledger.',
  routes: [{ path: '/fee-tally', title: 'Billing & Day Close' }],
  sidebar: [{ label: 'Billing', path: '/fee-tally', icon: 'indian-rupee' }],
  slots: [],
  capabilities: { provides: ['payments.record'], requires: [] },
  events: { emits: ['invoice.paid'], consumes: ['encounter.created', 'invoice.paid'] },
  tables: ['dk_fee_tally_entries', 'dk_fee_tally_day_closes'],
  meters: [{ key: 'entries_recorded', label: 'Payments recorded', unit: 'entries' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    default_consult_fee_inr: z.number().int().min(0).max(50000).default(500),
    allow_custom_amount: z.boolean().default(true),
    require_upi_ref: z.boolean().default(false),
  }),
);
