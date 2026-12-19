import type { DockManifest } from '@clinic-os/schemas';

/** Shared test manifest (not exported from the package). */
export const baseManifest: DockManifest = {
  id: 'demo-dock',
  name: 'Demo dock',
  version: '0.1.0',
  tier: 'shell',
  description: 'Test dock',
  routes: [{ path: '/demo-dock', title: 'Demo' }],
  sidebar: [{ label: 'Demo', path: '/demo-dock', icon: 'box' }],
  slots: ['consult.right-pane'],
  capabilities: { provides: ['demo.ping'], requires: [] },
  events: { emits: [], consumes: ['rx.approved'] },
  tables: ['dk_demo_dock_items'],
  meters: [{ key: 'pings', label: 'Pings', unit: 'pings' }],
};
