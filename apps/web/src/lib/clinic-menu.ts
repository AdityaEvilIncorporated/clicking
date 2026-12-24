import type { Role } from '@clinic-os/schemas';
import type { FrameItem } from '@clinic-os/ui';
import { createContext, useContext } from 'react';

/** The signed-in person's role in this clinic, known once the clinic's features have loaded. */
export const ClinicRoleContext = createContext<Role | null>(null);
export const useClinicRole = (): Role | null => useContext(ClinicRoleContext);

const MENU: readonly (FrameItem & { hiddenFrom?: readonly Role[] })[] = [
  { id: 'reception', label: 'Front desk', href: '/reception' },
  { id: 'consult', label: 'Consultation', href: '/consult', hiddenFrom: ['receptionist'] },
  { id: 'patients', label: 'Patients', href: '/patients' },
  { id: 'settings', label: 'Settings', href: '/settings' },
];

/** The menu for a role. Before the role is known, only what everyone has. The server decides. */
export function clinicMenu(role: Role | null): FrameItem[] {
  return MENU.filter((item) =>
    role ? !item.hiddenFrom?.includes(role) : item.hiddenFrom === undefined,
  ).map(({ id, label, href }) => ({ id, label, href }));
}

const CONSULTATION_DOCKS = ['ambient-scribe', 'quick-dictate', 'templates-formulary'];
/** A doctor who also works at the front desk reaches these from the queue page. */
const FRONT_DESK_DOCKS = ['appointments', 'billing', 'fee-tally', 'qr-checkin'];

/** Features whose links a role has no use for. */
export function hiddenDocks(role: Role | null): readonly string[] {
  if (role === 'receptionist') return CONSULTATION_DOCKS;
  return role === 'doctor' ? FRONT_DESK_DOCKS : [];
}
