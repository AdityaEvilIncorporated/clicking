import { defineDockUi } from '@clinic-os/dock-sdk/react';
import { manifest } from '../manifest';
import { Locked } from './Locked';
import { Skeleton } from './Skeleton';

// Port 2: pages and slot fills are dynamic imports, so this dock's code only downloads for clinics
// that have it. Avoid static re-exports of lazy targets so Vite splits chunks cleanly.
export const ui = defineDockUi(manifest, {
  routes: { '/vitals-panel': () => import('./VitalsPanelPage') },
  slots: {
    'patient.profile.tab': () => import('./PatientProfileTabSlot'),
    'reception.side-panel': () => import('./ReceptionSidePanelSlot'),
    'consult.actions': () => import('./ConsultActionsSlot'),
  },
  pastRecords: () => import('./PastVitals'),
  Locked,
  Skeleton,
});
