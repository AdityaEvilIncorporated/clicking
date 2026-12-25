import { defineDockUi } from '@clinic-os/dock-sdk/react';
import { manifest } from '../manifest';
import { Locked } from './Locked';
import { Skeleton } from './Skeleton';

// Port 2: pages and slot fills are dynamic imports, so this dock's code only downloads for clinics
// that have it. Locked and Skeleton are tiny and load eagerly.
export const ui = defineDockUi(manifest, {
  routes: { '/followup-reminders': () => import('./FollowupRemindersPage') },
  slots: {
    'patient.profile.tab': () => import('./PatientProfileTabSlot'),
    'reception.side-panel': () => import('./ReceptionSidePanelSlot'),
  },
  Locked,
  Skeleton,
});
