import type { Role } from '@clinic-os/schemas';
import type { FrameItem } from '@clinic-os/ui';
import { createContext, useContext } from 'react';

/** The signed-in person's role in this clinic, known once the clinic's features have loaded. */
export const ClinicRoleContext = createContext<Role | null>(null);
export const useClinicRole = (): Role | null => useContext(ClinicRoleContext);

export interface MenuFor {
  /** null: not known yet. Only what everyone has is shown. */
  role: Role | null;
  /** The clinic's switched-on features. null: not known yet. */
  docks: readonly string[] | null;
  /** The owner lets doctors work at the front desk too. */
  doctorsFrontDesk?: boolean;
}

/**
 * The one menu of the app: what this person's role may open and this clinic has. Dictation and the
 * scribe are not here, because they are used inside the consultation. This only decides what is
 * offered: the server decides access.
 */
export function clinicMenu({ role, docks, doctorsFrontDesk = false }: MenuFor): FrameItem[] {
  const has = (dock: string) => docks?.includes(dock) === true;
  if (role === 'lab') {
    const items: (FrameItem & { show: boolean })[] = [
      { id: 'lab', label: 'Lab', href: '/lab-lite', show: docks === null || has('lab-lite') },
      { id: 'settings', label: 'Settings', href: '/settings', show: true },
    ];
    return items.filter((item) => item.show).map(({ id, label, href }) => ({ id, label, href }));
  }
  const frontDesk = role !== null && (role !== 'doctor' || doctorsFrontDesk);
  const consults = role !== null && role !== 'receptionist';
  const money = has('billing') ? '/billing' : '/fee-tally';
  const items: (FrameItem & { show: boolean })[] = [
    {
      id: 'reception',
      label: 'Front desk',
      href: docks === null || has('reception-queue') ? '/reception-queue' : '/reception',
      show: true,
    },
    { id: 'patients', label: 'Patients', href: '/patients', show: true },
    {
      id: 'appointments',
      // A doctor away from the front desk sets their own hours there, and nothing else.
      label: frontDesk ? 'Appointments' : 'My hours',
      href: '/appointments',
      show: role !== null && has('appointments'),
    },
    {
      id: 'followups',
      label: 'Follow-ups',
      href: '/followup-reminders',
      show: has('followup-reminders'),
    },
    {
      id: 'billing',
      label: 'Billing',
      href: money,
      show: frontDesk && (has('billing') || has('fee-tally')),
    },
    { id: 'consult', label: 'Consultation', href: '/consult', show: consults },
    {
      id: 'templates',
      label: 'Templates',
      href: '/templates-formulary',
      show: consults && has('templates-formulary'),
    },
    { id: 'lab', label: 'Lab', href: '/lab-lite', show: has('lab-lite') },
    { id: 'overview', label: 'Overview', href: '/overview', show: role === 'owner' },
    { id: 'settings', label: 'Settings', href: '/settings', show: true },
  ];
  return items.filter((item) => item.show).map(({ id, label, href }) => ({ id, label, href }));
}

/** Pages by the menu entry they belong to. A page reached from another one keeps its entry. */
const PAGES: Readonly<Record<string, string>> = {
  '/reception': 'reception',
  '/reception-queue': 'reception',
  '/qr-checkin': 'reception',
  '/tv-board': 'reception',
  '/patients': 'patients',
  '/vitals-panel': 'patients',
  '/appointments': 'appointments',
  '/followup-reminders': 'followups',
  '/billing': 'billing',
  '/fee-tally': 'billing',
  '/consult': 'consult',
  '/ambient-scribe': 'consult',
  '/quick-dictate': 'consult',
  '/templates': 'templates',
  '/templates-formulary': 'templates',
  '/lab-lite': 'lab',
  '/overview': 'overview',
  '/settings': 'settings',
  '/docks': 'settings',
};

/** The menu entry to mark for this address; empty when it belongs to none. */
export const menuEntry = (path: string): string => PAGES[`/${path.split('/')[1] ?? ''}`] ?? '';
