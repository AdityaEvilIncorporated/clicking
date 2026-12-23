// The one menu list. It drives both the sidebar and the routes, in this order.
// To add a section: write one file in this folder, then add it to ADMIN_SECTIONS.
import { catalogSection } from './catalog';
import { clinicsSection } from './clinics';
import { overviewSection } from './overview';
import { requestsSection } from './requests';
import { systemSection } from './system';
import type { AdminSection } from './types';

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  overviewSection,
  clinicsSection,
  requestsSection,
  catalogSection,
  systemSection,
];

/** Finds the section that owns a path. Unknown paths show the overview. */
export function sectionForPath(pathname: string): AdminSection {
  return (
    ADMIN_SECTIONS.find((s) => s !== overviewSection && pathname.startsWith(s.path)) ??
    overviewSection
  );
}
