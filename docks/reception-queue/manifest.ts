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
  id: 'reception-queue',
  name: 'Reception Queue',
  version: '0.1.0',
  tier: 'mvp',
  description:
    'Unified walk-in check-in, live SSE token queue, DPDP consent capture, and ready-to-print Rx tray.',
  routes: [{ path: '/reception-queue', title: 'Front Desk' }],
  sidebar: [{ label: 'Front Desk', path: '/reception-queue', icon: 'clipboard-list' }],
  slots: [],
  capabilities: { provides: [], requires: ['payments.record'] },
  events: { emits: ['encounter.created'], consumes: ['rx.approved'] },
  tables: ['dk_reception_queue_checkins', 'dk_reception_queue_print_tray'],
  meters: [{ key: 'tokens_issued', label: 'Tokens issued', unit: 'tokens' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    default_fee_inr: z.number().int().min(0).max(50000).default(500),
    token_prefix: z.string().min(1).max(3).default('A'),
    consent_notice_version: z.string().min(1).max(40).default('2026-12-v1'),
    require_ambient_consent: z.boolean().default(true),
  }),
);
