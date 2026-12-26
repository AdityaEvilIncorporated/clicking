import { defineDockUi } from '@clinic-os/dock-sdk/react';
import { manifest } from '../manifest';
import { Locked } from './Locked';
import { Skeleton } from './Skeleton';

// Port 2: the page and slot fills are dynamic imports, so this dock's code only downloads for
// clinics that have it.
export const ui = defineDockUi(manifest, {
  routes: { '/lab-lite': () => import('./LabPage') },
  slots: {
    'consult.actions': () => import('./ConsultOrderSlot'),
    'consult.history': () => import('./PatientOrdersSlot'),
    'patient.profile.tab': () => import('./PatientOrdersSlot'),
  },
  pastRecords: () => import('./PastLabResults'),
  Locked,
  Skeleton,
});
