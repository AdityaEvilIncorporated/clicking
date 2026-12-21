import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'patient-portal',
  name: 'Patient Portal',
  version: '0.1.0',
  tier: 'shell',
  description: 'Longitudinal patient portal for past visits, lab reports, and digital Rx history.',
  routes: [{ path: '/patient-portal', title: 'Patient Portal' }],
  sidebar: [{ label: 'Patient Portal', path: '/patient-portal', icon: 'user-check' }],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_patient_portal_items'],
  meters: [{ key: 'items_created', label: 'Items created', unit: 'items' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    show_examples: z.boolean().default(true),
  }),
);
