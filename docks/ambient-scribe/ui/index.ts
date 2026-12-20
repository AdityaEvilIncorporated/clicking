import { defineDockUi } from '@clinic-os/dock-sdk/react';
import { manifest } from '../manifest';
import { Locked } from './Locked';
import { Skeleton } from './Skeleton';

// Port 2: pages and slot fills are dynamic imports, so this dock's code only downloads for clinics
// that have it. Locked and Skeleton are tiny and load eagerly.
export const ui = defineDockUi(manifest, {
  routes: { '/ambient-scribe': () => import('./AmbientScribePage') },
  slots: { 'consult.capture': () => import('./ConsultCaptureSlot') },
  Locked,
  Skeleton,
});

// Audio retention on every app load (AGENTS A1.3): clears expired or abandoned recordings left
// in this browser, whichever page is opened first. Dynamic, so it never blocks the first paint.
if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') {
  void import('./capture/expiry').then((m) => m.runExpiryOnLoad()).catch(() => undefined);
}
