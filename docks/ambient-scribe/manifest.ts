import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'ambient-scribe',
  name: 'Ambient scribe',
  version: '0.1.0',
  tier: 'mvp',
  description:
    'Records the consultation in the browser, trims silence, uploads for extraction and wipes the audio within 5 minutes of Finish.',
  routes: [{ path: '/ambient-scribe', title: 'Ambient scribe' }],
  sidebar: [{ label: 'Ambient scribe', path: '/ambient-scribe', icon: 'mic' }],
  // Mounted inside the consultation workspace (T-022) via `<DockSlot name="consult.capture" />`.
  slots: ['consult.capture'],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_ambient_scribe_sessions', 'dk_ambient_scribe_chunks'],
  meters: [
    { key: 'audio_chunks', label: 'Audio chunks uploaded', unit: 'chunks' },
    { key: 'consults', label: 'Scribed consultations', unit: 'consults' },
  ],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    /** Trim silent 10-second chunks in the browser before upload (Silero VAD). */
    trim_silence: z.boolean().default(true),
  }),
);
