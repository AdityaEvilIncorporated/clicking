import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'tv-board',
  name: 'Waiting Room TV',
  version: '0.1.0',
  tier: 'v1',
  description:
    'Frameless waiting room TV token board with live SSE updates and clinic privacy controls.',
  routes: [{ path: '/tv-board', title: 'Waiting Room TV' }],
  sidebar: [{ label: 'Waiting Room TV', path: '/tv-board', icon: 'tv' }],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_tv_board_devices'],
  meters: [{ key: 'tv_displays', label: 'Paired TV screens', unit: 'screens' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    token_prefix: z.string().min(1).max(3).default('A'),
    default_cabin_label: z.string().min(1).max(60).default('Cabin 1'),
    default_show_patient_name: z.boolean().default(false),
    default_show_qr_footer: z.boolean().default(true),
  }),
);
