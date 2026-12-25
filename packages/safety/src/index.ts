// @clinic-os/safety: deterministic clinical-safety checks (T-008, AGENTS A1.3, D-006, D-015).
// Pure TypeScript. No LLM, no network, no clock. Rule values come from the curated drug master
// tables (packages/db), never from a model.
export {
  checkAlikeNames,
  checkAllergies,
  checkDuplicateSalts,
  checkMaxDailyDose,
  checkPediatricWeight,
  checkSchedules,
  checkUnchecked,
  hasBlockingAlert,
  isPediatricLiquid,
  needsOverrideReason,
  normalizeTerm,
  PEDIATRIC_AGE_YEARS,
  runSafetyChecks,
  SEVERITY,
  CONTENT_UNKNOWN,
  uncheckedWhenTyped,
} from './checks';
export { parseUnitsPerAdmin, resolveDosing, withDosing } from './dosing';
export { adminsPerDay, isSosFrequency, sosAdminsPerDay } from './frequency';
export { SALT_WORDS, SAME_SUBSTANCE_NAMES, withOneName } from './names';
export type * from './types';
