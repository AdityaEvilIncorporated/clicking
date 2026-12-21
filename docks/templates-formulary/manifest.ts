import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'templates-formulary',
  name: 'Templates and formulary',
  version: '0.1.0',
  tier: 'mvp',
  description:
    'Reusable Rx protocol templates and personal doctor formulary with 1-tap apply into consultation.',
  routes: [{ path: '/templates-formulary', title: 'Templates and Formulary' }],
  sidebar: [{ label: 'Templates', path: '/templates-formulary', icon: 'file-text' }],
  slots: ['consult.templates'],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_templates_formulary_templates'],
  meters: [{ key: 'templates_created', label: 'Templates created', unit: 'templates' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    default_specialty: z.string().max(80).default('General Medicine'),
    show_usage_counts: z.boolean().default(true),
  }),
);
