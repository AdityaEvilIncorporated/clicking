import { defineManifest, defineSettings, setting, tokenPrefixSetting } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'qr-checkin',
  name: 'QR Self Check-In',
  version: '0.1.0',
  tier: 'v1',
  description:
    'Walk-in patients check in from their phone by QR; reception confirms who they are before they join the queue.',
  routes: [{ path: '/qr-checkin', title: 'QR Self Check-In' }],
  sidebar: [{ label: 'QR Check-In', path: '/qr-checkin', icon: 'qr-code' }],
  // The front desk shows unconfirmed check-ins in its waiting list.
  slots: ['reception.waiting'],
  capabilities: { provides: [], requires: [] },
  events: { emits: ['encounter.created'], consumes: [] },
  tables: ['dk_qr_checkin_submissions'],
  meters: [{ key: 'qr_checkins', label: 'QR self check-ins', unit: 'check-ins' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    token_prefix: tokenPrefixSetting(),
    default_language: z.enum(['en', 'hi']).default('en'),
    symptom_chips: setting(
      z
        .array(z.string().trim().min(1).max(40))
        .min(1)
        .max(6)
        .default(['Fever', 'Cough / Cold', 'Follow-up']),
      {
        label: 'Symptoms patients can pick',
        help: 'Up to six, separated by commas.',
      },
    ),
  }),
);
