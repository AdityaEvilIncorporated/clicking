import { SlidersHorizontal } from 'lucide-react';
import { SystemPage } from '../pages/system/SystemPage';
import type { AdminSection } from './types';

export const systemSection: AdminSection = {
  key: 'system',
  label: 'System & AI',
  path: '/system',
  icon: SlidersHorizontal,
  levels: ['super_admin'],
  render: ({ initial }) => (
    <SystemPage
      {...(initial.initialIntegrations ? { initialData: initial.initialIntegrations } : {})}
      {...(initial.initialAiOps ? { initialAiOps: initial.initialAiOps } : {})}
      {...(initial.initialDrugs ? { initialDrugs: initial.initialDrugs } : {})}
    />
  ),
};
