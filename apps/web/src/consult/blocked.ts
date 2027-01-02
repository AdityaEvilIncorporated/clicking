import { needsOverrideReason, type SafetyAlert } from '@clinic-os/safety';
import {
  ApprovableRxSchema,
  missingForApproval,
  RxDraftSchema,
  type RxDraft,
} from '@clinic-os/schemas';
import { safetyAlertKey } from '../lib/consult-api';

/** The server refuses shorter reasons too. */
export const MIN_REASON = 3;
/** The server's limit for one reason. */
export const MAX_REASON = 240;

/** The server uses the same rule, so the screen asks for exactly what approval needs. */
export { needsOverrideReason as needsReason };

export function unansweredAlerts(
  alerts: readonly SafetyAlert[],
  reasons: Readonly<Record<string, string>>,
): SafetyAlert[] {
  return alerts.filter(
    (a) => needsOverrideReason(a) && (reasons[safetyAlertKey(a)] ?? '').trim().length < MIN_REASON,
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const FIELD_WORDS: Readonly<Record<string, readonly [string, string]>> = {
  duration: ['missing days', 'missing days'],
};

/** Why Approve is blocked, in a few words, or null when it is not. */
export function blockedReason(
  rx: RxDraft,
  open: {
    ungrounded: number;
    repeated: number;
    alerts: readonly SafetyAlert[];
    /** The clinic's check for a missing dose is off (D-067). */
    missingAllowed?: boolean;
  },
): string | null {
  const parts: string[] = [];
  const missing = open.missingAllowed ? [] : missingForApproval(rx);
  const first = missing[0];
  if (first && missing.every((m) => m.field === first.field)) {
    const [one, many] = FIELD_WORDS[first.field] ?? [
      `missing ${first.field}`,
      `missing ${first.field}s`,
    ];
    parts.push(plural(missing.length, one, many));
  } else if (missing.length > 0) {
    parts.push(`${missing.length} missing fields`);
  }
  if (open.repeated > 0) {
    parts.push(plural(open.repeated, 'repeated dose to confirm', 'repeated doses to confirm'));
  }
  if (open.ungrounded > 0) {
    parts.push(plural(open.ungrounded, 'unconfirmed medicine', 'unconfirmed medicines'));
  }
  const count = (code: string) => open.alerts.filter((a) => a.code === code).length;
  const allergy = count('ALLERGY');
  const duplicate = count('DUPLICATE_SALT');
  const other = open.alerts.length - allergy - duplicate;
  if (allergy > 0) parts.push(plural(allergy, 'allergy alert', 'allergy alerts'));
  if (duplicate > 0) parts.push(plural(duplicate, 'duplicate medicine', 'duplicate medicines'));
  if (other > 0) parts.push(plural(other, 'safety override', 'safety overrides'));

  if (parts.length > 0) return parts.join(' · ');
  const complete = open.missingAllowed ? RxDraftSchema : ApprovableRxSchema;
  if (!complete.safeParse(rx).success) return 'Complete prescription to approve';
  return null;
}
