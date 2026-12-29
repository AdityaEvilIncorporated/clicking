import type { ReactNode } from 'react';
import type {
  AdminAiOpsResponse,
  AdminCatalogResponse,
  AdminClinicDetail,
  AdminClinicListItem,
  AdminDockRequestItem,
  AdminDrugsResponse,
  AdminHistoryResponse,
  AdminIntegrationsResponse,
  AdminLevel,
  AdminOverviewResponse,
  AdminPeopleResponse,
  AdminSafetyResponse,
  AdminSupportListResponse,
} from '../lib/admin-api';

/** Data handed in up front by tests and server rendering. The live app loads its own. */
export interface AdminInitialData {
  initialOverview?: AdminOverviewResponse;
  initialClinics?: AdminClinicListItem[];
  initialClinicDetail?: AdminClinicDetail;
  initialRequests?: AdminDockRequestItem[];
  initialSupport?: AdminSupportListResponse;
  initialCatalog?: AdminCatalogResponse;
  initialIntegrations?: AdminIntegrationsResponse;
  initialAiOps?: AdminAiOpsResponse;
  initialDrugs?: AdminDrugsResponse;
  initialPeople?: AdminPeopleResponse;
  initialHistory?: AdminHistoryResponse;
  initialSafety?: AdminSafetyResponse;
}

export interface AdminSectionContext {
  pathname: string;
  initial: AdminInitialData;
  navigate: (path: string) => void;
  onboardOpen: boolean;
  setOnboardOpen: (open: boolean) => void;
}

export interface AdminSection {
  key: string;
  label: string;
  /** The section owns this path and everything that starts with it. */
  path: string;
  /** Who sees it. The server decides again on every request (packages/station auth). */
  levels: readonly AdminLevel[];
  /** Number shown beside the menu label. Left out when 0. */
  badge?: (initial: AdminInitialData) => number;
  render: (ctx: AdminSectionContext) => ReactNode;
}
