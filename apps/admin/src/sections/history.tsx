import { History } from 'lucide-react';
import { HistoryPage } from '../pages/history/HistoryPage';
import type { AdminSection } from './types';

export const historySection: AdminSection = {
  key: 'history',
  label: 'History',
  path: '/history',
  icon: History,
  levels: ['super_admin'],
  render: ({ initial }) => (
    <HistoryPage {...(initial.initialHistory ? { initialHistory: initial.initialHistory } : {})} />
  ),
};
