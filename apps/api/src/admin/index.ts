// Super Admin API (T-010, T-028, T-039). This is the only place admin routes are registered:
// a new section is one new file here and one new line in SECTIONS.
import type { RealtimeEventInput } from '@clinic-os/station/realtime';
import type { Hono } from 'hono';
import type { Env } from '../env';
import { registerAccessRoutes } from './access';
import { registerAgreementAdminRoutes } from './agreements';
import { registerAiOpsRoutes } from './ai-ops';
import { registerAutopayRoutes } from './autopay';
import { registerCatalogRoutes } from './catalog';
import { registerClinicChecksRoutes } from './clinic-checks';
import { registerClinicDetailRoutes } from './clinic-detail';
import { registerClinicDocksRoutes } from './clinic-docks';
import { registerClinicScribeRoutes } from './clinic-scribe';
import { registerClinicSubscriptionRoutes } from './clinic-subscription';
import { registerClinicsRoutes } from './clinics';
import { registerContentRoutes } from './content';
import { registerDataModeRoutes } from './data-mode';
import { registerDrugListRoutes } from './drug-lists';
import { registerDrugsRoutes } from './drugs';
import { registerGoogleScribeRoutes } from './google-scribe';
import { registerHistoryRoutes } from './history';
import { registerIntegrationsRoutes } from './integrations';
import type {
  IntegrationContext,
  IntegrationRouteOptions,
  IntegrationRouter,
  IntegrationRouteVariables,
} from './integrations-shared';
import { registerOverviewRoutes } from './overview';
import { registerPaymentsRoutes } from './payments';
import { registerPeopleRoutes } from './people';
import { registerRequestsRoutes } from './requests';
import { registerSafetyRoutes } from './safety';
import { registerSupportAdminRoutes } from './support';
import type { AdminDeps, AdminRouter, C } from './shared';

export type { IntegrationRouteVariables } from './integrations-shared';

export interface AdminRouteOptions {
  /** Publishes a non-PHI realtime event (e.g. docks.updated) to a clinic's SSE listeners. */
  publishClinicEvent?: (c: C, clinicId: string, event: RealtimeEventInput) => Promise<void>;
  integrations: IntegrationRouteOptions;
}

const SECTIONS: ReadonlyArray<(r: AdminRouter, deps: AdminDeps) => void> = [
  registerOverviewRoutes,
  registerClinicsRoutes,
  registerClinicDetailRoutes,
  registerClinicDocksRoutes,
  registerClinicChecksRoutes,
  registerClinicScribeRoutes,
  registerClinicSubscriptionRoutes,
  registerRequestsRoutes,
  registerSupportAdminRoutes,
  registerCatalogRoutes,
  registerPaymentsRoutes,
  registerAgreementAdminRoutes,
  registerAutopayRoutes,
  registerDrugsRoutes,
  registerDrugListRoutes,
  registerAiOpsRoutes,
  registerAccessRoutes,
  registerPeopleRoutes,
  registerHistoryRoutes,
  registerSafetyRoutes,
  registerContentRoutes,
];

export function registerAdminRoutes<
  E extends { Bindings: Env; Variables: IntegrationRouteVariables },
>(app: Hono<E>, opts: AdminRouteOptions): void {
  const deps: AdminDeps = {
    getEncryptionKey: (c) => opts.integrations.getEncryptionKey(c as unknown as IntegrationContext),
    getEnv: (c) => opts.integrations.getEnv(c as unknown as IntegrationContext),
    emit: async (c, clinicId, event) => {
      if (!opts.publishClinicEvent) return;
      try {
        await opts.publishClinicEvent(c, clinicId, event);
      } catch {
        // Realtime fan-out failure must not roll back a committed control-plane mutation.
      }
    },
  };
  for (const register of SECTIONS) register(app as unknown as AdminRouter, deps);

  registerIntegrationsRoutes(app as unknown as IntegrationRouter, opts.integrations);
  registerGoogleScribeRoutes(app as unknown as IntegrationRouter, opts.integrations);
  registerDataModeRoutes(app as unknown as IntegrationRouter, opts.integrations);
}
