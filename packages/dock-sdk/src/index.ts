// Dock SDK (isomorphic part): manifests, settings, entitlements, meters, capabilities.
// Never branch on plan names in app code; ask the SDK (AGENTS.md A1.2).
// Server-only helpers: '@clinic-os/dock-sdk/server'. React: '@clinic-os/dock-sdk/react'.
export const dockSdkVersion = '0.1.0';

export {
  defineManifest,
  defineSettings,
  dockApiBase,
  routeBelongsToDock,
  type DockSettingsSchema,
} from './manifest';
export {
  consultationFeeSetting,
  describeSettings,
  lockedSetting,
  resolveSettings,
  setting,
  settingAccess,
  settingAddress,
  SHARED_SETTINGS,
  tokenPrefixSetting,
  type SettingField,
  type SettingInfo,
  type StoredSetting,
} from './settings';
export {
  createStaticEntitlements,
  enabledDockIds,
  meterPeriodStart,
  meterStatus,
  type ClinicContext,
  type EntitlementSource,
  type MeterStatus,
  type StaticEntitlementOptions,
} from './entitlements';
export {
  createCapabilityRegistry,
  samePayments,
  type CapabilityImpl,
  type CapabilityMap,
  type CapabilityRegistry,
  type VisitBillingGstConfig,
  type VisitPayment,
  type VisitPaymentPart,
  type VisitPayments,
} from './capability';
export type { DockManifest, Entitlement } from '@clinic-os/schemas';
