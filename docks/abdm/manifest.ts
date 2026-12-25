import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'abdm',
  name: 'ABDM ABHA Sync',
  version: '0.1.0',
  tier: 'shell',
  description:
    'ABHA health ID lookup, consent-backed FHIR record linking, and ABDM sandbox readiness.',
  routes: [{ path: '/abdm', title: 'ABDM ABHA Sync' }],
  // Not built yet, so no menu entry (T-104).
  sidebar: [],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_abdm_items'],
  meters: [{ key: 'items_created', label: 'Items created', unit: 'items' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    show_examples: z.boolean().default(true),
  }),
);
