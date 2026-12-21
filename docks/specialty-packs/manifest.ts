import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'specialty-packs',
  name: 'Specialty Packs',
  version: '0.1.0',
  tier: 'shell',
  description: 'Focused templates and workflows for pediatrics, dermatology, dental, and ob-gyn.',
  routes: [{ path: '/specialty-packs', title: 'Specialty Packs' }],
  sidebar: [{ label: 'Specialty Packs', path: '/specialty-packs', icon: 'layers' }],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_specialty_packs_items'],
  meters: [{ key: 'items_created', label: 'Items created', unit: 'items' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    show_examples: z.boolean().default(true),
  }),
);
