import type { AdminCatalogDock } from '../../lib/admin-api';

/** When each feature was built. */
export const TIER_WORDS: Record<AdminCatalogDock['tier'], string> = {
  mvp: 'MVP',
  v1: 'V1',
  v2: 'V2',
  shell: 'Not built yet',
};
