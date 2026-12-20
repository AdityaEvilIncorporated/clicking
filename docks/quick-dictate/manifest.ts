import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'quick-dictate',
  name: 'Quick Dictation',
  version: '0.1.0',
  tier: 'mvp',
  description:
    'Push-to-talk short audio dictation up to 60 s with extractive Rx drafting, deterministic safety checks, immediate wipe, and Repeat Last Rx.',
  routes: [{ path: '/quick-dictate', title: 'Quick Dictation' }],
  sidebar: [{ label: 'Quick Dictation', path: '/quick-dictate', icon: 'audio-lines' }],
  slots: ['consult.dictate'],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_quick_dictate_clips'],
  meters: [{ key: 'clips_dictated', label: 'Quick dictation clips', unit: 'clips' }],
});

// Port 6: auto-rendered settings. Every field needs a default.
export const settings = defineSettings(
  z.object({
    /** Maximum clip length in seconds (hard-capped at 60 s by API & DB). */
    max_clip_seconds: z.number().int().min(10).max(60).default(60),
    /** Merge newly dictated rows into the current working draft without wiping manual edits. */
    auto_merge_into_draft: z.boolean().default(true),
  }),
);
