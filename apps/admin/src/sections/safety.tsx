import { ShieldCheck } from 'lucide-react';
import { SafetyPage } from '../pages/SafetyPage';
import type { AdminSection } from './types';

export const safetySection: AdminSection = {
  key: 'safety',
  label: 'Safety',
  path: '/safety',
  icon: ShieldCheck,
  levels: ['super_admin', 'support'],
  render: ({ initial }) => (
    <SafetyPage {...(initial.initialSafety ? { initialSafety: initial.initialSafety } : {})} />
  ),
};
