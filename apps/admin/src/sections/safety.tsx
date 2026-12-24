import { SafetyPage } from '../pages/SafetyPage';
import type { AdminSection } from './types';

export const safetySection: AdminSection = {
  key: 'safety',
  label: 'Safety',
  path: '/safety',
  levels: ['super_admin', 'support'],
  render: ({ initial }) => (
    <SafetyPage {...(initial.initialSafety ? { initialSafety: initial.initialSafety } : {})} />
  ),
};
