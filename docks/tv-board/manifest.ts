import { defineManifest, defineSettings, setting, tokenPrefixSetting } from '@clinic-os/dock-sdk';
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

/** Shown before patients' names appear in the waiting room (settings page and TV page). */
export const NAMES_ON_SCREEN_WARNING = {
  on: true,
  title: 'Show patients’ names in the waiting room?',
  text: 'Everyone in the waiting room will see who is visiting the doctor. Token numbers alone keep this private.',
  accept: 'Show names',
};

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    token_prefix: tokenPrefixSetting(),
    default_cabin_label: setting(z.string().trim().min(1).max(60).default('Cabin 1'), {
      label: 'Cabin name for a new screen',
    }),
    default_show_patient_name: setting(z.boolean().default(false), {
      label: 'Show first names on a new screen',
      help: 'Off: the screen shows token numbers only.',
      warning: NAMES_ON_SCREEN_WARNING,
    }),
    default_show_qr_footer: setting(z.boolean().default(true), {
      label: 'Show the check-in QR code on a new screen',
    }),
  }),
);
