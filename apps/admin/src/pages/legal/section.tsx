import { Scale } from 'lucide-react';
import type { AdminSection } from '../../sections/types';
import { LegalPage } from './LegalPage';

export const legalSection: AdminSection = {
  key: 'legal',
  label: 'Legal pages',
  path: '/legal',
  icon: Scale,
  levels: ['super_admin', 'editor'],
  render: () => <LegalPage />,
};
