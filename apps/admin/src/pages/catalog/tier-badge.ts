import type { AdminCatalogDock } from '../../lib/admin-api';

export const TIER_BADGE: Record<AdminCatalogDock['tier'], { label: string; className: string }> = {
  mvp: {
    label: 'MVP',
    className: 'bg-light-primary-container text-light-on-primary-container',
  },
  v1: {
    label: 'V1',
    className: 'bg-ai-indigo-soft text-ai-indigo',
  },
  v2: {
    label: 'V2',
    className: 'bg-safety-amber-bg text-on-safety-amber-bg',
  },
  shell: {
    label: 'SHELL',
    className: 'bg-light-surface-container text-light-on-surface-variant',
  },
};
