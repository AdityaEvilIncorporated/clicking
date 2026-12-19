import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'hello-dock',
  name: 'Hello dock',
  version: '0.1.0',
  tier: 'shell',
  description: 'Sample dock proving the dock framework: lazy page, gated API, RLS-isolated table.',
  routes: [{ path: '/hello-dock', title: 'Hello dock' }],
  sidebar: [{ label: 'Hello dock', path: '/hello-dock', icon: 'box' }],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_hello_dock_items'],
  meters: [{ key: 'items_created', label: 'Items created', unit: 'items' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    show_examples: z.boolean().default(true),
  }),
);
