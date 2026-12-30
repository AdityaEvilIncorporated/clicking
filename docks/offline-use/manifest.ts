import { defineManifest, defineSettings } from '@clinic-os/dock-sdk';
import { z } from 'zod';

// The single source of truth for this dock's routes, sidebar, slots, events, tables and meters
// (AGENTS A1.1). tools/manifest-lint checks it in CI.
export const manifest = defineManifest({
  id: 'offline-use',
  name: 'Work without internet',
  version: '0.1.0',
  tier: 'v1',
  description:
    'A clinic computer that the owner approves keeps today’s patients, so they can still be read while the internet is down.',
  routes: [{ path: '/offline-use', title: 'Work without internet' }],
  sidebar: [{ label: 'Work without internet', path: '/offline-use', icon: 'wifi-off' }],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: ['dk_offline_use_computers'],
  meters: [],
});

// Port 6: auto-rendered settings. None yet: what a computer keeps is not a choice (docs/OFFLINE.md).
export const settings = defineSettings(z.object({}));
