import { defineDockUi } from '@clinic-os/dock-sdk/react';
import { manifest } from '../manifest';
import { Locked } from './Locked';
import { Skeleton } from './Skeleton';

// Port 2: pages and slot fills are dynamic imports, so this dock's code only downloads for clinics
// that have it. Locked and Skeleton are tiny and load eagerly.
export const ui = defineDockUi(manifest, {
  routes: { '/quick-dictate': () => import('./QuickDictatePage') },
  slots: { 'consult.dictate': () => import('./QuickDictateSlot') },
  Locked,
  Skeleton,
});

export {
  QuickDictateButton,
  QUICK_DICTATE_MAX_SECONDS,
  type DictatePhase,
  type QuickDictateButtonProps,
  type QuickDictateMergedEvent,
} from './QuickDictateButton';
