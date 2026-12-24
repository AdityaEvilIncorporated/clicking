import { Grid } from 'lucide-react';
import { CatalogPage } from '../pages/catalog/CatalogPage';
import type { AdminSection } from './types';

export const catalogSection: AdminSection = {
  key: 'catalog',
  label: 'Plans & Docks',
  path: '/catalog',
  icon: Grid,
  levels: ['super_admin'],
  render: ({ initial }) => (
    <CatalogPage {...(initial.initialCatalog ? { initialData: initial.initialCatalog } : {})} />
  ),
};
