import { SupportInboxPage } from '../pages/SupportInboxPage';
import type { AdminSection } from './types';

export const supportSection: AdminSection = {
  key: 'support',
  label: 'Support',
  path: '/support',
  levels: ['super_admin', 'support'],
  badge: (initial) => initial.initialOverview?.kpis.open_support ?? 0,
  render: ({ initial }) => (
    <SupportInboxPage
      {...(initial.initialSupport ? { initialItems: initial.initialSupport.items } : {})}
      {...(initial.initialSupport ? { initialCounts: initial.initialSupport.counts } : {})}
    />
  ),
};
