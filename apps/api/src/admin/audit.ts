// The one way an admin change is recorded (T-070). Call it in the same transaction as the change:
// if this row cannot be saved, the transaction fails and so does the change.
import type { Tx } from '@clinic-os/db/client';
import { platformAuditEvents } from '@clinic-os/db/schema';

export type AuditValues = Record<string, unknown>;

export interface AuditEntry {
  /** Who. The time is set by the database. */
  actorId: string;
  /** What, for example `plan.created`. New actions also need a line in history-actions.ts. */
  action: string;
  /** What it was done to, for example `clinic:<id>`. Ids and keys only, never a person's name. */
  target: string;
  /** Values before and after. null = it did not exist. */
  before: AuditValues | null;
  after: AuditValues | null;
  /** Ids that help to find the row again. */
  details?: AuditValues;
}

const SECRET_NAME = /secret|password|token|private|credential|api_?key|access_?key/i;

/**
 * Anything named like a secret is stored as "changed", whatever its value.
 * Never pass text that somebody typed freely (notes, reasons): it could name a patient.
 */
function safeValues(values: AuditValues | null): AuditValues | null {
  if (!values) return null;
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      SECRET_NAME.test(name) ? 'changed' : isValues(value) ? safeValues(value) : value,
    ]),
  );
}

function isValues(value: unknown): value is AuditValues {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function writeAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.insert(platformAuditEvents).values({
    actor_user_id: entry.actorId,
    action: entry.action,
    target: entry.target,
    metadata: {
      ...safeValues(entry.details ?? {}),
      before: safeValues(entry.before),
      after: safeValues(entry.after),
    },
  });
}
