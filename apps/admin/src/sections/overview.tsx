import { LayoutDashboard } from 'lucide-react';
import { AdminOverviewPage } from '../pages/AdminOverviewPage';
import type { AdminSection } from './types';

export const overviewSection: AdminSection = {
  key: 'overview',
  label: 'Overview',
  path: '/',
  icon: LayoutDashboard,
  levels: ['super_admin'],
  render: ({ initial, navigate, setOnboardOpen }) => (
    <AdminOverviewPage
      {...(initial.initialOverview ? { initialData: initial.initialOverview } : {})}
      onNavigate={navigate}
      onOpenOnboard={() => {
        setOnboardOpen(true);
        navigate('/clinics');
      }}
    />
  ),
};
