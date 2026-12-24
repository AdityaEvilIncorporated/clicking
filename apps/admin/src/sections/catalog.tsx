import { CatalogPage } from '../pages/catalog/CatalogPage';
import type { AdminSection } from './types';

export const catalogSection: AdminSection = {
  key: 'catalog',
  label: 'Plans and features',
  path: '/catalog',
  levels: ['super_admin'],
  render: ({ initial }) => (
    <CatalogPage {...(initial.initialCatalog ? { initialData: initial.initialCatalog } : {})} />
  ),
};
