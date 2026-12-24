import { Users } from 'lucide-react';
import { TeamPage } from '../pages/team/TeamPage';
import type { AdminSection } from './types';

export const teamSection: AdminSection = {
  key: 'team',
  label: 'Team',
  path: '/team',
  icon: Users,
  levels: ['super_admin'],
  render: ({ initial }) => (
    <TeamPage {...(initial.initialPeople ? { initialPeople: initial.initialPeople } : {})} />
  ),
};
