import type { AdminSection } from '../../sections/types';
import { WebsitePage } from './WebsitePage';

export const websiteSection: AdminSection = {
  key: 'website',
  label: 'Website',
  path: '/website',
  levels: ['super_admin', 'editor'],
  render: () => <WebsitePage />,
};
