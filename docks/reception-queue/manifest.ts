import {
  defineManifest,
  defineSettings,
  consultationFeeSetting,
  lockedSetting,
  tokenPrefixSetting,
  type VisitPayments,
} from '@clinic-os/dock-sdk';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { z } from 'zod';

declare module '@clinic-os/dock-sdk' {
  interface CapabilityMap {
    'payments.bill': VisitPayments;
    'payments.record': VisitPayments;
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
  capabilities: { provides: [], requires: ['payments.bill', 'payments.record'] },
  events: { emits: ['encounter.created'], consumes: ['rx.approved'] },
  tables: ['dk_reception_queue_checkins', 'dk_reception_queue_print_tray'],
  meters: [{ key: 'tokens_issued', label: 'Tokens issued', unit: 'tokens' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    default_fee_inr: consultationFeeSetting(),
    token_prefix: tokenPrefixSetting(),
    // Consent is the same in every clinic: these two can never be changed (T-072).
    consent_notice_version: lockedSetting(
      z.string().min(1).max(40).default(CONSENT_NOTICE_VERSION),
    ),
    require_ambient_consent: lockedSetting(z.boolean().default(true)),
  }),
);
