// The one menu list. It drives both the sidebar and the routes, in this order.
// To add a section: write one file in this folder, then add it to ADMIN_SECTIONS.
import type { AdminLevel } from '../lib/admin-api';
import { legalSection } from '../pages/legal/section';
import { websiteSection } from '../pages/website/section';
import { catalogSection } from './catalog';
import { clinicsSection } from './clinics';
import { historySection } from './history';
import { overviewSection } from './overview';
import { paymentsSection } from './payments';
import { requestsSection } from './requests';
import { safetySection } from './safety';
import { supportSection } from './support';
import { systemSection } from './system';
import { teamSection } from './team';
import type { AdminSection } from './types';

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  overviewSection,
  clinicsSection,
  requestsSection,
  supportSection,
  catalogSection,
  paymentsSection,
  systemSection,
  teamSection,
  websiteSection,
  legalSection,
  historySection,
  safetySection,
];

export function sectionsFor(level: AdminLevel): AdminSection[] {
  return ADMIN_SECTIONS.filter((s) => s.levels.includes(level));
}

/**
 * Finds the section that owns a path, among those the level may see. Any other path shows the
 * first one. undefined = this level has no section yet.
 */
export function sectionForPath(pathname: string, level: AdminLevel): AdminSection | undefined {
  const mine = sectionsFor(level);
  return mine.find((s) => s !== overviewSection && pathname.startsWith(s.path)) ?? mine[0];
}
