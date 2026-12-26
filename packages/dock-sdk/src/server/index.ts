// Server-side dock SDK: Hono middleware (port 3), DB entitlements, event_outbox (port 1).
// Never import this from browser code: it pulls in postgres.js.
export * from '../index';
export { collectCapabilities, enabledProviders, type EnabledProvider } from './capabilities';
export { createDbEntitlements } from './db-entitlements';
export {
  clinicDoctorIds,
  clinicDoctors,
  DOCTOR_FEES,
  doctorFees,
  DoctorFeesSchema,
  type ClinicPerson,
  type DoctorFees,
} from './doctors';
export { clinicSettings } from './settings';
export {
  DOCTORS_FRONT_DESK,
  doctorsWorkFrontDesk,
  FRONT_DESK_ONLY,
  maySendPrescription,
  ownPrescription,
  requireFrontDesk,
  worksFrontDesk,
  type Caller,
  type ClinicRead,
} from './front-desk';
/** Drizzle's SQL template tag, re-exported so docks don't each pin drizzle-orm. */
export { sql } from 'drizzle-orm';
export {
  checkMeter,
  clinicTx,
  createDockRouter,
  defineDockApi,
  requireDock,
  requireRole,
  type ClinicTxRunner,
  type DockAiProvider,
  type DockApi,
  type DockEnv,
  type DockErrorCode,
  type DockGoogleScribe,
  type DockObjectStorage,
  type DockVariables,
} from './hono';
export {
  collectSubscribers,
  createOutboxDispatcher,
  publish,
  type DispatcherOptions,
  type DispatchResult,
  type DockSubscriptions,
  type EventHandler,
  type Subscriber,
} from './outbox';
export { publicSiteOrigin } from './public-site';

import type { DockManifest } from '@clinic-os/schemas';
import type { DockSettingsSchema } from '../manifest';
import type { DockApi } from './hono';
import type { DockSubscriptions } from './outbox';

/** Everything the server knows about one dock (built by docks/registry.server.ts). */
export interface DockServerModule {
  manifest: DockManifest;
  settings: DockSettingsSchema;
  api?: DockApi;
  subscriptions?: DockSubscriptions;
}
