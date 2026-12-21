import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'vitals-panel',
  name: 'Vitals panel',
  version: '0.1.0',
  tier: 'mvp',
  description:
    'Structured clinical vitals entry, longitudinal SVG sparklines, and pediatric weight sync.',
  routes: [{ path: '/vitals-panel', title: 'Vitals Panel' }],
  sidebar: [{ label: 'Vitals', path: '/vitals-panel', icon: 'activity' }],
  slots: ['patient.profile.tab', 'reception.side-panel', 'consult.actions'],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_vitals_panel_entries'],
  meters: [{ key: 'entries_recorded', label: 'Vitals recorded', unit: 'entries' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    show_sparklines: z.boolean().default(true),
    show_bmi: z.boolean().default(true),
  }),
);
