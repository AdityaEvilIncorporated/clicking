import { Inbox } from 'lucide-react';
import { RequestsInboxPage } from '../pages/RequestsInboxPage';
import type { AdminSection } from './types';

export const requestsSection: AdminSection = {
  key: 'requests',
  label: 'Requests',
  path: '/requests',
  icon: Inbox,
  levels: ['super_admin', 'support'],
  badge: (initial) => initial.initialOverview?.kpis.pending_requests ?? 0,
  render: ({ initial }) => (
    <RequestsInboxPage
      {...(initial.initialRequests ? { initialRequests: initial.initialRequests } : {})}
    />
  ),
};
