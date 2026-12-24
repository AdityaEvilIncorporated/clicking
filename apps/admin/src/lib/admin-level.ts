import { createContext, useContext } from 'react';
import type { AdminLevel } from './admin-api';

const AdminLevelContext = createContext<AdminLevel>('super_admin');

export const AdminLevelProvider = AdminLevelContext.Provider;

/** The signed-in person's level. It only shapes the screen: the server checks every request. */
export const useAdminLevel = () => useContext(AdminLevelContext);

export const LEVEL_WORDS: Record<AdminLevel, { name: string; can: string }> = {
  super_admin: { name: 'Super Admin', can: 'Everything except the safety locks' },
  editor: {
    name: 'Editor',
    can: 'Write drafts of texts and branding. No clinics, prices or keys',
  },
  support: {
    name: 'Support',
    can: 'See clinics and decline requests. Changes nothing else',
  },
};

export const LEVELS = Object.keys(LEVEL_WORDS) as AdminLevel[];
